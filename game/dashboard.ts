import { dayKeyOf, type DayKey } from "./dates.ts";
import { evaluateAchievements, type AchievementStatus } from "./achievements.ts";
import { levelProgress, type LevelProgress } from "./levels.ts";
import { dailyMissions, evaluateMission, type MissionProgress } from "./missions.ts";
import { computeStats, groupByDay, type WorkoutStats } from "./stats.ts";
import type { Profile, ProgressSnapshot, WorkoutRecord } from "./types.ts";

export interface RecentWorkout { workout: WorkoutRecord; xp: number }

export interface DashboardData {
  today: DayKey;
  profile: Profile;
  level: LevelProgress;
  stats: WorkoutStats;
  missions: MissionProgress[];
  missionsDone: number;
  achievements: {
    unlockedCount: number;
    total: number;
    /** Most recently earned first. */
    recent: AchievementStatus[];
    /** Closest locked milestones first. */
    next: AchievementStatus[];
  };
  recent: RecentWorkout[];
  weeklyRank: ProgressSnapshot["weeklyRank"];
  /** Account dashboards only: true when the server reports that rewards are switched on. Absent elsewhere. */
  rewardsEnabled?: boolean;
}

const RECENT_WORKOUTS = 4, RECENT_ACHIEVEMENTS = 3, NEXT_MILESTONES = 2;

/** Pure view-model for the dashboard: the same inputs always give the same output. */
export function buildDashboard(s: ProgressSnapshot, now: Date, todayOverride?: DayKey): DashboardData {
  const today = todayOverride ?? dayKeyOf(now);
  const history = s.workouts.filter((w) => w.dayKey <= today);

  const totalXp = history.reduce((a, w) => a + w.xpEarned, 0) + Math.max(0, s.bonusXp);
  const stats = computeStats(history, today);
  const missions = dailyMissions(today).map((m) => evaluateMission(m, groupByDay(history).get(today) ?? []));

  const statuses = evaluateAchievements(history, today);
  const unlocked = statuses.filter((a) => a.unlocked);
  const recentUnlocked = [...unlocked]
    .sort((a, b) => (b.unlockedOn! === a.unlockedOn! ? b.def.target - a.def.target : b.unlockedOn!.localeCompare(a.unlockedOn!)))
    .slice(0, RECENT_ACHIEVEMENTS);
  const next = statuses.filter((a) => !a.unlocked).sort((a, b) => b.progress - a.progress).slice(0, NEXT_MILESTONES);

  const recent = [...history]
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, RECENT_WORKOUTS)
    .map((workout) => ({ workout, xp: workout.xpEarned }));

  return {
    today,
    profile: s.profile,
    level: levelProgress(totalXp),
    stats,
    missions,
    missionsDone: missions.filter((m) => m.done).length,
    achievements: { unlockedCount: unlocked.length, total: statuses.length, recent: recentUnlocked, next },
    recent,
    weeklyRank: s.weeklyRank,
  };
}
