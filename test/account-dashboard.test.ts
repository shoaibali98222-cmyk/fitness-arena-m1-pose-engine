import { test } from "node:test";
import assert from "node:assert/strict";
import { REWARD_GATE, buildAccountDashboard, buildDashboard, type ProgressSnapshot, type WorkoutRecord } from "../game/index.ts";
import { streak, w } from "./game-helpers.ts";

const NOW = new Date(2026, 11, 10, 14, 0); // Thu 10 Dec 2026, local
const profile = { id: "u", displayName: "Real User", handle: "", memberSince: "2026-12-01" };
const snap = (workouts: WorkoutRecord[]): ProgressSnapshot => ({ profile, workouts, bonusXp: 0, weeklyRank: null });

// Server-accepted records carry no XP (the account repository sets xpEarned: 0), but the gate must hold even if one did.
const withXp = (records: WorkoutRecord[]) => records; // helper w() already sets xpEarned from reps: the dangerous case

const ACCEPTED = [...streak("2026-12-10", 5, 20), w("2026-12-08", 31, 9), w("2026-12-10", 12, 18)];

test("with the gate closed, accepted workouts feed statistics but grant no XP, missions, achievements or streaks", () => {
  assert.deepEqual(REWARD_GATE.acceptedRulesets, [], "the shipped gate is still closed");
  const d = buildAccountDashboard(snap(withXp(ACCEPTED)), NOW);

  // statistics: real
  assert.equal(d.stats.totalWorkouts, ACCEPTED.length);
  assert.equal(d.stats.totalReps, ACCEPTED.reduce((a, x) => a + x.reps, 0));
  assert.equal(d.stats.bestSet, 31, "personal best");
  assert.equal(d.stats.repsToday, 32);
  assert.ok(d.stats.repsThisWeek > 0 && d.stats.activeDaysThisWeek > 0);
  assert.ok(d.recent.length > 0, "recent activity is shown");

  // rewards: all closed
  assert.equal(d.level.totalXp, 0);
  assert.equal(d.level.level, 1);
  assert.equal(d.missionsDone, 0);
  assert.ok(d.missions.every((m) => !m.done && m.current === 0));
  assert.equal(d.achievements.unlockedCount, 0);
  assert.equal(d.achievements.recent.length, 0);
  assert.equal(d.stats.currentStreak, 0);
  assert.equal(d.stats.longestStreak, 0);
  assert.equal(d.stats.streakAtRisk, false);
  assert.ok(d.recent.every((r) => r.xp === 0), "no XP is shown on any workout");
});

test("the plain buildDashboard WOULD grant these rewards: that is why account data never goes through it directly", () => {
  const raw = buildDashboard(snap(ACCEPTED), NOW);
  assert.ok(raw.level.totalXp > 0 && raw.stats.currentStreak > 0 && raw.achievements.unlockedCount > 0);
});

test("a bonusXp value can never leak through a closed gate", () => {
  const d = buildAccountDashboard({ ...snap(ACCEPTED), bonusXp: 500 }, NOW);
  assert.equal(d.level.totalXp, 0);
});

test("only an open gate (a mechanism, not shipped) lets the same records produce rewards, and only then", () => {
  const open = { acceptedRulesets: ["m1-test"] };
  const d = buildAccountDashboard(snap(ACCEPTED), NOW, open);
  const raw = buildDashboard(snap(ACCEPTED), NOW);
  assert.equal(d.level.totalXp, raw.level.totalXp);
  assert.equal(d.stats.currentStreak, raw.stats.currentStreak);
  assert.ok(d.recent.some((r) => r.xp > 0));
});

test("statistics are identical whether the gate is open or closed: the gate only withholds rewards", () => {
  const closed = buildAccountDashboard(snap(ACCEPTED), NOW);
  const open = buildAccountDashboard(snap(ACCEPTED), NOW, { acceptedRulesets: ["x"] });
  const strip = (d: typeof closed) => ({ ...d.stats, currentStreak: 0, longestStreak: 0, streakAtRisk: false });
  assert.deepEqual(strip(closed), strip(open));
  assert.deepEqual(closed.recent.map((r) => r.workout), open.recent.map((r) => r.workout));
});

test("an empty account is a sane first-day dashboard", () => {
  const d = buildAccountDashboard(snap([]), NOW);
  assert.equal(d.stats.totalWorkouts, 0);
  assert.equal(d.stats.bestSet, 0);
  assert.equal(d.recent.length, 0);
  assert.equal(d.level.level, 1);
  assert.equal(d.profile.memberSince, "2026-12-01");
});

test("future-dated records still never count", () => {
  const d = buildAccountDashboard(snap([w("2026-12-10", 10), w("2026-12-20", 900)]), NOW);
  assert.equal(d.stats.totalReps, 10);
  assert.equal(d.stats.bestSet, 10);
});
