import { Link } from "react-router-dom";
import { formatElapsed } from "../../workout/activeTimer.ts";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/**
 * Top strip of the camera and live screens: back or exit, a compact timer and a large push-up count.
 * It is rendered in every phase, so the timer and count stay in the same place and the layout never shifts.
 */
export function WorkoutStats({
  stepLabel, exitLabel, reps, elapsedMs, dim,
}: { stepLabel: string; exitLabel: string; reps: number; elapsedMs: number; dim: boolean }) {
  return (
    <div className="shrink-0 rounded-xl border border-line bg-surface px-3 py-2">
      <p className="text-[11px] font-medium text-muted">{stepLabel}</p>
      <div className="mt-1 grid grid-cols-[auto_1fr_auto] items-center gap-3">
        <Link
          to="/workout"
          className={`rounded-lg border border-line px-3 py-2 text-xs font-medium transition-colors hover:bg-raised ${focusRing}`}
        >
          {exitLabel}
        </Link>
        <div className={`text-center ${dim ? "opacity-60" : ""}`}>
          <p className="text-[10px] uppercase tracking-wide text-muted">Active time</p>
          <p className="text-xl font-semibold leading-tight tabular-nums">{formatElapsed(elapsedMs)}</p>
        </div>
        <div className={`min-w-[4.5rem] text-right ${dim ? "opacity-60" : ""}`}>
          <p className="text-[10px] uppercase tracking-wide text-muted">Push-ups</p>
          <p className="text-5xl font-bold leading-none tabular-nums" aria-live="polite">{reps}</p>
        </div>
      </div>
    </div>
  );
}
