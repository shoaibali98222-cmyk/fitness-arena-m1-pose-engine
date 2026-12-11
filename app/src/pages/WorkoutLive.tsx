import { useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router-dom";
import { LiveCameraView, type StatusTone } from "../components/workout/LiveCameraView.tsx";
import { DepthMeter } from "../components/workout/DepthMeter.tsx";
import { WorkoutControls } from "../components/workout/WorkoutControls.tsx";
import { WorkoutStats } from "../components/workout/WorkoutStats.tsx";
import { WorkoutSummary } from "../components/workout/WorkoutSummary.tsx";
import type { FriendlyError } from "../workout/m1Bridge.ts";
import { calibrationHintText } from "../workout/m1Bridge.ts";
import type { LiveError, LiveStage } from "../workout/liveController.ts";
import { LiveWorkout, describeLiveProblem, type LiveView, type WorkoutSnapshot } from "../workout/liveWiring.ts";
import type { RunPhase } from "../workout/workoutRun.ts";
import type { CountdownView } from "../workout/readyCountdown.ts";
import { saveBetaSummary, type SaveOutcome } from "../workout/betaHistory.ts";
import { useAuth } from "../auth/useAuth.ts";
import { newSessionUuid } from "../data/outbox/ids.ts";
import { submitStandardWorkout } from "../data/outbox/outboxRuntime.ts";
import type { StandardUi } from "../data/outbox/standardView.ts";
import { rejectionMessage } from "../workout/workoutFeedback.ts";
import { DISCARD_PROMPT, shouldBlockNavigation } from "../workout/workoutGuard.ts";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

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
  const [countdown, setCountdown] = useState<CountdownView>({ state: "off", secondsLeft: 0 });
  const [readDepth] = useState(() => () => latest.current?.depth ?? null);
  const [saveOutcome, setSaveOutcome] = useState<SaveOutcome | null>(null);
  const [summaryMode, setSummaryMode] = useState<"beta" | "standard">("beta");
  const [standard, setStandard] = useState<StandardUi | null>(null);
  // The signed-in user as of the latest render. LiveWorkout reads it once per attempt, when the attempt is created.
  const auth = useAuth();
  const authRef = useRef({ signedIn: false, userId: null as string | null });
  authRef.current = { signedIn: auth.status === "signed-in", userId: auth.user?.id ?? null };
  const savedSummaries = useRef(new WeakSet<object>()); // one summary object per finished attempt: never saved twice
  const [snap, setSnap] = useState<WorkoutSnapshot>({ phase: "idle", reps: 0, elapsedMs: 0, rejection: null, failure: null, summary: null });

  const [workout] = useState(() =>
    new LiveWorkout({
      getVideo: () => videoRef.current,
      getCanvas: () => canvasRef.current,
      skeletonOn: () => skeletonRef.current,
      // Signed in: a Standard attempt owned by this user, with a fresh UUID. Anything else: a local-only Beta attempt.
      attemptIdentity: () => {
        const a = authRef.current;
        if (!a.signedIn || !a.userId) return { mode: "beta" };
        try {
          return { mode: "standard", ownerId: a.userId, sessionId: newSessionUuid() };
        } catch {
          return { mode: "beta" }; // no secure random source: never submit under a weak id
        }
      },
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

  // The countdown display follows the clock, so it needs a faster refresh. It only re-renders when the shown value changes.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const c = workout.countdownView();
      setCountdown((prev) => (prev.state === c.state && prev.secondsLeft === c.secondsLeft ? prev : c));
    }, 100);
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

  // Saving happens only here: the explicit Finish press. finish() returns the summary once; a repeat returns null.
  const handleFinish = () => {
    const summary = workout.finish();
    if (!summary || savedSummaries.current.has(summary)) return;
    savedSummaries.current.add(summary);
    // A Standard attempt is owned by the user captured when it was created, even if they have since signed out.
    const info = workout.attemptInfo();
    if (info && info.identity.mode === "standard") {
      setSummaryMode("standard");
      setSaveOutcome(null);
      if (summary.reps >= 1 && info.wall) {
        setStandard("submitting");
        void submitStandardWorkout({
          ownerId: info.identity.ownerId,
          clientSessionId: info.identity.sessionId,
          reps: summary.reps,
          activeMs: summary.activeMs,
          startedAt: info.wall.startedAt,
          completedAt: info.wall.completedAt,
        }).then(setStandard);
      } else {
        setStandard(null);
      }
      return;
    }
    setSummaryMode("beta");
    setStandard(null);
    setSaveOutcome(saveBetaSummary(summary));
  };

  const readiness = view?.ready === true && stage === "running";
  const toggleSkeleton = () => {
    skeletonRef.current = !skeletonRef.current;
    setSkeleton(skeletonRef.current);
  };

  // The live workout is a full-screen layout: lock page scroll behind it and restore it on leave.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Which of steps 2 to 4 is showing. The camera view stays mounted in all of them, so the camera lifecycle is untouched.
  const showSummary = phase === "finished" && snap.summary !== null;
  const inWorkout = phase === "calibrating" || phase === "active" || phase === "paused";

  // One short status line for the camera overlay. A rejected rep is shown only while the workout is active.
  let pillText = statusText(stage, problem, view, phase);
  if (phase === "active" && snap.rejection) pillText = rejectionMessage(snap.rejection);
  const level = view?.feedback.level;
  const pillTone: StatusTone =
    stage === "error" ? "error"
    : stage !== "running" ? "info"
    : phase === "active" && snap.rejection ? "warning"
    : level === "good" || level === "warning" || level === "error" ? level
    : "info";

  // Bottom-bar guidance: what is wrong, or what to do next. Always shown, so a disabled Start is always explained.
  let guidance: string;
  let guidanceTone: StatusTone = "info";
  if (phase === "calibrating") {
    guidance = view?.calibrationHint
      ? calibrationHintText(view.calibrationHint)
      : "Get into the top push-up position with your arms straight. The timer starts when calibration completes.";
  } else if (phase === "active") {
    guidance = snap.rejection ? rejectionMessage(snap.rejection) : "Workout in progress.";
    guidanceTone = snap.rejection ? "warning" : "good";
  } else if (phase === "paused") {
    guidance = "Paused. The timer and rep count are kept.";
  } else if (phase === "discarded") {
    guidance = snap.failure ?? "This attempt was cancelled, so nothing was counted or saved.";
  } else if (phase === "finished") {
    guidance = "Workout finished.";
  } else if (stage !== "running") {
    guidance = statusText(stage, problem, view, phase);
  } else if (countdown.state === "counting") {
    guidance = "Hold your position. The workout starts when the countdown ends.";
    guidanceTone = "good";
  } else if (countdown.state === "waiting" || countdown.state === "started") {
    guidance = view && view.tracking.toLowerCase() === "good" ? "Get ready. Calibration is about to begin." : "Waiting for good tracking before calibration. Stay in view.";
    guidanceTone = "info";
  } else if (view && !view.hasPose) {
    guidance = "No one in view. Step into the camera view.";
    guidanceTone = "warning";
  } else if (readiness) {
    guidance = countdown.state === "off"
      ? "Position good. Press Enable Auto Start when you are ready."
      : "Position good. The countdown begins automatically.";
    guidanceTone = "good";
  } else {
    guidance = view?.feedback.message ?? "Checking your position.";
    guidanceTone = "warning";
  }

  return (
    <div className="fixed inset-0 z-20 bg-canvas pt-[env(safe-area-inset-top)] md:left-60">
      <div className="mx-auto flex h-full w-full max-w-4xl flex-col gap-2 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2">
        <div className="shrink-0">
          <WorkoutStats
            stepLabel={inWorkout ? "Step 3 of 4 · Live workout" : "Step 2 of 4 · Camera positioning"}
            exitLabel={inWorkout ? "Exit" : "Back"}
            reps={snap.reps}
            elapsedMs={snap.elapsedMs}
            dim={!inWorkout}
          />
        </div>

        <div className="min-h-0 flex-1">
          <LiveCameraView
            videoRef={videoRef}
            canvasRef={canvasRef}
            statusText={pillText}
            statusTone={pillTone}
            trackingText={stage === "running" && view ? view.tracking : null}
            skeleton={skeleton}
            onToggleSkeleton={toggleSkeleton}
          >
            {phase === "idle" && stage === "running" && (countdown.state === "counting" || countdown.state === "waiting") && (
              <div className="pointer-events-none absolute inset-0 grid place-items-center" aria-live="assertive">
                <span
                  key={countdown.state === "counting" ? countdown.secondsLeft : "go"}
                  className="screen-enter rounded-3xl bg-canvas/70 px-8 py-4 font-bold tabular-nums text-ink"
                  style={{ fontSize: countdown.state === "counting" ? "clamp(4rem, 22vmin, 9rem)" : "clamp(2rem, 9vmin, 4rem)" }}
                >
                  {countdown.state === "counting" ? countdown.secondsLeft : "Get ready"}
                </span>
              </div>
            )}
            {problem && (
              <div className="absolute inset-0 overflow-y-auto bg-canvas/95 p-4 pt-14" role="alert">
                <h2 className="text-base font-semibold tracking-tight">{problem.title}</h2>
                <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm">
                  {problem.steps.map((st) => (
                    <li key={st}>{st}</li>
                  ))}
                </ol>
                <p className="mt-3 text-xs text-muted">{problem.detail}</p>
                <button
                  type="button"
                  onClick={() => workout.controller.start()}
                  className={`mt-4 w-full rounded-xl bg-accent px-4 py-3 text-sm font-semibold text-accent-ink transition-opacity hover:opacity-90 ${focusRing}`}
                >
                  Try again
                </button>
              </div>
            )}
          </LiveCameraView>
        </div>

        <DepthMeter read={readDepth} phase={phase} />

        <div className="shrink-0 rounded-xl border border-line bg-surface p-3">
          <WorkoutControls
            phase={phase}
            canStart={stage === "running"}
            countdown={countdown}
            guidance={guidance}
            guidanceTone={guidanceTone}
            calibrationProgress={view?.calibrationProgress ?? null}
            onStart={() => workout.armCountdown()}
            onCancelCountdown={() => workout.cancelCountdown()}
            onCancel={() => workout.cancelCalibration()}
            onPause={() => workout.pause()}
            onResume={() => workout.resume()}
            onFinish={handleFinish}
            onDismiss={() => workout.dismissSummary()}
          />
        </div>
      </div>

      {showSummary && snap.summary && (
        <div className="absolute inset-0 z-10 overflow-y-auto bg-canvas px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-[calc(1rem+env(safe-area-inset-top))] md:grid md:place-items-center">
          <div className="mx-auto w-full max-w-md">
            <WorkoutSummary
              summary={snap.summary}
              saveOutcome={saveOutcome}
              mode={summaryMode}
              standard={standard}
              onStartAnother={() => {
                setSaveOutcome(null);
                setStandard(null);
                workout.dismissSummary();
              }}
            />
          </div>
        </div>
      )}

      {blocker.state === "blocked" && (
        <div className="fixed inset-0 z-40 grid place-items-center bg-canvas/80 px-4" role="presentation">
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
