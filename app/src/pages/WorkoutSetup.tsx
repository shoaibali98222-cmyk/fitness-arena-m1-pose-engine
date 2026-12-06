import { Link, useNavigate } from "react-router-dom";
import { Card, EmptyNote } from "../components/ui/Card.tsx";
import { Chip } from "../components/ui/Chip.tsx";
import { Icon } from "../components/Icon.tsx";
import {
  CAMERA_NOTE, CAMERA_STATUS_LABEL, EXERCISE, LIVE_PATH, POSITIONING_STEPS, READINESS_ITEMS, START_NOTE,
} from "../workout/setupContent.ts";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/**
 * Workout setup: prepares the user for a push-up session. It requests no camera and loads no pose model.
 * Start opens the live-session placeholder; it does not begin a workout.
 */
export function WorkoutSetup() {
  const navigate = useNavigate();

  return (
    <div className="space-y-6">
      <header>
        <p className="text-sm text-muted">Workout</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Set up your push-ups</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted">
          Check your position before you start. Nothing is recorded until a workout is completed.
        </p>
      </header>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <Card title="Selected exercise" subtitle="Front view only in this beta">
            <div className="flex items-center justify-between gap-3 rounded-xl border border-accent/40 bg-accent-soft px-4 py-3">
              <span className="flex items-center gap-3">
                <span className="grid size-9 place-items-center rounded-lg bg-accent text-accent-ink">
                  <Icon name="workout" className="size-5" />
                </span>
                <span>
                  <span className="block text-sm font-semibold">{EXERCISE.label}</span>
                  <span className="block text-xs text-muted">Counted from the camera</span>
                </span>
              </span>
              <Chip tone="accent">
                <Icon name="check" className="size-3.5" />
                Selected
              </Chip>
            </div>
          </Card>

          <Card title="Position yourself" subtitle="Follow these steps before you start">
            <ol className="space-y-3">
              {POSITIONING_STEPS.map((step, i) => (
                <li key={step} className="flex gap-3">
                  <span className="grid size-6 shrink-0 place-items-center rounded-full bg-raised text-xs font-semibold tabular-nums">
                    {i + 1}
                  </span>
                  <span className="text-sm leading-relaxed">{step}</span>
                </li>
              ))}
            </ol>
          </Card>

          <Card
            title="Camera"
            subtitle="Access and preview"
            action={<Chip>{CAMERA_STATUS_LABEL}</Chip>}
          >
            <div
              role="img"
              aria-label="Camera preview placeholder. The live preview appears in the live session."
              className="grid aspect-video w-full place-items-center rounded-lg border border-dashed border-line bg-raised text-center"
            >
              <span className="px-4 text-xs text-muted">Camera preview appears in the live session</span>
            </div>
            <p className="mt-3 text-xs text-muted">{CAMERA_NOTE}</p>
          </Card>
        </div>

        <div className="space-y-4">
          <Card title="Before you start" subtitle="A quick readiness check">
            <ul className="space-y-3">
              {READINESS_ITEMS.map((item) => (
                <li key={item} className="flex gap-3 text-sm leading-relaxed">
                  <Icon name="check" className="mt-0.5 size-4 shrink-0 text-accent" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </Card>

          <Card title="Ready?">
            <button
              type="button"
              onClick={() => navigate(LIVE_PATH)}
              className={`flex w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3 text-sm font-semibold text-accent-ink transition-opacity hover:opacity-90 ${focusRing}`}
            >
              <Icon name="play" className="size-4" />
              Start workout
            </button>
            <EmptyNote>{START_NOTE}</EmptyNote>
            <Link
              to="/"
              className={`mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-line px-4 py-3 text-sm font-medium text-ink transition-colors hover:bg-raised ${focusRing}`}
            >
              Back to Dashboard
            </Link>
          </Card>
        </div>
      </div>
    </div>
  );
}
