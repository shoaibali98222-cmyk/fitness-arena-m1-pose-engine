import { test } from "node:test";
import assert from "node:assert/strict";
import { PushUpEngine } from "../src/index.ts";
import type { EngineEvent, FrameResult, PoseFrame } from "../src/index.ts";
import { buildSession, makeFrame, rng, type Rep } from "./synth.ts";

function run(frames: PoseFrame[], cfg = {}) {
  const e = new PushUpEngine(cfg);
  e.startCalibration();
  const results: FrameResult[] = [];
  const events: EngineEvent[] = [];
  for (const f of frames) {
    const r = e.processFrame(f);
    results.push(r);
    events.push(...r.events);
  }
  return { e, results, events, count: e.repCount };
}
const reps = (n: number, periodMs = 2000, depth = 1): Rep[] => Array.from({ length: n }, () => ({ periodMs, depth }));
const noisy = { noisePx: 2 };
const rejected = (ev: EngineEvent[], reason: string) =>
  ev.filter((x) => x.type === "rep_rejected" && x.reason === reason).length;
const withVis = (f: PoseFrame, idx: number[], v: number): PoseFrame => ({
  ...f, landmarks: f.landmarks!.map((l, i) => (idx.includes(i) ? { ...l, visibility: v } : l)),
});

// ---------- Calibration ----------
test("calibrates on a still top hold and locks both sides", () => {
  const { frames } = buildSession({ reps: [], opts: noisy });
  const { events, e } = run(frames);
  const cal = events.find((x) => x.type === "calibration_complete");
  assert.ok(cal && cal.type === "calibration_complete");
  assert.deepEqual([...cal.sides].sort(), ["left", "right"]);
  assert.equal(e.engineState, "active");
});

test("standing posture (hips far below shoulders) does not calibrate", () => {
  const { frames } = buildSession({ reps: reps(2), opts: { noisePx: 2, hipDropSw: 1.2 } });
  const { e, results } = run(frames);
  assert.notEqual(e.engineState, "active");
  assert.equal(e.repCount, 0);
  assert.equal(results[results.length - 1].calibration?.hint, "not_in_plank_position");
});

test("moving arms never complete calibration", () => {
  const frames: PoseFrame[] = [];
  for (let t = 60, i = 0; t < 6000; t += 60, i++) frames.push(makeFrame(t, 0.5 + 0.5 * Math.sin(i / 2)));
  assert.notEqual(run(frames).e.engineState, "active");
});

test("nothing counts before calibration", () => {
  const e = new PushUpEngine();
  const r = e.processFrame(makeFrame(100, 1));
  assert.equal(r.state, "idle");
  assert.equal(r.repCount, 0);
});

// ---------- Complete reps, speeds, noise, frame rates ----------
test("counts 10 clean noisy reps exactly", () => {
  assert.equal(run(buildSession({ reps: reps(10), opts: noisy }).frames).count, 10);
});

for (const fps of [15, 17, 30]) {
  test(`counts 5 reps at ${fps} fps`, () => {
    assert.equal(run(buildSession({ fps, reps: reps(5, 1800), opts: noisy }).frames).count, 5);
  });
}

test("counts fast (0.9 s) and slow (4 s) reps", () => {
  const { frames } = buildSession({ reps: [...reps(3, 900), ...reps(2, 4000)], opts: noisy });
  assert.equal(run(frames).count, 5);
});

test("heavier noise (4 px) still counts exactly across many seeds", () => {
  for (let seed = 1; seed <= 20; seed++) {
    const { frames } = buildSession({ reps: reps(6), opts: { noisePx: 4, seed } });
    assert.equal(run(frames).count, 6, `seed ${seed}`);
  }
});

test("rep durations and depth are reported on rep_counted", () => {
  const { events } = run(buildSession({ reps: reps(3, 2000), opts: noisy }).frames);
  const counted = events.filter((x) => x.type === "rep_counted");
  assert.equal(counted.length, 3);
  for (const c of counted) {
    assert.ok(c.durationMs > 1200 && c.durationMs < 2200);
    assert.ok(c.minRatio < 0.6);
  }
  assert.deepEqual(counted.map((c) => c.repNumber), [1, 2, 3]);
});

// ---------- Partial reps and false positives ----------
test("shallow reps (30% depth) are rejected, not counted", () => {
  const { count, events } = run(buildSession({ reps: reps(4, 2000, 0.3), opts: noisy }).frames);
  assert.equal(count, 0);
  assert.equal(rejected(events, "shallow"), 4);
});

test("small top-position wobble never counts or leaves top", () => {
  const { count, results } = run(buildSession({ reps: reps(6, 600, 0.1), opts: noisy }).frames);
  assert.equal(count, 0);
  assert.ok(results.filter((r) => r.state === "active").every((r) => r.phase === "top"));
});

test("a mixed set counts only the full-depth reps", () => {
  const set = [...reps(2), ...reps(2, 2000, 0.3), ...reps(2)];
  assert.equal(run(buildSession({ reps: set, opts: noisy }).frames).count, 4);
});

test("sitting at the bottom for 10 s then returning counts once", () => {
  const hold = (u: number) => (u < 0.1 ? u / 0.1 : u < 0.85 ? 1 : (1 - u) / 0.15);
  const { frames } = buildSession({ reps: [{ periodMs: 12000, depth: 1, shape: hold }], opts: noisy });
  assert.equal(run(frames).count, 1);
});

// ---------- Duplicate-count prevention ----------
test("a re-dip near the bottom during ascent counts a single rep", () => {
  const pts: Array<[number, number]> = [[0, 0], [0.3, 1], [0.5, 0.35], [0.65, 1], [1, 0]];
  const shape = (u: number) => {
    for (let i = 1; i < pts.length; i++) {
      if (u <= pts[i][0]) {
        const [u0, d0] = pts[i - 1], [u1, d1] = pts[i];
        return d0 + ((u - u0) / (u1 - u0)) * (d1 - d0);
      }
    }
    return 0;
  };
  const { count } = run(buildSession({ reps: [{ periodMs: 3600, depth: 1, shape }], opts: noisy }).frames);
  assert.equal(count, 1);
});

test("a descent that stalls and bounces below the top never double counts", () => {
  // Partial-up bounce between 0.62 and 0.75 ratio (inside the hysteresis band) should not matter.
  const shape = (u: number) => (u < 0.3 ? u / 0.3 : u < 0.5 ? 1 - ((u - 0.3) / 0.2) * 0.15 : u < 0.7 ? 0.85 + ((u - 0.5) / 0.2) * 0.15 : (1 - u) / 0.3);
  const { count } = run(buildSession({ reps: [{ periodMs: 3000, depth: 1, shape }], opts: noisy }).frames);
  assert.equal(count, 1);
});

test("a too-fast cycle (<400 ms) is rejected as noise", () => {
  const { count, events } = run(buildSession({ fps: 60, reps: reps(1, 300), opts: noisy }).frames);
  assert.equal(count, 0);
  assert.ok(rejected(events, "too_fast") + rejected(events, "shallow") >= 1);
});

// ---------- Temporary landmark loss ----------
test("short dropout (300 ms) mid-rep does not lose the rep", () => {
  const { repStarts } = buildSession({ reps: reps(3), opts: noisy });
  const mid = repStarts[1] + 1000;
  const { frames } = buildSession({ reps: reps(3), opts: noisy, dropouts: [[mid, mid + 300]] });
  const { count, events } = run(frames);
  assert.equal(count, 3);
  assert.equal(rejected(events, "tracking_gap"), 0);
});

test("long dropout (1.5 s) mid-rep rejects that rep; later reps still count", () => {
  const { repStarts } = buildSession({ reps: reps(4), opts: noisy });
  const mid = repStarts[1] + 700;
  const { frames } = buildSession({ reps: reps(4), opts: noisy, dropouts: [[mid, mid + 1500]] });
  const { count, events } = run(frames);
  assert.equal(count, 3);
  assert.equal(rejected(events, "tracking_gap"), 1);
  assert.ok(events.some((x) => x.type === "tracking_lost"));
  assert.ok(events.some((x) => x.type === "tracking_recovered"));
});

test("dropout at the bottom that recovers at the top does not count a rep", () => {
  const { repStarts } = buildSession({ reps: reps(2), opts: noisy });
  // Bottom of rep 1 is mid-period (1000 ms in); lose tracking through the whole ascent.
  const a = repStarts[0] + 900, b = repStarts[0] + 2100;
  const { frames } = buildSession({ reps: reps(2), opts: noisy, dropouts: [[a, b]] });
  const { count } = run(frames);
  assert.equal(count, 1, "only the second, fully observed rep counts");
});

test("dropout while resting at top does not create reps", () => {
  const { frames } = buildSession({ reps: reps(2), opts: noisy, dropouts: [[300, 400]], restMs: 3000 });
  assert.equal(run(frames).count, 2);
});

test("one wrist lost mid-rep: the other arm keeps the count going", () => {
  const { repStarts } = buildSession({ reps: reps(3) });
  const a = repStarts[1] + 300, b = repStarts[1] + 1700;
  const { frames } = buildSession({
    reps: reps(3), opts: noisy,
    mutate: (f, t) => (t >= a && t < b ? withVis(f, [15, 13], 0.1) : f),
  });
  const { count, events } = run(frames);
  assert.equal(count, 3);
  assert.equal(rejected(events, "tracking_gap"), 0);
});

test("single-frame landmark spike does not create or lose a rep", () => {
  const { repStarts } = buildSession({ reps: reps(3) });
  const spikeT = repStarts[1] + 1000;
  const { frames } = buildSession({
    reps: reps(3), opts: noisy,
    mutate: (f, t) => (Math.abs(t - spikeT) < 30
      ? { ...f, landmarks: f.landmarks!.map((l, i) => (i === 15 ? { ...l, x: l.x + 0.3, y: l.y - 0.4 } : l)) }
      : f),
  });
  assert.equal(run(frames).count, 3);
});

test("random 10% frame dropouts (isolated) do not change the count", () => {
  const rand = rng(99);
  const { frames } = buildSession({ reps: reps(8), opts: noisy });
  const thinned = frames.map((f, i) => (i > 45 && rand.uniform() < 0.1 ? { ...f, landmarks: null } : f));
  assert.equal(run(thinned).count, 8);
});

// ---------- Side locking ----------
test("right wrist never visible: locks left only and counts with it", () => {
  const { frames } = buildSession({ reps: reps(4), opts: { ...noisy, dropWrist: "right" } });
  const { count, events } = run(frames);
  const cal = events.find((x) => x.type === "calibration_complete");
  assert.ok(cal && cal.type === "calibration_complete");
  assert.deepEqual(cal.sides, ["left"]);
  assert.equal(count, 4);
});

test("locked sides never change mid-workout", () => {
  const { frames } = buildSession({ reps: reps(3), opts: { ...noisy, dropWrist: "right" } });
  const { results } = run(frames);
  assert.ok(results.every((r) => r.signal.perSide.right === null));
});

test("a shoulder that is never visible: no scale, so no calibration and no counts (documented limit)", () => {
  const { frames } = buildSession({ reps: reps(3), opts: noisy, mutate: (f) => withVis(f, [12, 14, 16], 0.1) });
  const { e, count } = run(frames);
  assert.notEqual(e.engineState, "active");
  assert.equal(count, 0);
});

// ---------- Robustness ----------
test("non-monotonic timestamps are dropped", () => {
  const e = new PushUpEngine();
  e.startCalibration();
  e.processFrame(makeFrame(100, 0));
  assert.equal(e.processFrame(makeFrame(100, 0)).dropped, true);
  assert.equal(e.processFrame(makeFrame(90, 0)).dropped, true);
});

test("startCalibration clears the count and restarts cleanly", () => {
  const e = new PushUpEngine();
  e.startCalibration();
  for (const f of buildSession({ reps: reps(2), opts: noisy }).frames) e.processFrame(f);
  assert.equal(e.repCount, 2);
  e.startCalibration();
  assert.equal(e.repCount, 0);
  assert.equal(e.engineState, "calibrating");
});

test("invalid threshold ordering is rejected", () => {
  assert.throws(() => new PushUpEngine({ bottomRatio: 0.9 }));
});

// ---------- Continuity (plausible geometry, impossible speed) ----------
test("geometrically plausible one-frame wrist jump is rejected by continuity and does not perturb the phase", () => {
  // Both wrists jump up 130 px for one frame while resting at top: span stays plausible (ratio ~0.4),
  // so only the speed check can catch it. Without it the EMA dips below the descend threshold.
  const spikeT = 3000;
  const { frames } = buildSession({
    holdMs: 4000, reps: reps(1), opts: noisy,
    mutate: (f, t) => (Math.abs(t - spikeT) < 30
      ? { ...f, landmarks: f.landmarks!.map((l, i) => (i === 15 || i === 16 ? { ...l, y: l.y - 130 / 480 } : l)) }
      : f),
  });
  const { results, events, count } = run(frames);
  const spikeFrame = results.find((r) => Math.abs(r.timestampMs - spikeT) < 30)!;
  assert.deepEqual(spikeFrame.tracking.sides, { left: "invalid", right: "invalid" });
  assert.ok(spikeFrame.tracking.reasons.includes("jump"));
  assert.equal(rejected(events, "shallow"), 0);
  assert.ok(results.filter((r) => r.timestampMs > 2000 && r.timestampMs < 4000).every((r) => r.phase === "top"));
  assert.equal(count, 1);
});
