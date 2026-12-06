import type { RunPhase } from "../../workout/workoutRun.ts";
import type { StatusTone } from "./LiveCameraView.tsx";
import type { CountdownView } from "../../workout/readyCountdown.ts";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const primary = `h-11 rounded-xl bg-accent px-4 text-sm font-semibold text-accent-ink transition-opacity hover:opacity-90 disabled:opacity-40 ${focusRing}`;
const secondary = `h-10 rounded-xl border border-line px-4 text-sm font-medium transition-colors hover:bg-raised disabled:opacity-40 ${focusRing}`;
const DOT: Record<StatusTone, string> = { good: "bg-success", warning: "bg-energy", error: "bg-danger", info: "bg-muted" };

export interface ControlsProps {
  phase: RunPhase;
  /** True while the camera and pose model are running. Start only arms the countdown, which still needs a valid position. */
  canStart: boolean;
  countdown: CountdownView;
  /** One short sentence: what is wrong, or what to do next. Always shown, so the reason is never hidden. */
  guidance: string;
  guidanceTone: StatusTone;
  calibrationProgress: number | null;
  onStart(): void;
  onCancelCountdown(): void;
  onCancel(): void;
  onPause(): void;
  onResume(): void;
  onFinish(): void;
  onDismiss(): void;
}

/**
 * The bottom control bar. Its structure is identical in every phase: a guidance line, the Start button, and a
 * second row of controls. Phase and readiness only change labels and enabled state, never which elements exist
 * or where they are, so nothing appears, disappears or moves when framing changes.
 * Nothing starts until the user presses Enable Auto Start. After that the countdown begins by itself once the
 * existing readiness check passes, and Cancel disarms it.
 */
export function WorkoutControls(p: ControlsProps) {
  const idle = p.phase === "idle";
  const discarded = p.phase === "discarded";
  const calibrating = p.phase === "calibrating";
  const active = p.phase === "active";
  const paused = p.phase === "paused";
  const pct = calibrating && p.calibrationProgress !== null ? Math.round(p.calibrationProgress * 100) : 0;

  const cd = p.countdown;
  const counting = idle && cd.state === "counting";
  const countdownRunning = idle && (cd.state === "armed" || cd.state === "counting" || cd.state === "waiting");

  const startLabel = discarded ? "Back to positioning"
    : calibrating ? "Calibrating…"
    : active || paused ? "Workout running"
    : counting ? `Starting in ${cd.secondsLeft}…`
    : idle && cd.state === "waiting" ? "Get ready…"
    : idle && cd.state === "armed" ? "Waiting for position…"
    : idle && cd.state === "started" ? "Starting…"
    : "Enable Auto Start";
  // The main button arms the countdown (state off). After a discard it only returns to positioning, and never arms.
  const startEnabled = discarded || (idle && cd.state === "off" && p.canStart);

  return (
    <div className="space-y-2">
      <div className="flex min-h-[2rem] items-start gap-2">
        <span className={`mt-1 size-2 shrink-0 rounded-full ${DOT[p.guidanceTone]}`} aria-hidden="true" />
        <p className="line-clamp-2 text-xs leading-snug" role="status" aria-live="polite">{p.guidance}</p>
      </div>

      <div
        className={`h-1 w-full overflow-hidden rounded-full bg-raised ${calibrating ? "" : "opacity-0"}`}
        role="progressbar" aria-label="Calibration progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-hidden={!calibrating}
      >
        <div className="h-full bg-accent" style={{ width: `${pct}%` }} />
      </div>

      <button type="button" disabled={!startEnabled} onClick={discarded ? p.onDismiss : p.onStart} className={`${primary} w-full`}>
        {startLabel}
      </button>

      <div className="grid grid-cols-2 gap-3">
        {calibrating ? (
          <button type="button" onClick={p.onCancel} className={secondary}>Cancel</button>
        ) : countdownRunning ? (
          <button type="button" onClick={p.onCancelCountdown} className={secondary}>Cancel</button>
        ) : paused ? (
          <button type="button" onClick={p.onResume} className={`${secondary} border-accent text-accent`}>Resume</button>
        ) : (
          <button type="button" disabled={!active} onClick={p.onPause} className={secondary}>Pause</button>
        )}
        <button type="button" disabled={!(active || paused)} onClick={p.onFinish} className={secondary}>Finish</button>
      </div>
    </div>
  );
}
