import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Card } from "../components/ui/Card.tsx";
import { Chip } from "../components/ui/Chip.tsx";
import { LiveCameraView } from "../components/workout/LiveCameraView.tsx";
import type { FriendlyError } from "../workout/m1Bridge.ts";
import type { LiveError, LiveStage } from "../workout/liveController.ts";
import { createLiveController, describeLiveProblem, type LiveView } from "../workout/liveWiring.ts";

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

function statusText(stage: LiveStage, problem: FriendlyError | null, view: LiveView | null): string {
  switch (stage) {
    case "idle": return "Preparing the camera check.";
    case "starting-camera": return "Starting the camera. Allow access if your browser asks.";
    case "waiting-video": return "Camera connected. Waiting for video.";
    case "loading-model": return "Loading the pose model. The first load can take a moment.";
    case "running": return view?.feedback.message ?? "Tracking is starting.";
    case "error": return problem?.title ?? "The camera check stopped.";
    case "stopped": return "Camera stopped.";
  }
}

/**
 * Live camera check for the front view. It opens the camera and runs pose tracking so the user can
 * see the skeleton and their position. It does NOT count reps, start a workout or save anything.
 */
export function WorkoutLive() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const skeletonRef = useRef(true);
  const latest = useRef<LiveView | null>(null);
  const [skeleton, setSkeleton] = useState(true);
  const [stage, setStage] = useState<LiveStage>("idle");
  const [problem, setProblem] = useState<FriendlyError | null>(null);
  const [view, setView] = useState<LiveView | null>(null);

  // One controller per page instance. StrictMode's remount reuses it, and its shared leases prevent duplicate requests.
  const [controller] = useState(() =>
    createLiveController({
      getVideo: () => videoRef.current,
      getCanvas: () => canvasRef.current,
      skeletonOn: () => skeletonRef.current,
      onView: (v) => {
        latest.current = v;
      },
      onStage: (s: LiveStage, err?: LiveError) => {
        if (s === "starting-camera") latest.current = null;
        setStage(s);
        setProblem(s === "error" && err ? describeLiveProblem(err.kind, err.cause) : null);
      },
    }),
  );

  // Publish frame results at about 4 Hz, so React does not re-render for every camera frame.
  useEffect(() => {
    const timer = window.setInterval(() => setView(latest.current), 250);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    controller.start();
    const stop = () => controller.dispose();
    window.addEventListener("pagehide", stop);
    return () => {
      window.removeEventListener("pagehide", stop);
      controller.dispose();
    };
  }, [controller]);

  const toggleSkeleton = () => {
    skeletonRef.current = !skeletonRef.current;
    setSkeleton(skeletonRef.current);
  };

  const canRetry = stage === "error";
  const ready = stage === "running" && view?.ready === true;

  return (
    <div className="space-y-6">
      <header>
        <p className="text-sm text-muted">Workout</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Live camera check</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted">Front view. Check your position and see the skeleton. No workout has started.</p>
      </header>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <LiveCameraView
          videoRef={videoRef}
          canvasRef={canvasRef}
          statusText={statusText(stage, problem, view)}
          skeleton={skeleton}
          canRetry={canRetry}
          onToggleSkeleton={toggleSkeleton}
          onRetry={() => controller.start()}
        />

        <div className="space-y-4">
          <Card title="Status">
            <Chip tone={stage === "error" ? "energy" : stage === "running" ? "accent" : "neutral"}>{STAGE_CHIP[stage]}</Chip>
            {stage === "running" && view && (
              <p className="mt-3 text-sm text-muted">Tracking: {view.tracking}</p>
            )}
            {ready && <p className="mt-3 text-sm">Position looks good. This does not start a workout.</p>}
            {stage === "running" && view && !view.ready && (
              <p className="mt-3 text-sm text-muted">Hold still in position to pass the position check.</p>
            )}
          </Card>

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
            <p className="text-sm text-muted">Leaving stops the camera. Nothing is saved, counted or added to your progress.</p>
            <div className="mt-4 flex flex-col gap-3">
              <Link
                to="/workout"
                className={`flex items-center justify-center rounded-xl border border-line px-4 py-2.5 text-sm font-medium transition-colors hover:bg-raised ${focusRing}`}
              >
                Back to setup
              </Link>
              <Link
                to="/"
                className={`flex items-center justify-center rounded-xl border border-line px-4 py-2.5 text-sm font-medium transition-colors hover:bg-raised ${focusRing}`}
              >
                Back to Dashboard
              </Link>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
