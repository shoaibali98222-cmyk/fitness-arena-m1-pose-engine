import type { DayKey } from "./dates.ts";

export type ExerciseId = "pushups";

/**
 * One tracked workout session. A session is a single continuous set, so `reps` is also
 * the set size used for "best set" rules. `reps` comes from the pose engine's rep_counted events.
 */
export interface WorkoutRecord {
  id: string;
  dayKey: DayKey;
  /** ISO timestamp (UTC) of the session start. */
  startedAt: string;
  exercise: ExerciseId;
  reps: number;
  durationSec: number;
  /** XP earned by this workout, recorded when it was completed (see buildWorkoutRecord). */
  xpEarned: number;
}

export interface Profile {
  id: string;
  displayName: string;
  handle: string;
  memberSince: DayKey;
}

/** Everything a data source must provide for the dashboard. Mock now, API later. */
export interface ProgressSnapshot {
  profile: Profile;
  workouts: WorkoutRecord[];
  /** XP from mission and achievement rewards that are already claimed. */
  bonusXp: number;
  /** Weekly leaderboard position; null if not ranked. */
  weeklyRank: { position: number; total: number } | null;
  /**
   * Account snapshots only: reward state READ from the server (never computed or submitted by the client).
   * Absent when the server has rewards switched off or unavailable, which keeps every reward locked.
   */
  rewards?: import("./serverRewards.ts").ServerRewards;
}
