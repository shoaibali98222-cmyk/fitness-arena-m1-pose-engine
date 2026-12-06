import type { RunPhase } from "../../workout/workoutRun.ts";
import { formatElapsed } from "../../workout/activeTimer.ts";
import { rejectionMessage, CALIBRATION_CANCEL_NOTE, PAUSED_NOTE } from "../../workout/workoutFeedback.ts";
import type { WorkoutSnapshot } from "../../workout/liveWiring.ts";
import { Card } from "../ui/Card.tsx";
import { Chip } from "../ui/Chip.tsx";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const button = `rounded-xl px-4 py-2.5 text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-40 ${focusRing}`;
const secondary = `rounded-xl border border-line px-4 py-2.5 text-sm font-medium transition-colors hover:bg-raised disabled:opacity-40 ${focusRing}`;

export interface ControlsProps {
  phase: RunPhase;
  snap: WorkoutSnapshot;
  canStart: boolean;
  readinessNote: string;
  calibrationHint: string | null;
  calibrationProgress: number | null;
  onStart(): void;
  onCancel(): void;
  onPause(): void;
  onResume(): void;
  onFinish(): void;
  onDismiss(): void;
}

/** The workout panel for the current phase. Only the actions valid in that phase are offered. */
export function WorkoutControls(p: ControlsProps) {
  if (p.phase === "idle") {
    return (
      <Card title="Workout" subtitle="Push-ups, front view">
        <p className="text-sm text-muted">{p.readinessNote}</p>
        <button type="button" disabled={!p.canStart} onClick={p.onStart} className={`${button} mt-4 w-full bg-accent text-accent-ink`}>
          Start workout
        </button>
      </Card>
    );
  }

  if (p.phase === "calibrating") {
    return (
      <Card title="Calibrating" subtitle="Hold the top position">
        <p className="text-sm">{p.calibrationHint ?? "Get into the top push-up position with your arms straight."}</p>
        {p.calibrationProgress !== null && (
          <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-raised" role="progressbar" aria-label="Calibration progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p.calibrationProgress * 100)}>
            <div className="h-full bg-accent" style={{ width: `${Math.round(p.calibrationProgress * 100)}%` }} />
          </div>
        )}
        <p className="mt-3 text-xs text-muted">The timer starts when calibration completes. {CALIBRATION_CANCEL_NOTE}</p>
        <button type="button" onClick={p.onCancel} className={`${secondary} mt-4 w-full`}>Cancel</button>
      </Card>
    );
  }

  if (p.phase === "active" || p.phase === "paused") {
    const paused = p.phase === "paused";
    return (
      <Card title={paused ? "Paused" : "Workout in progress"} action={<Chip tone={paused ? "neutral" : "accent"}>{paused ? "Paused" : "Live"}</Chip>}>
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-xl bg-raised px-4 py-3">
            <p className="text-xs text-muted">Push-ups</p>
            <p className="mt-1 text-4xl font-semibold tabular-nums" aria-live="polite">{p.snap.reps}</p>
          </div>
          <div className="rounded-xl bg-raised px-4 py-3">
            <p className="text-xs text-muted">Active time</p>
            <p className="mt-1 text-4xl font-semibold tabular-nums">{formatElapsed(p.snap.elapsedMs)}</p>
          </div>
        </div>
        {!paused && p.snap.rejection && (
          <p className="mt-4 rounded-lg bg-energy/10 px-3 py-2 text-sm text-energy" role="status">{rejectionMessage(p.snap.rejection)}</p>
        )}
        {paused && <p className="mt-4 text-sm text-muted">{PAUSED_NOTE}</p>}
        <div className="mt-5 grid grid-cols-2 gap-3">
          {paused ? (
            <button type="button" onClick={p.onResume} className={`${button} bg-accent text-accent-ink`}>Resume</button>
          ) : (
            <button type="button" onClick={p.onPause} className={secondary}>Pause</button>
          )}
          <button type="button" onClick={p.onFinish} className={secondary}>Finish workout</button>
        </div>
      </Card>
    );
  }

  if (p.phase === "discarded") {
    return (
      <Card title="Workout discarded" subtitle="Nothing was saved">
        <p className="text-sm text-muted">
          {p.snap.failure ?? "This attempt was cancelled, so nothing was counted or saved."}
        </p>
        <button type="button" onClick={p.onDismiss} className={`${button} mt-4 w-full bg-accent text-accent-ink`}>Start again</button>
      </Card>
    );
  }

  return null; // finished is shown by WorkoutSummary
}
