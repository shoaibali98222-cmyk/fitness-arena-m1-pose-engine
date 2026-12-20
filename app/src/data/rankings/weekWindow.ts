import type { WeekBounds } from "./types.ts";

/**
 * The weekly leaderboard's week, on the client. Pure functions, no network.
 *
 * The SERVER decides which workouts count: its week runs from Monday 00:00:00 UTC up to (not including) the next
 * Monday 00:00:00 UTC, and the server reports that exact window with every board. The page shows ONLY the server's
 * window (validated by parseServerWeek). The clock-based utcWeekWindow below is used for one thing: to know when to
 * ask the server again after a week rolls over. It never labels a week, never decides what counts, and the client
 * cannot ask the server for a different week. Every calculation uses UTC fields only, so the viewer's time zone and
 * daylight saving are irrelevant.
 */
export interface WeekWindow {
  /** First instant of the week: Monday 00:00:00.000 UTC. */
  start: Date;
  /** First instant of the NEXT week: the window is half-open, [start, end). */
  end: Date;
  /** Monday of the week as YYYY-MM-DD (UTC). */
  startKey: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

const pad2 = (n: number) => String(n).padStart(2, "0");

/** The Monday-to-Monday UTC week that contains `now`. Throws on an invalid date, so a bad clock is never hidden. */
export function utcWeekWindow(now: Date): WeekWindow {
  if (!Number.isFinite(now.getTime())) throw new RangeError("utcWeekWindow needs a valid date");
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const daysSinceMonday = (new Date(midnight).getUTCDay() + 6) % 7; // Monday = 0 ... Sunday = 6
  const start = new Date(midnight - daysSinceMonday * DAY_MS);
  const end = new Date(start.getTime() + WEEK_MS);
  const startKey = `${start.getUTCFullYear()}-${pad2(start.getUTCMonth() + 1)}-${pad2(start.getUTCDate())}`;
  return { start, end, startKey };
}

/** "Mon 14 Dec 2026 00:00 UTC", always UTC and always English, so it reads the same everywhere. */
export function formatUtcMoment(d: Date): string {
  return `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} UTC`;
}

/** Shown while the server's window is not known (loading, error, unavailable): the rule, with no dates. */
export const WEEK_RULE_TEXT = "Monday 00:00 UTC to the next Monday 00:00 UTC. Resets every Monday at 00:00 UTC.";

const SERVER_MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/**
 * Accepts the server's window only if it is exactly what the server promises: both ends are UTC instants ending in
 * Z, the start is a Monday at 00:00:00, and the end is exactly seven days (168 hours) later. Anything else is null,
 * so a malformed or tampered window can never be displayed or trusted.
 */
export function parseServerWeek(start: unknown, end: unknown): WeekBounds | null {
  if (typeof start !== "string" || typeof end !== "string") return null;
  if (!SERVER_MOMENT.test(start) || !SERVER_MOMENT.test(end)) return null;
  const s = new Date(start);
  const e = new Date(end);
  const startMs = s.getTime();
  const endMs = e.getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  // The parser rolls an impossible date such as 30 February over to 2 March. Each string must round-trip exactly.
  if (s.toISOString().slice(0, 19) + "Z" !== start || e.toISOString().slice(0, 19) + "Z" !== end) return null;
  if (s.getUTCDay() !== 1 || startMs % DAY_MS !== 0) return null; // Monday, exactly 00:00:00.000 UTC
  if (endMs - startMs !== WEEK_MS) return null;
  return { start, end };
}

/** The sentence shown on the leaderboard from the server's window: the exact current week, then the reset rule. */
export function describeServerWeek(w: WeekBounds): string {
  return `${formatUtcMoment(new Date(w.start))} to ${formatUtcMoment(new Date(w.end))}. Resets every Monday at 00:00 UTC.`;
}

/** Milliseconds from `now` until the next week starts, never less than one second (guards a zero or negative timer). */
export function msUntilNextWeek(now: Date): number {
  return Math.max(1000, utcWeekWindow(now).end.getTime() - now.getTime());
}
