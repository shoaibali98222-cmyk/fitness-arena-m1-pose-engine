import type { EngineEvent, PoseResultLike } from "../workout/m1Bridge.ts";
import type { DepthView } from "../workout/depthMeter.ts";
import { LiveController, type LiveError, type LiveErrorKind, type LiveStage, type LoopHandle } from "../workout/liveController.ts";
import type { SharedResource } from "../workout/sharedResource.ts";
import { IDLE_VIEW, type CameraProblem, type CameraStatus, type CameraView, type InterruptReason } from "./camera-status.ts";
import { RepWindow } from "./rep-window.ts";

/**
 * The Multiplayer camera. It is built from the SAME lower-level pieces the Workout uses: the generation-tokened
 * LiveController, the reference-counted shared camera and model, the M1 frame loop and one M1 PushUpSession with the exact
 * DEFAULT_CONFIG. It does not copy or change any of them, and it never touches Workout state or the Standard pipeline.
 *
 * Pure and generic: the camera, model, loop and session are injected, so the whole lifecycle is unit-tested in Node.
 *
 * Rules this class keeps:
 *  - It never invents a repetition. The count moves only on an engine `rep_counted` event inside the race window.
 *  - It never submits anything. It only offers a locked count; the player confirms it.
 *  - STRICT INTERRUPTION POLICY. Any interruption that overlaps the race window (the stream ends, video stops arriving, or the
 *    tab is hidden) invalidates this match's camera count permanently. The flag survives `lock()` and is cleared only by
 *    `release()` (the session is disposed). A restart cannot restore eligibility, and frames after a stream loss are ignored.
 *    Interruptions before the window that are over by the time it opens do not count against the player. A camera that
 *    calibrates late but is never interrupted stays eligible: its count is only ever lower, never invented.
 *  - Every asynchronous callback is checked against a run number and the current session, so a late camera, model or frame
 *    from an old run, an old match or a released camera changes nothing.
 */

export interface FrameInfo {
  events: readonly EngineEvent[];
  /** The engine has finished calibrating (its state is "active"). */
  calibrated: boolean;
  tracking: string;
  /** Plain-language calibration hint, only while calibrating. */
  hint: string | null;
  /** The Workout depth meter's reading of this frame (its own DepthTracker over the engine's own signal). Display only. */
  depth: DepthView | null;
}

export interface FrameSession {
  /**
   * Arms the run. Called exactly once per run, when the frame loop begins. In the browser the session starts the M1 engine's
   * calibration on the first frame where the player is positioned and tracked (calibration-gate.ts), not at this call.
   */
  start(): void;
  handle(raw: PoseResultLike | null | undefined, tsMs: number, size: { width: number; height: number }): FrameInfo;
}

export interface LoopHandlers {
  onFrame(raw: PoseResultLike | null | undefined, tsMs: number, size: { width: number; height: number }): void;
  onStreamEnded(): void;
}

export interface MatchCameraDeps<C, M> {
  camera: Pick<SharedResource<C>, "acquire">;
  model: Pick<SharedResource<M>, "acquire">;
  waitForVideo(signal: AbortSignal): Promise<void>;
  startLoop(camera: C, model: M, handlers: LoopHandlers): LoopHandle;
  createSession(): FrameSession;
  /** The performance clock the engine timestamps come from. */
  now(): number;
  /** The server clock in epoch milliseconds. */
  serverNow(): number;
  describeProblem(kind: LiveErrorKind, cause: unknown): { title: string; steps: readonly string[] };
}

export interface MatchBinding {
  matchId: string;
  /** Race start and end on the SERVER clock, epoch ms. */
  startsAtMs: number;
  endsAtMs: number;
}

/** What useMultiplayer needs. A narrow port, so the hook and the tests do not depend on the camera internals. */
export interface MatchCameraPort {
  /** From a player's click (Start Playing, Accept): begin camera and model setup before the countdown. */
  prepare(): void;
  /** A match was just entered: a bind is about to follow, so an unbound camera must not be released yet. */
  expectMatch(): void;
  /** The click did not lead to a match: release a camera that was prepared but never bound. */
  releaseIfUnbound(): void;
  bind(match: MatchBinding): void;
  /** The race is over: freeze the count and release the camera. */
  lock(): void;
  release(): void;
  /** The locked count for this match, or null when there is no honest count to submit. */
  submissionCount(matchId: string): number | null;
}

/** No frame for this long while the camera should be running means video stopped arriving. */
export const NO_FRAME_MS = 2500;

/**
 * When the count is locked, video that has been silent for longer than this counts as an interruption right before the end.
 * (The watchdog above needs NO_FRAME_MS to notice, which could be longer than the time left in the race.)
 */
export const LOCK_STALL_MS = 1000;

const LIVE_STAGES: ReadonlySet<LiveStage> = new Set(["starting-camera", "waiting-video", "loading-model", "running"]);

export class MatchCamera<C, M> implements MatchCameraPort {
  private readonly deps: MatchCameraDeps<C, M>;
  private readonly controller: LiveController<C, M>;
  private session: FrameSession | null = null;
  private runId = 0;
  private win: RepWindow | null = null;
  private matchId: string | null = null;
  private expecting = false;
  private stage: LiveStage = "idle";
  private problem: CameraProblem | null = null;
  private calibratedEver = false;
  /** The engine of the CURRENT run has calibrated. A restart calibrates again. */
  private calibratedRun = false;
  private locked = false;
  private hidden = false;
  private streamLost = false;
  private noFrames = false;
  /** Sticky for the match: an interruption overlapped the race window. Cleared only by release(). */
  private invalid = false;
  /** Server-clock start (ms) of each outage that is still going on. Null when there is none. */
  private lostSince: number | null = null;
  private noFramesSince: number | null = null;
  private hiddenSince: number | null = null;
  private runningSince: number | null = null;
  private lastFrameAt: number | null = null;
  private tracking: string | null = null;
  private hint: string | null = null;
  private depth: DepthView | null = null;
  private view: CameraView = IDLE_VIEW;
  private snapshot = JSON.stringify(IDLE_VIEW);
  private readonly listeners = new Set<() => void>();

  constructor(deps: MatchCameraDeps<C, M>) {
    this.deps = deps;
    this.controller = new LiveController<C, M>({
      camera: deps.camera,
      model: deps.model,
      waitForVideo: (signal) => deps.waitForVideo(signal),
      startLoop: (camera, model) => this.beginLoop(camera, model),
      onStage: (stage, error) => this.handleStage(stage, error),
    });
  }

  // ------------------------------------------------------------------------- React subscription

  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  readonly getView = (): CameraView => this.view;

  /**
   * The latest depth reading for the Workout DepthMeter component, which polls it every animation frame. Kept out of the
   * view on purpose: it changes every frame and must not re-render React. It never counts anything.
   */
  readonly readDepth = (): DepthView | null => this.depth;

  // ------------------------------------------------------------------------- port

  prepare(): void {
    if (this.locked || this.isLive()) return; // a duplicate request joins the run that is already going
    this.controller.start();
  }

  expectMatch(): void {
    this.expecting = true;
  }

  releaseIfUnbound(): void {
    if (this.matchId !== null || this.expecting) return;
    this.release();
  }

  bind(match: MatchBinding): void {
    if (this.matchId === match.matchId) return; // the same match again (a poll): nothing changes
    if (this.matchId !== null) this.release(); // a different match: nothing from the old one carries over
    this.matchId = match.matchId;
    this.expecting = false;
    this.win = new RepWindow(match.startsAtMs, match.endsAtMs);
    if (this.deps.serverNow() >= match.endsAtMs) {
      // The race is already over (a reload after the end). Nothing can be counted now, so the camera is not started.
      this.win.lock();
      this.locked = true;
      this.update();
      return;
    }
    if (!this.isLive() && this.stage !== "error") this.controller.start();
    this.scan(); // an outage that began before the bind may already overlap the window
    this.update();
  }

  lock(): void {
    if (this.matchId === null || this.locked || !this.win) return;
    this.sampleStall(); // video that went silent just before the end is an interruption
    this.scan();
    this.win.lock();
    this.locked = true;
    this.stopRun();
    this.update();
  }

  release(): void {
    this.stopRun();
    this.win = null;
    this.matchId = null;
    this.expecting = false;
    this.locked = false;
    this.invalid = false; // the session is disposed: only now is the flag cleared
    this.calibratedEver = false;
    this.problem = null;
    this.tracking = null;
    this.hint = null;
    this.update();
  }

  submissionCount(matchId: string): number | null {
    if (this.matchId !== matchId || !this.locked || !this.calibratedEver || this.invalid || !this.win) return null;
    return this.win.count;
  }

  // ------------------------------------------------------------------------- player and environment actions

  /** The player asked to restart the camera. The count so far is kept; the engine calibrates again. */
  restart(): void {
    if (this.locked) return;
    if (this.stage !== "error" && !this.streamLost && !this.noFrames) return;
    this.scan(); // an outage that overlapped the race invalidates the count even if the player restarts now
    if (this.invalid) {
      this.update();
      return; // nothing to win back: a restart never restores eligibility
    }
    this.lostSince = null;
    this.noFramesSince = null;
    this.controller.start();
  }

  /** The tab went to the background or came back. Hidden time is never counted. */
  setHidden(hidden: boolean): void {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    if (hidden) this.hiddenSince = this.deps.serverNow();
    this.scan(); // on return this still sees the outage that just ended
    if (!hidden) {
      this.hiddenSince = null;
      this.noFrames = false;
      this.lastFrameAt = null;
      this.runningSince = this.deps.now();
    }
    this.update();
  }

  /** Called about twice a second by the page: watches for frames that stopped arriving and refreshes the time-based status. */
  tick(): void {
    if (this.stage === "running" && !this.hidden && !this.streamLost && !this.locked) {
      const base = this.lastFrameAt ?? this.runningSince;
      const lost = base !== null && this.deps.now() - base > NO_FRAME_MS;
      if (lost && base !== null && this.noFramesSince === null) this.noFramesSince = this.serverTimeOf(base);
      this.noFrames = lost;
    }
    this.scan(); // also catches a hidden tab or a lost stream that is still going on when the window opens
    this.update();
  }

  // ------------------------------------------------------------------------- internals

  private isLive(): boolean {
    return LIVE_STAGES.has(this.stage);
  }

  private serverTimeOf(perfMs: number): number {
    return this.deps.serverNow() - (this.deps.now() - perfMs);
  }

  /** Invalidates the match's camera count when an outage that is still going on overlaps the race window. Sticky. */
  private scan(): void {
    const w = this.win;
    if (!w || this.invalid) return;
    const now = this.deps.serverNow();
    for (const since of [this.lostSince, this.noFramesSince, this.hiddenSince]) {
      if (since !== null && since <= w.endsAtMs && now >= w.startsAtMs) {
        this.invalid = true;
        return;
      }
    }
  }

  /** At the lock: a camera that should be running but has sent no video for LOCK_STALL_MS is treated as interrupted. */
  private sampleStall(): void {
    if (this.stage !== "running" || this.hidden || this.streamLost || this.noFramesSince !== null) return;
    const base = this.lastFrameAt ?? this.runningSince;
    if (base !== null && this.deps.now() - base > LOCK_STALL_MS) this.noFramesSince = this.serverTimeOf(base);
  }

  /** Releases camera, model and loop, and makes every late callback from this run harmless. */
  private stopRun(): void {
    this.runId++;
    this.session = null;
    this.calibratedRun = false;
    this.depth = null;
    this.controller.dispose();
    this.stage = "idle";
    this.streamLost = false;
    this.noFrames = false;
    this.lostSince = null;
    this.noFramesSince = null;
    this.runningSince = null;
    this.lastFrameAt = null;
  }

  private beginLoop(camera: C, model: M): LoopHandle {
    const run = ++this.runId;
    const session = this.deps.createSession();
    session.start(); // arms this run; M1 calibration begins once the player is positioned (see FrameSession.start)
    this.session = session;
    const loop = this.deps.startLoop(camera, model, {
      onFrame: (raw, ts, size) => this.onFrame(run, session, raw, ts, size),
      onStreamEnded: () => this.onStreamEnded(run),
    });
    return {
      stop: () => {
        loop.stop();
        if (this.session === session) this.session = null;
      },
    };
  }

  private onFrame(run: number, session: FrameSession, raw: PoseResultLike | null | undefined, ts: number, size: { width: number; height: number }): void {
    if (run !== this.runId || session !== this.session || this.locked) return; // a stale frame
    if (this.streamLost) return; // after the stream is lost every frame is ignored until the session is disposed
    if (this.hidden) return; // a frame that arrives while the tab is hidden is never counted
    let info: FrameInfo;
    try {
      info = session.handle(raw, ts, size);
    } catch {
      return; // a bad frame is skipped, never counted
    }
    this.lastFrameAt = this.deps.now();
    if (this.noFramesSince !== null) {
      this.scan(); // video was missing and is back: if the gap overlapped the race, the count is invalid for good
      this.noFramesSince = null;
    }
    this.noFrames = false;
    this.depth = info.depth;
    this.calibratedRun = info.calibrated;
    if (info.calibrated) this.calibratedEver = true;
    this.tracking = info.tracking;
    this.hint = info.hint;
    this.win?.offer(info.events, (t) => this.deps.serverNow() - (this.deps.now() - t));
    this.update();
  }

  private onStreamEnded(run: number): void {
    if (run !== this.runId || this.locked) return;
    this.streamLost = true;
    if (this.lostSince === null) this.lostSince = this.deps.serverNow();
    this.scan();
    this.update();
  }

  private handleStage(stage: LiveStage, error?: LiveError): void {
    this.stage = stage;
    if (stage === "starting-camera") {
      this.calibratedRun = false;
      this.problem = null;
      this.streamLost = false;
      this.noFrames = false;
      this.tracking = null;
      this.hint = null;
      this.runningSince = null;
      this.lastFrameAt = null;
    }
    if (stage === "running") {
      this.runningSince = this.deps.now();
      this.lastFrameAt = null;
    }
    if (stage === "error" && error) {
      this.problem = { kind: error.kind, ...this.deps.describeProblem(error.kind, error.cause) };
    }
    this.update();
  }

  private status(): CameraStatus {
    if (this.locked) return "locked";
    if (this.stage === "error") return "error";
    if (this.stage === "idle" || this.stage === "stopped") return "idle";
    if (this.hidden) return "hidden";
    if (this.streamLost || this.noFrames) return "interrupted";
    if (this.stage !== "running") return "starting";
    if (!this.session) return "starting";
    if (!this.calibratedRun) return "calibrating";
    const w = this.win;
    if (w) {
      const t = this.deps.serverNow();
      if (t >= w.startsAtMs && t <= w.endsAtMs) return "counting";
    }
    return "ready";
  }

  private update(): void {
    const interrupt: InterruptReason | null = this.locked || this.hidden ? null : this.streamLost ? "stream_ended" : this.noFrames ? "no_frames" : null;
    const status = this.status();
    const next: CameraView = {
      status,
      stage: this.stage,
      count: this.win?.count ?? 0,
      locked: this.locked,
      calibrated: this.calibratedEver,
      invalidated: this.invalid,
      submittable: this.locked && this.calibratedEver && this.matchId !== null && !this.invalid,
      boundMatchId: this.matchId,
      problem: this.problem,
      interrupt,
      tracking: this.tracking,
      hint: status === "calibrating" ? this.hint : null,
    };
    const snap = JSON.stringify(next);
    if (snap === this.snapshot) return;
    this.snapshot = snap;
    this.view = next;
    for (const fn of [...this.listeners]) fn();
  }
}
