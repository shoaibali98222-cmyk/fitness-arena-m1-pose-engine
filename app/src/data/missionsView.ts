import {
  BEGINNER_MISSIONS, WEEKLY_CHALLENGES, DAILY_TIER, REWARD_GATE, dailyMissions, dailyPracticeProgress,
  dailyRewardProgress, eligibleWorkouts, evaluateAchievements, isGateOpen, levelProgress, levelTitle, practiceProgress,
  practiceSummary, rewardProgress, type AchievementStatus, type DayKey, type PracticeEntry,
  type PracticeProgress, type PracticeSummary, type RewardProgress, type Tier, type WorkoutRecord, type TieredMissionDef,
} from "../game.ts";
import type { Skip } from "./missionSkips.ts";
import { isSkipped, periodKeyFor } from "./missionSkips.ts";

/**
 * The Missions screen's view-model. Pure: it takes Standard records, Beta practice entries and stored skips, and
 * returns rows. Reward fields come ONLY from eligible Standard records. Practice fields come ONLY from practice
 * entries and are indicators. The two are never mixed in one number.
 */
export interface MissionRow {
  id: string;
  title: string;
  description: string;
  tier: Tier;
  required: boolean;
  xpReward: number;
  periodKey: string;
  skipped: boolean;
  reward: RewardProgress;
  practice: PracticeProgress;
}

export interface MissionsView {
  today: DayKey;
  rewardsOpen: boolean;
  level: number;
  levelTitle: string;
  totalXp: number;
  /** Progress through the current level, 0..1, from eligible XP only. */
  levelFraction: number;
  daily: MissionRow[];
  beginner: MissionRow[];
  weekly: MissionRow[];
  milestones: AchievementStatus[];
  practice: PracticeSummary;
}

export interface MissionsInput {
  standard: readonly WorkoutRecord[];
  practice: readonly PracticeEntry[];
  skips: readonly Skip[];
  today: DayKey;
}

function row(def: TieredMissionDef, reward: RewardProgress, practice: PracticeProgress, skips: readonly Skip[], today: DayKey): MissionRow {
  const periodKey = periodKeyFor(def, today);
  return {
    id: def.id, title: def.title, description: def.description, tier: def.tier,
    // Only the weekly challenges are optional. Beginner missions are required.
    required: !WEEKLY_CHALLENGES.some((w) => w.id === def.id),
    xpReward: def.xpReward, periodKey, skipped: isSkipped(skips, def.id, periodKey), reward: reward, practice,
  };
}

export function buildMissionsView(input: MissionsInput): MissionsView {
  const { today, skips } = input;
  const eligible = eligibleWorkouts(input.standard, REWARD_GATE);

  const daily: MissionRow[] = dailyMissions(today).map((t) => ({
    id: t.id,
    title: t.title,
    description: t.description,
    tier: DAILY_TIER[t.id],
    required: true,
    xpReward: t.xpReward,
    periodKey: today,
    skipped: false,
    reward: dailyRewardProgress(t, eligible, today, REWARD_GATE),
    practice: dailyPracticeProgress(t, input.practice, today),
  }));

  const beginner = BEGINNER_MISSIONS.map((def) =>
    row(def, rewardProgress(def, eligible, today, REWARD_GATE), practiceProgress(def, input.practice, today), skips, today),
  );
  const weekly = WEEKLY_CHALLENGES.map((def) =>
    row(def, rewardProgress(def, eligible, today, REWARD_GATE), practiceProgress(def, input.practice, today), skips, today),
  );

  // Milestones come from the existing achievement rules, evaluated on eligible records only.
  const milestones = evaluateAchievements(eligible, today);
  // Level and rank come from eligible XP only: no reward is granted while the gate is closed.
  const totalXp = eligible.reduce((a, w) => a + w.xpEarned, 0);
  const lp = levelProgress(totalXp);

  return {
    today,
    rewardsOpen: isGateOpen(REWARD_GATE),
    level: lp.level,
    levelTitle: levelTitle(lp.level),
    totalXp,
    levelFraction: lp.fraction,
    daily,
    beginner,
    weekly,
    milestones,
    practice: practiceSummary(input.practice, today),
  };
}

