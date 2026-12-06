/**
 * Runtime proof that the M1 modules work when imported through the M2 app (see m1Bridge.ts).
 * Pure and side-effect free: it never opens a camera, loads a model or touches the network.
 * Shown on /dev, and run by test/m1-reuse.test.ts under Node.
 *
 * Not a substitute for real-camera validation: the frames below are synthetic.
 */
import {
  MODEL_URLS, PushUpSession, buildOverlay, calibrationHintText, describeCameraError, describeModelError,
  loadPoseLandmarker, openCamera, phaseLabel, runVideoLoop, trackingReasonText,
  type EngineEvent, type Landmark, type VideoLike,
} from "./m1Bridge.ts";

export interface ReuseCheck { name: string; ok: boolean; detail: string }

/** Runs one check and turns an exception into a failed result instead of crashing the page. */
export function safeCheck(name: string, fn: () => string): ReuseCheck {
  try {
    return { name, ok: true, detail: fn() };
  } catch (err) {
    return { name, ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

function expect(cond: boolean, message: string): void {
  if (!cond) throw new Error(message);
}

// ---- tiny synthetic front-view plank, shaped like a MediaPipe result (real tests use test/synth.ts) ----
const W = 640, H = 480, SW = 150;

function plank(depth: number): Landmark[] {
  const span = 1.5 * SW * (1 - 0.75 * depth), shoulderY = 384 - span, cx = 320;
  const lm: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0 }));
  const set = (i: number, x: number, y: number) => { lm[i] = { x: x / W, y: y / H, z: 0, visibility: 0.9 }; };
  set(11, cx - SW / 2, shoulderY); set(12, cx + SW / 2, shoulderY);
  set(13, cx - SW / 2 - 60, shoulderY + span / 2); set(14, cx + SW / 2 + 60, shoulderY + span / 2);
  set(15, cx - SW / 2 - 40, 384); set(16, cx + SW / 2 + 40, 384);
  set(23, cx - SW * 0.35, shoulderY + 0.1 * SW); set(24, cx + SW * 0.35, shoulderY + 0.1 * SW);
  return lm;
}

/** 40 still frames at the top (calibration), then one full-depth rep, then a short rest at the top. */
function onePushUpDepths(): number[] {
  const depths: number[] = Array(40).fill(0);
  for (let i = 0; i < 34; i++) depths.push(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 34));
  return depths.concat(Array(7).fill(0));
}

interface LoopRun { events: EngineEvent[]; repCount: number; processed: number; errors: number; frames: number }

/** Drives the REAL M1 chain: runVideoLoop -> toPoseFrame -> PushUpSession -> PushUpEngine, with a fake video and landmarker. */
function runLoopOnSyntheticPushUp(): LoopRun {
  const depths = onePushUpDepths();
  let callback: ((now: number, meta: { presentedFrames?: number }) => void) | undefined;
  const video: VideoLike = {
    videoWidth: W, videoHeight: H, readyState: 4, currentTime: 0,
    requestVideoFrameCallback(cb) { callback = cb; return 1; },
  };
  let index = 0, clock = 0;
  const events: EngineEvent[] = [];
  const session = new PushUpSession();
  session.start();
  const loop = runVideoLoop({
    video,
    landmarker: { detectForVideo: () => ({ landmarks: [plank(depths[index])] }) },
    now: () => clock,
    onResult: (result, timestampMs, size) => { events.push(...session.handleResult(result, timestampMs, size).events); },
  });
  for (index = 0; index < depths.length; index++) {
    clock = (index + 1) * 59; // about 17 fps, like the Android device in the M0 test
    const cb = callback; callback = undefined;
    cb?.(0, { presentedFrames: index + 1 });
  }
  loop.stop();
  const stats = loop.stats();
  return { events, repCount: session.engine.repCount, processed: stats.processed, errors: stats.errors, frames: depths.length };
}

export function runM1ReuseChecks(): ReuseCheck[] {
  let run: LoopRun | undefined;
  const loopRun = (): LoopRun => (run ??= runLoopOnSyntheticPushUp());

  return [
    safeCheck("Camera module (web/src/camera.ts)", () => {
      expect(typeof openCamera === "function", "openCamera is not a function");
      return "openCamera is available";
    }),
    safeCheck("MediaPipe loader (web/src/mediapipe.ts)", () => {
      expect(typeof loadPoseLandmarker === "function", "loadPoseLandmarker is not a function");
      expect(MODEL_URLS.lite.includes("pose_landmarker_lite"), "the default model is not Lite");
      return "loadPoseLandmarker available, Lite model configured (not loaded here)";
    }),
    safeCheck("Skeleton geometry (buildOverlay)", () => {
      const overlay = buildOverlay(plank(0), { threshold: 0.5, lockedSides: null });
      expect(overlay.segments.length === 12 && overlay.points.length === 12, `got ${overlay.segments.length} segments, ${overlay.points.length} points`);
      return "12 segments and 12 points from a synthetic pose";
    }),
    safeCheck("Camera error messages", () => {
      const denied = describeCameraError(Object.assign(new Error("x"), { name: "NotAllowedError" }), { secureContext: true, hasMediaDevices: true });
      expect(/permission/i.test(denied.title) && denied.steps.length > 0, `unexpected title: ${denied.title}`);
      const insecure = describeCameraError(new Error("x"), { secureContext: false, hasMediaDevices: false });
      expect(/not secure/i.test(insecure.title), `unexpected title: ${insecure.title}`);
      return "permission-denied and insecure-context messages";
    }),
    safeCheck("Model error messages", () => {
      const e = describeModelError(new Error("Failed to fetch"));
      expect(/pose model/i.test(e.title) && /Failed to fetch/.test(e.detail), `unexpected: ${e.title}`);
      return "model-load failure message keeps the technical detail";
    }),
    safeCheck("Labels and hints", () => {
      expect(phaseLabel("descending") === "Going down", "phase label");
      expect(calibrationHintText("hold_still").length > 0, "calibration hint");
      expect(trackingReasonText(["jump"]).length > 0, "tracking reason");
      return "phase, calibration and tracking texts";
    }),
    safeCheck("Video loop feeds every frame without errors", () => {
      const r = loopRun();
      expect(r.processed === r.frames && r.errors === 0, `processed ${r.processed}/${r.frames}, errors ${r.errors}`);
      return `${r.processed} of ${r.frames} frames processed, 0 errors`;
    }),
    safeCheck("Engine calibrates through the M1 session", () => {
      const done = loopRun().events.some((e) => e.type === "calibration_complete");
      expect(done, "no calibration_complete event");
      return "calibration_complete emitted";
    }),
    safeCheck("Engine counts a synthetic push-up", () => {
      const r = loopRun();
      const counted = r.events.filter((e) => e.type === "rep_counted").length;
      expect(r.repCount === 1 && counted === 1, `repCount ${r.repCount}, rep_counted events ${counted}`);
      return "exactly 1 repetition (synthetic frames, not real-camera accuracy)";
    }),
  ];
}
