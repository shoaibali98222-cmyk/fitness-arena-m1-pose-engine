import { test } from "node:test";
import assert from "node:assert/strict";
import { REWARD_GATE, eligibleWorkouts, isGateOpen, type WorkoutRecord } from "../game/index.ts";

const record: WorkoutRecord = {
  id: "w1", dayKey: "2026-06-14", startedAt: "2026-06-14T09:00:00.000Z", exercise: "pushups", reps: 20, durationSec: 120, xpEarned: 100,
};

test("the reward gate is closed until validation accepts a rule set", () => {
  assert.equal(isGateOpen(REWARD_GATE), false);
  assert.deepEqual(eligibleWorkouts([record]), [], "no Standard record is eligible for rewards while the gate is closed");
});

test("an open gate is the only way records become eligible, and it does not mutate its input", () => {
  const open = { acceptedRulesets: ["m1-test"] };
  const input = [record];
  const out = eligibleWorkouts(input, open);
  assert.equal(out.length, 1);
  assert.notEqual(out, input, "returns a copy");
  assert.equal(input.length, 1);
});
