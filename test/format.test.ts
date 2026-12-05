import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDashboard, type ProgressSnapshot } from "../game/index.ts";
import { firstName, formatDayLabel, formatDuration, formatNumber, formatTime, greetingForHour, heroSummary, initials, plural, weekdayShort } from "../app/src/lib/format.ts";
import { createMockSnapshot } from "../app/src/data/mockData.ts";
import { streak, w } from "./game-helpers.ts";

const NOW = new Date(2026, 11, 5, 14, 30);
const profile = createMockSnapshot(NOW).profile;
const dash = (workouts: ProgressSnapshot["workouts"]) => buildDashboard({ profile, workouts, bonusXp: 0, weeklyRank: null }, NOW);

test("greeting changes at 05:00, 12:00 and 17:00", () => {
  assert.deepEqual([0, 4, 5, 11, 12, 16, 17, 23].map(greetingForHour),
    ["Good evening", "Good evening", "Good morning", "Good morning", "Good afternoon", "Good afternoon", "Good evening", "Good evening"]);
});

test("names and initials", () => {
  assert.equal(firstName("Alex Morgan"), "Alex"); assert.equal(firstName("   "), "there"); assert.equal(firstName("Cher"), "Cher");
  assert.equal(initials("Alex Morgan"), "AM"); assert.equal(initials("Mary Jane Watson"), "MW"); assert.equal(initials("cher"), "C"); assert.equal(initials(" "), "?");
});

test("numbers, plurals, durations", () => {
  assert.equal(formatNumber(1892), "1,892"); assert.equal(formatNumber(0), "0");
  assert.equal(plural(1, "mission"), "mission"); assert.equal(plural(2, "mission"), "missions"); assert.equal(plural(0, "day"), "days");
  assert.deepEqual([56, 0, 59.6, 600, 3725].map(formatDuration), ["0:56", "0:00", "1:00", "10:00", "1:02:05"]);
});

test("day labels", () => {
  assert.equal(formatDayLabel("2026-12-05", "2026-12-05"), "Today");
  assert.equal(formatDayLabel("2026-12-04", "2026-12-05"), "Yesterday");
  assert.equal(formatDayLabel("2026-12-02", "2026-12-05"), "Wed 2 Dec");
  assert.equal(formatDayLabel("2026-01-09", "2026-12-05"), "Fri 9 Jan");
  assert.equal(weekdayShort("2026-12-05"), "Sat");
});

test("time formatting looks like a clock time", () => {
  assert.match(formatTime(new Date(2026, 11, 5, 7, 15).toISOString()), /^\d{1,2}:\d{2}\s?(AM|PM)$/);
});

test("hero summary covers every situation", () => {
  assert.equal(heroSummary(dash([])), "Start your first workout to earn XP.");
  assert.equal(heroSummary(dash([w("2026-12-05", 15)])), "15 push-ups today · 2 missions left");
  assert.match(heroSummary(dash([w("2026-12-05", 30), w("2026-12-05", 30, 18)])), /^60 push-ups today · all missions complete$/);
  assert.equal(heroSummary(dash([w("2026-12-04", 10)])), "Train today to keep your 1-day streak.");
  assert.equal(heroSummary(dash(streak("2026-12-04", 5))), "Train today to keep your 5-day streak.");
  assert.equal(heroSummary(dash([w("2026-11-20", 10)])), "3 daily missions are waiting.");
});
