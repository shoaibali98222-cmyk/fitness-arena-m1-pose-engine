import { activeMs, pauseTimer, startTimer, STOPPED_TIMER } from "./activeTimer.ts";
import type { SessionAction, SessionMode, TransitionResult, WorkoutSession } from "./sessionTypes.ts";

/**
 * Pure session state machine. Each action returns a NEW session or a typed error; state is never
 * mutated, and an invalid action never changes anything. The React layer will only dispatch these.
 *
 * Allowed transitions:
 *   ready    --start-->  active
 *   active   --pause-->  paused
 *   paused   --resume--> active
 *   active|paused --finish--> finished
 *   ready|active|paused --discard--> discarded (stops the timer at the supplied time; never adds paused time)
 * Reps are accepted only while active. Finished and discarded are terminal.
 */
export function createSession(id: string, mode: SessionMode): WorkoutSession {
  return {
    id,
    mode,
    status: "ready",
    startedAtMs: null,
    endedAtMs: null,
    timer: STOPPED_TIMER,
    reps: 0,
    pauseCount: 0,
    lastEventMs: null,
  };
}

/** Milliseconds of active time at `nowMs`, for display. Does not change the session. */
export function elapsedMs(session: WorkoutSession, nowMs: number): number {
  return activeMs(session.timer, nowMs);
}

export function transition(session: WorkoutSession, action: SessionAction): TransitionResult {
  const invalid = (): TransitionResult => ({ ok: false, reason: "invalid_transition", from: session.status, action: action.type });

  // Every time-bearing action (including discard) carries a clock value. It must be finite and must not go backwards.
  const nowMs = action.nowMs;
  if (!Number.isFinite(nowMs) || (session.lastEventMs !== null && nowMs < session.lastEventMs)) {
    return { ok: false, reason: "invalid_clock", lastEventMs: session.lastEventMs ?? nowMs, nowMs };
  }
  const stamped = { ...session, lastEventMs: nowMs };

  switch (action.type) {
    case "start":
      if (session.status !== "ready") return invalid();
      return {
        ok: true,
        session: { ...stamped, status: "active", startedAtMs: nowMs, timer: startTimer(session.timer, nowMs) },
      };

    case "pause":
      if (session.status !== "active") return invalid();
      return {
        ok: true,
        session: { ...stamped, status: "paused", timer: pauseTimer(session.timer, nowMs), pauseCount: session.pauseCount + 1 },
      };

    case "resume":
      if (session.status !== "paused") return invalid();
      return { ok: true, session: { ...stamped, status: "active", timer: startTimer(session.timer, nowMs) } };

    case "reps": {
      if (session.status !== "active") return invalid();
      const count = action.count;
      if (!Number.isInteger(count) || count < 0) return { ok: false, reason: "invalid_reps", current: session.reps, attempted: count };
      // Same count again is a harmless duplicate event. A lower count means the source went backwards.
      if (count < session.reps) return { ok: false, reason: "invalid_reps", current: session.reps, attempted: count };
      return { ok: true, session: { ...stamped, reps: count } };
    }

    case "discard":
      // pauseTimer is a no-op for a stopped timer, so ready and paused sessions add no time.
      if (session.status === "finished" || session.status === "discarded") return invalid();
      return {
        ok: true,
        session: { ...stamped, status: "discarded", timer: pauseTimer(session.timer, nowMs), endedAtMs: nowMs },
      };

    case "finish":
      if (session.status !== "active" && session.status !== "paused") return invalid();
      return {
        ok: true,
        session: { ...stamped, status: "finished", timer: pauseTimer(session.timer, nowMs), endedAtMs: nowMs },
      };
  }
}
