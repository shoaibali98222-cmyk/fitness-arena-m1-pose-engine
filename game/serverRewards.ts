import { addDays, dayKeyInZone, isDayKey, type DayKey } from "./dates.ts";
import { ACHIEVEMENTS, type AchievementStatus } from "./achievements.ts";
import type { DashboardData } from "./dashboard.ts";
import { levelProgress } from "./levels.ts";
import { dailyMissions, type MissionProgress } from "./missions.ts";
import { weekKey } from "./missionTiers.ts";

/**
 * Reward state as the SERVER holds it (public.user_progress, mission_progress, user_achievements, workout_rewards).
 * The client only reads and displays it. It never computes XP, completes a mission, unlocks an achievement or
 * extends a streak: those happen in the database when a workout is accepted (migration 20261211000100).
 */
export interface ServerMissionRow { missionId: string; periodKey: string; current: number; target: number; xpReward: number; done: boolean }
export interface ServerAchievementRow { id: string; unlockedOn: DayKey }

export interface ServerRewards {
  enabled: true;
  /** The account's IANA time zone, or null when the server has no row for this user yet. */
  timezone: string | null;
  totalXp: number;
  totalWorkouts: number;
  totalReps: number;
  bestSet: number;
  currentStreak: number;
  longestStreak: number;
  lastActiveDay: DayKey | null;
  /** Only the rows for the periods in neededMissionPeriods(). */
  missions: ServerMissionRow[];
  achievements: ServerAchievementRow[];
  /** XP granted per workout (submission id), for the most recent rewarded workouts. */
  workoutXp: Record<string, number>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nat = (v: unknown, max = 2_000_000_000): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;

export interface RawRewardRows {
  settings: unknown;
  progress: unknown;
  missions: readonly unknown[];
  achievements: readonly unknown[];
  workoutRewards: readonly unknown[];
}

/**
 * Validates raw rows into ServerRewards. Returns undefined (rewards stay locked) when the server switch is not
 * exactly true. Rows that do not belong to `ownerId`, or that are malformed or unknown, are dropped.
 */
export function parseServerRewards(raw: RawRewardRows, ownerId: string): ServerRewards | undefined {
  if (!isObj(raw.settings) || raw.settings.rewards_enabled !== true) return undefined;

  const p = isObj(raw.progress) && raw.progress.user_id === ownerId ? raw.progress : null;
  const known = new Set(ACHIEVEMENTS.map((a) => a.id));

  const missions: ServerMissionRow[] = [];
  const seenM = new Set<string>();
  for (const r of raw.missions) {
    if (!isObj(r) || r.user_id !== ownerId) continue;
    if (typeof r.mission_id !== "string" || typeof r.period_key !== "string") continue;
    if (!nat(r.current_value) || !nat(r.target) || r.target < 1 || !nat(r.xp_reward)) continue;
    const key = `${r.mission_id}|${r.period_key}`;
    if (seenM.has(key)) continue;
    seenM.add(key);
    missions.push({ missionId: r.mission_id, periodKey: r.period_key, current: r.current_value, target: r.target, xpReward: r.xp_reward, done: typeof r.completed_at === "string" && r.completed_at !== "" });
  }

  const achievements: ServerAchievementRow[] = [];
  const seenA = new Set<string>();
  for (const r of raw.achievements) {
    if (!isObj(r) || r.user_id !== ownerId) continue;
    if (typeof r.achievement_id !== "string" || !known.has(r.achievement_id) || seenA.has(r.achievement_id)) continue;
    if (typeof r.unlocked_on !== "string" || !isDayKey(r.unlocked_on)) continue;
    seenA.add(r.achievement_id);
    achievements.push({ id: r.achievement_id, unlockedOn: r.unlocked_on });
  }

  const workoutXp: Record<string, number> = {};
  for (const r of raw.workoutRewards) {
    if (!isObj(r) || r.user_id !== ownerId || typeof r.submission_id !== "string" || !nat(r.xp_awarded)) continue;
    workoutXp[r.submission_id] = r.xp_awarded;
  }

  const tz = p && typeof p.timezone === "string" && p.timezone !== "" ? p.timezone : null;
  const last = p && typeof p.last_active_day === "string" && isDayKey(p.last_active_day) ? p.last_active_day : null;
  return {
    enabled: true,
    timezone: tz,
    totalXp: p && nat(p.total_xp) ? p.total_xp : 0,
    totalWorkouts: p && nat(p.total_workouts) ? p.total_workouts : 0,
    totalReps: p && nat(p.total_reps) ? p.total_reps : 0,
    bestSet: p && nat(p.best_set) ? p.best_set : 0,
    currentStreak: p && nat(p.current_streak) ? p.current_streak : 0,
    longestStreak: p && nat(p.longest_streak) ? p.longest_streak : 0,
    lastActiveDay: last,
    missions, achievements, workoutXp,
  };
}

/** "Today" for the account: its time zone when known, else the browser's calendar day (legacy behaviour). */
export function accountToday(rewards: ServerRewards | undefined, now: Date, fallback: DayKey): DayKey {
  if (!rewards?.timezone) return fallback;
  try { return dayKeyInZone(now, rewards.timezone); } catch { return fallback; }
}

/** The stored streak is only live if the last active day is today or yesterday. Otherwise the current streak is 0. */
export function liveStreak(r: Pick<ServerRewards, "currentStreak" | "lastActiveDay">, today: DayKey): number {
  return r.lastActiveDay !== null && r.lastActiveDay >= addDays(today, -1) ? r.currentStreak : 0;
}

/** First day of the live streak run, which is the period key of the streak mission; null when there is no live streak. */
export function liveRunStart(r: Pick<ServerRewards, "currentStreak" | "lastActiveDay">, today: DayKey): DayKey | null {
  const n = liveStreak(r, today);
  return n > 0 && r.lastActiveDay ? addDays(r.lastActiveDay, -(n - 1)) : null;
}

/** The mission periods worth reading for the screen: today, this week, the one-time mission, and the live streak run. */
export function neededMissionPeriods(r: Pick<ServerRewards, "currentStreak" | "lastActiveDay"> | null, today: DayKey): string[] {
  const run = r ? liveRunStart(r, today) : null;
  return [...new Set([today, weekKey(today), "onboarding", ...(run ? [run] : [])])];
}

/** Progress of one mission period from the server rows (0 when the server has no row yet). */
export function serverMissionProgress(r: ServerRewards, missionId: string, periodKey: string, target: number): { current: number; target: number; fraction: number; done: boolean } {
  const row = r.missions.find((m) => m.missionId === missionId && m.periodKey === periodKey);
  const current = row?.current ?? 0;
  const done = row?.done ?? false;
  return { current, target, fraction: done ? 1 : Math.min(1, current / target), done };
}

/** Achievement statuses: unlocked comes only from the server's unlock rows; progress from the server's totals. */
export function serverAchievementStatuses(r: ServerRewards): AchievementStatus[] {
  const value = { total_workouts: r.totalWorkouts, total_reps: r.totalReps, best_set: r.bestSet, longest_streak: r.longestStreak } as const;
  return ACHIEVEMENTS.map((def) => {
    const hit = r.achievements.find((a) => a.id === def.id);
    const current = value[def.metric];
    return { def, current, progress: hit ? 1 : Math.min(1, current / def.target), unlocked: !!hit, unlockedOn: hit ? hit.unlockedOn : null };
  });
}

/**
 * Overlays server reward state on a statistics-only dashboard (the "display" build). Statistics are untouched;
 * level, today's missions, achievements, streaks and per-workout XP come from the server.
 */
export function overlayServerRewards(display: DashboardData, r: ServerRewards, today: DayKey): DashboardData {
  const missions: MissionProgress[] = dailyMissions(today).map((mission) => {
    const p = serverMissionProgress(r, mission.id, today, mission.target);
    return { mission, current: p.current, target: p.target, fraction: p.fraction, done: p.done };
  });
  const statuses = serverAchievementStatuses(r);
  const unlocked = statuses.filter((a) => a.unlocked);
  const recentUnlocked = [...unlocked]
    .sort((a, b) => (b.unlockedOn! === a.unlockedOn! ? b.def.target - a.def.target : b.unlockedOn!.localeCompare(a.unlockedOn!)))
    .slice(0, 3);
  const next = statuses.filter((a) => !a.unlocked).sort((a, b) => b.progress - a.progress).slice(0, 2);
  const current = liveStreak(r, today);
  return {
    ...display,
    rewardsEnabled: true,
    level: levelProgress(r.totalXp),
    missions,
    missionsDone: missions.filter((m) => m.done).length,
    achievements: { unlockedCount: unlocked.length, total: statuses.length, recent: recentUnlocked, next },
    stats: { ...display.stats, currentStreak: current, longestStreak: Math.max(r.longestStreak, current), streakAtRisk: current > 0 && r.lastActiveDay !== today },
    recent: display.recent.map((x) => ({ workout: x.workout, xp: r.workoutXp[x.workout.id] ?? 0 })),
  };
}
