import { test } from "node:test";
import assert from "node:assert/strict";
import { TraceRecorder, parseTrace, toPoseFrame } from "../src/index.ts";
import { makeFrame } from "./synth.ts";

const frame = (t: number) => makeFrame(t, 0, { noisePx: 1 });

test("records compact frames, markers and manual count; round-trips through parseTrace", () => {
  const rec = new TraceRecorder({ meta: { cameraView: "front", model: "pose_landmarker_lite" } });
  rec.addFrame(frame(10.04)); rec.addFrame({ timestampMs: 20, landmarks: null }); rec.addFrame(frame(30));
  rec.addMarker("rep", 25); rec.setManualRepCount(7);
  const trace = parseTrace(JSON.parse(rec.serialize()));
  assert.equal(trace.frames.length, 3);
  assert.equal(trace.frames[0].timestampMs, 10);
  assert.equal(trace.frames[1].landmarks, null);
  assert.equal(trace.manualRepCount, 7);
  assert.equal(trace.meta.cameraView, "front");
  assert.deepEqual(trace.markers, [{ tMs: 25, label: "rep", source: "manual" }]);
  assert.ok(String(trace.frames[0].landmarks![11].x).split(".")[1]?.length <= 4, "coordinates rounded to 4 decimals");
  assert.equal(trace.frames[0].worldLandmarks, undefined);
});

test("world landmarks are stored only when requested", () => {
  const f = toPoseFrame({ landmarks: [frame(1).landmarks!], worldLandmarks: [frame(1).landmarks!] }, 1);
  const a = new TraceRecorder(); a.addFrame(f);
  const b = new TraceRecorder({ includeWorldLandmarks: true }); b.addFrame(f);
  assert.equal(a.toTrace().frames[0].worldLandmarks, undefined);
  assert.equal(b.toTrace().frames[0].worldLandmarks!.length, 33);
});

test("maxFrames caps memory and flags truncation", () => {
  const rec = new TraceRecorder({ maxFrames: 2 });
  assert.equal(rec.addFrame(frame(1)), true);
  assert.equal(rec.addFrame(frame(2)), true);
  assert.equal(rec.addFrame(frame(3)), false);
  assert.equal(rec.frameCount, 2);
  assert.equal(rec.toTrace().truncated, true);
});

test("a mid-recording image-size change is kept on the affected frames only", () => {
  const rec = new TraceRecorder();
  rec.addFrame({ ...frame(1), imageSize: { width: 640, height: 480 } });
  rec.addFrame({ ...frame(2), imageSize: { width: 640, height: 480 } });
  rec.addFrame({ ...frame(3), imageSize: { width: 480, height: 640 } });
  const t = rec.toTrace();
  assert.deepEqual(t.imageSize, { width: 640, height: 480 });
  assert.equal(t.frames[1].imageSize, undefined);
  assert.deepEqual(t.frames[2].imageSize, { width: 480, height: 640 });
});

test("manual count must be a non-negative integer", () => {
  const rec = new TraceRecorder();
  assert.throws(() => rec.setManualRepCount(-1));
  assert.throws(() => rec.setManualRepCount(2.5));
});

test("parseTrace rejects malformed traces with a useful message", () => {
  assert.throws(() => parseTrace(null), /not an object/);
  assert.throws(() => parseTrace({ version: 2, frames: [] }), /version/);
  assert.throws(() => parseTrace({ frames: [{ timestampMs: 5, landmarks: [] }] }), /frame 0 landmarks/);
  assert.throws(() => parseTrace({ frames: [{ timestampMs: 5, landmarks: null }, { timestampMs: 5, landmarks: null }] }), /not increasing/);
  assert.throws(() => parseTrace({ imageSize: { width: 0, height: 480 }, frames: [] }), /imageSize/);
});

test("parseTrace accepts a pre-version Stage 1 style trace", () => {
  const t = parseTrace({ imageSize: { width: 640, height: 480 }, frames: [{ timestampMs: 1, landmarks: null }] });
  assert.equal(t.version, 1);
  assert.equal(t.manualRepCount, null);
});

test("manual count can be cleared with null", () => {
  const rec = new TraceRecorder();
  rec.setManualRepCount(4);
  rec.setManualRepCount(null);
  assert.equal(rec.toTrace().manualRepCount, null);
});
