import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, dayKeyOf, daysBetween, isDayKey, lastNDays, weekdayIndex } from "../game/index.ts";

test("addDays crosses months, years and leap days", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2027-01-01", -1), "2026-12-31");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(addDays("2027-02-28", 1), "2027-03-01");
  assert.equal(addDays("2026-03-08", 0), "2026-03-08");
});

test("daysBetween and lastNDays", () => {
  assert.equal(daysBetween("2026-12-01", "2026-12-05"), 4);
  assert.equal(daysBetween("2026-12-05", "2026-12-01"), -4);
  assert.deepEqual(lastNDays("2027-01-02", 4), ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
});

test("weekdayIndex: 2026-12-05 is a Saturday", () => {
  assert.equal(weekdayIndex("2026-12-05"), 6);
  assert.equal(weekdayIndex("2026-12-06"), 0);
});

test("isDayKey rejects malformed and impossible dates", () => {
  assert.equal(isDayKey("2026-12-05"), true);
  for (const bad of ["2026-02-31", "2026-13-01", "26-12-05", "2026-1-5", "", "today"]) assert.equal(isDayKey(bad), false, bad);
});

test("dayKeyOf uses the local calendar day", () => {
  assert.equal(dayKeyOf(new Date(2026, 11, 5, 23, 59)), "2026-12-05");
  assert.equal(dayKeyOf(new Date(2026, 11, 5, 0, 0)), "2026-12-05");
});
