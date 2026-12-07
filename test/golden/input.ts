/**
 * Deterministic inputs for the golden regression fixtures. Shared by the capture script and the regression test,
 * so both always use the same data. Records use day-key strings and fixed UTC instants, so the output does not
 * depend on the machine's timezone. The "now" is local noon, which keeps the local day key stable everywhere.
 */
import { addDays, buildWorkoutRecord, xpForWorkout, type ProgressSnapshot, type WorkoutRecord } from "../../game/index.ts";

export const GOLDEN_NOW = new Date(2026, 5, 15, 12, 0, 0); // 15 June 2026, local noon
export const GOLDEN_START_DAY = "2026-01-01";
export const GOLDEN_DAY_COUNT = 365;

/** Small deterministic PRNG (mulberry32), so the fixture data never changes. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A fixed workout history covering March to June 2026, including streaks, gaps, multi-session days and a set of rep counts. */
export function goldenWorkouts(): WorkoutRecord[] {
  const rand = rng(20260615);
  const out: WorkoutRecord[] = [];
  let day = "2026-03-01";
  let n = 0;
  while (day <= "2026-06-15") {
    const roll = rand();
    if (roll < 0.55) {
      const sessions = rand() < 0.2 ? 2 : 1;
      for (let s = 0; s < sessions; s++) {
        const reps = 5 + Math.floor(rand() * 31);
        const durationSec = 40 + Math.floor(rand() * 240);
        const hour = 7 + s * 9 + Math.floor(rand() * 2);
        const startedAt = `${day}T${String(hour).padStart(2, "0")}:15:00.000Z`;
        out.push({
          ...buildWorkoutRecord({ id: `g-${++n}`, startedAt: new Date(startedAt), reps, durationSec }),
          dayKey: day,
          startedAt,
        });
      }
    }
    day = addDays(day, 1);
  }
  return out;
}

export function goldenSnapshot(): ProgressSnapshot {
  return {
    profile: { id: "golden", displayName: "Golden", handle: "golden", memberSince: "2026-03-01" },
    workouts: goldenWorkouts(),
    bonusXp: 180,
    weeklyRank: null,
  };
}

/** Every day in the fixture range, in order. */
export function goldenDays(): string[] {
  const days: string[] = [];
  let d = GOLDEN_START_DAY;
  for (let i = 0; i < GOLDEN_DAY_COUNT; i++) {
    days.push(d);
    d = addDays(d, 1);
  }
  return days;
}

export { xpForWorkout };
