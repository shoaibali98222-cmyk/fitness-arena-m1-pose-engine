import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FpsMeter, buildOverlay, calibrationHintText, compareCounts, describeCameraError, describeModelError,
  makeTraceFilename, parseManualCount, phaseLabel, statusHeadline, trackingLabel, trackingReasonText,
} from "../web/src/ui-logic.ts";
import { PushUpEngine } from "../src/index.ts";
import { makeFrame } from "./synth.ts";

const ok = { secureContext: true, hasMediaDevices: true };
const named = (name: string) => Object.assign(new Error("x"), { name });

test("camera errors map to understandable titles and actionable steps", () => {
  assert.match(describeCameraError(named("NotAllowedError"), ok).title, /permission/i);
  assert.match(describeCameraError(named("NotFoundError"), ok).title, /No camera/);
  assert.match(describeCameraError(named("NotReadableError"), ok).title, /busy/);
  assert.match(describeCameraError(named("OverconstrainedError"), ok).title, /not available/);
  assert.match(describeCameraError(named("NotSupportedError"), ok).title, /does not support the camera/);
  assert.match(describeCameraError(new Error("weird"), ok).title, /could not be started/);
  for (const n of ["NotAllowedError", "NotFoundError", "NotReadableError", "AbortError", "Other"]) {
    assert.ok(describeCameraError(named(n), ok).steps.length >= 1);
  }
});

test("insecure context and missing mediaDevices are diagnosed before the raw error", () => {
  const insecure = describeCameraError(new TypeError("undefined"), { secureContext: false, hasMediaDevices: false });
  assert.match(insecure.title, /not secure/);
  assert.match(insecure.steps.join(" "), /https/);
  assert.match(describeCameraError(new Error("x"), { secureContext: true, hasMediaDevices: false }).title, /cannot access a camera/);
});

test("model error mentions connection and blockers and keeps technical detail", () => {
  const e = describeModelError(new Error("Failed to fetch"));
  assert.match(e.steps.join(" "), /internet/);
  assert.match(e.steps.join(" "), /jsdelivr/);
  assert.match(e.detail, /Failed to fetch/);
});

test("labels and headline", () => {
  assert.equal(phaseLabel("descending"), "Going down");
  assert.equal(phaseLabel(null), "–");
  assert.equal(trackingLabel("degraded"), "Weak");
  assert.equal(statusHeadline(null), "Ready");
  assert.match(calibrationHintText("not_in_plank_position"), /top push-up position/);
  assert.equal(calibrationHintText("unknown_hint"), calibrationHintText("waiting_for_pose"));
  assert.equal(trackingReasonText(["wrist_above_shoulder", "arm_too_long", "jump"]), "Unusual camera angle or pose; Sudden jump in position (ignored)");
});

test("headline follows engine state: calibration hint, lost, then phase", () => {
  const e = new PushUpEngine();
  e.startCalibration();
  assert.match(statusHeadline(e.processFrame(makeFrame(60, 0, { hipDropSw: 1.2 }))), /Standing up|waiting|hold|position/i);
  const lost = e.processFrame({ timestampMs: 120, landmarks: null });
  assert.equal(lost.state, "calibrating");
});

test("FpsMeter measures frames per second over a sliding window", () => {
  const m = new FpsMeter(1000);
  assert.equal(m.fps, null);
  for (let t = 0; t <= 2000; t += 50) m.push(t);
  assert.ok(Math.abs(m.fps! - 20) < 0.5);
  m.reset();
  assert.equal(m.fps, null);
});

test("manual count parsing", () => {
  assert.deepEqual(parseManualCount(""), { ok: true, value: null });
  assert.deepEqual(parseManualCount(" 12 "), { ok: true, value: 12 });
  assert.deepEqual(parseManualCount("0"), { ok: true, value: 0 });
  for (const bad of ["-1", "2.5", "abc", "1000", "1e3"]) assert.equal(parseManualCount(bad).ok, false, bad);
});

test("compareCounts states the difference and never claims accuracy", () => {
  assert.match(compareCounts(10, null), /Enter your own count/);
  assert.match(compareCounts(10, 10), /the same as/);
  assert.match(compareCounts(12, 10), /2 higher than/);
  assert.match(compareCounts(8, 10), /2 lower than/);
  assert.match(compareCounts(10, 10), /not an accuracy measure/);
});

test("trace filename uses local date and time", () => {
  assert.equal(makeTraceFilename(new Date(2026, 11, 3, 14, 5, 9)), "fitness-arena-trace-20261203-140509.json");
});

test("overlay: marks confident vs low-visibility segments and the locked arm segments", () => {
  const lms = makeFrame(1, 0).landmarks!.map((l) => ({ ...l }));
  lms[15].visibility = 0.1; // left wrist low confidence
  const all = buildOverlay(lms, { threshold: 0.5, lockedSides: null });
  assert.equal(all.segments.length, 12);
  assert.equal(all.points.length, 12);
  const leftForearm = all.segments.find((s) => s.role === "A" && s.a[0] === lms[13].x && s.b[0] === lms[15].x)!;
  assert.equal(leftForearm.confident, false);

  const leftOnly = buildOverlay(lms, { threshold: 0.5, lockedSides: ["left"] });
  const rightForearm = leftOnly.segments.find((s) => s.role === "A" && s.a[0] === lms[14].x && s.b[0] === lms[16].x)!;
  assert.equal(rightForearm.locked, false);
  assert.equal(leftOnly.segments.find((s) => s.role === "A" && s.a[0] === lms[13].x)!.locked, true);
  assert.ok(leftOnly.segments.filter((s) => s.role !== "A").every((s) => s.locked === false));
});

test("overlay: no pose or short landmark list gives an empty overlay", () => {
  assert.deepEqual(buildOverlay(null, { threshold: 0.5, lockedSides: null }), { segments: [], points: [] });
  assert.deepEqual(buildOverlay([], { threshold: 0.5, lockedSides: null }), { segments: [], points: [] });
});
