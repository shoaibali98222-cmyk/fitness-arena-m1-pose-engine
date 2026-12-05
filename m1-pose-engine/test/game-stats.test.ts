import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, computeStats } from "../game/index.ts";
import { streak, w } from "./game-helpers.ts";

const T = "2026-12-05";

test("empty history", () => {
  const s = computeStats([], T);
  assert.equal(s.totalWorkouts, 0); assert.equal(s.totalReps, 0); assert.equal(s.bestSet, 0);
  assert.equal(s.currentStreak, 0); assert.equal(s.longestStreak, 0);
  assert.equal(s.trainedToday, false); assert.equal(s.streakAtRisk, false);
  assert.equal(s.last7.length, 7); assert.equal(s.repsLast7, 0);
});

test("totals, best set and today", () => {
  const s = computeStats([w(T, 12, 7), w(T, 20, 18), w(addDays(T, -2), 8)], T);
  assert.equal(s.totalWorkouts, 3); assert.equal(s.totalReps, 40); assert.equal(s.bestSet, 20);
  assert.equal(s.repsToday, 32); assert.equal(s.trainedToday, true);
});

test("current streak counts consecutive days including today", () => {
  const s = computeStats(streak(T, 6), T);
  assert.equal(s.currentStreak, 6); assert.equal(s.streakAtRisk, false);
});

test("a streak ending yesterday is alive but at risk until you train today", () => {
  const s = computeStats(streak(addDays(T, -1), 4), T);
  assert.equal(s.currentStreak, 4); assert.equal(s.streakAtRisk, true); assert.equal(s.trainedToday, false);
});

test("a missed day breaks the streak; longest streak remembers the best run", () => {
  const history = [...streak(addDays(T, -10), 5), ...streak(T, 2)];
  const s = computeStats(history, T);
  assert.equal(s.currentStreak, 2); assert.equal(s.longestStreak, 5);
  const stale = computeStats(streak(addDays(T, -3), 5), T);
  assert.equal(stale.currentStreak, 0); assert.equal(stale.streakAtRisk, false);
});

test("several workouts in one day count as one streak day", () => {
  const s = computeStats([w(T, 10, 7), w(T, 10, 19), w(addDays(T, -1), 10)], T);
  assert.equal(s.currentStreak, 2);
});

test("workouts dated in the future are ignored", () => {
  const s = computeStats([w(T, 10), w(addDays(T, 1), 99)], T);
  assert.equal(s.totalReps, 10); assert.equal(s.bestSet, 10);
});

test("last7 runs oldest to newest and ends with today", () => {
  const s = computeStats([w(addDays(T, -6), 5), w(T, 9), w(addDays(T, -10), 50)], T);
  assert.equal(s.last7[0].dayKey, addDays(T, -6)); assert.equal(s.last7[0].reps, 5);
  assert.equal(s.last7[6].dayKey, T); assert.equal(s.last7[6].isToday, true);
  assert.equal(s.repsLast7, 14); assert.equal(s.activeDaysLast7, 2);
});

test("a streak across a year boundary", () => {
  const s = computeStats(streak("2027-01-02", 5), "2027-01-02");
  assert.equal(s.currentStreak, 5);
});
