/**
 * Real (wall-clock) start and completion times of an attempt. PURE: every clock value is passed in.
 * The session timer runs on the M1 monotonic clock (performance.now), which has no calendar meaning. The wall-clock
 * completion time is read ONCE when the user presses Finish, and the start is derived from the M1 clock difference.
 * Pauses therefore cannot skew the start time, and the two times are always consistent with each other.
 */
export interface WallTimes { startedAt: string; completedAt: string }

export function wallTimesFor(startedAtMs: number | null, endedAtMs: number, endWallMs: number): WallTimes | null {
  if (startedAtMs === null || !Number.isFinite(startedAtMs) || !Number.isFinite(endedAtMs) || !Number.isFinite(endWallMs)) return null;
  const elapsed = Math.max(0, endedAtMs - startedAtMs);
  const start = new Date(endWallMs - elapsed), end = new Date(endWallMs);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  return { startedAt: start.toISOString(), completedAt: end.toISOString() };
}
