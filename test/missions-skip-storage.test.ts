import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MISSION_SKIPS_KEY, MISSION_SKIPS_VERSION, addSkip, isSkipped, periodKeyFor, readSkips, type Skip,
} from "../app/src/data/missionSkips.ts";
import { BEGINNER_MISSIONS, DAILY_TIER, WEEKLY_CHALLENGES } from "../game/index.ts";

class Mem {
  map = new Map<string, string>();
  failWrites = false;
  getItem(k: string) { return this.map.has(k) ? this.map.get(k)! : null; }
  setItem(k: string, v: string) { if (this.failWrites) throw new Error("QuotaExceededError"); this.map.set(k, v); }
}

test("an empty store reads as no skips", () => {
  const s = new Mem();
  assert.deepEqual(readSkips(s), { status: "ok", skips: [], raw: [] });
});

test("skipping an optional mission is recorded once and is idempotent", () => {
  const s = new Mem();
  assert.deepEqual(addSkip(s, "weekly-active-3", "2026-06-15"), { ok: true, added: true });
  assert.deepEqual(addSkip(s, "weekly-active-3", "2026-06-15"), { ok: true, added: false });
  const read = readSkips(s);
  assert.equal(read.status === "ok" && read.skips.length, 1);
});

test("required missions cannot be skipped: daily, beginner and unknown ids are refused", () => {
  const s = new Mem();
  assert.deepEqual(addSkip(s, "daily-reps-30", "2026-06-15"), { ok: false, reason: "required" }, "daily missions are required");
  assert.deepEqual(addSkip(s, "beginner-first-workout", "onboarding"), { ok: false, reason: "required" }, "beginner missions are required");
  assert.deepEqual(addSkip(s, "not-a-mission", "2026-06-15"), { ok: false, reason: "unknown_mission" });
  assert.equal(s.map.size, 0, "nothing was written");
});

test("a skip is period-specific: it applies to its own week only", () => {
  const s = new Mem();
  addSkip(s, "weekly-active-5", "2026-06-15");
  const read = readSkips(s);
  assert.ok(read.status === "ok");
  if (read.status !== "ok") return;
  assert.equal(isSkipped(read.skips, "weekly-active-5", "2026-06-15"), true);
  assert.equal(isSkipped(read.skips, "weekly-active-5", "2026-06-22"), false, "next week is not skipped");
});

test("invalid period keys are refused and never stored", () => {
  const s = new Mem();
  for (const bad of ["", "2026-02-31", "yesterday", "2026-6-1", "onboarding "]) {
    assert.deepEqual(addSkip(s, "weekly-active-3", bad), { ok: false, reason: "invalid_period" }, bad);
  }
  assert.equal(s.map.size, 0);
});

test("corrupt, unsupported and malformed stored skips are ignored or refused, never shown as skipped", () => {
  const corrupt = new Mem();
  corrupt.map.set(MISSION_SKIPS_KEY, "{not json");
  assert.equal(readSkips(corrupt).status, "corrupt");
  assert.deepEqual(addSkip(corrupt, "weekly-active-3", "2026-06-15"), { ok: false, reason: "corrupt" });
  assert.equal(corrupt.map.get(MISSION_SKIPS_KEY), "{not json", "corrupt data is left untouched");

  const future = new Mem();
  future.map.set(MISSION_SKIPS_KEY, JSON.stringify({ version: MISSION_SKIPS_VERSION + 1, skips: [] }));
  assert.equal(readSkips(future).status, "unsupported");

  const mixed = new Mem();
  mixed.map.set(MISSION_SKIPS_KEY, JSON.stringify({
    version: 1,
    skips: [{ missionId: "weekly-active-3", periodKey: "2026-06-15" }, { missionId: "x", periodKey: "bad" }, "junk", { missionId: "weekly-active-3", periodKey: "2026-06-15" }],
  }));
  const r = readSkips(mixed);
  assert.ok(r.status === "ok");
  if (r.status === "ok") assert.equal(r.skips.length, 1, "malformed and duplicate entries are dropped");
});

test("a failed write reports the failure and changes nothing", () => {
  const s = new Mem();
  s.failWrites = true;
  assert.deepEqual(addSkip(s, "weekly-active-3", "2026-06-15"), { ok: false, reason: "write_failed" });
  assert.equal(s.map.size, 0);
});

test("unavailable storage is reported, not thrown", () => {
  assert.deepEqual(addSkip(null, "weekly-active-3", "2026-06-15"), { ok: false, reason: "unavailable" });
  assert.deepEqual(readSkips(null), { status: "unavailable" });
});

test("period keys: the one-time beginner mission uses 'onboarding'; weekly items use the Monday of the week", () => {
  assert.equal(periodKeyFor(BEGINNER_MISSIONS[0], "2026-06-17"), "onboarding");
  assert.equal(periodKeyFor(BEGINNER_MISSIONS[1], "2026-06-17"), "2026-06-15");
  assert.equal(periodKeyFor(WEEKLY_CHALLENGES[2], "2026-06-21"), "2026-06-15");
});

test("optional set is exactly the weekly challenges, and daily targets keep their required tier", () => {
  assert.deepEqual(WEEKLY_CHALLENGES.map((m) => m.id).sort(), ["weekly-active-3", "weekly-active-5", "weekly-streak-7"]);
  assert.ok(Object.keys(DAILY_TIER).every((id) => !WEEKLY_CHALLENGES.some((w) => w.id === id)));
});

test("skips carry no reward fields", () => {
  const s = new Mem();
  addSkip(s, "weekly-active-3", "2026-06-15");
  const stored = JSON.parse(s.map.get(MISSION_SKIPS_KEY)!) as { skips: Skip[] };
  for (const entry of stored.skips) assert.deepEqual(Object.keys(entry).sort(), ["missionId", "periodKey"]);
});
