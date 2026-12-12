// Client side of the rewards system: it only READS server state. These tests prove that what the dashboard and
// missions screens show comes from the server's persisted rows, that foreign or malformed rows are ignored, that
// rewards stay locked when the server says so, and that a refresh shows the same thing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SupabaseProgressRepository } from "../app/src/data/supabaseProgressRepository.ts";
import { fetchServerRewards } from "../app/src/data/rewardsData.ts";
import { buildAccountMissionsView } from "../app/src/data/accountMissions.ts";
import {
  accountToday, buildAccountDashboard, dailyMissions, dayKeyInZone, liveStreak, neededMissionPeriods, parseServerRewards,
  type ProgressSnapshot, type ServerRewards, type WorkoutRecord,
} from "../game/index.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-03-10T08:00:00Z");

type Row = Record<string, unknown>;
/** A fake Supabase client that, like RLS, returns only the signed-in user's rows (unless `leaky`). */
function fakeClient(db: Record<string, Row[]>, me: string, opts: { leaky?: boolean; failTable?: string; rpcLog?: unknown[] } = {}) {
  return {
    rpc(name: string, args: unknown) { opts.rpcLog?.push([name, args]); return Promise.resolve({ data: "Asia/Kolkata", error: null }); },
    from(table: string) {
      const f: Array<[string, unknown]> = [];
      let inCol: [string, unknown[]] | null = null;
      let range: [number, number] | null = null;
      let lim = Infinity;
      let single = false;
      const b: Record<string, unknown> = {
        select() { return b; }, order() { return b; }, limit(n: number) { lim = n; return b; },
        eq(c: string, v: unknown) { f.push([c, v]); return b; },
        in(c: string, v: unknown[]) { inCol = [c, v]; return b; },
        range(a: number, z: number) { range = [a, z]; return b; },
        maybeSingle() { single = true; return b; },
        then(resolve: (v: unknown) => unknown) {
          if (opts.failTable === table) return Promise.resolve({ data: null, error: { message: "relation does not exist", code: "42P01" } }).then(resolve);
          if (table === "profiles") return Promise.resolve({ data: { display_name: "Alex" }, error: null }).then(resolve);
          let out = (db[table] ?? []).filter((r) => (opts.leaky || table === "reward_settings" || r.user_id === me) && f.every(([c, v]) => r[c] === v));
          if (inCol) out = out.filter((r) => inCol![1].includes(r[inCol![0]]));
          if (range) out = out.slice(range[0], range[1] + 1);
          out = out.slice(0, lim);
          return Promise.resolve({ data: single ? out[0] ?? null : out, error: null }).then(resolve);
        },
      };
      return b;
    },
  } as never;
}

const on = [{ rewards_enabled: true }];
const progressA = { user_id: A, timezone: "Asia/Kolkata", timezone_set_at: "2026-03-01T00:00:00Z", total_xp: 640, total_workouts: 4, total_reps: 120, best_set: 22, current_streak: 3, longest_streak: 5, last_active_day: "2026-03-10" };
const dbA = (): Record<string, Row[]> => ({
  reward_settings: on,
  user_progress: [progressA],
  mission_progress: [
    { user_id: A, mission_id: "beginner-first-workout", period_key: "onboarding", current_value: 4, target: 1, xp_reward: 40, completed_at: "2026-03-08T10:00:00Z" },
    { user_id: A, mission_id: "beginner-two-days", period_key: "2026-03-09", current_value: 2, target: 2, xp_reward: 60, completed_at: "2026-03-10T03:00:00Z" },
    { user_id: A, mission_id: dailyMissions("2026-03-10")[1].id, period_key: "2026-03-10", current_value: 22, target: dailyMissions("2026-03-10")[1].target, xp_reward: dailyMissions("2026-03-10")[1].xpReward, completed_at: "2026-03-10T03:00:00Z" },
    { user_id: A, mission_id: "weekly-active-3", period_key: "2026-03-09", current_value: 2, target: 3, xp_reward: 120, completed_at: null },
    { user_id: B, mission_id: "weekly-active-5", period_key: "2026-03-09", current_value: 5, target: 5, xp_reward: 180, completed_at: "2026-03-10T03:00:00Z" },
  ],
  user_achievements: [
    { user_id: A, achievement_id: "first-workout", unlocked_on: "2026-03-08" },
    { user_id: A, achievement_id: "streak-3", unlocked_on: "2026-03-10" },
    { user_id: B, achievement_id: "set-50", unlocked_on: "2026-03-09" },
  ],
  workout_rewards: [{ user_id: A, submission_id: "w-1", xp_awarded: 110, activity_day: "2026-03-10" }, { user_id: B, submission_id: "w-9", xp_awarded: 999, activity_day: "2026-03-10" }],
  workout_submissions: [
    { id: "w-1", user_id: A, status: "accepted", reps: 22, duration_seconds: 60, started_at: "2026-03-10T03:30:00Z" },
    { id: "w-2", user_id: A, status: "accepted", reps: 18, duration_seconds: 60, started_at: "2026-03-09T03:30:00Z" },
  ],
});

// ---- parsing ------------------------------------------------------------------------------------
test("parse: rewards are on only when the server switch is exactly true", () => {
  const raw = { progress: null, missions: [], achievements: [], workoutRewards: [] };
  for (const settings of [null, undefined, {}, { rewards_enabled: false }, { rewards_enabled: "true" }, [{ rewards_enabled: true }]]) {
    assert.equal(parseServerRewards({ ...raw, settings }, A), undefined);
  }
  assert.equal(parseServerRewards({ ...raw, settings: { rewards_enabled: true } }, A)?.enabled, true);
});

test("parse: another user's rows, malformed rows, unknown achievements and duplicates are ignored", () => {
  const r = parseServerRewards({
    settings: { rewards_enabled: true },
    progress: { ...progressA, user_id: B },                               // someone else's progress row
    missions: [
      { user_id: B, mission_id: "weekly-active-5", period_key: "2026-03-09", current_value: 5, target: 5, xp_reward: 180, completed_at: "x" },
      { user_id: A, mission_id: "weekly-active-3", period_key: "2026-03-09", current_value: -1, target: 3, xp_reward: 120, completed_at: null },
      { user_id: A, mission_id: "weekly-active-3", period_key: "2026-03-09", current_value: 2, target: 3, xp_reward: 120, completed_at: null },
      { user_id: A, mission_id: "weekly-active-3", period_key: "2026-03-09", current_value: 3, target: 3, xp_reward: 120, completed_at: "y" },
    ],
    achievements: [
      { user_id: A, achievement_id: "first-workout", unlocked_on: "2026-03-08" },
      { user_id: A, achievement_id: "first-workout", unlocked_on: "2026-03-09" },
      { user_id: A, achievement_id: "made-up", unlocked_on: "2026-03-08" },
      { user_id: A, achievement_id: "reps-100", unlocked_on: "not-a-day" },
      { user_id: B, achievement_id: "set-50", unlocked_on: "2026-03-09" },
    ],
    workoutRewards: [{ user_id: B, submission_id: "w-9", xp_awarded: 999 }, { user_id: A, submission_id: "w-1", xp_awarded: -5 }],
  }, A)!;
  assert.equal(r.totalXp, 0, "a progress row that is not this user's counts for nothing");
  assert.deepEqual(r.missions.map((m) => [m.missionId, m.current, m.done]), [["weekly-active-3", 2, false]], "first valid row wins; foreign and negative rows dropped");
  assert.deepEqual(r.achievements, [{ id: "first-workout", unlockedOn: "2026-03-08" }]);
  assert.deepEqual(r.workoutXp, {});
});

// ---- fetching -----------------------------------------------------------------------------------
test("fetch: server switch off, missing tables or a failing read all mean 'unavailable', never an exception", async () => {
  const off = dbA(); off.reward_settings = [{ rewards_enabled: false }];
  assert.equal(await fetchServerRewards(fakeClient(off, A), A, NOW), undefined);
  assert.equal(await fetchServerRewards(fakeClient(dbA(), A, { failTable: "reward_settings" }), A, NOW), undefined, "migration not applied");
  assert.equal(await fetchServerRewards(fakeClient(dbA(), A, { failTable: "mission_progress" }), A, NOW), undefined);
  assert.equal(await fetchServerRewards({ from() { throw new Error("boom"); } } as never, A, NOW), undefined);
});

test("fetch: returns this account's persisted state, and only the needed mission periods", async () => {
  const r = (await fetchServerRewards(fakeClient(dbA(), A), A, NOW))!;
  assert.equal(r.totalXp, 640);
  assert.equal(r.timezone, "Asia/Kolkata");
  assert.deepEqual(r.achievements.map((a) => a.id).sort(), ["first-workout", "streak-3"]);
  assert.deepEqual(r.workoutXp, { "w-1": 110 });
  assert.ok(r.missions.some((m) => m.missionId === "beginner-two-days" && m.done));
});

test("accounts stay isolated: even if a read leaked another user's rows, they are not shown to this user", async () => {
  const r = (await fetchServerRewards(fakeClient(dbA(), A, { leaky: true }), A, NOW))!;
  assert.ok(!r.achievements.some((a) => a.id === "set-50"));
  assert.ok(!r.missions.some((m) => m.missionId === "weekly-active-5"));
  assert.equal(r.workoutXp["w-9"], undefined);
  const rb = (await fetchServerRewards(fakeClient(dbA(), B), B, NOW))!;
  assert.equal(rb.totalXp, 0, "B has no progress row, so B sees none of A's XP");
  assert.deepEqual(rb.achievements.map((a) => a.id), ["set-50"]);
});

test("fetch: a first-time account asks the server to detect its zone ONCE (only-if-unset), never to overwrite", async () => {
  const log: unknown[] = [];
  const db = dbA(); db.user_progress = [];
  await fetchServerRewards(fakeClient(db, A, { rpcLog: log }), A, NOW);
  assert.equal(log.length, 1);
  assert.equal((log[0] as [string, { p_only_if_unset: boolean }])[0], "set_my_timezone");
  assert.equal((log[0] as [string, { p_only_if_unset: boolean }])[1].p_only_if_unset, true);
  const log2: unknown[] = [];
  await fetchServerRewards(fakeClient(dbA(), A, { rpcLog: log2 }), A, NOW);
  assert.equal(log2.length, 0, "an account with a zone already set triggers no call");
});

// ---- time zones and streak display --------------------------------------------------------------
test("zone days: the same instant is a different calendar day in different zones, DST included", () => {
  const t = new Date("2026-03-10T19:00:00Z");
  assert.equal(dayKeyInZone(t, "UTC"), "2026-03-10");
  assert.equal(dayKeyInZone(t, "Asia/Kolkata"), "2026-03-11");
  assert.equal(dayKeyInZone(new Date("2026-03-08T04:30:00Z"), "America/New_York"), "2026-03-07");
  assert.equal(dayKeyInZone(new Date("2026-03-09T03:30:00Z"), "America/New_York"), "2026-03-08");
  assert.equal(accountToday({ timezone: "Asia/Kolkata" } as ServerRewards, t, "x"), "2026-03-11");
  assert.equal(accountToday({ timezone: "Not/AZone" } as ServerRewards, t, "fallback"), "fallback");
  assert.equal(accountToday(undefined, t, "fallback"), "fallback");
});

test("live streak: the stored streak counts only while its last day is today or yesterday", () => {
  const s = { currentStreak: 4, lastActiveDay: "2026-03-10" };
  assert.equal(liveStreak(s, "2026-03-10"), 4);
  assert.equal(liveStreak(s, "2026-03-11"), 4, "yesterday still counts (can be extended today)");
  assert.equal(liveStreak(s, "2026-03-12"), 0, "a missed day ends it");
  assert.equal(liveStreak({ currentStreak: 0, lastActiveDay: null }, "2026-03-12"), 0);
  assert.ok(neededMissionPeriods(s, "2026-03-10").includes("2026-03-07"), "streak mission period = first day of the live run");
});

// ---- dashboard ----------------------------------------------------------------------------------
const snapshot = (rewards: ServerRewards | undefined, workouts: WorkoutRecord[] = []): ProgressSnapshot => ({
  displayName: "Alex", joinedOn: "2026-03-01", workouts, bonusXp: 0, claimedAchievements: [], weeklyRank: null, ...(rewards ? { rewards } : {}),
} as unknown as ProgressSnapshot);

test("dashboard: with server rewards on, XP, level, missions, achievements and streak all come from the server", async () => {
  const r = (await fetchServerRewards(fakeClient(dbA(), A), A, NOW))!;
  const d = buildAccountDashboard(snapshot(r), NOW);
  assert.equal(d.rewardsEnabled, true);
  assert.equal(d.level.totalXp, 640);
  assert.equal(d.stats.currentStreak, 3);
  assert.equal(d.stats.longestStreak, 5);
  assert.equal(d.achievements.unlockedCount, 2);
  assert.equal(d.today, "2026-03-10");
  const daily = d.missions.find((m) => m.mission.id === dailyMissions("2026-03-10")[1].id)!;
  assert.equal(daily.done, true);
  assert.equal(d.missions.filter((m) => m.done).length, d.missionsDone);
});

test("dashboard: client-side values cannot create rewards (forged xpEarned on records, forged snapshot fields)", () => {
  const forged = { id: "x", startedAt: "2026-03-10T03:00:00Z", dayKey: "2026-03-10", reps: 500, durationSeconds: 60, xpEarned: 999999 } as unknown as WorkoutRecord;
  const d = buildAccountDashboard({ ...snapshot(undefined, [forged]), bonusXp: 5000, claimedAchievements: ["set-50"] } as never, NOW);
  assert.equal(d.level.totalXp, 0);
  assert.equal(d.achievements.unlockedCount, 0);
  assert.equal(d.stats.currentStreak, 0);
  assert.equal(d.rewardsEnabled, undefined, "no server rewards: everything stays locked");
  const r = parseServerRewards({ settings: { rewards_enabled: true }, progress: { ...progressA, total_xp: 0, total_workouts: 0, total_reps: 0, best_set: 0, current_streak: 0, longest_streak: 0, last_active_day: null }, missions: [], achievements: [], workoutRewards: [] }, A)!;
  const d2 = buildAccountDashboard(snapshot(r, [forged]), NOW);
  assert.equal(d2.level.totalXp, 0, "even with rewards on, XP is the server's total, not the record's xpEarned");
  assert.equal(d2.achievements.unlockedCount, 0);
});

test("dashboard: refreshing (loading again) shows exactly the same earned rewards", async () => {
  const repo = new SupabaseProgressRepository(fakeClient(dbA(), A), A, "2026-03-01T00:00:00Z");
  const first = buildAccountDashboard(await repo.load(), NOW);
  const second = buildAccountDashboard(await repo.load(), NOW);
  assert.deepEqual(second, first);
  assert.equal(first.level.totalXp, 640);
  assert.equal(first.rewardsEnabled, true);
  // Statistics still come from the accepted workouts.
  assert.equal(first.stats.totalReps, 40);
  assert.equal(first.recent.find((x) => x.workout.id === "w-1")?.xp, 110, "per-workout XP is the server's grant");
});

test("dashboard: with the server switch off the account looks exactly like before (statistics only, rewards locked)", async () => {
  const off = dbA(); off.reward_settings = [{ rewards_enabled: false }];
  const d = buildAccountDashboard(await new SupabaseProgressRepository(fakeClient(off, A), A, "2026-03-01T00:00:00Z").load(), NOW);
  assert.equal(d.rewardsEnabled, undefined);
  assert.equal(d.level.totalXp, 0);
  assert.equal(d.achievements.unlockedCount, 0);
  assert.equal(d.stats.totalReps, 40);
});

// ---- missions screen ----------------------------------------------------------------------------
test("account missions: progress, completion and milestones are the server's; practice is never shown", async () => {
  const r = (await fetchServerRewards(fakeClient(dbA(), A), A, NOW))!;
  const v = buildAccountMissionsView(r, "2026-03-10");
  assert.equal(v.rewardsOpen, true);
  assert.equal(v.totalXp, 640);
  assert.equal(v.beginner.find((m) => m.id === "beginner-first-workout")?.reward.done, true);
  assert.equal(v.beginner.find((m) => m.id === "beginner-two-days")?.reward.done, true);
  const w3 = v.weekly.find((m) => m.id === "weekly-active-3")!;
  assert.deepEqual([w3.reward.current, w3.reward.done], [2, false]);
  assert.equal(v.milestones.filter((m) => m.unlocked).length, 2);
  assert.deepEqual(v.practice, { sessions: 0, repsToday: 0, bestSetToday: 0, activeDaysThisWeek: 0, practiceStreak: 0 });
  assert.ok([...v.daily, ...v.beginner, ...v.weekly].every((m) => m.practice.current === 0 && !m.skipped));
});

test("account missions: a broken streak shows the streak mission at 0 and not done", async () => {
  const r = (await fetchServerRewards(fakeClient(dbA(), A), A, NOW))!;
  const v = buildAccountMissionsView(r, "2026-03-20");
  const s = v.weekly.find((m) => m.id === "weekly-streak-7")!;
  assert.deepEqual([s.reward.current, s.reward.done], [0, false]);
});
