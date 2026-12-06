import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BETA_HISTORY_KEY, MAX_BETA_RECORDS, WARN_BETA_RECORDS, appendBetaWorkout, buildBetaExport, clearBetaHistory,
  describeSave, limitState, newestFirst, readBetaHistory, type BetaStorage,
} from "../app/src/workout/betaHistory.ts";

class Fake implements BetaStorage {
  data = new Map<string, string>();
  failWith: unknown = null;
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { if (this.failWith) throw this.failWith; this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
}
let n = 0;
const id = () => `id-${++n}`;
const at = (i: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, i));
const add = (s: BetaStorage | null, reps = 10, i = 0) => appendBetaWorkout(s, { reps, activeMs: 61_234 }, at(i), id);

test("a valid workout is saved once with the expected fields, under its own key", () => {
  const s = new Fake();
  const r = add(s, 12, 5);
  assert.deepEqual(r, { ok: true, count: 1, nearLimit: false });
  assert.deepEqual([...s.data.keys()], [BETA_HISTORY_KEY]);
  assert.notEqual(BETA_HISTORY_KEY, "fitness-arena:workouts:v1", "separate from normal progress");
  const read = readBetaHistory(s);
  assert.equal(read.status, "ok");
  if (read.status !== "ok") return;
  const rec = read.records[0];
  assert.equal(rec.reps, 12);
  assert.equal(rec.exercise, "pushups");
  assert.equal(rec.mode, "beta");
  assert.equal(rec.durationMs, 61_234);
  assert.equal(rec.completedAt, at(5).toISOString());
  assert.equal(rec.recordVersion, 1);
  assert.equal(JSON.parse(s.data.get(BETA_HISTORY_KEY)!).version, 1);
  assert.ok(!("xpEarned" in rec), "Beta records carry no XP");
});

test("zero-rep and invalid workouts are never written", () => {
  const s = new Fake();
  assert.deepEqual(add(s, 0), { ok: false, reason: "empty" });
  assert.deepEqual(appendBetaWorkout(s, { reps: 5, activeMs: -1 }, at(0), id), { ok: false, reason: "invalid" });
  assert.deepEqual(appendBetaWorkout(s, { reps: 5, activeMs: NaN }, at(0), id), { ok: false, reason: "invalid" });
  assert.equal(s.data.size, 0);
});

test("ids are unique: two saves make two records, and a repeated id is never stored twice", () => {
  const s = new Fake();
  add(s, 1, 1);
  add(s, 2, 2);
  const read = readBetaHistory(s);
  assert.equal(read.status === "ok" && new Set(read.records.map((r) => r.id)).size, 2);
  const stuck = appendBetaWorkout(s, { reps: 3, activeMs: 1 }, at(3), () => "id-same");
  assert.equal(stuck.ok, true);
  const again = appendBetaWorkout(s, { reps: 3, activeMs: 1 }, at(4), () => "id-same");
  assert.deepEqual(again, { ok: false, reason: "write_failed" }, "a colliding id is refused, not duplicated");
  assert.equal(readBetaHistory(s).status === "ok" && (readBetaHistory(s) as { records: unknown[] }).records.length, 3);
});

test("the limit: warns from 80, refuses at 100, and never deletes older records", () => {
  const s = new Fake();
  for (let i = 1; i < WARN_BETA_RECORDS; i++) assert.equal((add(s, 1, i) as { nearLimit: boolean }).nearLimit, false);
  assert.equal((add(s, 1, 80) as { nearLimit: boolean }).nearLimit, true);
  for (let i = WARN_BETA_RECORDS + 1; i <= MAX_BETA_RECORDS; i++) assert.equal(add(s, 1, i).ok, true);
  const before = s.data.get(BETA_HISTORY_KEY);
  assert.deepEqual(add(s, 9, 200), { ok: false, reason: "full" });
  assert.equal(s.data.get(BETA_HISTORY_KEY), before, "nothing changed or dropped");
  assert.equal(limitState(79), "ok");
  assert.equal(limitState(80), "near");
  assert.equal(limitState(100), "full");
});

test("storage failures return a result and keep existing records", () => {
  const s = new Fake();
  add(s, 4, 1);
  const before = s.data.get(BETA_HISTORY_KEY);
  s.failWith = Object.assign(new Error("full"), { name: "QuotaExceededError" });
  assert.deepEqual(add(s, 5, 2), { ok: false, reason: "quota" });
  s.failWith = new Error("nope");
  assert.deepEqual(add(s, 5, 3), { ok: false, reason: "write_failed" });
  assert.equal(s.data.get(BETA_HISTORY_KEY), before);
  assert.deepEqual(add(null, 5, 4), { ok: false, reason: "unavailable" });
  const throwing: BetaStorage = { getItem() { throw new Error("blocked"); }, setItem() {}, removeItem() {} };
  assert.deepEqual(add(throwing, 5, 5), { ok: false, reason: "unavailable" });
});

test("corrupt or newer-version data is never overwritten; bad entries inside good data are kept", () => {
  const s = new Fake();
  s.data.set(BETA_HISTORY_KEY, "{not json");
  assert.deepEqual(add(s), { ok: false, reason: "corrupt" });
  assert.equal(s.data.get(BETA_HISTORY_KEY), "{not json");
  s.data.set(BETA_HISTORY_KEY, JSON.stringify({ version: 2, workouts: [] }));
  assert.deepEqual(add(s), { ok: false, reason: "unsupported" });
  s.data.set(BETA_HISTORY_KEY, JSON.stringify({ version: 1, workouts: [{ junk: true }] }));
  assert.equal(add(s, 3, 1).ok, true);
  const raw = JSON.parse(s.data.get(BETA_HISTORY_KEY)!);
  assert.equal(raw.workouts.length, 2);
  assert.deepEqual(raw.workouts[0], { junk: true }, "the unreadable entry is preserved");
  const read = readBetaHistory(s);
  assert.equal(read.status === "ok" && read.unreadable, 1);
});

test("history lists newest first; export is valid, versioned JSON with a timestamp", () => {
  const s = new Fake();
  add(s, 1, 1);
  add(s, 2, 3);
  add(s, 3, 2);
  const read = readBetaHistory(s);
  assert.equal(read.status, "ok");
  if (read.status !== "ok") return;
  assert.deepEqual(newestFirst(read.records).map((r) => r.reps), [2, 3, 1]);
  const exp = buildBetaExport(read, new Date("2026-02-03T04:05:06Z"));
  assert.equal(exp.ok, true);
  if (!exp.ok) return;
  const doc = JSON.parse(exp.json);
  assert.equal(doc.schema, "fitness-arena.beta-workout-history");
  assert.equal(doc.schemaVersion, 1);
  assert.equal(doc.exportedAt, "2026-02-03T04:05:06.000Z");
  assert.equal(doc.count, 3);
  assert.equal(doc.workouts.length, 3);
  assert.equal(exp.filename, "fitness-arena-beta-history-2026-02-03.json");
  assert.deepEqual(buildBetaExport({ status: "corrupt" }, new Date()), { ok: false, reason: "corrupt" });
});

test("clear removes only the Beta key", () => {
  const s = new Fake();
  s.data.set("fitness-arena:workouts:v1", "progress");
  add(s);
  assert.equal(clearBetaHistory(s), true);
  assert.equal(s.data.get("fitness-arena:workouts:v1"), "progress");
  assert.equal(s.data.has(BETA_HISTORY_KEY), false);
});

test("messages: saved, near limit, full, and silence for an empty workout", () => {
  assert.equal(describeSave({ ok: true, count: 3, nearLimit: false })?.tone, "success");
  assert.equal(describeSave({ ok: true, count: 85, nearLimit: true })?.tone, "warning");
  assert.match(describeSave({ ok: false, reason: "full" })!.text, /Export or clear/);
  assert.equal(describeSave({ ok: false, reason: "empty" }), null);
  assert.equal(describeSave(null), null);
});

test("saving is wired only into the Finish handler, and never into progress, XP or the dashboard data", () => {
  const live = readFileSync(new URL("../app/src/pages/WorkoutLive.tsx", import.meta.url), "utf8");
  assert.equal([...live.matchAll(/saveBetaSummary\(/g)].length, 1, "exactly one save call");
  assert.match(live, /const handleFinish = \(\) => \{[\s\S]*?workout\.finish\(\)[\s\S]*?saveBetaSummary\(summary\)/);
  const store = readFileSync(new URL("../app/src/workout/betaHistory.ts", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(store, /xpEarned|LocalWorkoutStore|LocalProgressRepository|buildWorkoutRecord|fitness-arena:workouts:v1/);
  assert.match(store, /fitness-arena:beta-workouts:v1/);
});
