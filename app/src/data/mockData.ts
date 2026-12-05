import { addDays, dayKeyOf, xpForWorkout, type DayKey, type ProgressSnapshot, type WorkoutRecord } from "../game.ts";

/** Small deterministic PRNG, so the demo history is identical on every load and in every test. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const localTime = (day: DayKey, hour: number, minute: number): Date => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d, hour, minute);
};

const HISTORY_DAYS = 45;

/**
 * DEMO ONLY. Sample progress for design review: ~45 days of push-up history ending today, relative to `now`.
 * Never used for a real user: the app shows it only in development, behind ?demo=1, with a visible demo label.
 * Fixed on purpose: a 6-day current streak (the day before it is a rest day) and a single 15-rep
 * workout today, so the dashboard shows completed, in-progress and locked states.
 */
export function createMockSnapshot(now: Date): ProgressSnapshot {
  const today = dayKeyOf(now);
  const rand = mulberry32(20260115);
  const workouts: WorkoutRecord[] = [];
  const duration = (reps: number) => Math.round(reps * 2.6 + 25);

  for (let i = HISTORY_DAYS - 1; i >= 0; i--) {
    const day = addDays(today, -i);
    // Always draw the same four numbers per day so changing one rule never reshuffles the rest.
    const [r1, r2, r3, r4] = [rand(), rand(), rand(), rand()];
    const inCurrentStreak = i <= 5;
    const isRestDay = i === 6;
    if (!inCurrentStreak && (isRestDay || r1 > 0.62)) continue;

    if (i === 0) {
      // Today: one 15-rep workout, started this morning (never in the future).
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const startMs = Math.max(startOfToday, Math.min(localTime(day, 7, 15).getTime(), now.getTime() - 45 * 60_000));
      workouts.push({ id: `demo-${day}-1`, dayKey: day, startedAt: new Date(startMs).toISOString(), exercise: "pushups", reps: 15, durationSec: duration(15), xpEarned: xpForWorkout(15) });
      continue;
    }

    const progress = (HISTORY_DAYS - 1 - i) / (HISTORY_DAYS - 1); // 0 = oldest, 1 = today
    const reps = Math.max(6, Math.round(9 + progress * 7 + (r2 - 0.5) * 6));
    const start = localTime(day, 6 + Math.floor(r3 * 13), Math.floor(r3 * 600) % 60);
    workouts.push({ id: `demo-${day}-1`, dayKey: day, startedAt: start.toISOString(), exercise: "pushups", reps, durationSec: duration(reps), xpEarned: xpForWorkout(reps) });
    if (r4 > 0.88) {
      const extra = Math.max(5, Math.round(reps * 0.6));
      const later = new Date(start.getTime() + 4 * 3_600_000);
      workouts.push({ id: `demo-${day}-2`, dayKey: day, startedAt: later.toISOString(), exercise: "pushups", reps: extra, durationSec: duration(extra), xpEarned: xpForWorkout(extra) });
    }
  }

  return {
    profile: { id: "demo-user", displayName: "Demo Athlete", handle: "demo", memberSince: addDays(today, -60) },
    workouts,
    bonusXp: 180,
    weeklyRank: { position: 14, total: 248 },
  };
}
