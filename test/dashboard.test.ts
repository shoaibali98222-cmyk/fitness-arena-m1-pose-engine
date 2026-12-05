import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDashboard, dayKeyOf, xpForWorkout, type ProgressSnapshot } from "../game/index.ts";
import { createMockSnapshot, mulberry32 } from "../app/src/data/mockData.ts";
import { MockProgressRepository } from "../app/src/data/mockRepository.ts";
import { w } from "./game-helpers.ts";

const NOW = new Date(2026, 11, 5, 14, 30); // Sat 5 Dec 2026, 14:30 local

test("PRNG is deterministic", () => {
  const a = mulberry32(7), b = mulberry32(7);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
});

test("mock snapshot is deterministic for a given moment", () => {
  assert.deepEqual(createMockSnapshot(NOW), createMockSnapshot(new Date(NOW)));
});

test("mock snapshot invariants hold at awkward times and dates (midnight, late night, year rollover, DST weeks)", () => {
  const moments = [new Date(2026, 11, 5, 0, 10), new Date(2026, 11, 5, 3, 0), new Date(2026, 11, 5, 23, 59),
    new Date(2027, 0, 1, 9, 0), new Date(2026, 2, 8, 12, 0), new Date(2026, 9, 25, 12, 0), new Date(2028, 1, 29, 12, 0)];
  for (const now of moments) {
    const s = createMockSnapshot(now), today = dayKeyOf(now);
    assert.equal(new Set(s.workouts.map((x) => x.id)).size, s.workouts.length, "unique ids");
    assert.ok(s.workouts.every((x) => x.dayKey <= today && x.reps >= 5 && x.durationSec > 0));
    const todays = s.workouts.filter((x) => x.dayKey === today);
    assert.equal(todays.length, 1); assert.equal(todays[0].reps, 15);
    const started = new Date(todays[0].startedAt);
    assert.ok(started.getTime() <= now.getTime(), `started in the future at ${now.toString()}`);
    assert.equal(dayKeyOf(started), today, "today's workout starts on today's local date");
    const d = buildDashboard(s, now);
    assert.equal(d.stats.currentStreak, 6); assert.equal(d.stats.trainedToday, true);
  }
});

test("dashboard view-model for the mock user", () => {
  const snap = createMockSnapshot(NOW);
  const d = buildDashboard(snap, NOW);
  const workoutXp = snap.workouts.reduce((a, x) => a + xpForWorkout(x.reps), 0);
  assert.equal(d.level.totalXp, workoutXp + 180);
  assert.ok(d.level.fraction >= 0 && d.level.fraction < 1);
  assert.equal(d.profile.displayName, "Demo Athlete");

  assert.equal(d.missions.length, 3);
  const [vol, set, sessions] = d.missions;
  assert.equal(set.done, true, "15 reps satisfies every 'strong set' variant");
  assert.equal(vol.done, false); assert.equal(sessions.done, false);
  assert.equal(d.missionsDone, 1);
  assert.equal(sessions.current, 1);

  assert.equal(d.recent.length, 4);
  assert.equal(d.recent[0].workout.dayKey, d.today);
  const times = d.recent.map((r) => r.workout.startedAt);
  assert.deepEqual([...times].sort().reverse(), times, "newest first");
  assert.ok(d.recent.every((r) => r.xp === xpForWorkout(r.workout.reps)));

  assert.ok(d.achievements.unlockedCount > 0 && d.achievements.unlockedCount < d.achievements.total);
  assert.ok(d.achievements.recent.length <= 3 && d.achievements.recent.every((a) => a.unlocked));
  const dates = d.achievements.recent.map((a) => a.unlockedOn!);
  assert.deepEqual([...dates].sort().reverse(), dates, "most recently earned first");
  assert.ok(d.achievements.next.length === 2 && d.achievements.next.every((a) => !a.unlocked));
  assert.ok(d.achievements.next[0].progress >= d.achievements.next[1].progress, "closest milestone first");

  assert.equal(d.stats.last7.length, 7); assert.deepEqual(d.weeklyRank, { position: 14, total: 248 });
});

test("a brand-new user gets a sane, empty dashboard", () => {
  const empty: ProgressSnapshot = { profile: { id: "u", displayName: "New User", handle: "new", memberSince: "2026-12-05" }, workouts: [], bonusXp: 0, weeklyRank: null };
  const d = buildDashboard(empty, NOW);
  assert.equal(d.level.level, 1); assert.equal(d.level.totalXp, 0); assert.equal(d.level.fraction, 0);
  assert.equal(d.stats.totalWorkouts, 0); assert.equal(d.stats.currentStreak, 0);
  assert.equal(d.missionsDone, 0); assert.equal(d.missions.length, 3);
  assert.equal(d.achievements.unlockedCount, 0); assert.equal(d.achievements.recent.length, 0);
  assert.equal(d.achievements.next.length, 2); assert.equal(d.recent.length, 0); assert.equal(d.weeklyRank, null);
});

test("future-dated workouts and negative bonus XP never inflate the dashboard", () => {
  const snap: ProgressSnapshot = { profile: createMockSnapshot(NOW).profile, workouts: [w("2026-12-05", 10), w("2026-12-09", 500)], bonusXp: -100, weeklyRank: null };
  const d = buildDashboard(snap, NOW);
  assert.equal(d.level.totalXp, 50); assert.equal(d.stats.totalReps, 10); assert.equal(d.recent.length, 1);
});

test("the mock repository resolves the snapshot for its clock", async () => {
  const repo = new MockProgressRepository({ clock: () => NOW, latencyMs: 0 });
  assert.deepEqual(await repo.load(), createMockSnapshot(NOW));
});
