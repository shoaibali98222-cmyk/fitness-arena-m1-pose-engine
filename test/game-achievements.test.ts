import { test } from "node:test";
import assert from "node:assert/strict";
import { ACHIEVEMENTS, addDays, evaluateAchievements } from "../game/index.ts";
import { streak, w } from "./game-helpers.ts";

const T = "2026-12-05";
const by = (list: ReturnType<typeof evaluateAchievements>, id: string) => list.find((a) => a.def.id === id)!;

test("ids are unique and every achievement is evaluated", () => {
  assert.equal(new Set(ACHIEVEMENTS.map((a) => a.id)).size, ACHIEVEMENTS.length);
  assert.equal(evaluateAchievements([], T).length, ACHIEVEMENTS.length);
});

test("with no history everything is locked at zero progress", () => {
  for (const a of evaluateAchievements([], T)) { assert.equal(a.unlocked, false); assert.equal(a.progress, 0); assert.equal(a.unlockedOn, null); }
});

test("first workout unlocks on the day it happened", () => {
  const a = by(evaluateAchievements([w("2026-12-01", 5)], T), "first-workout");
  assert.equal(a.unlocked, true); assert.equal(a.unlockedOn, "2026-12-01");
});

test("total reps unlock on the exact day the running total reaches the target", () => {
  const history = Array.from({ length: 12 }, (_, i) => w(addDays("2026-11-20", i), 10)); // 10 reps a day
  const a = by(evaluateAchievements(history, T), "reps-100");
  assert.equal(a.unlockedOn, addDays("2026-11-20", 9)); // day 10: total 100
  const partial = by(evaluateAchievements(history.slice(0, 9), T), "reps-100");
  assert.equal(partial.unlocked, false); assert.ok(Math.abs(partial.progress - 0.9) < 1e-9);
});

test("streak achievements use the longest run, and keep their unlock date after the streak breaks", () => {
  const history = [...streak("2026-11-10", 7), ...streak(T, 2)];
  const list = evaluateAchievements(history, T);
  assert.equal(by(list, "streak-7").unlockedOn, "2026-11-10");
  assert.equal(by(list, "streak-3").unlockedOn, "2026-11-06");
  assert.equal(by(list, "streak-14").unlocked, false);
  assert.ok(Math.abs(by(list, "streak-14").progress - 0.5) < 1e-9);
});

test("best set unlocks on the first workout that reaches it", () => {
  const list = evaluateAchievements([w("2026-11-01", 12), w("2026-11-05", 22), w("2026-11-09", 31)], T);
  assert.equal(by(list, "set-20").unlockedOn, "2026-11-05");
  assert.equal(by(list, "set-30").unlockedOn, "2026-11-09");
  assert.equal(by(list, "set-50").unlocked, false);
});

test("input order does not matter and future workouts are ignored", () => {
  const a = [w("2026-11-05", 22), w("2026-11-01", 12)];
  assert.deepEqual(evaluateAchievements(a, T), evaluateAchievements([...a].reverse(), T));
  assert.equal(by(evaluateAchievements([w(addDays(T, 3), 60)], T), "set-50").unlocked, false);
});
