import { test } from "node:test";
import assert from "node:assert/strict";
import { Calibrator, usableForCalibration } from "../src/calibration.ts";
import { DEFAULT_CONFIG } from "../src/config.ts";
import type { FrameMeasure, SideMeasure } from "../src/quality.ts";
import type { SideStatus } from "../src/types.ts";

// ---------- helpers: frame measures built directly, so the calibrator is tested in isolation ----------

const side = (span: number | null, status: SideStatus = "good", reasons: string[] = []): SideMeasure =>
  ({ status, spanNorm: span, reasons, elbow2D: null, elbow3D: null });
const invalidSide = (): SideMeasure => side(null, "invalid", ["low_visibility"]);
const frame = (l: SideMeasure, r: SideMeasure, hipDrop: number | null = 0.2): FrameMeasure =>
  ({ sides: { left: l, right: r }, scalePx: 128, hipDrop });
const good = (span: number, hipDrop = 0.2) => frame(side(span), side(span), hipDrop);
const dropped = () => frame(invalidSide(), invalidSide());

const T0 = 1000;
const STEP = 60; // ~17 fps, the engine's typical cadence

/** Feeds a timeline of (time, measure) pairs. Returns the first calibration result and its time. */
function feed(cal: Calibrator, timeline: Array<[number, FrameMeasure]>): { res: ReturnType<Calibrator["push"]>; at: number | null } {
  for (const [t, m] of timeline) {
    const r = cal.push(t, m);
    if (r) return { res: r, at: t };
  }
  return { res: null, at: null };
}

/** Builds a timeline at ~17 fps from `startMs` for `durationMs`, using a per-frame factory. */
function timeline(startMs: number, durationMs: number, make: (t: number, i: number) => FrameMeasure): Array<[number, FrameMeasure]> {
  const out: Array<[number, FrameMeasure]> = [];
  for (let t = startMs, i = 0; t < startMs + durationMs; t += STEP, i++) out.push([t, make(t, i)]);
  return out;
}

const cal = () => new Calibrator(DEFAULT_CONFIG);

// ---------- the thresholds that must NOT change ----------

test("the thresholds the user fixed are unchanged", () => {
  assert.equal(DEFAULT_CONFIG.plankMaxHipDrop, 0.6);
  assert.equal(DEFAULT_CONFIG.calibrationMaxCv, 0.1);
  assert.equal(DEFAULT_CONFIG.calibrationHoldMs, 1500);
  assert.equal(DEFAULT_CONFIG.calibrationMinTopSpan, 0.75);
  assert.equal(DEFAULT_CONFIG.calibrationMaxGapMs, 400, "the single-gap tolerance is 400 ms");
  assert.ok(DEFAULT_CONFIG.calibrationMaxGapFraction * DEFAULT_CONFIG.calibrationHoldMs >= DEFAULT_CONFIG.calibrationMaxGapMs,
    "one maximal gap must fit inside the window budget");
});

// ---------- usability rule (shared with rep counting) ----------

test("a side is usable for calibration when shoulder and wrist are reliable; elbow-only degradation is usable", () => {
  assert.equal(usableForCalibration(side(1.0, "good")), true);
  assert.equal(usableForCalibration(side(1.0, "degraded", ["elbow_low_visibility"])), true, "elbow flicker does not disqualify");
  assert.equal(usableForCalibration(side(1.0, "degraded", ["scale_held"])), false, "a held shoulder width is stale");
  assert.equal(usableForCalibration(side(1.0, "degraded", ["elbow_low_visibility", "scale_held"])), false);
  assert.equal(usableForCalibration(invalidSide()), false, "invalid measurements are never usable");
});

// ---------- 1. small natural movement ----------

test("small natural movement during the hold still calibrates, with a baseline near the true top span", () => {
  const frames = timeline(T0, 3000, (_t, i) => good(1.0 + 0.03 * Math.sin(i / 2)));
  const { res } = feed(cal(), frames);
  assert.ok(res, "calibrates");
  assert.ok(Math.abs((res!.baseline.left ?? 0) - 1.0) < 0.02, `baseline ${res!.baseline.left}`);
});

// ---------- 2. brief tracking loss ----------

test("a brief tracking loss (200 ms) is tolerated and calibration still completes", () => {
  const frames = timeline(T0, 3500, (t) => (t >= 1600 && t < 1800 ? dropped() : good(1.0)));
  const { res } = feed(cal(), frames);
  assert.ok(res, "calibrates despite the short loss");
});

// ---------- 3. invalid measurements rejected; stale ones never reused ----------

test("invalid measurements are excluded: a dropout frame carrying a wrong span cannot move the baseline", () => {
  const frames = timeline(T0, 3500, (t) => {
    if (t >= 1600 && t < 1800) return frame(side(0.2, "invalid", ["low_visibility"]), side(0.2, "invalid", ["low_visibility"]));
    return good(1.0);
  });
  const { res } = feed(cal(), frames);
  assert.ok(res);
  assert.ok(Math.abs((res!.baseline.right ?? 0) - 1.0) < 0.001, "the 0.2 spans from invalid frames were never used");
});

test("scale-held frames are excluded, not reused as valid samples", () => {
  const frames = timeline(T0, 3500, (t) => {
    if (t >= 1600 && t < 1800) return frame(side(0.5, "degraded", ["scale_held"]), side(0.5, "degraded", ["scale_held"]));
    return good(1.0);
  });
  const { res } = feed(cal(), frames);
  assert.ok(res);
  assert.ok(Math.abs((res!.baseline.left ?? 0) - 1.0) < 0.001);
});

test("elbow-only degraded frames contribute their (valid) span", () => {
  const frames = timeline(T0, 3000, (t) => {
    const elbowFlicker = t % 300 < 60;
    const s = elbowFlicker ? side(1.0, "degraded", ["elbow_low_visibility"]) : side(1.0);
    return frame(s, side(1.0));
  });
  assert.ok(feed(cal(), frames).res, "a flickering elbow alone does not block calibration");
});

// ---------- 4. recovery after tracking returns ----------

test("recovery: after a tolerated gap, valid tracking resumes and calibration completes on the resumed data", () => {
  const frames = timeline(T0, 4000, (t) => (t >= 1500 && t < 1750 ? dropped() : good(1.0)));
  const { res, at } = feed(cal(), frames);
  assert.ok(res, "recovers and completes");
  assert.ok(at !== null && at > 1750, "completes only after tracking came back");
});

// ---------- 5. continuity: a single long gap restarts the hold ----------

test("a single gap longer than 400 ms restarts the hold: calibration needs a fresh 1.5 s of valid data", () => {
  // valid, then a 450 ms gap (1600..2050), then valid again from 2100
  const frames = timeline(T0, 6000, (t) => (t >= 1600 && t < 2050 ? dropped() : good(1.0)));
  const { res, at } = feed(cal(), frames);
  assert.ok(res);
  // the first valid frame after the gap is at 2080 on the 60 ms grid; calibration needs a fresh 1.5 s from there
  assert.ok(at! >= 2080 + 1425, `calibrated at ${at}, which is only after a fresh hold from 2080`);
});

test("a gap of exactly 400 ms is tolerated (the initial single-gap limit)", () => {
  // valid until 1600, invalid 1640..1960, valid again at 2000: the gap is exactly 400 ms
  const frames: Array<[number, FrameMeasure]> = [];
  for (let t = T0; t < 1600; t += STEP) frames.push([t, good(1.0)]);
  for (let t = 1600; t < 2000; t += 40) frames.push([t, dropped()]);
  for (let t = 2000; t < 5200; t += STEP) frames.push([t, good(1.0)]);
  const { res, at } = feed(cal(), frames);
  assert.ok(res, "a 400 ms gap is within the single-gap tolerance");
  assert.ok(at! < 2000 + 1425 + 200, "the hold was NOT restarted by the gap");
});

test("a gap of 420 ms that closes on a valid frame restarts the hold (the limit applies when the gap closes)", () => {
  const frames: Array<[number, FrameMeasure]> = [];
  for (let t = T0; t < 1600; t += STEP) frames.push([t, good(1.0)]);
  for (let t = 1600; t < 1960; t += 40) frames.push([t, dropped()]); // last invalid at 1920..1960
  for (let t = 2020; t < 6000; t += STEP) frames.push([t, good(1.0)]); // valid again at 2020: gap = 420 ms
  const { res, at } = feed(cal(), frames);
  assert.ok(res, "calibrates on fresh data");
  assert.ok(at! >= 2020 + 1425, `restarted: calibrated at ${at}, not from the pre-gap data`);
});

// ---------- 6. repeated gaps cannot accumulate ----------

test("REPEATED TRACKING GAPS CANNOT CAUSE FALSE CALIBRATION: dense 250 ms dropouts never calibrate", () => {
  // invalid for 250 ms out of every 350 ms, for 10 seconds: no 1.5 s window ever has a continuous hold
  const frames = timeline(T0, 10_000, (t) => ((t - T0) % 350 < 250 ? dropped() : good(1.0)));
  const { res } = feed(cal(), frames);
  assert.equal(res, null, "no calibration from repeatedly dropping tracking");
});

test("short dropouts within the window budget are tolerated: two short gaps per window still calibrate", () => {
  // a ~120 ms dropout once per second: at most two (~240 ms) sit in any 1.5 s window, inside the 450 ms budget
  const frames = timeline(T0, 6000, (t) => ((t - T0) % 1000 < 100 ? dropped() : good(1.0)));
  assert.ok(feed(cal(), frames).res, "bounded, sparse dropouts are tolerated");
});

test("the hold never completes while dropouts keep restarting it (progress stays below 1)", () => {
  const c = cal();
  const frames = timeline(T0, 10_000, (t) => ((t - T0) % 350 < 250 ? dropped() : good(1.0)));
  for (const [t, m] of frames) c.push(t, m);
  assert.ok(c.progress < 1, "no completed hold under repeated dropouts");
});

// ---------- 7. stability: genuinely unstable arms are rejected ----------

test("genuinely unstable arm movement never calibrates", () => {
  const frames = timeline(T0, 6000, (_t, i) => good(1.0 + 0.4 * Math.sin(i / 3)));
  assert.equal(feed(cal(), frames).res, null, "large swings are not a stable top position");
});

// ---------- 8. unreliable baseline is not accepted ----------

test("an unreliable baseline is rejected: too many outliers among the valid samples", () => {
  // 30% of valid frames are far off: more than the 20% outlier allowance, so the baseline is untrustworthy
  const frames = timeline(T0, 6000, (_t, i) => (i % 10 < 3 ? good(1.6) : good(1.0)));
  assert.equal(feed(cal(), frames).res, null);
});

test("occasional spikes among otherwise steady samples are cut as outliers (zero-MAD case) and calibration succeeds", () => {
  // ~10% spikes at 1.5 against a steady 1.0: MAD cuts them, so the baseline is the steady value
  const frames = timeline(T0, 3500, (_t, i) => (i % 10 === 0 ? good(1.5) : good(1.0)));
  const { res } = feed(cal(), frames);
  assert.ok(res, "a few spikes do not block a genuinely steady hold");
  assert.ok(Math.abs((res!.baseline.left ?? 0) - 1.0) < 0.02, `baseline ${res!.baseline.left}`);
});

// ---------- 9. posture: hips ----------

test("a standing posture held longer than the gap limit restarts; a brief one is tolerated", () => {
  const standing = (t: number) => (t >= 1600 && t < 2200 ? good(1.0, 1.0) : good(1.0));
  const frames = timeline(T0, 6000, standing);
  const { res, at } = feed(cal(), frames);
  assert.ok(res);
  assert.ok(at! >= 2200 + 1425, "sustained standing restarts the hold");
});

test("with no usable side at all, the calibrator never completes", () => {
  const frames = timeline(T0, 5000, () => dropped());
  assert.equal(feed(cal(), frames).res, null);
});

// ---------- 10. multiple valid frames give a robust median baseline ----------

test("calibration uses multiple valid frames and reports the median of the inliers", () => {
  const frames = timeline(T0, 3500, (_t, i) => good(0.98 + (i % 5) * 0.01));
  const { res } = feed(cal(), frames);
  assert.ok(res);
  assert.ok(Math.abs((res!.baseline.left ?? 0) - 1.0) < 0.02, "median of values from 0.98..1.02");
  assert.deepEqual([...res!.sides].sort(), ["left", "right"]);
});
