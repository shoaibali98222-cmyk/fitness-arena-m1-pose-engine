import { daysBetween, type DayKey } from "./dates.ts";
import type { WorkoutRecord } from "./types.ts";

export type AchievementMetric = "total_workouts" | "total_reps" | "best_set" | "longest_streak";
export type AchievementCategory = "consistency" | "volume" | "strength";

export interface AchievementDef {
  id: string;
  title: string;
  description: string;
  category: AchievementCategory;
  metric: AchievementMetric;
  target: number;
}

export const ACHIEVEMENTS: readonly AchievementDef[] = [
  { id: "first-workout", title: "First Steps", description: "Complete your first workout", category: "consistency", metric: "total_workouts", target: 1 },
  { id: "workouts-10", title: "Habit Forming", description: "Complete 10 workouts", category: "consistency", metric: "total_workouts", target: 10 },
  { id: "workouts-25", title: "Regular", description: "Complete 25 workouts", category: "consistency", metric: "total_workouts", target: 25 },
  { id: "streak-3", title: "On a Roll", description: "Train 3 days in a row", category: "consistency", metric: "longest_streak", target: 3 },
  { id: "streak-7", title: "Full Week", description: "Train 7 days in a row", category: "consistency", metric: "longest_streak", target: 7 },
  { id: "streak-14", title: "Two Weeks Strong", description: "Train 14 days in a row", category: "consistency", metric: "longest_streak", target: 14 },
  { id: "streak-30", title: "Unbreakable", description: "Train 30 days in a row", category: "consistency", metric: "longest_streak", target: 30 },
  { id: "reps-100", title: "Century", description: "Do 100 push-ups in total", category: "volume", metric: "total_reps", target: 100 },
  { id: "reps-500", title: "Five Hundred", description: "Do 500 push-ups in total", category: "volume", metric: "total_reps", target: 500 },
  { id: "reps-1000", title: "Thousand Club", description: "Do 1,000 push-ups in total", category: "volume", metric: "total_reps", target: 1000 },
  { id: "set-20", title: "Solid Set", description: "Do 20 push-ups in one workout", category: "strength", metric: "best_set", target: 20 },
  { id: "set-30", title: "Iron Arms", description: "Do 30 push-ups in one workout", category: "strength", metric: "best_set", target: 30 },
  { id: "set-50", title: "Half Century", description: "Do 50 push-ups in one workout", category: "strength", metric: "best_set", target: 50 },
];

export interface AchievementStatus {
  def: AchievementDef;
  current: number;
  /** 0..1, capped. */
  progress: number;
  unlocked: boolean;
  /** The first day the target was reached; null while locked. */
  unlockedOn: DayKey | null;
}

interface Snapshot { day: DayKey; total_reps: number; total_workouts: number; best_set: number; longest_streak: number }

/** Evaluates every achievement from workout history alone, including WHEN each was first reached. */
export function evaluateAchievements(history: readonly WorkoutRecord[], today: DayKey): AchievementStatus[] {
  const sorted = history
    .filter((w) => w.dayKey <= today)
    .sort((a, b) => (a.dayKey === b.dayKey ? a.startedAt.localeCompare(b.startedAt) : a.dayKey.localeCompare(b.dayKey)));

  const snaps: Snapshot[] = [];
  let reps = 0, count = 0, best = 0, run = 0, longest = 0;
  let prevDay: DayKey | null = null;
  for (let i = 0; i < sorted.length; ) {
    const day = sorted[i].dayKey;
    for (; i < sorted.length && sorted[i].dayKey === day; i++) {
      reps += sorted[i].reps; count++; best = Math.max(best, sorted[i].reps);
    }
    run = prevDay !== null && daysBetween(prevDay, day) === 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    prevDay = day;
    snaps.push({ day, total_reps: reps, total_workouts: count, best_set: best, longest_streak: longest });
  }
  const final: Snapshot = snaps[snaps.length - 1] ?? { day: today, total_reps: 0, total_workouts: 0, best_set: 0, longest_streak: 0 };

  return ACHIEVEMENTS.map((def) => {
    const current = final[def.metric];
    const hit = snaps.find((s) => s[def.metric] >= def.target);
    return { def, current, progress: Math.min(1, current / def.target), unlocked: !!hit, unlockedOn: hit ? hit.day : null };
  });
}
