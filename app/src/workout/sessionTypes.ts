/**
 * Types for one Workout session. Pure data: no React, DOM, camera or MediaPipe.
 *
 * Beta sessions are a separate testing mode. They never produce progress: no XP, achievements
 * or Dashboard changes (see sessionValidation.ts). Only "standard" sessions can become records.
 */
export type SessionMode = "beta" | "standard";

/**
 * ready    created, not started yet
 * active   timer running, reps may be counted
 * paused   timer stopped, reps ignored until resumed
 * finished the user ended the session; it may or may not be valid for progress
 * discarded abandoned by the user; never saved
 */
export type SessionStatus = "ready" | "active" | "paused" | "finished" | "discarded";

export interface ActiveTimer {
  /** Active time already accumulated from earlier running segments, in ms. */
  accumulatedMs: number;
  /** Clock value when the current running segment began, or null while stopped. */
  runningSinceMs: number | null;
}

export interface WorkoutSession {
  id: string;
  mode: SessionMode;
  status: SessionStatus;
  /** Clock value of the first start. Null until the session starts. */
  startedAtMs: number | null;
  /** Clock value when the session finished or was discarded. */
  endedAtMs: number | null;
  timer: ActiveTimer;
  /** Latest rep count from the M1 engine. Never decreases. */
  reps: number;
  pauseCount: number;
  /** Latest clock value seen by any time-bearing action. Used to reject clocks that go backwards. */
  lastEventMs: number | null;
}

export type SessionAction =
  | { type: "start"; nowMs: number }
  | { type: "pause"; nowMs: number }
  | { type: "resume"; nowMs: number }
  | { type: "reps"; count: number; nowMs: number }
  | { type: "finish"; nowMs: number }
  | { type: "discard"; nowMs: number };

export type TransitionError =
  | { reason: "invalid_transition"; from: SessionStatus; action: SessionAction["type"] }
  | { reason: "invalid_reps"; current: number; attempted: number }
  | { reason: "invalid_clock"; lastEventMs: number; nowMs: number };

export type TransitionResult =
  | { ok: true; session: WorkoutSession }
  | ({ ok: false } & TransitionError);
