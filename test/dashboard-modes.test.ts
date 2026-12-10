import { test } from "node:test";
import assert from "node:assert/strict";
import { showsStreak, statTileKeys } from "../app/src/components/dashboard/dashboardModes.ts";
import { missionsAccess } from "../app/src/data/missionsAccess.ts";

test("account mode shows only push-up total and personal best as tiles (weekly and recent are cards)", () => {
  assert.deepEqual([...statTileKeys("account")], ["push-ups", "best-set"]);
  assert.ok(!statTileKeys("account").includes("workouts"));
  assert.ok(!statTileKeys("account").includes("streak"));
});

test("signed-out (local) and demo dashboards keep all four tiles unchanged", () => {
  assert.deepEqual([...statTileKeys("local")], ["workouts", "push-ups", "streak", "best-set"]);
  assert.deepEqual([...statTileKeys("demo")], ["workouts", "push-ups", "streak", "best-set"]);
});

test("streak is hidden only in account mode", () => {
  assert.equal(showsStreak("account"), false);
  assert.equal(showsStreak("local"), true);
  assert.equal(showsStreak("demo"), true);
});

test("missions: signed-in accounts are locked, checking shows loading, signed-out keeps local missions", () => {
  assert.equal(missionsAccess("signed-in"), "account-locked");
  assert.equal(missionsAccess("loading"), "checking");
  assert.equal(missionsAccess("signed-out"), "local");
  assert.equal(missionsAccess("not-configured"), "local");
});
