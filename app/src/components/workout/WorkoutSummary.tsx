import { Link } from "react-router-dom";
import type { RunSummary } from "../../workout/workoutRun.ts";
import { formatElapsed } from "../../workout/activeTimer.ts";
import { Card } from "../ui/Card.tsx";
import { Chip } from "../ui/Chip.tsx";
import { HISTORY_PATH, describeSave, type SaveOutcome } from "../../workout/betaHistory.ts";
import { describeStandard, standardRewardsText, type StandardUi } from "../../data/outbox/standardView.ts";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/** Completion summary (step 4). A valid Beta workout is saved to the separate Beta history by the page that owns Finish. It never changes progress. */
export function WorkoutSummary({
  summary, saveOutcome, onStartAnother, mode = "beta", standard = null,
}: {
  summary: RunSummary;
  saveOutcome: SaveOutcome | null;
  onStartAnother: () => void;
  mode?: "beta" | "standard";
  standard?: StandardUi | null;
}) {
  const save = describeSave(saveOutcome);
  const std = mode === "standard" ? describeStandard(standard) : null;
  const isStandard = mode === "standard";
  return (
    <div className="screen-enter">
      <p className="mb-3 text-xs font-medium text-muted">Step 4 of 4 · Workout summary</p>
      <Card title="Workout finished" subtitle={isStandard ? "Standard session" : "Beta session"}>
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
          <Chip tone={std?.tone === "success" ? "success" : undefined}>
            {isStandard ? (std ? std.chip : "Nothing to submit") : "Not counted toward progress"}
          </Chip>
        </div>
        <p className="mt-3 text-sm text-muted">
          {summary.reps === 0
            ? "No valid push-ups were counted, so there is nothing to record."
            : isStandard
              ? standardRewardsText(standard)
              : "Beta sessions do not award XP, unlock achievements or change your Dashboard."}
        </p>
        {std && (
          <p
            role="status"
            className={`mt-3 rounded-lg px-3 py-2 text-sm ${std.tone === "success" ? "bg-success/10 text-success" : "bg-energy/10 text-energy"}`}
          >
            {std.text}
          </p>
        )}
        {save && (
          <p
            role="status"
            className={`mt-3 rounded-lg px-3 py-2 text-sm ${save.tone === "success" ? "bg-success/10 text-success" : "bg-energy/10 text-energy"}`}
          >
            {save.text}
          </p>
        )}
        <div className="mt-5 flex flex-col gap-3">
          <button
            type="button"
            onClick={onStartAnother}
            className={`rounded-xl bg-accent px-4 py-3 text-sm font-semibold text-accent-ink transition-opacity hover:opacity-90 ${focusRing}`}
          >
            Start another workout
          </button>
          <Link
            to={HISTORY_PATH}
            className={`flex items-center justify-center rounded-xl border border-line px-4 py-3 text-sm font-medium transition-colors hover:bg-raised ${focusRing}`}
          >
            {isStandard ? "View Beta history (this device only)" : "View Beta history"}
          </Link>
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
