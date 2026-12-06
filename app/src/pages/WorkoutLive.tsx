import { useEffect, useRef, useState } from "react";
import { Link, useBlocker } from "react-router-dom";
import { Card } from "../components/ui/Card.tsx";
import { Chip } from "../components/ui/Chip.tsx";
import { LiveCameraView } from "../components/workout/LiveCameraView.tsx";
import { WorkoutControls } from "../components/workout/WorkoutControls.tsx";
import { WorkoutSummary } from "../components/workout/WorkoutSummary.tsx";
import type { FriendlyError } from "../workout/m1Bridge.ts";
import { calibrationHintText } from "../workout/m1Bridge.ts";
import type { LiveError, LiveStage } from "../workout/liveController.ts";
import { LiveWorkout, describeLiveProblem, type LiveView, type WorkoutSnapshot } from "../workout/liveWiring.ts";
import type { RunPhase } from "../workout/workoutRun.ts";
import { DISCARD_PROMPT, shouldBlockNavigation } from "../workout/workoutGuard.ts";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

const STAGE_CHIP: Record<LiveStage, string> = {
  idle: "Preparing",
  "starting-camera": "Starting camera",
  "waiting-video": "Waiting for video",
  "loading-model": "Loading pose model",
  running: "Camera live",
  error: "Needs attention",
  stopped: "Stopped",
};

function statusText(stage: LiveStage, problem: FriendlyError | null, view: LiveView | null, phase: RunPhase): string {
  switch (stage) {
    case "idle": return "Preparing the camera check.";
    case "starting-camera": return "Starting the camera. Allow access if your browser asks.";
    case "waiting-video": return "Camera connected. Waiting for video.";
    case "loading-model": return "Loading the pose model. The first load can take a moment.";
    case "running":
      if (phase === "paused") return "Paused. Resume when you are ready.";
      return view?.feedback.message ?? "Tracking is starting.";
    case "error": return problem?.title ?? "The camera check stopped.";
    case "stopped": return "Camera stopped.";
  }
}

/**
 * Live camera check and workout. The camera check runs from page load, and a workout can start once the
 * position check passes. The page protects an unfinished workout from every way of leaving it.
 */
export function WorkoutLive() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const skeletonRef = useRef(true);
  const latest = useRef<LiveView | null>(null);
  const phaseRef = useRef<RunPhase>("idle");
  const confirming = useRef(false);
  const [skeleton, setSkeleton] = useState(true);
  const [stage, setStage] = useState<LiveStage>("idle");
  const [problem, setProblem] = useState<FriendlyError | null>(null);
  const [view, setView] = useState<LiveView | null>(null);
  const [phase, setPhase] = useState<RunPhase>("idle");
  const [snap, setSnap] = useState<WorkoutSnapshot>({ phase: "idle", reps: 0, elapsedMs: 0, rejection: null, failure: null, summary: null });

  const [workout] = useState(() =>
    new LiveWorkout({
      getVideo: () => videoRef.current,
      getCanvas: () => canvasRef.current,
      skeletonOn: () => skeletonRef.current,
      onView: (v) => {
        latest.current = v;
      },
      onStage: (s: LiveStage, err?: LiveError) => {
        setStage(s);
        setProblem(s === "error" && err ? describeLiveProblem(err.kind, err.cause) : null);
      },
      onPhase: (p) => {
        phaseRef.current = p;
        setPhase(p);
      },
    }),
  );

  // Navigation guard: only an unfinished workout is blocked. Covers links, browser Back and Forward.
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    shouldBlockNavigation(phaseRef.current, currentLocation.pathname, nextLocation.pathname),
  );

  // Publish the throttled view and workout snapshot about 4 times a second.
  useEffect(() => {
    const timer = window.setInterval(() => {
      setView(latest.current);
      setSnap(workout.snapshot());
    }, 250);
    return () => window.clearInterval(timer);
  }, [workout]);

  // Camera lifecycle: starts on mount, released on unmount. Unmount discards an unfinished attempt, never saves it.
  useEffect(() => {
    workout.controller.start();
    const release = () => workout.dispose();
    window.addEventListener("pagehide", release);
    return () => {
      window.removeEventListener("pagehide", release);
      workout.dispose();
    };
  }, [workout]);

  // Refresh and tab close: ask only while a workout is unfinished.
  const unfinished = phase === "calibrating" || phase === "active" || phase === "paused";
  useEffect(() => {
    if (!unfinished) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [unfinished]);

  const confirmLeave = () => {
    if (blocker.state !== "blocked" || confirming.current) return; // one confirmation, one discard
    confirming.current = true;
    workout.discardAttempt();
    workout.controller.dispose(); // release camera and model before the route changes
    blocker.proceed();
  };
  const stayOnWorkout = () => {
    if (blocker.state !== "blocked") return;
    blocker.reset();
  };

  const readiness = view?.ready === true && stage === "running";
  const canRetry = stage === "error";
  const toggleSkeleton = () => {
    skeletonRef.current = !skeletonRef.current;
    setSkeleton(skeletonRef.current);
  };

  return (
    <div className="space-y-6">
      <header>
        <p className="text-sm text-muted">Workout</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Live workout</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted">Front view. Check your position, then start. Beta sessions are not saved to progress.</p>
      </header>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <LiveCameraView
          videoRef={videoRef}
          canvasRef={canvasRef}
          statusText={statusText(stage, problem, view, phase)}
          skeleton={skeleton}
          canRetry={canRetry}
          onToggleSkeleton={toggleSkeleton}
          onRetry={() => workout.controller.start()}
        />

        <div className="space-y-4">
          <Card title="Status">
            <Chip tone={stage === "error" ? "energy" : stage === "running" ? "accent" : "neutral"}>{STAGE_CHIP[stage]}</Chip>
            {stage === "running" && view && <p className="mt-3 text-sm text-muted">Tracking: {view.tracking}</p>}
          </Card>

          {phase === "finished" && snap.summary ? (
            <WorkoutSummary summary={snap.summary} onStartAnother={() => workout.dismissSummary()} />
          ) : (
            <WorkoutControls
              phase={phase}
              snap={snap}
              canStart={readiness && phase === "idle"}
              readinessNote={readiness ? "Position is good. Start when you are set." : "Get into position. Start unlocks when the position check passes."}
              calibrationHint={view?.calibrationHint ? calibrationHintText(view.calibrationHint) : null}
              calibrationProgress={view?.calibrationProgress ?? null}
              onStart={() => workout.startWorkout()}
              onCancel={() => workout.cancelCalibration()}
              onPause={() => workout.pause()}
              onResume={() => workout.resume()}
              onFinish={() => workout.finish()}
              onDismiss={() => workout.dismissSummary()}
            />
          )}

          {problem && (
            <Card title={problem.title}>
              <ol className="list-decimal space-y-2 pl-5 text-sm">
                {problem.steps.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
              <p className="mt-4 text-xs text-muted">{problem.detail}</p>
            </Card>
          )}

          <Card title="Leaving this page">
            <p className="text-sm text-muted">
              Leaving stops the camera. Leaving during a workout asks you to confirm, and confirming discards it. Nothing is saved.
            </p>
            <div className="mt-4 flex flex-col gap-3">
              <Link to="/workout" className={`flex items-center justify-center rounded-xl border border-line px-4 py-2.5 text-sm font-medium transition-colors hover:bg-raised ${focusRing}`}>
                Back to setup
              </Link>
              <Link to="/" className={`flex items-center justify-center rounded-xl border border-line px-4 py-2.5 text-sm font-medium transition-colors hover:bg-raised ${focusRing}`}>
                Back to Dashboard
              </Link>
            </div>
          </Card>
        </div>
      </div>

      {blocker.state === "blocked" && (
        <div className="fixed inset-0 z-20 grid place-items-center bg-canvas/80 px-4" role="presentation">
          <div role="alertdialog" aria-modal="true" aria-labelledby="leave-title" aria-describedby="leave-desc" className="w-full max-w-md rounded-xl border border-line bg-surface p-5">
            <h2 id="leave-title" className="text-base font-semibold tracking-tight">{DISCARD_PROMPT}</h2>
            <p id="leave-desc" className="mt-2 text-sm text-muted">
              Your push-ups and timer for this unfinished workout will be discarded. Nothing is saved.
            </p>
            <div className="mt-5 grid grid-cols-2 gap-3">
              <button type="button" autoFocus onClick={stayOnWorkout} className={`rounded-xl border border-line px-4 py-2.5 text-sm font-medium hover:bg-raised ${focusRing}`}>
                Stay on workout
              </button>
              <button type="button" onClick={confirmLeave} className={`rounded-xl bg-energy px-4 py-2.5 text-sm font-semibold text-accent-ink hover:opacity-90 ${focusRing}`}>
                Leave and discard
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
