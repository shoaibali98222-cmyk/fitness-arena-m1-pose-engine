import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildDashboard, dailyMissions } from "../game/index.ts";
import { GOLDEN_NOW, goldenDays, goldenSnapshot } from "./golden/input.ts";

/**
 * GOLDEN REGRESSION. These fixtures were captured from the game code BEFORE the Missions work
 * (node test/golden/capture.ts). They prove that the Dashboard and dailyMissions() are unchanged.
 * Do not regenerate them to make a failing test pass; a failure means the Dashboard behaviour changed.
 */
const read = (name: string) => JSON.parse(readFileSync(new URL(`./golden/fixtures/${name}`, import.meta.url), "utf8"));

test("dailyMissions() is unchanged for every day in the golden range", () => {
  const golden: Array<{ day: string; missions: unknown }> = read("daily-missions.json");
  const days = goldenDays();
  assert.equal(golden.length, days.length);
  for (let i = 0; i < days.length; i++) {
    assert.equal(golden[i].day, days[i]);
    assert.deepEqual(JSON.parse(JSON.stringify(dailyMissions(days[i]))), golden[i].missions, `daily missions changed on ${days[i]}`);
  }
});

test("buildDashboard() is unchanged for the golden snapshot (levels, stats, missions, achievements, recent)", () => {
  const golden = read("dashboard.json");
  const current = JSON.parse(JSON.stringify(buildDashboard(goldenSnapshot(), GOLDEN_NOW)));
  assert.deepEqual(current, golden);
});

test("the golden fixtures are not empty and cover streaks, multi-session days and achievements", () => {
  const golden = read("dashboard.json");
  assert.ok(golden.stats.totalWorkouts > 40);
  assert.ok(golden.stats.longestStreak >= 3);
  assert.ok(golden.achievements.unlockedCount >= 3);
  assert.ok(golden.recent.length > 0);
});
