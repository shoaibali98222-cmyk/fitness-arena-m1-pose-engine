import { Link, useNavigate } from "react-router-dom";
import { Icon } from "../components/Icon.tsx";
import { Chip } from "../components/ui/Chip.tsx";
import { HISTORY_PATH } from "../workout/betaHistory.ts";
import { EXERCISE, LIVE_PATH, POSITIONING_STEPS, READINESS_ITEMS, START_NOTE } from "../workout/setupContent.ts";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/**
 * Step 1 of 4: workout setup. Exercise and the essential instructions on one short screen.
 * It requests no camera and loads no pose model; Continue opens the camera positioning step.
 */
export function WorkoutSetup() {
  const navigate = useNavigate();

  return (
    <div className="screen-enter mx-auto w-full max-w-xl space-y-4">
      <header>
        <p className="text-xs font-medium text-muted">Step 1 of 4 · Workout setup</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Set up your push-ups</h1>
      </header>

      <div className="flex items-center justify-between gap-3 rounded-xl border border-accent/40 bg-accent-soft px-4 py-3">
        <span className="flex items-center gap-3">
          <span className="grid size-9 place-items-center rounded-lg bg-accent text-accent-ink">
            <Icon name="workout" className="size-5" />
          </span>
          <span>
            <span className="block text-sm font-semibold">{EXERCISE.label}</span>
            <span className="block text-xs text-muted">Front view · counted from the camera</span>
          </span>
        </span>
        <Chip tone="accent">
          <Icon name="check" className="size-3.5" />
          Selected
        </Chip>
      </div>

      <section className="rounded-2xl border border-line bg-surface p-4">
        <h2 className="text-sm font-semibold tracking-wide">Position yourself</h2>
        <ol className="mt-3 space-y-2.5">
          {POSITIONING_STEPS.map((step, i) => (
            <li key={step} className="flex gap-3">
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-raised text-xs font-semibold tabular-nums">{i + 1}</span>
              <span className="text-sm leading-relaxed">{step}</span>
            </li>
          ))}
        </ol>
        <details className="mt-4 border-t border-line pt-3">
          <summary className={`cursor-pointer text-sm font-medium ${focusRing}`}>Quick readiness checks</summary>
          <ul className="mt-3 space-y-2">
            {READINESS_ITEMS.map((item) => (
              <li key={item} className="flex gap-3 text-sm leading-relaxed">
                <Icon name="check" className="mt-0.5 size-4 shrink-0 text-accent" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </details>
      </section>

      <div className="space-y-3">
        <button
          type="button"
          onClick={() => navigate(LIVE_PATH)}
          className={`flex w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3 text-sm font-semibold text-accent-ink transition-opacity hover:opacity-90 ${focusRing}`}
        >
          <Icon name="play" className="size-4" />
          Continue to camera
        </button>
        <p className="text-center text-xs text-muted">{START_NOTE}</p>
        <Link
          to="/"
          className={`flex w-full items-center justify-center rounded-xl border border-line px-4 py-3 text-sm font-medium text-ink transition-colors hover:bg-raised ${focusRing}`}
        >
          Back to Dashboard
        </Link>
        <Link
          to={HISTORY_PATH}
          className={`flex w-full items-center justify-center rounded-xl px-4 py-2 text-sm font-medium text-muted underline underline-offset-2 hover:text-ink ${focusRing}`}
        >
          Beta workout history
        </Link>
      </div>
    </div>
  );
}
