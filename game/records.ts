import { dayKeyOf } from "./dates.ts";
import { xpForWorkout } from "./levels.ts";
import type { WorkoutRecord } from "./types.ts";

export interface CompletedWorkoutInput {
  id: string;
  /** When the session started (local time decides the calendar day). */
  startedAt: Date;
  reps: number;
  durationSec: number;
}

/**
 * Builds the record for a workout that was actually completed. Throws for a session with no
 * push-ups, so an abandoned or empty session can never be saved as progress.
 */
export function buildWorkoutRecord(input: CompletedWorkoutInput): WorkoutRecord {
  if (!Number.isInteger(input.reps) || input.reps < 1) throw new Error("A completed workout needs at least one push-up.");
  if (!Number.isFinite(input.durationSec) || input.durationSec < 0) throw new Error("Workout duration must be a non-negative number.");
  if (Number.isNaN(input.startedAt.getTime())) throw new Error("Workout start time is invalid.");
  return {
    id: input.id,
    dayKey: dayKeyOf(input.startedAt),
    startedAt: input.startedAt.toISOString(),
    exercise: "pushups",
    reps: input.reps,
    durationSec: Math.round(input.durationSec),
    xpEarned: xpForWorkout(input.reps),
  };
}
