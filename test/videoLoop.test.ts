import { test } from "node:test";
import assert from "node:assert/strict";
import { runVideoLoop } from "../src/index.ts";

type Cb = (now: number, meta: { presentedFrames?: number }) => void;
function rvfcVideo() {
  let cb: Cb | undefined;
  const video = {
    videoWidth: 480, videoHeight: 640, readyState: 4, currentTime: 0,
    requestVideoFrameCallback(c: Cb) { cb = c; return 1; },
  };
  const fire = (presentedFrames?: number) => { const c = cb; cb = undefined; c!(0, { presentedFrames }); };
  return { video, fire, pending: () => cb !== undefined };
}
const okLandmarker = () => {
  const calls: number[] = [];
  return { calls, lm: { detectForVideo: (_v: unknown, ts: number) => { calls.push(ts); return { landmarks: [] }; } } };
};

test("one inference per new presented frame; duplicates are skipped", () => {
  const { video, fire } = rvfcVideo();
  const { lm, calls } = okLandmarker();
  const got: Array<{ w: number; h: number }> = [];
  const loop = runVideoLoop({ video, landmarker: lm, now: () => 100 * (calls.length + 1),
    onResult: (_r, _t, s) => got.push({ w: s.width, h: s.height }) });
  fire(1); fire(1); fire(2);
  assert.deepEqual(loop.stats(), { processed: 2, errors: 0, skipped: 1 });
  assert.deepEqual(got[0], { w: 480, h: 640 });
});

test("timestamps are forced strictly increasing even if the clock repeats", () => {
  const { video, fire } = rvfcVideo();
  const { lm, calls } = okLandmarker();
  runVideoLoop({ video, landmarker: lm, now: () => 100, onResult: () => {} });
  fire(1); fire(2); fire(3);
  assert.deepEqual(calls, [100, 101, 102]);
});

test("inference errors are reported and the loop keeps running", () => {
  const { video, fire } = rvfcVideo();
  let n = 0;
  const errors: unknown[] = [];
  const lm = { detectForVideo: () => { if (++n === 2) throw new Error("boom"); return { landmarks: [] }; } };
  const loop = runVideoLoop({ video, landmarker: lm, now: () => n * 50 + 1, onResult: () => {}, onError: (e) => errors.push(e) });
  fire(1); fire(2); fire(3);
  assert.equal(errors.length, 1);
  assert.deepEqual(loop.stats(), { processed: 2, errors: 1, skipped: 0 });
});

test("an error thrown by the result handler is also contained", () => {
  const { video, fire } = rvfcVideo();
  const { lm } = okLandmarker();
  const loop = runVideoLoop({ video, landmarker: lm, now: () => Math.random() * 1e6 + 1, onResult: () => { throw new Error("handler"); } });
  fire(1); fire(2);
  assert.equal(loop.stats().errors, 2);
});

test("stop() prevents further inference and rescheduling", () => {
  const { video, fire, pending } = rvfcVideo();
  const { lm, calls } = okLandmarker();
  const loop = runVideoLoop({ video, landmarker: lm, now: () => calls.length + 1, onResult: () => {} });
  fire(1);
  loop.stop();
  fire(2);
  assert.equal(calls.length, 1);
  assert.equal(pending(), false);
});

test("rAF fallback: new currentTime counts, unchanged currentTime is skipped", () => {
  let cb: (() => void) | undefined;
  const video = { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 0.1 };
  const { lm, calls } = okLandmarker();
  const loop = runVideoLoop({ video, landmarker: lm, now: () => calls.length + 1, onResult: () => {},
    requestAnimationFrame: (c) => { cb = c; return 1; } });
  const tick = () => { const c = cb; cb = undefined; c!(); };
  tick();                       // currentTime 0.1 is new
  tick();                       // unchanged
  video.currentTime = 0.2; tick();
  assert.deepEqual(loop.stats(), { processed: 2, errors: 0, skipped: 1 });
});

test("no scheduler available -> clear error", () => {
  const video = { videoWidth: 1, videoHeight: 1, readyState: 4, currentTime: 0 };
  assert.throws(() => runVideoLoop({ video, landmarker: okLandmarker().lm, onResult: () => {}, requestAnimationFrame: undefined }), /No frame scheduler/);
});
