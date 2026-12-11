import { buildDashboard, type DashboardData } from "./dashboard.ts";
import { eligibleWorkouts, REWARD_GATE, type RewardGate } from "./eligibility.ts";
import type { ProgressSnapshot } from "./types.ts";

/**
 * Dashboard view-model for REAL account data (server-accepted Standard workouts), with the reward gate applied.
 *
 * buildDashboard() derives everything from the records it is given, including XP, missions, achievements and
 * streaks, and it does not consult the gate. That is fine for its existing callers, but feeding it real accepted
 * workouts directly would grant rewards. This function therefore calls it twice:
 *
 *   - `display`: every accepted record. Supplies the STATISTICS: totals, best set, weekly activity, recent activity.
 *     These are facts about what the user did, not rewards.
 *   - `rewarded`: only eligibleWorkouts(records, gate). Supplies everything a reward could come from: level and XP,
 *     missions, achievements, streak values, and the XP shown per recent workout.
 *
 * While the gate is closed (acceptedRulesets: []), `rewarded` is built from no records at all, so level 1, 0 XP,
 * no completed missions, no achievements and no streaks, regardless of how many workouts were accepted.
 * buildDashboard() itself is unchanged (see the golden regression test).
 */
export function buildAccountDashboard(snapshot: ProgressSnapshot, now: Date, gate: RewardGate = REWARD_GATE): DashboardData {
  const display = buildDashboard(snapshot, now);
  const eligible = eligibleWorkouts(snapshot.workouts, gate);
  const rewarded = buildDashboard({ ...snapshot, workouts: eligible, bonusXp: eligible.length > 0 ? snapshot.bonusXp : 0 }, now);
  const rewardedIds = new Set(eligible.map((w) => w.id));

  return {
    ...display,
    level: rewarded.level,
    missions: rewarded.missions,
    missionsDone: rewarded.missionsDone,
    achievements: rewarded.achievements,
    stats: {
      ...display.stats,
      currentStreak: rewarded.stats.currentStreak,
      longestStreak: rewarded.stats.longestStreak,
      streakAtRisk: rewarded.stats.streakAtRisk,
    },
    recent: display.recent.map((r) => ({ workout: r.workout, xp: rewardedIds.has(r.workout.id) ? r.xp : 0 })),
  };
}
