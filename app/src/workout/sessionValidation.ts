import { buildWorkoutRecord, type WorkoutRecord } from "../game.ts";
import type { WorkoutSession } from "./sessionTypes.ts";

/**
 * Decides whether a session may become a progress record. Pure: it never writes anything.
 *
 * Limits mirror the Stage 2 storage contract (app/src/data/workoutStorage.ts, parseWorkoutRecords):
 * a record above MAX_REPS_PER_SESSION would be silently dropped on read, so it is refused here.
 * buildWorkoutRecord() itself has no upper bound; this file is where that limit is enforced.
 */
export const MAX_REPS_PER_SESSION = 100_000;

export type ProgressProblem =
  | "not_finished"
  | "beta_session"
  | "no_reps"
  | "reps_over_limit"
  | "missing_start";

export type ProgressEvaluation =
  | { eligible: true; record: WorkoutRecord }
  | { eligible: false; problems: ProgressProblem[] };

/**
 * A finished standard session with at least one push-up becomes a record. Anything else is refused
 * with every problem listed, so the UI can explain why nothing was saved.
 */
export function evaluateForProgress(session: WorkoutSession): ProgressEvaluation {
  const problems: ProgressProblem[] = [];
  if (session.mode === "beta") problems.push("beta_session");
  if (session.status !== "finished") problems.push("not_finished");
  if (session.startedAtMs === null) problems.push("missing_start");
  if (session.reps < 1) problems.push("no_reps");
  if (session.reps > MAX_REPS_PER_SESSION) problems.push("reps_over_limit");
  if (problems.length > 0 || session.startedAtMs === null) return { eligible: false, problems };

  const record = buildWorkoutRecord({
    id: session.id,
    startedAt: new Date(session.startedAtMs),
    reps: session.reps,
    // finish() stops the timer, so the accumulated time is the final active duration.
    durationSec: session.timer.accumulatedMs / 1000,
  });
  return { eligible: true, record };
}
