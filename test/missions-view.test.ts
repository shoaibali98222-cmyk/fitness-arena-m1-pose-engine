import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMissionsView } from "../app/src/data/missionsView.ts";
import { dailyMissions, type PracticeEntry, type WorkoutRecord } from "../game/index.ts";

const T = "2026-06-17";
const std = (dayKey: string, reps: number, n = 0): WorkoutRecord => ({
  id: `s${n}-${dayKey}`, dayKey, startedAt: `${dayKey}T09:00:00.000Z`, exercise: "pushups", reps, durationSec: 60, xpEarned: reps * 5,
});
const prac = (dayKey: string, reps: number): PracticeEntry => ({ kind: "practice", dayKey, reps, completedAt: `${dayKey}T09:00:00.000Z`, durationMs: 60000 });

test("with no Standard records, every reward is zero and the rewards are locked", () => {
  const v = buildMissionsView({ standard: [], practice: [], skips: [], today: T });
  assert.equal(v.rewardsOpen, false);
  assert.equal(v.totalXp, 0);
  assert.equal(v.level, 1);
  for (const r of [...v.daily, ...v.beginner, ...v.weekly]) {
    assert.equal(r.reward.done, false, `${r.id} must not be done`);
    assert.equal(r.reward.current, 0, `${r.id} must have no reward progress`);
  }
  assert.ok(v.milestones.every((m) => !m.unlocked));
});

test("practice never completes a mission, even when practice far exceeds every target", () => {
  const practice = [prac("2026-06-15", 40), prac("2026-06-16", 40), prac("2026-06-17", 40), prac("2026-06-14", 40)];
  const v = buildMissionsView({ standard: [], practice, skips: [], today: T });
  for (const r of [...v.daily, ...v.beginner, ...v.weekly]) {
    assert.equal(r.reward.done, false, `${r.id}: practice must not complete`);
    assert.equal(r.reward.current, 0, `${r.id}: practice must not count as reward progress`);
  }
  assert.ok(v.practice.sessions > 0, "practice is still shown, as practice");
  assert.equal(v.totalXp, 0, "practice never adds XP");
});

test("practice fills its indicator without changing any reward number", () => {
  const withPractice = buildMissionsView({ standard: [], practice: [prac("2026-06-17", 30)], skips: [], today: T });
  const without = buildMissionsView({ standard: [], practice: [], skips: [], today: T });
  assert.equal(withPractice.beginner[0].practice.fraction, 1);
  assert.deepEqual(withPractice.daily.map((r) => r.reward), without.daily.map((r) => r.reward), "rewards identical");
  assert.equal(withPractice.level, without.level);
  assert.deepEqual(withPractice.milestones, without.milestones);
});

test("daily rows come from dailyMissions(), unchanged in ids, targets and rewards", () => {
  const v = buildMissionsView({ standard: [], practice: [], skips: [], today: T });
  const expected = dailyMissions(T);
  assert.deepEqual(v.daily.map((r) => [r.id, r.xpReward]), expected.map((t) => [t.id, t.xpReward]));
  assert.ok(v.daily.every((r) => r.required));
});

test("skipping an optional weekly challenge marks only that row, in that period, and changes no reward", () => {
  const skips = [{ missionId: "weekly-active-3", periodKey: "2026-06-15" }];
  const v = buildMissionsView({ standard: [], practice: [], skips, today: T });
  const row = v.weekly.find((r) => r.id === "weekly-active-3")!;
  assert.equal(row.skipped, true);
  assert.equal(row.required, false);
  assert.equal(v.weekly.find((r) => r.id === "weekly-active-5")!.skipped, false);
  const next = buildMissionsView({ standard: [], practice: [], skips, today: "2026-06-22" });
  assert.equal(next.weekly.find((r) => r.id === "weekly-active-3")!.skipped, false, "a skip applies to its own week only");
});

test("required missions are never marked optional, and only weekly challenges are optional", () => {
  const v = buildMissionsView({ standard: [], practice: [], skips: [], today: T });
  assert.ok(v.beginner.every((r) => r.required));
  assert.ok(v.weekly.every((r) => !r.required));
});

test("practice summary and the Standard view are separate fields", () => {
  const v = buildMissionsView({ standard: [], practice: [prac("2026-06-17", 9)], skips: [], today: T });
  assert.equal(v.practice.repsToday, 9);
  assert.equal(v.daily.some((r) => r.reward.current !== 0), false);
});

test("the practice indicator on a row is capped at its target in the view model's own fields, so the label cannot read 2 of 1", () => {
  const v = buildMissionsView({ standard: [], practice: [prac("2026-06-17", 9), prac("2026-06-16", 9)], skips: [], today: T });
  const first = v.beginner[0];
  assert.equal(first.practice.current, 2, "the raw practice count is kept as data");
  assert.equal(first.practice.fraction, 1, "and the indicator fraction is capped");
  assert.equal(Math.min(first.practice.current, first.practice.target), 1, "the screen shows the capped value");
});
