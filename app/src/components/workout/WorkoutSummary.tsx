import { Link } from "react-router-dom";
import type { RunSummary } from "../../workout/workoutRun.ts";
import { formatElapsed } from "../../workout/activeTimer.ts";
import { Card } from "../ui/Card.tsx";
import { Chip } from "../ui/Chip.tsx";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/** Completion summary (step 4). Beta workouts are shown here only: they are never saved and never change progress. */
export function WorkoutSummary({ summary, onStartAnother }: { summary: RunSummary; onStartAnother: () => void }) {
  return (
    <div className="screen-enter">
      <p className="mb-3 text-xs font-medium text-muted">Step 4 of 4 · Workout summary</p>
      <Card title="Workout finished" subtitle="Beta session">
        <dl className="grid grid-cols-2 gap-3">
          <div className="rounded-xl bg-raised px-4 py-3">
            <dt className="text-xs text-muted">Push-ups</dt>
            <dd className="mt-1 text-4xl font-semibold tabular-nums">{summary.reps}</dd>
          </div>
          <div className="rounded-xl bg-raised px-4 py-3">
            <dt className="text-xs text-muted">Active time</dt>
            <dd className="mt-1 text-4xl font-semibold tabular-nums">{formatElapsed(summary.activeMs)}</dd>
          </div>
        </dl>
        <div className="mt-4">
          <Chip>Not saved to progress</Chip>
        </div>
        <p className="mt-3 text-sm text-muted">
          {summary.reps === 0
            ? "No valid push-ups were counted, so there is nothing to record."
            : "Beta sessions do not award XP, unlock achievements or change your Dashboard."}
        </p>
        <div className="mt-5 flex flex-col gap-3">
          <button
            type="button"
            onClick={onStartAnother}
            className={`rounded-xl bg-accent px-4 py-3 text-sm font-semibold text-accent-ink transition-opacity hover:opacity-90 ${focusRing}`}
          >
            Start another workout
          </button>
          <Link
            to="/"
            className={`flex items-center justify-center rounded-xl border border-line px-4 py-3 text-sm font-medium transition-colors hover:bg-raised ${focusRing}`}
          >
            Back to Dashboard
          </Link>
        </div>
      </Card>
    </div>
  );
}
