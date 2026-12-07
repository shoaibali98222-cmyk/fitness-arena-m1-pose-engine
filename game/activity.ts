import { addDays, calendarWeekOf, type DayKey } from "./dates.ts";

/**
 * Neutral activity arithmetic. It knows only a day and a rep count, so it is independent of WHO the activity
 * belongs to. Reward paths (eligible Standard records) and practice paths (Beta practice) both call these
 * functions, but each caller passes its own typed entries, and the reward functions in missionTiers.ts accept
 * only WorkoutRecord. Nothing here decides eligibility, so this module never grants anything by itself.
 * It duplicates a small amount of computeStats() arithmetic on purpose, so computeStats() stays untouched.
 */
export interface ActivityEntry {
  dayKey: DayKey;
  reps: number;
}

export function entriesOnDay<T extends ActivityEntry>(entries: readonly T[], day: DayKey): T[] {
  return entries.filter((e) => e.dayKey === day);
}

export function repsOnDay(entries: readonly ActivityEntry[], day: DayKey): number {
  return entriesOnDay(entries, day).reduce((a, e) => a + e.reps, 0);
}

/** The largest single session on a day, or 0 when there is none. */
export function bestSetOnDay(entries: readonly ActivityEntry[], day: DayKey): number {
  return entriesOnDay(entries, day).reduce((a, e) => Math.max(a, e.reps), 0);
}

export function sessionsOnDay(entries: readonly ActivityEntry[], day: DayKey): number {
  return entriesOnDay(entries, day).length;
}

/** Distinct days, among `days`, on which at least one entry exists. */
export function distinctActiveDays(entries: readonly ActivityEntry[], days: readonly DayKey[]): number {
  const want = new Set(days);
  const active = new Set<DayKey>();
  for (const e of entries) if (want.has(e.dayKey)) active.add(e.dayKey);
  return active.size;
}

/** Days of the current calendar week (Monday to Sunday) that are not after `today`, and have activity. */
export function activeDaysThisWeek(entries: readonly ActivityEntry[], today: DayKey): number {
  const days = calendarWeekOf(today).filter((d) => d <= today);
  return distinctActiveDays(entries, days);
}

/** Consecutive active days ending today, or ending yesterday (training today keeps a streak alive). */
export function currentStreakOf(entries: readonly ActivityEntry[], today: DayKey): number {
  const active = new Set(entries.filter((e) => e.dayKey <= today).map((e) => e.dayKey));
  let cursor = active.has(today) ? today : addDays(today, -1);
  let n = 0;
  while (active.has(cursor)) {
    n++;
    cursor = addDays(cursor, -1);
  }
  return n;
}
