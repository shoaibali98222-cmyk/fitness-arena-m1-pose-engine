import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CONFIG, type FrameResult, type Landmark } from "../app/src/workout/m1Bridge.ts";
import { DEFAULT_FRAMING_LIMITS, INITIAL_READINESS, evaluateFraming, updateReadiness, type FramingReport } from "../app/src/workout/framing.ts";
import { liveFeedback } from "../app/src/workout/feedback.ts";

/** A plausible front-view upper body: shoulders ~0.3 apart, centred; all visible. */
function frontPose(overrides: Partial<Record<number, Partial<Landmark>>> = {}): Landmark[] {
  const lms: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.99 }));
  const set = (i: number, x: number, y: number) => { lms[i] = { x, y, z: 0, visibility: 0.99 }; };
  set(11, 0.35, 0.4); set(12, 0.65, 0.4); // shoulders (0.30 apart)
  set(13, 0.3, 0.55); set(14, 0.7, 0.55); // elbows
  set(15, 0.28, 0.7); set(16, 0.72, 0.7); // wrists
  for (const [i, o] of Object.entries(overrides)) lms[Number(i)] = { ...lms[Number(i)], ...o } as Landmark;
  return lms;
}

// ---------- framing ----------

test("a well-placed front-view user is ready", () => {
  const r = evaluateFraming(frontPose());
  assert.equal(r.state, "ready");
  assert.deepEqual(r.issues, []);
  assert.ok(Math.abs((r.shoulderWidth ?? 0) - 0.3) < 1e-9);
});

test("no pose or too few landmarks is no_pose", () => {
  assert.equal(evaluateFraming(null).state, "no_pose");
  assert.equal(evaluateFraming(undefined).state, "no_pose");
  assert.equal(evaluateFraming([]).state, "no_pose");
});

test("a required joint with low visibility is not_visible", () => {
  const r = evaluateFraming(frontPose({ 15: { visibility: 0.1 } }));
  assert.equal(r.state, "adjust");
  assert.ok(r.issues.includes("not_visible"));
});

test("a missing visibility value is treated as not visible (M1 convention)", () => {
  const lms = frontPose();
  lms[13] = { x: 0.3, y: 0.55, z: 0 };
  assert.ok(evaluateFraming(lms).issues.includes("not_visible"));
});

test("too far and too close are judged from the shoulder width", () => {
  const far = evaluateFraming(frontPose({ 11: { x: 0.46 }, 12: { x: 0.54 } }));
  assert.ok(far.issues.includes("too_far"), "shoulders 0.08 apart is too far");
  const close = evaluateFraming(frontPose({ 11: { x: 0.1 }, 12: { x: 0.9 } }));
  assert.ok(close.issues.includes("too_close"), "shoulders 0.8 apart is too close");
});

test("points too close to a frame edge are off_frame", () => {
  const r = evaluateFraming(frontPose({ 15: { x: 0.005 } }));
  assert.ok(r.issues.includes("off_frame"));
});

test("width is unknown (null) when shoulders are not both visible", () => {
  const r = evaluateFraming(frontPose({ 11: { visibility: 0 } }));
  assert.equal(r.shoulderWidth, null);
  assert.ok(r.issues.includes("not_visible"));
});

test("limits and visibility threshold can be injected, and the defaults come from M1", () => {
  const strict = { ...DEFAULT_FRAMING_LIMITS, minShoulderWidth: 0.5 };
  assert.ok(evaluateFraming(frontPose(), strict).issues.includes("too_far"));
  assert.equal(DEFAULT_CONFIG.visibilityThreshold, 0.5, "M1 threshold the framing relies on");
});

// ---------- readiness hold ----------

test("readiness needs the good framing to hold for the full hold time", () => {
  const good: FramingReport = { state: "ready", issues: [], shoulderWidth: 0.3 };
  let s = updateReadiness(INITIAL_READINESS, good, 0, 1000);
  assert.equal(s.ready, false);
  s = updateReadiness(s, good, 999, 1000);
  assert.equal(s.ready, false, "not yet at the hold time");
  s = updateReadiness(s, good, 1000, 1000);
  assert.equal(s.ready, true);
});

test("a single bad frame resets the hold", () => {
  const good: FramingReport = { state: "ready", issues: [], shoulderWidth: 0.3 };
  const bad: FramingReport = { state: "adjust", issues: ["too_far"], shoulderWidth: 0.05 };
  let s = updateReadiness(INITIAL_READINESS, good, 0, 1000);
  s = updateReadiness(s, bad, 500, 1000);
  s = updateReadiness(s, good, 600, 1000);
  assert.equal(s.ready, false, "the streak restarted at 600");
  assert.equal(updateReadiness(s, good, 1600, 1000).ready, true);
});

test("a clock that goes backwards resets readiness", () => {
  const good: FramingReport = { state: "ready", issues: [], shoulderWidth: 0.3 };
  let s = updateReadiness(INITIAL_READINESS, good, 5000, 1000);
  s = updateReadiness(s, good, 6500, 1000);
  assert.equal(s.ready, true);
  s = updateReadiness(s, good, 100, 1000);
  assert.equal(s.ready, false, "clock went back, streak must restart");
});

// ---------- live feedback ----------

const frame = (status: FrameResult["tracking"]["status"], reasons: string[] = []): FrameResult => ({
  timestampMs: 0, state: "active", phase: "top", repCount: 0,
  tracking: { status, sides: { left: "good", right: "good" }, reasons },
  signal: { ratio: 1, smoothedRatio: 1, perSide: { left: 1, right: 1 } },
  angles: { elbow2D: { left: null, right: null }, elbow3D: { left: null, right: null } },
  calibration: null, events: [],
});
const READY: FramingReport = { state: "ready", issues: [], shoulderWidth: 0.3 };

test("pause takes priority over everything else", () => {
  const f = liveFeedback({ paused: true, framing: READY, ready: true, frame: frame("lost") });
  assert.equal(f.level, "info");
  assert.match(f.message, /Paused/);
});

test("framing guidance comes before tracking guidance", () => {
  const f = liveFeedback({ paused: false, framing: { state: "adjust", issues: ["too_far"], shoulderWidth: 0.05 }, ready: false, frame: frame("good") });
  assert.equal(f.level, "warning");
  assert.match(f.message, /closer/);
});

test("no pose asks the user to step into view", () => {
  const f = liveFeedback({ paused: false, framing: { state: "no_pose", issues: [], shoulderWidth: null }, ready: false, frame: null });
  assert.match(f.message, /Step into/);
});

test("waiting for readiness and waiting for the first frame are informational", () => {
  assert.equal(liveFeedback({ paused: false, framing: READY, ready: false, frame: null }).level, "info");
  assert.match(liveFeedback({ paused: false, framing: READY, ready: true, frame: null }).message, /first frame/);
});

test("tracking status wording comes from M1 labels", () => {
  const lost = liveFeedback({ paused: false, framing: READY, ready: true, frame: frame("lost") });
  assert.equal(lost.level, "error");
  assert.match(lost.message, /lost/i);
  const weak = liveFeedback({ paused: false, framing: READY, ready: true, frame: frame("degraded", ["low_visibility"]) });
  assert.equal(weak.level, "warning");
  assert.match(weak.message, /Shoulder or wrist not clearly visible/, "M1's own reason text is reused");
  assert.equal(liveFeedback({ paused: false, framing: READY, ready: true, frame: frame("good") }).level, "good");
});
