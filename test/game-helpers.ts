import { addDays, xpForWorkout, type DayKey, type WorkoutRecord } from "../game/index.ts";

let n = 0;
/** A workout on `day` with `reps` reps; `hour` orders several workouts on the same day. */
export function w(day: DayKey, reps: number, hour = 8): WorkoutRecord {
  return { id: `t${++n}`, dayKey: day, startedAt: `${day}T${String(hour).padStart(2, "0")}:00:00.000Z`, exercise: "pushups", reps, durationSec: 60, xpEarned: xpForWorkout(reps) };
}
/** One workout per day on `count` consecutive days ending at `last`. */
export function streak(last: DayKey, count: number, reps = 10): WorkoutRecord[] {
  return Array.from({ length: count }, (_, i) => w(addDays(last, -(count - 1 - i)), reps));
}
