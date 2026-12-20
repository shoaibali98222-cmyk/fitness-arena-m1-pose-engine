import { test } from "node:test";
import assert from "node:assert/strict";
import { createGatedSession, type PositionCheck } from "../app/src/multiplayer/calibration-gate.ts";
import { createPositionCheck } from "../app/src/multiplayer/position-check.ts";
import { MatchCamera, type FrameInfo, type FrameSession, type LoopHandlers } from "../app/src/multiplayer/match-camera.ts";
import { createSharedResource } from "../app/src/workout/sharedResource.ts";
import type { Landmark } from "../app/src/workout/m1Bridge.ts";

/**
 * Regression tests for the Multiplayer calibration failure: the camera opened and the skeleton tracked, but the player sat on
 * "Get into the top push-up position" because M1 calibration had been started the instant the frame loop began, while the
 * player was still on the lobby or search screen, with no framing guidance. The Workout starts calibration only on a framed and
 * tracked player. These tests pin the same ordering for Multiplayer. They use fakes only: no camera, no model, no engine.
 */

const SIZE = { width: 640, height: 480 };
/** An opaque frame. The fakes never read it; `never` keeps it assignable to whatever the real PoseResultLike is. */
const RAW = {} as never;
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };

// ---------------------------------------------------------------------------------------------- fakes

/** A fake engine that records how it was driven and reports calibrated after `framesToCalibrate` frames. */
function fakeEngine(framesToCalibrate = 3) {
  const log = { created: 0, starts: 0, frames: 0 };
  const factory = (): FrameSession => {
    log.created++;
    let started = false;
    let n = 0;
    return {
      start() { started = true; log.starts++; },
      handle(raw): FrameInfo {
        assert.ok(started, "the engine handled a frame before it was started");
        log.frames++;
        n++;
        const events = (raw as unknown as { events?: FrameInfo["events"] } | null)?.events ?? []; // frames may carry engine events
        return { events, calibrated: n >= framesToCalibrate, tracking: "Good", hint: n >= framesToCalibrate ? null : "Hold still", depth: null };
      },
    };
  };
  return { log, factory };
}

/** A position check driven by a flag the test flips: stands in for "the player is framed and tracked". */
function flagCheck(state: { ready: boolean; hint: string | null }) {
  return () => ({ ready: state.ready, tracking: "Good", hint: state.hint }) satisfies PositionCheck;
}

// ---------------------------------------------------------------------------------------------- the gate

test("the engine is neither created nor started while the player is not positioned", () => {
  const eng = fakeEngine();
  const s = createGatedSession({ checkPosition: flagCheck({ ready: false, hint: "Move a little closer to the camera." }), createEngine: eng.factory });
  s.start(); // the run is armed when the loop begins, exactly as MatchCamera does
  for (let i = 0; i < 200; i++) {
    const info = s.handle(RAW, i * 33, SIZE);
    assert.equal(info.calibrated, false);
    assert.deepEqual(info.events, []);
    assert.equal(info.hint, "Move a little closer to the camera.");
  }
  assert.deepEqual(eng.log, { created: 0, starts: 0, frames: 0 });
});

test("the engine starts exactly once, on the first positioned frame, and that frame is its first", () => {
  const eng = fakeEngine(2);
  const st = { ready: false, hint: "Hold still. Starting once you are in position." as string | null };
  const s = createGatedSession({ checkPosition: flagCheck(st), createEngine: eng.factory });
  s.start();
  s.handle(RAW, 0, SIZE);
  s.handle(RAW, 33, SIZE);
  assert.equal(eng.log.starts, 0);
  st.ready = true;
  const first = s.handle(RAW, 66, SIZE);
  assert.deepEqual(eng.log, { created: 1, starts: 1, frames: 1 }, "start happens once and the positioned frame reaches the engine");
  assert.equal(first.calibrated, false);
  const second = s.handle(RAW, 99, SIZE);
  assert.equal(second.calibrated, true);
  assert.deepEqual(eng.log, { created: 1, starts: 1, frames: 2 });
});

test("once started, calibration is never taken away: a later framing wobble does not re-gate or restart the engine", () => {
  const eng = fakeEngine(2);
  const st = { ready: true, hint: null as string | null };
  const s = createGatedSession({ checkPosition: flagCheck(st), createEngine: eng.factory });
  s.start();
  s.handle(RAW, 0, SIZE);
  st.ready = false; // the player shifts and framing is briefly bad
  st.hint = "Keep your shoulders, elbows and wrists visible.";
  const info = s.handle(RAW, 33, SIZE);
  assert.equal(info.calibrated, true, "the running engine keeps getting frames");
  assert.deepEqual(eng.log, { created: 1, starts: 1, frames: 2 });
});

test("a session that was never armed never starts the engine, even for a positioned player", () => {
  const eng = fakeEngine();
  const s = createGatedSession({ checkPosition: flagCheck({ ready: true, hint: null }), createEngine: eng.factory });
  s.handle(RAW, 0, SIZE);
  assert.equal(eng.log.created, 0);
});

test("each run gets its own gate: a restart waits for the player again and creates a fresh engine", () => {
  const eng = fakeEngine();
  const st = { ready: true, hint: null as string | null };
  const make = () => createGatedSession({ checkPosition: flagCheck(st), createEngine: eng.factory });
  const a = make(); a.start(); a.handle(RAW, 0, SIZE);
  st.ready = false;
  const b = make(); b.start(); b.handle(RAW, 0, SIZE);
  assert.equal(eng.log.created, 1, "the second run has not started an engine because the player is not positioned");
  st.ready = true;
  b.handle(RAW, 33, SIZE);
  assert.equal(eng.log.created, 2);
  assert.equal(eng.log.starts, 2);
});

// ---------------------------------------------------------------------------------------------- the position check (real Workout framing rules)

type Pts = Landmark[];
/** 33 landmarks; the six front-view points (11..16) set from the arguments. */
function body(opts: { shoulderHalf?: number; visible?: boolean; x?: number } = {}): Pts {
  const { shoulderHalf = 0.15, visible = true, x = 0.5 } = opts;
  const pts: Pts = Array.from({ length: 33 }, (): Landmark => ({ x: 0.5, y: 0.5, z: 0, visibility: 0 }));
  const v = visible ? 1 : 0.1;
  pts[11] = { x: x + shoulderHalf, y: 0.4, z: 0, visibility: v };
  pts[12] = { x: x - shoulderHalf, y: 0.4, z: 0, visibility: v };
  pts[13] = { x: x + shoulderHalf, y: 0.55, z: 0, visibility: v };
  pts[14] = { x: x - shoulderHalf, y: 0.55, z: 0, visibility: v };
  pts[15] = { x: x + shoulderHalf, y: 0.7, z: 0, visibility: v };
  pts[16] = { x: x - shoulderHalf, y: 0.7, z: 0, visibility: v };
  return pts;
}

function realCheck(tracking: { status: "good" | "degraded" | "lost"; reasons?: string[] } = { status: "good" }) {
  const t = { current: tracking };
  const check = createPositionCheck({
    preview: () => ({ tracking: t.current }) as never,
    landmarksOf: (raw) => (raw as unknown as { pts: Pts } | null)?.pts ?? null,
    trackingLabel: (s) => ({ good: "Good", degraded: "Degraded", lost: "Lost" })[s as string] as string,
  });
  const frame = (pts: Pts | null, ts: number) => check(pts ? ({ pts } as never) : null, ts, SIZE);
  return { t, frame };
}

test("position check: no one in view is not ready and says so", () => {
  const { frame } = realCheck();
  const r = frame(null, 0);
  assert.equal(r.ready, false);
  assert.equal(r.hint, "Step into the camera view.");
});

test("position check: hidden joints, distance and edges produce the Workout's own guidance", () => {
  const { frame } = realCheck();
  assert.equal(frame(body({ visible: false }), 0).hint, "Keep your shoulders, elbows and wrists visible.");
  assert.equal(frame(body({ shoulderHalf: 0.03 }), 33).hint, "Move a little closer to the camera.");
  assert.equal(frame(body({ shoulderHalf: 0.4 }), 66).hint, "Move back a little from the camera.");
  assert.equal(frame(body({ x: 0.97 }), 99).hint, "Move into the centre of the frame.");
});

test("position check: good framing must be HELD for the Workout's hold time before it is ready", () => {
  const { frame } = realCheck();
  const pts = body();
  let r = frame(pts, 0);
  assert.equal(r.ready, false);
  assert.equal(r.hint, "Hold still. Starting once you are in position.");
  r = frame(pts, 900);
  assert.equal(r.ready, false);
  r = frame(pts, 1000);
  assert.equal(r.ready, true);
  assert.equal(r.hint, null);
});

test("position check: a framing break restarts the hold", () => {
  const { frame } = realCheck();
  const pts = body();
  frame(pts, 0);
  frame(pts, 800);
  frame(body({ visible: false }), 900); // the player moved: the streak is gone
  assert.equal(frame(pts, 1000).ready, false);
  assert.equal(frame(pts, 1900).ready, false);
  assert.equal(frame(pts, 2000).ready, true);
});

test("position check: framing held but tracking not good is still not ready", () => {
  const { t, frame } = realCheck({ status: "degraded", reasons: ["low light"] });
  const pts = body();
  frame(pts, 0);
  const r = frame(pts, 1500);
  assert.equal(r.ready, false);
  // The Workout's own wording: liveFeedback uses M1's real label for "degraded", which is "Weak". (The stub label in realCheck
  // never reaches this message, so the earlier "Degraded" expectation was not the Workout's text.)
  assert.equal(r.hint, "Tracking weak: low light.");
  assert.equal(r.positioned, false, "weak tracking is not a positioned frame, so calibration does not begin");
  t.current = { status: "good" };
  assert.equal(frame(pts, 1533).ready, true);
});

test("position check: positioned is true on the first good frame, before the hold, and is what starts calibration", () => {
  const { frame } = realCheck();
  const pts = body();
  const r = frame(pts, 0);
  assert.equal(r.positioned, true, "framing and tracking are good right now");
  assert.equal(r.ready, false, "the hold has not elapsed, so ready is still false");
  assert.equal(frame(pts, 1000).ready, true);
});

test("position check: a framing problem on this frame is not positioned, even if it was good a moment ago", () => {
  const { frame } = realCheck();
  frame(body(), 0);
  assert.equal(frame(body({ visible: false }), 100).positioned, false);
  assert.equal(frame(body({ shoulderHalf: 0.03 }), 133).positioned, false);
});

test("gate: a positioned player starts the engine on the first positioned frame, with no extra hold", () => {
  const eng = fakeEngine(2);
  const st = { positioned: false, ready: false, hint: "Move a little closer to the camera." as string | null };
  const s = createGatedSession({
    checkPosition: () => ({ positioned: st.positioned, ready: st.ready, tracking: "Good", hint: st.hint }),
    createEngine: eng.factory,
  });
  s.start();
  s.handle(RAW, 0, SIZE);
  assert.equal(eng.log.created, 0, "not positioned: no engine");
  st.positioned = true; st.hint = null;
  const first = s.handle(RAW, 33, SIZE);
  assert.deepEqual(eng.log, { created: 1, starts: 1, frames: 1 }, "started on the first positioned frame, not a second later");
  assert.equal(first.calibrated, false);
});

// ---------------------------------------------------------------------------------------------- through the real MatchCamera

function harness(createSession: () => FrameSession) {
  const clock = { t: 0 };
  let handlers!: LoopHandlers;
  const video = { ok: true };
  const camera = createSharedResource<object>(async () => ({}), () => {});
  const model = createSharedResource<object>(async () => ({}), () => {});
  const mc = new MatchCamera<object, object>({
    camera, model,
    waitForVideo: async () => { void video; },
    startLoop: (_c, _m, h) => { handlers = h; return { stop() {} }; },
    createSession,
    now: () => clock.t,
    serverNow: () => clock.t,
    describeProblem: () => ({ title: "x", steps: [] }),
  });
  const feed = (n: number, stepMs = 33, events: FrameInfo["events"] = []) => {
    for (let i = 0; i < n; i++) { clock.t += stepMs; handlers.onFrame({ events } as never, clock.t, SIZE); }
  };
  return { mc, clock, feed };
}

test("REGRESSION: Multiplayer does not start M1 calibration until the player is positioned, and tells them what to fix", async () => {
  const eng = fakeEngine(3);
  const pos = { ready: false, hint: "Move a little closer to the camera." as string | null };
  const { mc, feed } = harness(() => createGatedSession({ checkPosition: flagCheck(pos), createEngine: eng.factory }));
  mc.prepare();
  await flush();
  assert.equal(mc.getView().stage, "running");

  feed(300); // ten seconds of an unpositioned player: the skeleton may track, but calibration has not begun
  assert.equal(eng.log.starts, 0, "the old behaviour started the engine here, before the player was in position");
  assert.equal(mc.getView().status, "calibrating");
  assert.equal(mc.getView().hint, "Move a little closer to the camera.", "the player is told what to fix, not just the generic prompt");
  assert.equal(mc.getView().calibrated, false);

  pos.ready = true; pos.hint = null; // the player gets in position
  feed(1);
  assert.equal(eng.log.starts, 1);
  assert.equal(mc.getView().status, "calibrating");
  feed(5);
  assert.equal(eng.log.starts, 1, "the engine is started once per run, never again");
  assert.equal(mc.getView().calibrated, true);
  assert.equal(mc.getView().status, "ready");
});

test("REGRESSION: reps count only inside the race window after a gated calibration, and are never invented", async () => {
  const eng = fakeEngine(1);
  const pos = { ready: true, hint: null as string | null };
  const { mc, clock, feed } = harness(() => createGatedSession({ checkPosition: flagCheck(pos), createEngine: eng.factory }));
  mc.prepare();
  await flush();
  mc.bind({ matchId: "m1", startsAtMs: 10_000, endsAtMs: 70_000 });
  feed(1);
  assert.equal(mc.getView().calibrated, true);
  assert.equal(mc.getView().count, 0);

  clock.t = 20_000;
  feed(1, 33, [{ type: "rep_counted", tMs: 20_033, durationMs: 1500 } as never]);
  assert.equal(mc.getView().count, 1);
  // a rep that began before the race start (10 000 ms) does not count: it ends at 10 500 ms after 2 000 ms of effort
  clock.t = 10_500;
  feed(1, 0, [{ type: "rep_counted", tMs: 10_500, durationMs: 2000 } as never]);
  assert.equal(mc.getView().count, 1);
});

test("negative control: the old eager wiring would have started the engine before any frame showed a positioned player", async () => {
  const eng = fakeEngine(3);
  const { mc, feed } = harness(() => {
    const e = eng.factory();
    return { start: () => e.start(), handle: (r, t, s) => e.handle(r, t, s) }; // the previous behaviour: start at loop begin
  });
  mc.prepare();
  await flush();
  assert.equal(eng.log.starts, 1, "started at loop begin, with no player check at all");
  feed(1);
});
