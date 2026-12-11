/**
 * Connects the pure controllers to the real M1 modules (through the bridge) and to the DOM.
 * This is the ONLY workout file that opens the camera, loads the model, starts a PushUpSession or runs
 * the frame loop. Two session kinds exist:
 *  - the PREVIEW session: never started, used for framing and tracking before Start, never counts;
 *  - one ATTEMPT session per workout attempt: start() is called exactly once, at the Start press.
 */
import {
  DEFAULT_CONFIG, PushUpSession, buildOverlay, loadPoseLandmarker, openCamera, runVideoLoop, toPoseFrame, trackingLabel,
  describeCameraError, describeModelError,
  type CameraHandle, type FriendlyError, type Landmark, type LoadedModel,
} from "./m1Bridge.ts";
import { evaluateFraming, INITIAL_READINESS, updateReadiness, type ReadinessState } from "./framing.ts";
import { liveFeedback, type Feedback } from "./feedback.ts";
import { isVideoUsable, LiveController, type LiveError, type LiveErrorKind, type LiveStage } from "./liveController.ts";
import { createSharedResource } from "./sharedResource.ts";
import { WorkoutRun, type RejectReason, type RunPhase, type RunSummary } from "./workoutRun.ts";
import { isUnfinished } from "./workoutGuard.ts";
import { ReadyCountdown, type CountdownView } from "./readyCountdown.ts";
import { DepthTracker, type DepthView } from "./depthMeter.ts";
import { wallTimesFor, type WallTimes } from "./wallTimes.ts";

/** What the page needs for each analysed frame. Tracking is M1's status; calibration is M1's own hint. */
export interface LiveView {
  tracking: string;
  ready: boolean;
  hasPose: boolean;
  feedback: Feedback;
  calibrationHint: string | null;
  calibrationProgress: number | null;
  /** Depth meter reading from the engine's own signal (see depthMeter.ts). */
  depth: DepthView;
}

export interface WorkoutSnapshot {
  phase: RunPhase;
  reps: number;
  elapsedMs: number;
  rejection: RejectReason | null;
  failure: string | null;
  summary: RunSummary | null;
}

/**
 * Who a new attempt belongs to, decided ONCE when the attempt is created and never changed afterwards.
 * "standard" carries the authenticated user's id and the workout's stable UUID; "beta" is local-only.
 */
export type AttemptIdentity = { mode: "beta" } | { mode: "standard"; ownerId: string; sessionId: string };

/** Real wall-clock times of a finished attempt, derived from the M1 clock so pauses cannot skew them. */
export type AttemptWallTimes = WallTimes;

export interface LiveWorkoutOptions {
  /** Called when an attempt is created. Absent means every attempt is Beta. */
  attemptIdentity?(): AttemptIdentity;
  getVideo(): HTMLVideoElement | null;
  getCanvas(): HTMLCanvasElement | null;
  skeletonOn(): boolean;
  onView(view: LiveView): void;
  onStage(stage: LiveStage, error?: LiveError): void;
  /** Called synchronously whenever the workout phase changes (not per frame). */
  onPhase(phase: RunPhase): void;
}

const NOT_MOUNTED = "The camera preview is not on screen.";
const now = () => performance.now(); // the same clock M1 uses for frame timestamps

interface Attempt {
  run: WorkoutRun;
  session: PushUpSession;
  identity: AttemptIdentity;
  wall: AttemptWallTimes | null;
}

export class LiveWorkout {
  readonly controller: LiveController<CameraHandle, LoadedModel>;
  private readonly opts: LiveWorkoutOptions;
  private readonly preview = new PushUpSession(); // never started, never counts
  private attempt: Attempt | null = null;
  private attemptSeq = 0;
  private readiness: ReadinessState = INITIAL_READINESS;
  private lastPhase: RunPhase = "idle";
  private readonly depth = new DepthTracker(); // reads the engine's result only; never counts
  private readonly countdown = new ReadyCountdown(); // decides when startWorkout() runs; owns no timers

  constructor(opts: LiveWorkoutOptions) {
    this.opts = opts;

    // One shared camera and one shared model per page instance. StrictMode's remount reuses both.
    const camera = createSharedResource<CameraHandle>(() => {
      const video = opts.getVideo();
      if (!video) throw new Error(NOT_MOUNTED);
      return openCamera(video, "user"); // front view only (Beta)
    }, (handle) => handle.stop());

    const model = createSharedResource<LoadedModel>(
      () => loadPoseLandmarker("lite"),
      (loaded) => {
        try {
          loaded.landmarker.close();
        } catch {
          // Already closed: nothing left to release.
        }
      },
    );

    this.controller = new LiveController<CameraHandle, LoadedModel>({
      camera,
      model,
      waitForVideo: (signal) => waitForVideoData(opts.getVideo(), signal),
      startLoop: (_camera, loaded) => this.startLoop(loaded),
      onStage: (stage, error) => this.handleStage(stage, error),
    });
  }

  /** Begins a new attempt. Refused while an attempt is unfinished, so repeated clicks cannot start two. */
  startWorkout(): boolean {
    if (this.attempt && isUnfinished(this.attempt.run.phase)) return false;
    const identity: AttemptIdentity = this.opts.attemptIdentity?.() ?? { mode: "beta" };
    const run = identity.mode === "standard"
      ? new WorkoutRun(identity.sessionId, "standard")
      : new WorkoutRun(`beta-${++this.attemptSeq}`);
    const session = new PushUpSession(); // one PushUpSession per attempt
    run.begin();
    this.depth.reset();
    this.attempt = { run, session, identity, wall: null };
    session.start(); // M1 calibration begins. Called exactly once for this attempt.
    this.emit();
    return true;
  }

  /** Current countdown state for the page. Derived from the clock, so it needs no timer. */
  countdownView(): CountdownView {
    return this.countdown.view(now());
  }

  /** The user pressed Enable Auto Start. It still waits for the existing readiness check. */
  armCountdown(): boolean {
    return this.countdown.arm();
  }

  /** Cancel the countdown before the workout begins. Nothing was started. */
  cancelCountdown(): boolean {
    return this.countdown.cancel();
  }

  /** Cancel during calibration. Nothing is finished or saved. Only valid while calibrating. */
  cancelCalibration(): boolean {
    if (!this.attempt || this.attempt.run.phase !== "calibrating") return false;
    const changed = this.attempt.run.discard(now());
    this.emit();
    return changed;
  }

  pause(): boolean {
    if (!this.attempt || this.attempt.run.phase !== "active") return false;
    if (!this.attempt.run.pause(now())) return false;
    this.controller.suspend(); // stop inference; camera, model and session are kept
    this.emit();
    return true;
  }

  resume(): boolean {
    if (!this.attempt || this.attempt.run.phase !== "paused") return false;
    if (!this.attempt.run.resume(now())) return false;
    this.controller.resume(); // one new loop on the same camera and model
    this.emit();
    return true;
  }

  /** Explicit user finish. Returns the summary, or null if the attempt could not finish. */
  finish(): RunSummary | null {
    if (!this.attempt) return null;
    const wasPaused = this.attempt.run.phase === "paused";
    const tMs = now();
    if (!this.attempt.run.finish(tMs)) return null;
    // Wall-clock times: one Date.now() reading at the end, the start derived from the M1 clock difference.
    this.attempt.wall = wallTimesFor(this.attempt.run.startedAtMs, tMs, Date.now());
    if (wasPaused) this.controller.resume(); // keep the live check running for the next attempt
    this.emit();
    return this.attempt.run.finalSummary;
  }

  /** Who the current or just-finished attempt belongs to, and its real start and end times once finished. */
  attemptInfo(): { identity: AttemptIdentity; wall: AttemptWallTimes | null } | null {
    return this.attempt ? { identity: this.attempt.identity, wall: this.attempt.wall } : null;
  }

  /** Abandons an unfinished attempt. Never saves. Idempotent. */
  discardAttempt(): boolean {
    if (!this.attempt) return false;
    const changed = this.attempt.run.discard(now());
    this.controller.resume(); // no-op unless the loop was paused; keeps the live check alive
    this.emit();
    return changed;
  }

  /** Returns to the live check after a finished or discarded attempt. Does not start anything. */
  dismissSummary(): boolean {
    if (!this.attempt) return false;
    const phase = this.attempt.run.phase;
    if (phase !== "finished" && phase !== "discarded") return false;
    this.attempt = null;
    this.countdown.reset(); // never auto-arms: the user must enable Auto Start again
    this.emit();
    return true;
  }

  isActive(): boolean {
    return !!this.attempt && isUnfinished(this.attempt.run.phase);
  }

  phase(): RunPhase {
    return this.attempt ? this.attempt.run.phase : "idle";
  }

  snapshot(): WorkoutSnapshot {
    const run = this.attempt?.run;
    return {
      phase: run ? run.phase : "idle",
      reps: run ? run.reps : 0,
      elapsedMs: run ? run.elapsed(now()) : 0,
      rejection: run ? run.lastRejection : null,
      failure: run ? run.failure : null,
      summary: run ? run.finalSummary : null,
    };
  }

  /** Page unmount. Discards any unfinished attempt, then releases camera and model. */
  dispose(): void {
    if (this.attempt && isUnfinished(this.attempt.run.phase)) {
      this.attempt.run.discard(now());
    }
    this.countdown.reset();
    this.controller.dispose();
    this.emit();
  }

  private startLoop(loaded: LoadedModel) {
    const video = this.opts.getVideo();
    if (!video) throw new Error(NOT_MOUNTED);
    const loop = runVideoLoop({
      video,
      landmarker: loaded.landmarker,
      onResult: (raw, ts, size) => this.onFrame(raw, ts, size, video),
      onError: () => {
        // A bad frame is skipped and the loop keeps running.
      },
    });
    return { stop: () => loop.stop() };
  }

  private onFrame(raw: Parameters<PushUpSession["handleResult"]>[0], ts: number, size: { width: number; height: number }, video: HTMLVideoElement): void {
    const live = this.attempt && isUnfinished(this.attempt.run.phase) ? this.attempt : null;
    const session = live ? live.session : this.preview;
    const result = session.handleResult(raw, ts, size);
    const frame = toPoseFrame(raw, ts, size);
    const framing = evaluateFraming(frame.landmarks);
    this.readiness = updateReadiness(this.readiness, framing, ts);
    drawSkeleton(this.opts.getCanvas(), video, frame.landmarks, this.opts.skeletonOn());
    this.opts.onView({
      tracking: trackingLabel(result.tracking.status),
      ready: this.readiness.ready,
      hasPose: framing.state !== "no_pose",
      calibrationHint: result.calibration?.hint ?? null,
      calibrationProgress: result.calibration?.progress ?? null,
      depth: this.depth.update(result, session.engine.config),
      feedback: liveFeedback({ paused: false, framing, ready: this.readiness.ready, frame: result }),
    });
    if (!live) {
      // Preview frame: the countdown may start the existing attempt. Tracking must be good, never lost or degraded.
      const trackingOk = framing.state !== "no_pose" && result.tracking.status === "good";
      if (this.countdown.onFrame({ nowMs: ts, ready: this.readiness.ready, trackingOk })) this.startWorkout();
    }
    if (live) {
      live.run.onFrame({ tMs: ts, repCount: result.repCount, events: result.events });
      this.emit();
    }
  }

  private handleStage(stage: LiveStage, error?: LiveError): void {
    if (stage === "starting-camera") {
      // A new loop lifetime: any unfinished attempt is discarded, never resumed.
      if (this.attempt && isUnfinished(this.attempt.run.phase)) this.attempt.run.discard(now());
    }
    if (stage === "error" && this.attempt && isUnfinished(this.attempt.run.phase)) {
      this.attempt.run.discard(now()); // camera, video, model or loop failed: discard, never finish
    }
    if (stage !== "running") this.countdown.interrupt(); // camera, model or loop trouble: never proceed on it
    this.opts.onStage(stage, error);
    this.emit();
  }

  private emit(): void {
    const p = this.phase();
    if (p !== this.lastPhase) {
      this.lastPhase = p;
      this.opts.onPhase(p);
    }
  }
}

/**
 * Resolves once the video has a current frame and a real size, or rejects on abort or after the timeout.
 * The loop must not start before this, because MediaPipe needs real pixels.
 */
export function waitForVideoData(video: HTMLVideoElement | null, signal: AbortSignal, timeoutMs = 8000): Promise<void> {
  if (!video) return Promise.reject(new Error(NOT_MOUNTED));
  if (isVideoUsable(video)) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      video.removeEventListener("loadedmetadata", check);
      video.removeEventListener("loadeddata", check);
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    const check = () => {
      if (!isVideoUsable(video)) return;
      cleanup();
      resolve();
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException("Video wait cancelled.", "AbortError"));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("The camera did not start sending video."));
    }, timeoutMs);
    video.addEventListener("loadedmetadata", check);
    video.addEventListener("loadeddata", check);
    signal.addEventListener("abort", onAbort);
    if (signal.aborted) onAbort();
  });
}

const ACCENT = "#7fa86c";
const MUTED = "#9b9c93";
const INK = "#f2f0ea";

/** Draws the M1 skeleton (same geometry as /lab/) on a canvas that sits over the mirrored video. */
export function drawSkeleton(
  canvas: HTMLCanvasElement | null,
  video: HTMLVideoElement,
  landmarks: readonly Landmark[] | null,
  on: boolean,
): void {
  if (!canvas) return;
  const W = video.videoWidth;
  const H = video.videoHeight;
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, W, H);
  if (!on || !landmarks || W === 0) return;

  const { segments, points } = buildOverlay(landmarks, { threshold: DEFAULT_CONFIG.visibilityThreshold, lockedSides: null });
  const lw = Math.max(2, W / 180);
  const color = (role: string) => (role === "A" ? ACCENT : role === "B" ? INK : MUTED);
  ctx.lineCap = "round";
  for (const s of segments) {
    ctx.globalAlpha = s.confident ? 0.95 : 0.25;
    ctx.strokeStyle = color(s.role);
    ctx.lineWidth = s.role === "A" && s.locked ? lw * 1.4 : lw;
    ctx.beginPath();
    ctx.moveTo(s.a[0] * W, s.a[1] * H);
    ctx.lineTo(s.b[0] * W, s.b[1] * H);
    ctx.stroke();
  }
  for (const p of points) {
    ctx.globalAlpha = p.confident ? 1 : 0.3;
    ctx.fillStyle = color(p.role);
    ctx.beginPath();
    ctx.arc(p.p[0] * W, p.p[1] * H, lw * (p.role === "A" ? 1.8 : 1.3), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** Plain-language explanation for a failed stage. Camera and model wording comes from M1. */
export function describeLiveProblem(kind: LiveErrorKind, cause: unknown): FriendlyError {
  if (kind === "camera") {
    return describeCameraError(cause, {
      secureContext: typeof window !== "undefined" && window.isSecureContext,
      hasMediaDevices: typeof navigator !== "undefined" && !!navigator.mediaDevices,
    });
  }
  if (kind === "model") return describeModelError(cause);
  const detail = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause ?? "");
  if (kind === "video") {
    return {
      title: "The camera is connected but no video arrived",
      steps: ["Close other apps that may be using the camera.", "Make sure the lens is not covered.", "Try again."],
      detail,
    };
  }
  return { title: "Frame processing stopped", steps: ["Try again. If it keeps happening, reload the page."], detail };
}
