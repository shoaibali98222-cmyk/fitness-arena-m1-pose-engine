import { addDays, calendarWeekOf, lastNDays, type DayKey } from "./dates.ts";
import type { WorkoutRecord } from "./types.ts";

export interface DayActivity { dayKey: DayKey; reps: number; workouts: number; isToday: boolean; isFuture: boolean }

export interface WorkoutStats {
  totalWorkouts: number;
  totalReps: number;
  bestSet: number;
  /** Consecutive training days ending today, or ending yesterday if you have not trained yet today. */
  currentStreak: number;
  longestStreak: number;
  trainedToday: boolean;
  /** A live streak that ends yesterday: training today keeps it. */
  streakAtRisk: boolean;
  repsToday: number;
  /** The 7 days ending today, oldest first. */
  last7: DayActivity[];
  repsLast7: number;
  activeDaysLast7: number;
  /** The current calendar week (Monday to Sunday), Monday first. Days after today have no workouts yet. */
  week: DayActivity[];
  repsThisWeek: number;
  activeDaysThisWeek: number;
}

export function groupByDay(history: readonly WorkoutRecord[]): Map<DayKey, WorkoutRecord[]> {
  const map = new Map<DayKey, WorkoutRecord[]>();
  for (const w of history) {
    const list = map.get(w.dayKey);
    if (list) list.push(w); else map.set(w.dayKey, [w]);
  }
  return map;
}

export function computeStats(history: readonly WorkoutRecord[], today: DayKey): WorkoutStats {
  const past = history.filter((w) => w.dayKey <= today); // ignore anything dated in the future
  const byDay = groupByDay(past);

  let run = 0, longest = 0, prev: DayKey | null = null;
  for (const day of [...byDay.keys()].sort()) {
    run = prev !== null && addDays(prev, 1) === day ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = day;
  }

  const trainedToday = byDay.has(today);
  let cursor = trainedToday ? today : addDays(today, -1);
  let currentStreak = 0;
  while (byDay.has(cursor)) { currentStreak++; cursor = addDays(cursor, -1); }

  const activity = (dayKey: DayKey): DayActivity => {
    const ws = byDay.get(dayKey) ?? [];
    return { dayKey, reps: ws.reduce((a, w) => a + w.reps, 0), workouts: ws.length, isToday: dayKey === today, isFuture: dayKey > today };
  };
  const last7 = lastNDays(today, 7).map(activity);
  const week = calendarWeekOf(today).map(activity);

  return {
    totalWorkouts: past.length,
    totalReps: past.reduce((a, w) => a + w.reps, 0),
    bestSet: Math.max(0, ...past.map((w) => w.reps)),
    currentStreak,
    longestStreak: longest,
    trainedToday,
    streakAtRisk: !trainedToday && currentStreak > 0,
    repsToday: last7[6].reps,
    last7,
    repsLast7: last7.reduce((a, d) => a + d.reps, 0),
    activeDaysLast7: last7.filter((d) => d.workouts > 0).length,
    week,
    repsThisWeek: week.reduce((a, d) => a + d.reps, 0),
    activeDaysThisWeek: week.filter((d) => d.workouts > 0).length,
  };
}
