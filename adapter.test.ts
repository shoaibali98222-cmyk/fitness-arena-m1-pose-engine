import { test } from "node:test";
import assert from "node:assert/strict";
import { toPoseFrame } from "../src/index.ts";
import { makeFrame } from "./synth.ts";

const lms = makeFrame(1, 0).landmarks!;

test("no pose / empty / missing result -> landmarks null", () => {
  assert.equal(toPoseFrame({ landmarks: [] }, 5).landmarks, null);
  assert.equal(toPoseFrame({}, 5).landmarks, null);
  assert.equal(toPoseFrame(null, 5).landmarks, null);
  assert.equal(toPoseFrame(undefined, 5).timestampMs, 5);
});

test("uses the first pose only, with world landmarks and image size", () => {
  const other = lms.map((l) => ({ ...l, x: 0 }));
  const f = toPoseFrame({ landmarks: [lms, other], worldLandmarks: [lms, other] }, 42, { width: 480, height: 640 });
  assert.equal(f.landmarks!.length, 33);
  assert.equal(f.landmarks![11].x, lms[11].x);
  assert.equal(f.worldLandmarks!.length, 33);
  assert.deepEqual(f.imageSize, { width: 480, height: 640 });
});

test("landmarks are copied, so recycled source buffers cannot corrupt the frame", () => {
  const src = lms.map((l) => ({ ...l }));
  const f = toPoseFrame({ landmarks: [src] }, 1);
  src[11].x = 999;
  assert.notEqual(f.landmarks![11].x, 999);
});

test("invalid image sizes are ignored", () => {
  assert.equal(toPoseFrame({ landmarks: [lms] }, 1, { width: 0, height: 0 }).imageSize, undefined);
});
