import { activeDaysThisWeek, bestSetOnDay, currentStreakOf, repsOnDay, type ActivityEntry } from "./activity.ts";
import type { DayKey } from "./dates.ts";

/**
 * Beta PRACTICE. Entries come from the Beta history and are typed differently from Standard WorkoutRecord,
 * so no reward function can accept them: missionTiers.ts and eligibility.ts take WorkoutRecord only.
 * The summary carries progress numbers and nothing that could be a reward: no completion, no XP, no reward id.
 */
export interface PracticeEntry extends ActivityEntry {
  readonly kind: "practice";
  /** ISO time the user pressed Finish. */
  readonly completedAt: string;
  readonly durationMs: number;
}

export interface PracticeSummary {
  /** Practice sessions saved. Always labelled "practice" in the UI. */
  sessions: number;
  repsToday: number;
  bestSetToday: number;
  /** Distinct practice days in the current calendar week (Monday to Sunday), up to today. */
  activeDaysThisWeek: number;
  /** Consecutive practice days. Shown as practice only, never as a streak. */
  practiceStreak: number;
}

/** Practice progress for display. Pure: the same entries and day always give the same numbers. */
export function practiceSummary(entries: readonly PracticeEntry[], today: DayKey): PracticeSummary {
  return {
    sessions: entries.filter((e) => e.dayKey <= today).length,
    repsToday: repsOnDay(entries, today),
    bestSetToday: bestSetOnDay(entries, today),
    activeDaysThisWeek: activeDaysThisWeek(entries, today),
    practiceStreak: currentStreakOf(entries, today),
  };
}
