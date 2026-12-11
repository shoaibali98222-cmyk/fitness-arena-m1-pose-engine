import type { EngineEvent } from "./m1Bridge.ts";
import { elapsedMs, createSession, transition } from "./sessionMachine.ts";
import type { SessionMode, WorkoutSession } from "./sessionTypes.ts";
import { evaluateForProgress, type ProgressEvaluation } from "./sessionValidation.ts";

/**
 * Pure coordinator for ONE workout attempt. It maps M1 signals onto the Step 2 domain session:
 *  - the domain timer starts only at M1's calibration_complete, so calibration never counts as workout time;
 *  - the rep count follows M1's count and can only rise; a fall is an invariant error, never ignored;
 *  - frames are accepted only while calibrating or active, so stale frames cannot touch a paused,
 *    finished or discarded attempt.
 * Pure: no React, no DOM, no M1 runtime. Times are passed in (the same performance.now clock M1 uses).
 */
export type RunPhase = "idle" | "calibrating" | "active" | "paused" | "finished" | "discarded";
export type RejectReason = Extract<EngineEvent, { type: "rep_rejected" }>["reason"];

export interface RunSummary {
  reps: number;
  activeMs: number;
  progress: ProgressEvaluation;
}

export class WorkoutRun {
  private session: WorkoutSession;
  private begun = false;
  private rejection: RejectReason | null = null;
  private error: string | null = null;
  private summary: RunSummary | null = null;

  /** Beta is the default and the only mode for signed-out users. "standard" is chosen by the caller for a signed-in user. */
  constructor(id: string, mode: SessionMode = "beta") {
    this.session = createSession(id, mode);
  }

  /** Clock value (the M1 clock) of the first start, once calibration completed. Null before that. */
  get startedAtMs(): number | null { return this.session.startedAtMs; }
  get mode(): SessionMode { return this.session.mode; }

  get phase(): RunPhase {
    switch (this.session.status) {
      case "ready": return this.begun ? "calibrating" : "idle";
      case "active": return "active";
      case "paused": return "paused";
      case "finished": return "finished";
      case "discarded": return "discarded";
    }
  }

  get reps(): number { return this.session.reps; }
  get lastRejection(): RejectReason | null { return this.rejection; }
  get failure(): string | null { return this.error; }
  get finalSummary(): RunSummary | null { return this.summary; }
  elapsed(nowMs: number): number { return elapsedMs(this.session, nowMs); }

  /** Marks the attempt as started. Call once, just before M1 PushUpSession.start(). Returns false if already begun. */
  begin(): boolean {
    if (this.begun) return false;
    this.begun = true;
    return true;
  }

  /** One M1 frame. Ignored unless the attempt is calibrating or active. */
  onFrame(input: { tMs: number; repCount: number; events: readonly EngineEvent[] }): void {
    const phase = this.phase;
    if (phase !== "calibrating" && phase !== "active") return;

    if (phase === "calibrating" && input.events.some((e) => e.type === "calibration_complete")) {
      if (!this.apply({ type: "start", nowMs: input.tMs })) return;
    }
    if (this.phase !== "active") return;

    for (const e of input.events) {
      if (e.type === "rep_rejected") this.rejection = e.reason;
    }

    if (input.repCount < this.session.reps) {
      this.fail("The rep count went backwards, so this workout was discarded.");
      return;
    }
    if (input.repCount > this.session.reps) {
      this.apply({ type: "reps", count: input.repCount, nowMs: input.tMs });
    }
  }

  pause(tMs: number): boolean {
    if (this.phase !== "active") return false;
    return this.apply({ type: "pause", nowMs: tMs });
  }

  resume(tMs: number): boolean {
    if (this.phase !== "paused") return false;
    return this.apply({ type: "resume", nowMs: tMs });
  }

  /** Explicit user finish. Only from active or paused. Never called automatically. */
  finish(tMs: number): boolean {
    if (this.phase !== "active" && this.phase !== "paused") return false;
    if (!this.apply({ type: "finish", nowMs: tMs })) return false;
    this.summary = {
      reps: this.session.reps,
      activeMs: this.session.timer.accumulatedMs,
      progress: evaluateForProgress(this.session),
    };
    return true;
  }

  /** Abandons the attempt (cancel, leave, or failure). Idempotent: a second call is a no-op. */
  discard(tMs: number): boolean {
    const phase = this.phase;
    if (phase === "finished" || phase === "discarded") return false;
    const at = Math.max(tMs, this.session.lastEventMs ?? tMs);
    return this.apply({ type: "discard", nowMs: at });
  }

  private fail(message: string): void {
    this.error = message;
    this.discard(this.session.lastEventMs ?? 0);
  }

  private apply(action: Parameters<typeof transition>[1]): boolean {
    const r = transition(this.session, action);
    if (r.ok) {
      this.session = r.session;
      return true;
    }
    // An unexpected transition is an invariant violation. It must never be silently ignored.
    if (this.phase !== "finished" && this.phase !== "discarded") {
      this.fail(`Unexpected workout state (${r.reason}). The workout was discarded.`);
    }
    return false;
  }
}
