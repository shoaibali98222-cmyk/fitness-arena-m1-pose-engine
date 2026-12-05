import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, dailyMissions, evaluateMission } from "../game/index.ts";
import { w } from "./game-helpers.ts";

const D = "2026-12-05";

test("a day always yields the same three missions, one per family", () => {
  const a = dailyMissions(D), b = dailyMissions(D);
  assert.deepEqual(a, b);
  assert.deepEqual(a.map((m) => m.metric), ["reps_today", "best_set_today", "workouts_today"]);
});

test("missions rotate across days and every variant appears", () => {
  const ids = new Set<string>();
  for (let i = 0; i < 90; i++) dailyMissions(addDays(D, i)).forEach((m) => ids.add(m.id));
  for (const id of ["daily-reps-20", "daily-reps-25", "daily-reps-30", "daily-set-10", "daily-set-12", "daily-set-15", "daily-sessions-2"]) assert.ok(ids.has(id), id);
});

test("progress: nothing done yet", () => {
  for (const m of dailyMissions(D)) {
    const p = evaluateMission(m, []);
    assert.equal(p.current, 0); assert.equal(p.fraction, 0); assert.equal(p.done, false);
  }
});

test("progress per metric, including exact completion and capping", () => {
  const [vol, set, sessions] = dailyMissions(D);
  const ws = [w(D, 12, 7), w(D, 9, 18)];
  assert.equal(evaluateMission(vol, ws).current, 21);
  assert.equal(evaluateMission(set, ws).current, 12);
  const s = evaluateMission(sessions, ws);
  assert.equal(s.current, 2); assert.equal(s.done, true); assert.equal(s.fraction, 1);

  const exact = evaluateMission(vol, [w(D, vol.target)]);
  assert.equal(exact.done, true);
  const below = evaluateMission(vol, [w(D, vol.target - 1)]);
  assert.equal(below.done, false);
  const over = evaluateMission(vol, [w(D, vol.target * 3)]);
  assert.equal(over.fraction, 1); assert.equal(over.current, vol.target * 3);
});
