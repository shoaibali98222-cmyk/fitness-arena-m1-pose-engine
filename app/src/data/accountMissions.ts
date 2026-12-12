import {
  BEGINNER_MISSIONS, DAILY_TIER, WEEKLY_CHALLENGES, dailyMissions, levelProgress, levelTitle, liveRunStart, liveStreak,
  serverAchievementStatuses, serverMissionProgress, weekKey, type DayKey, type ServerRewards, type TieredMissionDef,
} from "../game.ts";
import type { MissionRow, MissionsView } from "./missionsView.ts";

/**
 * The Missions screen for a signed-in account, built ONLY from the reward state the server persisted.
 * There is no practice input: Beta never appears here, and nothing is computed from workout records.
 */
export function buildAccountMissionsView(r: ServerRewards, today: DayKey): MissionsView {
  const none = (id: string, tier: MissionRow["tier"], target: number) => ({ id, tier, current: 0, target, fraction: 0, label: "practice" as const });

  const mk = (def: Pick<TieredMissionDef, "id" | "title" | "description" | "tier" | "xpReward" | "target">, periodKey: string, required: boolean, progress: { current: number; target: number; fraction: number; done: boolean }): MissionRow => ({
    id: def.id, title: def.title, description: def.description, tier: def.tier, required, xpReward: def.xpReward,
    periodKey, skipped: false,
    reward: { id: def.id, tier: def.tier, ...progress },
    practice: none(def.id, def.tier, def.target),
  });

  const daily = dailyMissions(today).map((t) =>
    mk({ id: t.id, title: t.title, description: t.description, tier: DAILY_TIER[t.id], xpReward: t.xpReward, target: t.target }, today, true,
      serverMissionProgress(r, t.id, today, t.target)));

  const periodOf = (def: TieredMissionDef): string => (def.period === "onboarding" ? "onboarding" : weekKey(today));
  const beginner = BEGINNER_MISSIONS.map((def) => mk(def, periodOf(def), true, serverMissionProgress(r, def.id, periodOf(def), def.target)));

  const run = liveRunStart(r, today);
  const live = liveStreak(r, today);
  const weekly = WEEKLY_CHALLENGES.map((def) => {
    if (def.id === "weekly-streak-7") {
      // The streak mission is keyed by the first day of the live run; a broken streak shows 0 until a new run starts.
      const p = run ? serverMissionProgress(r, def.id, run, def.target) : { current: 0, target: def.target, fraction: 0, done: false };
      return mk(def, run ?? weekKey(today), false, { ...p, current: Math.max(p.current, p.done ? p.current : live), fraction: p.done ? 1 : Math.min(1, live / def.target) });
    }
    return mk(def, periodOf(def), false, serverMissionProgress(r, def.id, periodOf(def), def.target));
  });

  const lp = levelProgress(r.totalXp);
  return {
    today, rewardsOpen: true, level: lp.level, levelTitle: levelTitle(lp.level), totalXp: r.totalXp, levelFraction: lp.fraction,
    daily, beginner, weekly, milestones: serverAchievementStatuses(r),
    practice: { sessions: 0, repsToday: 0, bestSetToday: 0, activeDaysThisWeek: 0, practiceStreak: 0 },
  };
}
