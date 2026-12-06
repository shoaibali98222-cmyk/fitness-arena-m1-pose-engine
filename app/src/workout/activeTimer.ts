import type { ActiveTimer } from "./sessionTypes.ts";

/**
 * Active-duration timer. Only time while the session is running counts; pauses are excluded.
 * Every function takes the clock as an argument, so the timer is fully deterministic in tests.
 */

export const STOPPED_TIMER: ActiveTimer = { accumulatedMs: 0, runningSinceMs: null };

/** Start or restart the running segment. Caller guarantees the timer is stopped. */
export function startTimer(timer: ActiveTimer, nowMs: number): ActiveTimer {
  return { accumulatedMs: timer.accumulatedMs, runningSinceMs: nowMs };
}

/** Freeze the elapsed time so far. A stopped timer is returned unchanged. */
export function pauseTimer(timer: ActiveTimer, nowMs: number): ActiveTimer {
  if (timer.runningSinceMs === null) return timer;
  return { accumulatedMs: timer.accumulatedMs + elapsedSince(timer.runningSinceMs, nowMs), runningSinceMs: null };
}

/** Active duration at `nowMs`. Never negative and never includes paused time. */
export function activeMs(timer: ActiveTimer, nowMs: number): number {
  const running = timer.runningSinceMs === null ? 0 : elapsedSince(timer.runningSinceMs, nowMs);
  return timer.accumulatedMs + running;
}

function elapsedSince(sinceMs: number, nowMs: number): number {
  return Math.max(0, nowMs - sinceMs);
}

/** "m:ss" under an hour, "h:mm:ss" from one hour. Whole seconds, floored, so the display never runs ahead. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
