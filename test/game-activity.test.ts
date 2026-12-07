import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activeDaysThisWeek, bestSetOnDay, currentStreakOf, distinctActiveDays, repsOnDay, sessionsOnDay,
} from "../game/index.ts";

const E = [
  { dayKey: "2026-06-08", reps: 10 }, // Monday
  { dayKey: "2026-06-08", reps: 25 },
  { dayKey: "2026-06-10", reps: 12 }, // Wednesday
  { dayKey: "2026-06-14", reps: 7 },  // Sunday
  { dayKey: "2026-06-17", reps: 99 }, // future relative to 2026-06-15
];

test("reps, best set and session counts are per day", () => {
  assert.equal(repsOnDay(E, "2026-06-08"), 35);
  assert.equal(bestSetOnDay(E, "2026-06-08"), 25);
  assert.equal(sessionsOnDay(E, "2026-06-08"), 2);
  assert.equal(repsOnDay(E, "2026-06-09"), 0);
  assert.equal(bestSetOnDay(E, "2026-06-09"), 0);
});

test("distinct active days only count the days asked for", () => {
  assert.equal(distinctActiveDays(E, ["2026-06-08", "2026-06-10"]), 2);
  assert.equal(distinctActiveDays(E, ["2026-06-09"]), 0);
});

test("active days this week use the Monday-to-Sunday week and ignore future days", () => {
  // today is Monday 15 June 2026: the week is 15 to 21 June. The entries are on 8, 10, 14 and 17 June.
  assert.equal(activeDaysThisWeek(E, "2026-06-15"), 0);
  // today is Sunday 14 June 2026: the week is 8 to 14 June. Active: 8, 10, 14 = 3 days. The 17th is ignored.
  assert.equal(activeDaysThisWeek(E, "2026-06-14"), 3);
});

test("streak counts consecutive days ending today, or yesterday, and ignores future entries", () => {
  const streak = [{ dayKey: "2026-06-12" }, { dayKey: "2026-06-13" }, { dayKey: "2026-06-14" }].map((e) => ({ ...e, reps: 1 }));
  assert.equal(currentStreakOf(streak, "2026-06-14"), 3);
  assert.equal(currentStreakOf(streak, "2026-06-15"), 3, "training today keeps yesterday's streak alive");
  assert.equal(currentStreakOf(streak, "2026-06-16"), 0, "a missed day breaks it");
  assert.equal(currentStreakOf([{ dayKey: "2026-06-20", reps: 1 }], "2026-06-15"), 0, "future entries never count");
});

test("activity arithmetic is pure and does not mutate its input", () => {
  const copy = JSON.stringify(E);
  activeDaysThisWeek(E, "2026-06-14");
  currentStreakOf(E, "2026-06-14");
  assert.equal(JSON.stringify(E), copy);
});
