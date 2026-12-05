import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDashboard, buildWorkoutRecord, dayKeyOf, type WorkoutRecord } from "../game/index.ts";
import { LocalProgressRepository } from "../app/src/data/localRepository.ts";
import { LocalWorkoutStore, WORKOUTS_STORAGE_KEY, parseWorkoutRecords, type KeyValueStorage } from "../app/src/data/workoutStorage.ts";

const NOW = new Date(2026, 11, 5, 14, 30); // Sat 5 Dec 2026, 14:30 local

/** In-memory stand-in for window.localStorage. */
class MemoryStorage implements KeyValueStorage {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.has(k) ? this.map.get(k)! : null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
}
class FullStorage extends MemoryStorage {
  setItem(): void { throw new Error("QuotaExceededError"); }
}

const record = (id: string, reps: number, startedAt = new Date(2026, 11, 5, 9, 0)): WorkoutRecord =>
  buildWorkoutRecord({ id, startedAt, reps, durationSec: 90 });

test("a brand-new user gets the genuine first-day state from real storage", async () => {
  const repo = new LocalProgressRepository(new LocalWorkoutStore(new MemoryStorage()), () => NOW);
  const d = buildDashboard(await repo.load(), NOW);
  assert.equal(d.level.level, 1); assert.equal(d.level.totalXp, 0); assert.equal(d.level.fraction, 0);
  assert.equal(d.stats.totalWorkouts, 0); assert.equal(d.stats.totalReps, 0); assert.equal(d.stats.bestSet, 0);
  assert.equal(d.stats.currentStreak, 0); assert.equal(d.stats.repsThisWeek, 0);
  assert.equal(d.missionsDone, 0); assert.equal(d.achievements.unlockedCount, 0);
  assert.equal(d.recent.length, 0);
  assert.notEqual(d.profile.displayName, "Demo Athlete", "real users never see demo identity");
});

test("buildWorkoutRecord stores the date, reps, duration and XP earned", () => {
  const r = buildWorkoutRecord({ id: "a", startedAt: new Date(2026, 11, 5, 9, 0), reps: 12, durationSec: 61.4 });
  assert.equal(r.dayKey, "2026-12-05"); assert.equal(r.exercise, "pushups");
  assert.equal(r.reps, 12); assert.equal(r.durationSec, 61); assert.equal(r.xpEarned, 60);
  assert.equal(dayKeyOf(new Date(r.startedAt)), r.dayKey);
});

test("an empty or invalid session can never be saved as progress", () => {
  assert.throws(() => buildWorkoutRecord({ id: "a", startedAt: NOW, reps: 0, durationSec: 30 }));
  assert.throws(() => buildWorkoutRecord({ id: "a", startedAt: NOW, reps: 2.5, durationSec: 30 }));
  assert.throws(() => buildWorkoutRecord({ id: "a", startedAt: new Date("nope"), reps: 5, durationSec: 30 }));
});

test("saved workouts survive a reload and drive the dashboard", async () => {
  const storage = new MemoryStorage();
  new LocalWorkoutStore(storage).save(record("w1", 10, new Date(2026, 11, 4, 9, 0)));
  new LocalWorkoutStore(storage).save(record("w2", 15));
  // A brand-new store on the same storage simulates a page reload.
  const repo = new LocalProgressRepository(new LocalWorkoutStore(storage), () => NOW);
  const d = buildDashboard(await repo.load(), NOW);
  assert.equal(d.stats.totalWorkouts, 2); assert.equal(d.stats.totalReps, 25);
  assert.equal(d.stats.currentStreak, 2); assert.equal(d.level.totalXp, 125);
  assert.equal(d.stats.repsThisWeek, 25); assert.equal(d.missionsDone, 1);
});

test("saving the same id again replaces the record instead of double counting", () => {
  const store = new LocalWorkoutStore(new MemoryStorage());
  store.save(record("same", 10));
  store.save(record("same", 12));
  assert.equal(store.list().length, 1); assert.equal(store.list()[0].reps, 12);
});

test("corrupt or hand-edited data is ignored, never shown as progress", () => {
  const storage = new MemoryStorage();
  storage.setItem(WORKOUTS_STORAGE_KEY, "{not json");
  assert.deepEqual(new LocalWorkoutStore(storage).list(), []);

  const good = record("ok", 10);
  const junk = [
    null, "x", { ...good, id: "" }, { ...good, id: "dup" }, { ...good, id: "dup" },
    { ...good, id: "bad-day", dayKey: "2026-02-31" }, { ...good, id: "bad-reps", reps: -5 },
    { ...good, id: "float-reps", reps: 2.5 }, { ...good, id: "bad-ex", exercise: "squats" },
    { ...good, id: "bad-xp", xpEarned: "lots" }, { ...good, id: "bad-time", startedAt: "soon" },
  ];
  storage.setItem(WORKOUTS_STORAGE_KEY, JSON.stringify({ version: 1, workouts: [good, ...junk] }));
  const kept = new LocalWorkoutStore(storage).list().map((w) => w.id);
  assert.deepEqual(kept, ["ok", "dup"]);
  assert.deepEqual(parseWorkoutRecords("not an array"), []);
});

test("unavailable or full storage degrades gracefully", async () => {
  assert.deepEqual(new LocalWorkoutStore(null).list(), []);
  assert.equal(new LocalWorkoutStore(null).save(record("x", 5)), false);
  assert.equal(new LocalWorkoutStore(new FullStorage()).save(record("y", 5)), false, "a refused write is reported, not thrown");
  const repo = new LocalProgressRepository(new LocalWorkoutStore(null), () => NOW);
  assert.equal((await repo.load()).workouts.length, 0);
});

test("the real repository never returns demo data", async () => {
  const storage = new MemoryStorage();
  const repo = new LocalProgressRepository(new LocalWorkoutStore(storage), () => NOW);
  const snap = await repo.load();
  assert.ok(snap.workouts.every((w) => !w.id.startsWith("demo-")));
  assert.equal(snap.bonusXp, 0); assert.equal(snap.weeklyRank, null);
});
