import { test } from "node:test";
import assert from "node:assert/strict";
import { DepthTracker, STALE_MS, depthDisplay, depthProgress, type DepthInput } from "../app/src/workout/depthMeter.ts";
import { DEFAULT_CONFIG } from "../src/index.ts";

const th = { topRatio: DEFAULT_CONFIG.topRatio, bottomRatio: DEFAULT_CONFIG.bottomRatio };

function frame(over: Partial<DepthInput> & { r?: number | null }): DepthInput {
  const r = over.r === undefined ? 1 : over.r;
  return {
    timestampMs: 1000, state: "active", phase: "top", tracking: { status: "good" },
    signal: { ratio: r, smoothedRatio: r }, ...over,
  };
}

test("progress follows the engine thresholds: empty at top, full at bottom, clamped", () => {
  assert.equal(depthProgress(1, th), 0);
  assert.equal(depthProgress(th.topRatio, th), 0);
  assert.equal(depthProgress(th.bottomRatio, th), 1);
  assert.equal(depthProgress(0.1, th), 1);
  const mid = depthProgress((th.topRatio + th.bottomRatio) / 2, th);
  assert.ok(Math.abs(mid - 0.5) < 1e-9);
});

test("states follow the engine phase: ready, down, target, up", () => {
  const t = new DepthTracker();
  assert.equal(t.update(frame({ phase: "top", r: 1 }), th).kind, "ready");
  assert.equal(t.update(frame({ phase: "descending", r: 0.75 }), th).kind, "down");
  assert.equal(t.update(frame({ phase: "bottom", r: 0.55 }), th).kind, "target");
  assert.equal(t.update(frame({ phase: "ascending", r: 0.7 }), th).kind, "up");
});

test("a shallow attempt that turns back before the bottom reads as returning up", () => {
  const t = new DepthTracker();
  t.update(frame({ phase: "descending", r: 0.7 }), th);
  assert.equal(t.update(frame({ phase: "descending", r: 0.83 }), th).kind, "up");
});

test("no valid measurement means no progress, never a full bar", () => {
  const t = new DepthTracker();
  t.update(frame({ phase: "bottom", r: 0.5 }), th);
  const lost = t.update(frame({ phase: "bottom", r: null, tracking: { status: "lost" } }), th);
  assert.equal(lost.kind, "unavailable");
  assert.equal(lost.progress, null);
  // a stale smoothedRatio without a usable ratio this frame must not be shown
  const stale = t.update({ ...frame({ phase: "bottom" }), signal: { ratio: null, smoothedRatio: 0.5 } }, th);
  assert.equal(stale.progress, null);
  assert.equal(t.update(frame({ state: "calibrating", phase: null }), th).progress, null);
});

test("display: stale data, calibration, pause and idle show no progress", () => {
  const t = new DepthTracker();
  const v = t.update(frame({ phase: "descending", r: 0.7, timestampMs: 5000 }), th);
  assert.equal(depthDisplay("active", v, 5100).kind, "down");
  const stale = depthDisplay("active", v, 5000 + STALE_MS + 1);
  assert.equal(stale.kind, "unavailable");
  assert.equal(stale.progress, null);
  assert.equal(depthDisplay("active", null, 0).progress, null);
  for (const ph of ["idle", "calibrating", "paused", "finished", "discarded"]) {
    assert.equal(depthDisplay(ph, v, 5100).progress, null, ph);
  }
});
