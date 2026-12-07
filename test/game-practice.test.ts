import { test } from "node:test";
import assert from "node:assert/strict";
import { practiceSummary, type PracticeEntry } from "../game/index.ts";
import { betaToPractice } from "../app/src/data/betaPractice.ts";
import type { BetaWorkoutRecord } from "../app/src/workout/betaHistory.ts";

const P = (dayKey: string, reps: number): PracticeEntry => ({ kind: "practice", dayKey, reps, completedAt: `${dayKey}T10:00:00.000Z`, durationMs: 60000 });

test("practice summary counts sessions, reps, best set, active days and practice streak", () => {
  const entries = [P("2026-06-08", 10), P("2026-06-08", 25), P("2026-06-14", 7), P("2026-06-15", 12)];
  const s = practiceSummary(entries, "2026-06-15");
  assert.equal(s.sessions, 4);
  assert.equal(s.repsToday, 12);
  assert.equal(s.bestSetToday, 12);
  assert.equal(s.activeDaysThisWeek, 1, "only 15 June is in the week of 15 June");
  assert.equal(s.practiceStreak, 2, "Sunday 14 June and Monday 15 June are consecutive practice days");
});

test("practice summary never contains reward fields", () => {
  const s = practiceSummary([P("2026-06-15", 30)], "2026-06-15") as unknown as Record<string, unknown>;
  for (const forbidden of ["xp", "xpEarned", "done", "completed", "reward", "unlocked", "xpReward"]) {
    assert.equal(forbidden in s, false, `practice summary must not expose ${forbidden}`);
  }
});

test("future practice is ignored", () => {
  assert.equal(practiceSummary([P("2026-06-20", 50)], "2026-06-15").sessions, 0);
});

test("Beta history converts to typed practice entries without changing the stored records", () => {
  const records: BetaWorkoutRecord[] = [
    { id: "b1", completedAt: new Date(2026, 5, 15, 9, 0).toISOString(), exercise: "pushups", mode: "beta", reps: 14, durationMs: 90000, recordVersion: 1 },
    { id: "b2", completedAt: "not a date", exercise: "pushups", mode: "beta", reps: 9, durationMs: 1000, recordVersion: 1 },
  ];
  const before = JSON.stringify(records);
  const out = betaToPractice(records);
  assert.equal(out.length, 1, "unreadable times are skipped");
  assert.equal(out[0].kind, "practice");
  assert.equal(out[0].dayKey, "2026-06-15");
  assert.equal(out[0].reps, 14);
  assert.equal(JSON.stringify(records), before, "the Beta records are not modified");
});

test("converted practice entries carry no xpEarned, no id and no reward fields", () => {
  const out = betaToPractice([{ id: "b1", completedAt: new Date(2026, 5, 15, 9).toISOString(), exercise: "pushups", mode: "beta", reps: 3, durationMs: 1, recordVersion: 1 }]);
  for (const forbidden of ["xpEarned", "id", "xpReward", "done"]) assert.equal(forbidden in out[0], false, forbidden);
});
