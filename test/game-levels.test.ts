import { test } from "node:test";
import assert from "node:assert/strict";
import { levelProgress, levelTitle, totalXpForLevel, xpForWorkout, xpToNextLevel } from "../game/index.ts";

test("level cost grows by 50 XP per level", () => {
  assert.deepEqual([1, 2, 3, 10].map(xpToNextLevel), [100, 150, 200, 550]);
});

test("totalXpForLevel equals the running sum of xpToNextLevel (levels 1..60)", () => {
  let sum = 0;
  for (let l = 1; l <= 60; l++) { assert.equal(totalXpForLevel(l), sum, `level ${l}`); sum += xpToNextLevel(l); }
});

test("level boundaries are exact: reaching a level's XP starts it, one less does not", () => {
  for (let l = 1; l <= 60; l++) {
    const at = levelProgress(totalXpForLevel(l));
    assert.equal(at.level, l); assert.equal(at.xpIntoLevel, 0); assert.equal(at.fraction, 0);
    const before = levelProgress(totalXpForLevel(l + 1) - 1);
    assert.equal(before.level, l); assert.equal(before.xpRemaining, 1);
  }
});

test("progress is monotonic and fraction stays in [0, 1)", () => {
  let prev = 1;
  for (let xp = 0; xp <= 6000; xp += 7) {
    const p = levelProgress(xp);
    assert.ok(p.level >= prev); prev = p.level;
    assert.ok(p.fraction >= 0 && p.fraction < 1);
    assert.equal(p.xpIntoLevel + p.xpRemaining, p.xpForNextLevel);
  }
});

test("bad XP input is treated as zero", () => {
  for (const bad of [NaN, -50, Infinity]) assert.equal(levelProgress(bad).totalXp, 0);
  assert.equal(levelProgress(1234.9).totalXp, 1234);
});

test("titles by level and XP per workout", () => {
  assert.deepEqual([1, 4, 5, 9, 10, 19, 20, 34, 35, 80].map(levelTitle),
    ["Rookie", "Rookie", "Regular", "Regular", "Athlete", "Athlete", "Veteran", "Veteran", "Elite", "Elite"]);
  assert.equal(xpForWorkout(15), 75);
  assert.equal(xpForWorkout(-3), 0);
  assert.equal(xpForWorkout(7.9), 35);
});
