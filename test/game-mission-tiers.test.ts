import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BEGINNER_MISSIONS, DAILY_TIER, WEEKLY_CHALLENGES, dailyMissions, dailyPracticeProgress, dailyRewardProgress,
  practiceProgress, rewardProgress, addDays, type PracticeEntry, type WorkoutRecord,
} from "../game/index.ts";

const rec = (dayKey: string, reps: number, n = 0): WorkoutRecord => ({
  id: `r${n}-${dayKey}`, dayKey, startedAt: `${dayKey}T09:00:00.000Z`, exercise: "pushups", reps, durationSec: 60, xpEarned: reps * 5,
});
const prac = (dayKey: string, reps: number): PracticeEntry => ({ kind: "practice", dayKey, reps, completedAt: `${dayKey}T09:00:00.000Z`, durationMs: 60000 });
const OPEN = { acceptedRulesets: ["m1-test"] };

test("every existing daily template has a tier, on every day of the year", () => {
  let d = "2026-01-01";
  for (let i = 0; i < 365; i++) {
    for (const t of dailyMissions(d)) assert.ok(DAILY_TIER[t.id], `${t.id} has no tier`);
    d = addDays(d, 1);
  }
});

test("Beginner missions use no reps and no duration", () => {
  for (const m of BEGINNER_MISSIONS) {
    assert.equal(m.tier, "beginner");
    assert.ok(!["reps_today", "best_set_today"].includes(m.metric), `${m.id} must not be rep-based`);
  }
  assert.deepEqual(BEGINNER_MISSIONS.map((m) => m.id), ["beginner-first-workout", "beginner-two-days"]);
});

test("tiers are assigned to the new weekly challenges as specified", () => {
  assert.deepEqual(WEEKLY_CHALLENGES.map((m) => [m.id, m.tier]), [["weekly-active-3", "intermediate"], ["weekly-active-5", "advanced"], ["weekly-streak-7", "advanced"]]);
});

test("reward progress is zero and never done while the gate is closed, even with valid records", () => {
  const records = [rec("2026-06-15", 30)];
  const p = rewardProgress(BEGINNER_MISSIONS[0], records, "2026-06-15");
  assert.equal(p.current, 0);
  assert.equal(p.done, false);
  assert.equal(dailyRewardProgress(dailyMissions("2026-06-15")[0], records, "2026-06-15").done, false);
});

test("beginner: first workout completes with one eligible workout; two days completes on two days this week", () => {
  const one = [rec("2026-06-15", 3)];
  assert.equal(rewardProgress(BEGINNER_MISSIONS[0], one, "2026-06-15", OPEN).done, true);
  // today is Wednesday 17 June 2026; this week is Monday 15 to Sunday 21 June. 14 June belongs to the previous week.
  const twoDays = [rec("2026-06-15", 3), rec("2026-06-16", 3, 1)];
  assert.equal(rewardProgress(BEGINNER_MISSIONS[1], twoDays, "2026-06-17", OPEN).done, true);
  assert.equal(rewardProgress(BEGINNER_MISSIONS[1], [rec("2026-06-15", 3), rec("2026-06-15", 4, 1)], "2026-06-17", OPEN).done, false, "two sessions on one day is one active day");
  assert.equal(rewardProgress(BEGINNER_MISSIONS[1], [rec("2026-06-14", 3), rec("2026-06-16", 3, 1)], "2026-06-17", OPEN).done, false, "a day in the previous week does not count");
});

test("beginner progress caps at its target and is fractional below it", () => {
  const p = rewardProgress(BEGINNER_MISSIONS[1], [rec("2026-06-15", 3)], "2026-06-15", OPEN);
  assert.equal(p.current, 1);
  assert.equal(p.fraction, 0.5);
  assert.equal(rewardProgress(BEGINNER_MISSIONS[0], [rec("2026-06-15", 3), rec("2026-06-14", 3, 1)], "2026-06-15", OPEN).fraction, 1);
});

test("weekly streak and active-day challenges use eligible records only", () => {
  const streak = [0, 1, 2, 3, 4, 5, 6].map((i) => rec(addDays("2026-06-09", i), 5, i));
  assert.equal(rewardProgress(WEEKLY_CHALLENGES[2], streak, "2026-06-15", OPEN).done, true);
  assert.equal(rewardProgress(WEEKLY_CHALLENGES[2], streak.slice(1), "2026-06-15", OPEN).done, false);
});

test("daily reward progress reuses the existing mission evaluation (rep target, closed gate = zero)", () => {
  const t = dailyMissions("2026-06-15").find((x) => x.id.startsWith("daily-reps-"))!;
  const records = [rec("2026-06-15", t.target)];
  assert.equal(dailyRewardProgress(t, records, "2026-06-15").done, false, "closed gate: no progress counts");
  const open = dailyRewardProgress(t, records, "2026-06-15", OPEN);
  assert.equal(open.current, t.target);
  assert.equal(open.done, true);
});

test("PRACTICE progress is an indicator only: it never has done, xp or a completion", () => {
  const p = practiceProgress(BEGINNER_MISSIONS[0], [prac("2026-06-15", 9)], "2026-06-15") as unknown as Record<string, unknown>;
  assert.equal(p.label, "practice");
  for (const forbidden of ["done", "xpReward", "xpEarned", "reward", "completed"]) assert.equal(forbidden in p, false, forbidden);
});

test("practice can show progress above target without completing anything", () => {
  const p = practiceProgress(WEEKLY_CHALLENGES[0], [prac("2026-06-15", 9), prac("2026-06-16", 9), prac("2026-06-17", 9), prac("2026-06-18", 9)], "2026-06-18");
  assert.equal(p.fraction, 1, "the indicator fills");
  assert.equal("done" in p, false, "but nothing is marked done");
});

test("daily practice indicators mirror the daily targets", () => {
  const t = dailyMissions("2026-06-15").find((x) => x.id.startsWith("daily-set-"))!;
  const p = dailyPracticeProgress(t, [prac("2026-06-15", 11)], "2026-06-15");
  assert.equal(p.label, "practice");
  assert.equal(p.current, 11);
  assert.equal("done" in p, false);
});
