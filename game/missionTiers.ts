import { activeDaysThisWeek, bestSetOnDay, currentStreakOf, repsOnDay, sessionsOnDay, type ActivityEntry } from "./activity.ts";
import { calendarWeekOf, type DayKey } from "./dates.ts";
import { evaluateMission, type MissionTemplate } from "./missions.ts";
import { eligibleWorkouts, REWARD_GATE, type RewardGate } from "./eligibility.ts";
import { type PracticeEntry } from "./practice.ts";
import type { WorkoutRecord } from "./types.ts";

/**
 * Mission tiers and the new mission families. Tier is METADATA: it labels missions, and it does not change any
 * existing mission. The daily templates in missions.ts keep their ids, targets and rotation, so dailyMissions() is
 * unchanged (golden regression test).
 *
 * Reward paths take WorkoutRecord[] only, and only the eligible subset is ever passed to them. Practice paths take
 * PracticeEntry[] and return a progress fraction with no `done` flag. A Beta record can never complete a mission.
 */
export type Tier = "beginner" | "intermediate" | "advanced";

/** Tier of each existing daily template. Rationale: 20 reps in a day and a 10-rep set are intermediate; 25 and 30 reps, and a 15-rep set, are advanced. Provisional until M3 validates rep counting. */
export const DAILY_TIER: Readonly<Record<string, Tier>> = {
  "daily-reps-20": "intermediate",
  "daily-reps-25": "advanced",
  "daily-reps-30": "advanced",
  "daily-set-10": "intermediate",
  "daily-set-12": "intermediate",
  "daily-set-15": "advanced",
  "daily-sessions-2": "intermediate",
};

export type TieredMetric =
  | "workouts_total"
  | "active_days_week"
  | "streak"
  | "reps_today"
  | "best_set_today"
  | "sessions_today";

export interface TieredMissionDef {
  id: string;
  tier: Tier;
  title: string;
  description: string;
  metric: TieredMetric;
  target: number;
  /** "onboarding" = done once; "week" = the calendar week; "ongoing" = a rolling streak. */
  period: "onboarding" | "week" | "ongoing";
  xpReward: number;
}

/** Beginner missions use NO reps and NO duration. Only completed workouts and active days. */
export const BEGINNER_MISSIONS: readonly TieredMissionDef[] = [
  { id: "beginner-first-workout", tier: "beginner", title: "First workout", description: "Complete one workout", metric: "workouts_total", target: 1, period: "onboarding", xpReward: 40 },
  { id: "beginner-two-days", tier: "beginner", title: "Find your rhythm", description: "Be active on two different days this week", metric: "active_days_week", target: 2, period: "week", xpReward: 60 },
];

export const WEEKLY_CHALLENGES: readonly TieredMissionDef[] = [
  { id: "weekly-active-3", tier: "intermediate", title: "Three-day week", description: "Be active on three days this week", metric: "active_days_week", target: 3, period: "week", xpReward: 120 },
  { id: "weekly-active-5", tier: "advanced", title: "Five-day week", description: "Be active on five days this week", metric: "active_days_week", target: 5, period: "week", xpReward: 180 },
  { id: "weekly-streak-7", tier: "advanced", title: "Full week streak", description: "Train seven days in a row", metric: "streak", target: 7, period: "ongoing", xpReward: 150 },
];

/** Value of a metric over a set of activity entries. Pure arithmetic, shared by reward and practice paths. */
function valueFor(metric: TieredMetric, entries: readonly ActivityEntry[], today: DayKey): number {
  switch (metric) {
    case "workouts_total": return entries.filter((e) => e.dayKey <= today).length;
    case "active_days_week": return activeDaysThisWeek(entries, today);
    case "streak": return currentStreakOf(entries, today);
    case "reps_today": return repsOnDay(entries, today);
    case "best_set_today": return bestSetOnDay(entries, today);
    case "sessions_today": return sessionsOnDay(entries, today);
  }
}

/** The calendar week that a period key refers to (its Monday), so a skip can be stored per week. */
export function weekKey(today: DayKey): DayKey {
  return calendarWeekOf(today)[0];
}

export interface RewardProgress {
  id: string;
  tier: Tier;
  current: number;
  target: number;
  fraction: number;
  /** Only ever true for eligible Standard records. */
  done: boolean;
}

/** REWARD progress: eligible Standard records only. While the gate is closed it is always zero and never done. */
export function rewardProgress(def: TieredMissionDef, records: readonly WorkoutRecord[], today: DayKey, gate: RewardGate = REWARD_GATE): RewardProgress {
  const eligible = eligibleWorkouts(records, gate);
  const current = valueFor(def.metric, eligible, today);
  return { id: def.id, tier: def.tier, current, target: def.target, fraction: Math.min(1, current / def.target), done: current >= def.target };
}

/** REWARD progress for an existing daily template. Reuses evaluateMission() on eligible records only. */
export function dailyRewardProgress(template: MissionTemplate, records: readonly WorkoutRecord[], today: DayKey, gate: RewardGate = REWARD_GATE): RewardProgress & { tier: Tier } {
  const eligible = eligibleWorkouts(records, gate).filter((w) => w.dayKey === today);
  const p = evaluateMission(template, eligible);
  return { id: template.id, tier: DAILY_TIER[template.id], current: p.current, target: p.target, fraction: p.fraction, done: p.done };
}

export interface PracticeProgress {
  id: string;
  tier: Tier;
  current: number;
  target: number;
  /** Progress indicator only. There is no `done`, no reward, no XP. */
  fraction: number;
  label: "practice";
}

/** PRACTICE progress: indicator only. Beta entries never produce a completion. */
export function practiceProgress(def: TieredMissionDef, practice: readonly PracticeEntry[], today: DayKey): PracticeProgress {
  const current = valueFor(def.metric, practice, today);
  return { id: def.id, tier: def.tier, current, target: def.target, fraction: Math.min(1, current / def.target), label: "practice" };
}

/** Practice progress for an existing daily template (reps, best set or sessions today), as an indicator only. */
export function dailyPracticeProgress(template: MissionTemplate, practice: readonly PracticeEntry[], today: DayKey): PracticeProgress {
  const metric: TieredMetric = template.metric === "reps_today" ? "reps_today" : template.metric === "best_set_today" ? "best_set_today" : "sessions_today";
  const current = valueFor(metric, practice, today);
  return { id: template.id, tier: DAILY_TIER[template.id], current, target: template.target, fraction: Math.min(1, current / template.target), label: "practice" };
}
