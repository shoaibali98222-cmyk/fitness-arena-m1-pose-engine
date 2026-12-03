import { test } from "node:test";
import assert from "node:assert/strict";
import { PushUpEngine, PushUpSession, TraceRecorder, parseTrace, runVideoLoop } from "../src/index.ts";
import type { PoseFrame } from "../src/index.ts";
import { asMediaPipeResult } from "./helpers.ts";
import { buildSession, W, H } from "./synth.ts";

type Cb = (now: number, meta: { presentedFrames?: number }) => void;

/** Drive frames through: fake video -> runVideoLoop -> fake landmarker -> session. */
function drive(frames: PoseFrame[], session: PushUpSession, size = { width: W, height: H }) {
  let cb: Cb | undefined;
  let i = 0;
  const video = { videoWidth: size.width, videoHeight: size.height, readyState: 4, currentTime: 0,
    requestVideoFrameCallback(c: Cb) { cb = c; return 1; } };
  const loop = runVideoLoop({
    video,
    landmarker: { detectForVideo: () => asMediaPipeResult(frames[i]) },
    now: () => frames[i].timestampMs,
    onResult: (r, t, s) => session.handleResult(r, t, s),
  });
  for (i = 0; i < frames.length; i++) { const c = cb!; cb = undefined; c(0, { presentedFrames: i + 1 }); }
  return loop.stats();
}

test("end to end: fake MediaPipe -> loop -> session -> engine counts, recorder captures", () => {
  const { frames } = buildSession({ reps: Array.from({ length: 5 }, () => ({ periodMs: 2000, depth: 1 })), opts: { noisePx: 2 },
    dropouts: [[6000, 6100]] });
  const recorder = new TraceRecorder({ meta: { cameraView: "front" } });
  const session = new PushUpSession({ recorder });
  session.start();
  const stats = drive(frames, session);

  assert.equal(stats.errors, 0);
  assert.equal(stats.processed, frames.length);
  assert.equal(session.engine.repCount, 5);
  assert.equal(recorder.frameCount, frames.length);
  const labels = recorder.toTrace().markers.map((m) => m.label);
  assert.ok(labels.includes("calibration_complete"));
  assert.ok(labels.includes("rep_counted:5"));
  assert.ok(recorder.toTrace().markers.every((m) => m.source === "engine"));
});

test("a recorded trace replays through a fresh engine to the same count (rounding does not change it)", () => {
  const { frames } = buildSession({ reps: Array.from({ length: 6 }, () => ({ periodMs: 1800, depth: 1 })), opts: { noisePx: 2 } });
  const recorder = new TraceRecorder();
  const session = new PushUpSession({ recorder });
  session.start();
  drive(frames, session);
  recorder.setManualRepCount(6);

  const json = recorder.serialize();
  const trace = parseTrace(JSON.parse(json));
  const engine = new PushUpEngine({ imageSize: trace.imageSize });
  engine.startCalibration();
  for (const f of trace.frames) engine.processFrame(f);
  assert.equal(engine.repCount, session.engine.repCount);
  assert.equal(engine.repCount, trace.manualRepCount);
  console.log(`# trace size: ${(json.length / 1024).toFixed(0)} KB for ${trace.frames.length} frames`);
});

test("portrait/other frame sizes: declared imageSize gives the same calibration and count", () => {
  const { frames } = buildSession({ reps: Array.from({ length: 4 }, () => ({ periodMs: 2000, depth: 1 })), opts: { noisePx: 1 } });
  // Same pixel positions, re-normalised to a 480x640 portrait frame.
  const portrait: PoseFrame[] = frames.map((f) => ({
    ...f, imageSize: { width: 480, height: 640 },
    landmarks: f.landmarks && f.landmarks.map((l) => ({ ...l, x: (l.x * W) / 480, y: (l.y * H) / 640 })),
  }));
  const run = (fs: PoseFrame[]) => {
    const e = new PushUpEngine(); e.startCalibration();
    let base: unknown;
    for (const f of fs) for (const ev of e.processFrame(f).events) if (ev.type === "calibration_complete") base = ev.baseline;
    return { count: e.repCount, base: base as { left: number; right: number } };
  };
  const a = run(frames), b = run(portrait);
  assert.equal(b.count, 4);
  assert.equal(a.count, b.count);
  assert.ok(Math.abs(a.base.left - b.base.left) < 1e-9);
});
