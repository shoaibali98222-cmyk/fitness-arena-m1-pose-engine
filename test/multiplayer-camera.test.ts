/** M5: the Multiplayer camera. Real M1 engine, synthetic landmarks, fake camera and model. No browser. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSharedResource } from "../app/src/workout/sharedResource.ts";
import { DEFAULT_CONFIG, PushUpSession } from "../app/src/workout/m1Bridge.ts";
import { MatchCamera, NO_FRAME_MS, LOCK_STALL_MS, type MatchCameraDeps, type LoopHandlers } from "../app/src/multiplayer/match-camera.ts";
import { createM1FrameSession } from "../app/src/multiplayer/match-camera-runtime.ts";
import { RepWindow } from "../app/src/multiplayer/rep-window.ts";
import { INVALID_NOTICE } from "../app/src/multiplayer/camera-status.ts";
import { cameraNotice, canRestartCamera, depthMeterPhase, IDLE_VIEW, RELOAD_NOTICE } from "../app/src/multiplayer/camera-status.ts";
import { createSubmitController } from "../app/src/multiplayer/submit-controller.ts";
import { DepthTracker, depthDisplay, STALE_MS, type DepthView } from "../app/src/workout/depthMeter.ts";
import { buildSession, makeFrame, rng } from "./synth.ts";
import { asMediaPipeResult } from "./helpers.ts";

const EPOCH = 1_700_000_000_000; // server time = EPOCH + performance clock
const SIZE = { width: 640, height: 480 };
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

class Deferred<T> {
  readonly promise: Promise<T>;
  resolve!: (v: T) => void;
  reject!: (e: unknown) => void;
  constructor() { this.promise = new Promise<T>((a, b) => { this.resolve = a; this.reject = b; }); }
}

interface Stream { id: number; stops: number }
interface Model { id: number; closes: number }

function rig(opts: { realEngine?: boolean } = {}) {
  let perf = 0;
  const camReq: Deferred<Stream>[] = [];
  const streams: Stream[] = [];
  const modelReq: Deferred<Model>[] = [];
  const models: Model[] = [];
  const loops: Array<{ handlers: LoopHandlers; stops: number }> = [];
  const camera = createSharedResource<Stream>(() => { const d = new Deferred<Stream>(); camReq.push(d); return d.promise; }, (s) => { s.stops++; });
  const model = createSharedResource<Model>(() => { const d = new Deferred<Model>(); modelReq.push(d); return d.promise; }, (m) => { m.closes++; });
  const sessions: Array<ReturnType<typeof createM1FrameSession>> = [];
  const deps: MatchCameraDeps<Stream, Model> = {
    camera, model,
    waitForVideo: () => Promise.resolve(),
    startLoop: (_c, _m, handlers) => { const l = { handlers, stops: 0 }; loops.push(l); return { stop: () => { l.stops++; } }; },
    createSession: () => { const s = createM1FrameSession(); sessions.push(s); return s; },
    now: () => perf,
    serverNow: () => EPOCH + perf,
    describeProblem: (kind, cause) => ({ title: `${kind} problem: ${(cause as Error).name}`, steps: ["Try again."] }),
  };
  const cam = new MatchCamera<Stream, Model>(deps);
  const grantCamera = async () => {
    const s = { id: streams.length + 1, stops: 0 }; streams.push(s); camReq[camReq.length - 1].resolve(s); await flush();
  };
  const grantModel = async () => {
    const m = { id: models.length + 1, closes: 0 }; models.push(m); modelReq[modelReq.length - 1].resolve(m); await flush();
  };
  const ready = async () => { await grantCamera(); await grantModel(); };
  /** Sends the frames up to `untilMs` through the newest loop, advancing the clock like a real camera. */
  const feed = (frames: ReturnType<typeof buildSession>["frames"], untilMs = Infinity, loop = loops[loops.length - 1]) => {
    for (const f of frames) {
      if (f.timestampMs > untilMs) break;
      if (f.timestampMs <= perf) continue;
      perf = f.timestampMs;
      loop.handlers.onFrame(asMediaPipeResult(f), f.timestampMs, SIZE);
    }
  };
  return { cam, camReq, streams, modelReq, models, loops, sessions, ready, grantCamera, grantModel, feed, setPerf: (n: number) => { perf = n; }, get perf() { return perf; } };
}

/** Calibrates (2.5 s hold) then 5 reps of 1.2 s with 0.4 s rests. Reps start at 2500, 4100, 5700, 7300, 8900. */
const SESSION = buildSession({ reps: Array.from({ length: 5 }, () => ({ periodMs: 1200, depth: 1 })), restMs: 400, tailMs: 1500 });
const bindAt = (r: ReturnType<typeof rig>, startMs: number, endMs: number, id = "m1") =>
  r.cam.bind({ matchId: id, startsAtMs: EPOCH + startMs, endsAtMs: EPOCH + endMs });

// ---------------------------------------------------------------------------------------------- shared engine

test("the Multiplayer engine is the M1 PushUpSession with the exact DEFAULT_CONFIG", () => {
  assert.deepEqual(new PushUpSession().engine.config, DEFAULT_CONFIG);
  assert.deepEqual(DEFAULT_CONFIG, {
    imageSize: { width: 640, height: 480 }, visibilityThreshold: 0.5, minShoulderWidthPx: 32, maxSpeedShoulderWidthsPerSec: 12,
    scaleHoldMs: 500, minSpeedDtMs: 33, maxInvertedSpan: 0.25, maxArmLengthShoulderWidths: 3, calibrationHoldMs: 1500,
    calibrationMinSamples: 12, calibrationMaxCv: 0.1, calibrationMinSideCoverage: 0.8, calibrationMaxGapMs: 400,
    calibrationMaxGapFraction: 0.3, calibrationMinTopSpan: 0.75, plankMaxHipDrop: 0.6, requireHipsForCalibration: false,
    smoothingTauMs: 100, topRatio: 0.85, descendStartRatio: 0.8, bottomRatio: 0.6, ascendStartRatio: 0.68, minRepMs: 400, maxGapMs: 500,
  });
});

test("the Multiplayer frame session counts exactly what a plain M1 session counts on the same frames", () => {
  const direct = new PushUpSession();
  direct.start();
  let last = 0;
  for (const f of SESSION.frames) last = direct.handleResult(asMediaPipeResult(f), f.timestampMs, SIZE).repCount;
  const mine = createM1FrameSession();
  mine.start();
  let counted = 0;
  for (const f of SESSION.frames) counted += mine.handle(asMediaPipeResult(f), f.timestampMs, SIZE).events.filter((e) => e.type === "rep_counted").length;
  assert.equal(last, 5);
  assert.equal(counted, last);
});

// ---------------------------------------------------------------------------------------------- counting window

test("only reps that start and finish inside the server race window are counted", async () => {
  const r = rig();
  r.cam.prepare();
  await r.ready();
  bindAt(r, 4000, 8000); // rep 1 starts before the start, rep 4 finishes after the end
  r.feed(SESSION.frames);
  assert.equal(r.cam.getView().count, 2, "reps 2 and 3 only");
  assert.equal(r.cam.getView().status, "ready", "past the end the camera is no longer counting");
});

test("a rep finishing after the end is not counted, and a rep begun in the countdown is not counted", () => {
  const w = new RepWindow(1000, 5000);
  const ev = (tMs: number, durationMs: number) => [{ type: "rep_counted" as const, tMs, repNumber: 1, durationMs, minRatio: 0.3 }];
  const id = (t: number) => t;
  assert.equal(w.offer(ev(900, 800), id), false, "began before the start");
  assert.equal(w.offer(ev(5001, 800), id), false, "finished after the end");
  assert.equal(w.offer(ev(2000, 800), id), true);
  assert.equal(w.count, 1);
});

test("the count only rises, stops at the server maximum, and a lock freezes it", () => {
  const w = new RepWindow(0, 10_000_000);
  const e = [{ type: "rep_counted" as const, tMs: 5000, repNumber: 1, durationMs: 500, minRatio: 0.3 }];
  for (let i = 0; i < 130; i++) w.offer(e, (t) => t);
  assert.equal(w.count, 120);
  const w2 = new RepWindow(0, 10_000);
  w2.offer(e, (t) => t);
  assert.equal(w2.lock(), 1);
  assert.equal(w2.offer(e, (t) => t), false);
  assert.equal(w2.count, 1);
});

test("non-rep events never change the count (no fabricated repetitions)", () => {
  const w = new RepWindow(0, 10_000);
  const events = [
    { type: "rep_rejected" as const, tMs: 3000, reason: "shallow" as const, minRatio: 0.7 },
    { type: "tracking_lost" as const, tMs: 3100 },
    { type: "tracking_recovered" as const, tMs: 3200, gapMs: 100 },
  ];
  assert.equal(w.offer(events, (t) => t), false);
  assert.equal(w.count, 0);
});

test("the server clock mapping holds when the server clock is skewed from the local clock", async () => {
  // Server clock is 90 s ahead of the local one. The window is on the server clock.
  const r = rig();
  const skew = 90_000;
  const cam = new MatchCamera<Stream, Model>({
    camera: createSharedResource<Stream>(() => Promise.resolve({ id: 1, stops: 0 }), () => {}),
    model: createSharedResource<Model>(() => Promise.resolve({ id: 1, closes: 0 }), () => {}),
    waitForVideo: () => Promise.resolve(),
    startLoop: (_c, _m, h) => { (cam as unknown as { h: LoopHandlers }).h = h; return { stop() {} }; },
    createSession: createM1FrameSession,
    now: () => r.perf, serverNow: () => EPOCH + skew + r.perf,
    describeProblem: () => ({ title: "x", steps: [] }),
  });
  cam.prepare();
  await flush();
  cam.bind({ matchId: "m1", startsAtMs: EPOCH + skew + 4000, endsAtMs: EPOCH + skew + 8000 });
  const h = (cam as unknown as { h: LoopHandlers }).h;
  for (const f of SESSION.frames) { r.setPerf(f.timestampMs); h.onFrame(asMediaPipeResult(f), f.timestampMs, SIZE); }
  assert.equal(cam.getView().count, 2);
});

// ---------------------------------------------------------------------------------------------- init, early start, bind

test("camera and model setup begin at the click (prepare) and a later bind does not start a second camera", async () => {
  const r = rig();
  r.cam.prepare();
  assert.equal(r.camReq.length, 1);
  assert.equal(r.cam.getView().status, "starting");
  await r.ready();
  assert.equal(r.cam.getView().status, "calibrating");
  bindAt(r, 4000, 8000);
  assert.equal(r.camReq.length, 1);
  assert.equal(r.modelReq.length, 1);
  assert.equal(r.loops.length, 1);
});

test("duplicate prepare and bind calls share one camera request and one model request", async () => {
  const r = rig();
  r.cam.prepare(); r.cam.prepare();
  bindAt(r, 4000, 8000); bindAt(r, 4000, 8000);
  r.cam.prepare();
  await r.ready();
  assert.equal(r.camReq.length, 1);
  assert.equal(r.modelReq.length, 1);
  assert.equal(r.loops.length, 1);
  assert.equal(r.sessions.length, 1);
});

test("a rep counts only after calibration, so slow setup loses reps but never invents them", async () => {
  const r = rig();
  bindAt(r, 0, 30_000); // bound with no earlier click (a reload): the camera starts now
  assert.equal(r.camReq.length, 1);
  await r.ready();
  r.feed(SESSION.frames, 3000); // calibrated by ~1.5 s, then reps begin at 2.5 s
  r.feed(SESSION.frames);
  assert.equal(r.cam.getView().count, 5);
  const late = rig();
  bindAt(late, 0, 30_000);
  await late.ready();
  const lateFrames = SESSION.frames.filter((f) => f.timestampMs > 5000); // the camera only sees the last reps
  late.feed(lateFrames);
  assert.ok(late.cam.getView().count <= 2, "frames without a calibration hold count nothing before calibrating");
});

// ---------------------------------------------------------------------------------------------- lock and submission count

test("lock freezes the count, releases the camera and the model once, and later frames change nothing", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 2000, 8000);
  r.feed(SESSION.frames, 6500);
  assert.equal(r.cam.getView().count, 2);
  r.cam.lock();
  const v = r.cam.getView();
  assert.equal(v.status, "locked");
  assert.equal(v.locked, true);
  assert.equal(r.cam.submissionCount("m1"), 2);
  assert.equal(r.streams[0].stops, 1);
  assert.equal(r.models[0].closes, 1);
  assert.equal(r.loops[0].stops, 1);
  r.feed(SESSION.frames, Infinity, r.loops[0]);
  assert.equal(r.cam.getView().count, 2);
  r.cam.lock(); r.cam.release();
  assert.equal(r.streams[0].stops, 1, "released exactly once");
});

test("no count can be submitted before the lock, for another match, or when the camera never calibrated", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 2000, 8000);
  r.feed(SESSION.frames, 6500);
  assert.equal(r.cam.submissionCount("m1"), null, "not locked yet");
  r.cam.lock();
  assert.equal(r.cam.submissionCount("other"), null);
  const never = rig();
  never.cam.prepare();
  bindAt(never, 2000, 8000); // camera still starting
  never.cam.lock();
  assert.equal(never.cam.submissionCount("m1"), null);
  assert.equal(never.cam.getView().submittable, false);
  assert.match(cameraNotice(never.cam.getView()).text, /no score to submit/);
});

// ---------------------------------------------------------------------------------------------- failures

test("camera permission denied: a clear error, no count, nothing to submit, and a restart is offered", async () => {
  const r = rig();
  r.cam.prepare();
  r.camReq[0].reject(Object.assign(new Error("denied"), { name: "NotAllowedError" }));
  await flush();
  const v = r.cam.getView();
  assert.equal(v.status, "error");
  assert.match(v.problem?.title ?? "", /camera problem: NotAllowedError/);
  assert.equal(canRestartCamera(v), true);
  bindAt(r, 2000, 8000);
  r.cam.lock();
  assert.equal(r.cam.submissionCount("m1"), null);
  assert.equal(r.cam.getView().count, 0);
});

test("model load failure and camera unavailable both stop counting and report an error", async () => {
  const r = rig();
  r.cam.prepare();
  await r.grantCamera();
  r.modelReq[0].reject(new Error("offline"));
  await flush();
  assert.equal(r.cam.getView().status, "error");
  assert.equal(r.cam.getView().problem?.kind, "model");
  assert.equal(r.streams[0].stops, 1, "the camera is released after a failed model load");
  const u = rig();
  u.cam.prepare();
  u.camReq[0].reject(Object.assign(new Error("none"), { name: "NotFoundError" }));
  await flush();
  assert.equal(u.cam.getView().problem?.kind, "camera");
});

test("video that stops arriving is caught by the watchdog and recovers when frames return", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 2000, 20_000);
  r.feed(SESSION.frames, 3000);
  r.setPerf(3000 + NO_FRAME_MS + 100);
  r.cam.tick();
  assert.equal(r.cam.getView().status, "interrupted");
  assert.equal(r.cam.getView().interrupt, "no_frames");
  r.feed(SESSION.frames, 6000);
  assert.notEqual(r.cam.getView().status, "interrupted");
});

test("a backgrounded tab counts nothing, says so, and recovers when the tab returns", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 2000, 20_000);
  r.feed(SESSION.frames, 3000);
  r.cam.setHidden(true);
  assert.equal(r.cam.getView().status, "hidden");
  const before = r.cam.getView().count;
  r.feed(SESSION.frames, 9000); // frames that arrive while hidden are dropped
  assert.equal(r.cam.getView().count, before);
  r.cam.setHidden(false);
  assert.notEqual(r.cam.getView().status, "hidden");
});

// ---------------------------------------------------------------------------------------------- cleanup and stale callbacks

test("release while the camera is still pending: the late stream and model are released and nothing starts", async () => {
  const r = rig();
  r.cam.prepare();
  bindAt(r, 2000, 8000);
  r.cam.release();
  await r.grantCamera();
  assert.equal(r.streams[0].stops, 1, "a late stream from a released run is stopped");
  assert.equal(r.loops.length, 0);
  assert.equal(r.cam.getView().status, "idle");
});

test("the match ending while the model is still loading releases everything and locks with nothing to submit", async () => {
  const r = rig();
  r.cam.prepare();
  bindAt(r, 2000, 8000);
  await r.grantCamera();
  r.cam.lock();
  await r.grantModel();
  assert.equal(r.streams[0].stops, 1);
  assert.equal(r.models[0].closes, 1);
  assert.equal(r.loops.length, 0);
  assert.equal(r.cam.submissionCount("m1"), null);
});

test("a previous match cannot affect a new one: frames from the old run are ignored and the count starts at zero", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 2000, 20_000, "A");
  r.feed(SESSION.frames, 6500);
  assert.ok(r.cam.getView().count >= 2);
  const oldLoop = r.loops[0];
  r.cam.release();
  r.cam.prepare();
  bindAt(r, 2000, 20_000, "B");
  assert.equal(r.cam.getView().count, 0);
  assert.equal(r.cam.getView().boundMatchId, "B");
  const countBefore = r.cam.getView().count;
  oldLoop.handlers.onFrame(asMediaPipeResult(SESSION.frames[SESSION.frames.length - 1]), 99_999, SIZE);
  assert.equal(r.cam.getView().count, countBefore, "a frame from the old run is dropped");
  await r.ready();
  assert.equal(r.camReq.length, 2);
  assert.equal(r.streams[0].stops, 1);
});

test("binding a different match releases the first one's camera", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 2000, 20_000, "A");
  bindAt(r, 2000, 20_000, "B");
  assert.equal(r.streams[0].stops, 1);
  assert.equal(r.cam.getView().boundMatchId, "B");
});

test("releaseIfUnbound frees a prepared camera that never got a match, but not one a match is about to use", async () => {
  const a = rig();
  a.cam.prepare(); await a.ready();
  a.cam.releaseIfUnbound();
  assert.equal(a.streams[0].stops, 1);
  const b = rig();
  b.cam.prepare(); await b.ready();
  b.cam.expectMatch();
  b.cam.releaseIfUnbound();
  assert.equal(b.streams[0].stops, 0, "a match is expected, so the camera stays");
  bindAt(b, 2000, 8000);
  assert.equal(b.cam.getView().boundMatchId, "m1");
});

// ---------------------------------------------------------------------------------------------- refresh and reconnect

test("after a refresh mid-race counting restarts from zero and only new reps count; the page says so", async () => {
  const fresh = rig(); // a new page load: a new camera object, nothing remembered
  bindAt(fresh, 2000, 20_000);
  assert.equal(fresh.cam.getView().count, 0);
  await fresh.ready();
  fresh.feed(SESSION.frames, 3000);
  assert.equal(fresh.cam.getView().count, 0);
  assert.match(RELOAD_NOTICE, /lost/);
  assert.match(RELOAD_NOTICE, /from zero/);
});

test("a reload after the race ended starts no camera and leaves nothing to submit", () => {
  const r = rig();
  r.setPerf(30_000);
  bindAt(r, 2000, 20_000); // the end is already past on the server clock
  assert.equal(r.camReq.length, 0, "no camera request after the race");
  assert.equal(r.cam.getView().status, "locked");
  assert.equal(r.cam.submissionCount("m1"), null);
});

test("re-binding the same match (a poll or a reconnect) changes nothing and keeps the local count", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 2000, 20_000);
  r.feed(SESSION.frames, 6500);
  const c = r.cam.getView().count;
  for (let i = 0; i < 5; i++) bindAt(r, 2000, 20_000);
  assert.equal(r.cam.getView().count, c);
  assert.equal(r.camReq.length, 1);
});

// ---------------------------------------------------------------------------------------------- submission is exactly once

test("the locked camera count is sent once: two quick confirms make one request", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 2000, 8000);
  r.feed(SESSION.frames, 6500);
  r.cam.lock();
  const sent: Array<{ id: string; reps: number }> = [];
  const gate = new Deferred<void>();
  const controller = createSubmitController({
    getMatch: () => Promise.reject(new Error("unused")),
    submitResult: async (id: string, reps: number) => { sent.push({ id, reps }); await gate.promise; return { ok: false as const, error: { kind: "network" as const, message: "x" } }; },
  } as never);
  const reps = r.cam.submissionCount("m1")!;
  const a = controller.confirm({ matchId: "m1", reps, allowed: true });
  const b = await controller.confirm({ matchId: "m1", reps, allowed: true });
  assert.equal(b.kind, "in_flight");
  gate.resolve();
  await a;
  assert.deepEqual(sent, [{ id: "m1", reps: 2 }]);
});

test("a camera that stopped working submits nothing by itself: no code path in the camera sends a score", () => {
  const r = rig();
  assert.equal(typeof (r.cam as unknown as Record<string, unknown>)["submit"], "undefined");
  assert.equal(typeof (r.cam as unknown as Record<string, unknown>)["submitResult"], "undefined");
});


// ---------------------------------------------------------------------------------------------- strict interruption policy

/** A longer hold, so a restart before the race still has time to calibrate again: top position until 6 s, then 3 reps. */
const LONG = buildSession({ holdMs: 6000, reps: Array.from({ length: 3 }, () => ({ periodMs: 1200, depth: 1 })), restMs: 400, tailMs: 1500 });

const lockAt = (r: ReturnType<typeof rig>, ms: number) => { r.setPerf(ms); r.cam.lock(); };

test("stream ends during the race: the count is invalid, stays invalid through the lock, and nothing can be submitted", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 2000, 11_000);
  r.feed(SESSION.frames, 6500);
  assert.ok(r.cam.getView().count >= 2);
  r.loops[0].handlers.onStreamEnded();
  assert.equal(r.cam.getView().invalidated, true, "invalid the moment the stream is lost");
  assert.match(cameraNotice(r.cam.getView()).text, /interrupted during the race/);
  lockAt(r, 11_050);
  const v = r.cam.getView();
  assert.equal(v.status, "locked");
  assert.equal(v.invalidated, true, "the flag survives lock()");
  assert.equal(v.submittable, false);
  assert.equal(r.cam.submissionCount("m1"), null);
  assert.ok(INVALID_NOTICE.length > 0);
});

test("frames that arrive after the stream is lost are ignored", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 2000, 11_000);
  r.feed(SESSION.frames, 6500);
  const before = r.cam.getView().count;
  r.loops[0].handlers.onStreamEnded();
  r.feed(SESSION.frames, 11_000);
  assert.equal(r.cam.getView().count, before, "the count does not move after the loss");
});

test("the watchdog: video that stops arriving during the race invalidates the count for good, even if video returns", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 2000, 11_000);
  r.feed(SESSION.frames, 3000);
  r.setPerf(3000 + NO_FRAME_MS + 100);
  r.cam.tick();
  assert.equal(r.cam.getView().invalidated, true);
  r.feed(SESSION.frames, 10_990); // video comes back and the player keeps going
  assert.equal(r.cam.getView().invalidated, true, "recovery does not restore eligibility");
  lockAt(r, 11_020);
  assert.equal(r.cam.submissionCount("m1"), null);
});

test("a hidden tab during the race invalidates the count, even for a moment", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 2000, 11_000);
  r.feed(SESSION.frames, 3000);
  r.cam.setHidden(true);
  assert.equal(r.cam.getView().invalidated, true);
  r.setPerf(3200);
  r.cam.setHidden(false);
  r.feed(SESSION.frames, 10_990);
  assert.equal(r.cam.getView().invalidated, true);
  lockAt(r, 11_020);
  assert.equal(r.cam.submissionCount("m1"), null);
});

test("restart attempts never restore eligibility: a restart after an interruption in the race does nothing", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 2000, 11_000);
  r.feed(SESSION.frames, 3000);
  r.loops[0].handlers.onStreamEnded();
  r.cam.restart();
  r.cam.restart();
  assert.equal(r.camReq.length, 1, "no new camera request");
  assert.equal(r.cam.getView().invalidated, true);
  assert.equal(canRestartCamera(r.cam.getView()), false, "no restart is offered");
  lockAt(r, 11_020);
  assert.equal(r.cam.submissionCount("m1"), null);
});

test("an outage that began before the race and is restarted only after it opened is also invalid", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 5000, 11_500);
  r.feed(LONG.frames, 1000);
  r.loops[0].handlers.onStreamEnded(); // during the countdown
  assert.equal(r.cam.getView().invalidated, false, "not during the race yet");
  r.setPerf(6000); // the race is running and the camera is still down
  r.cam.restart();
  assert.equal(r.cam.getView().invalidated, true);
  assert.equal(r.camReq.length, 1, "the restart was refused");
  lockAt(r, 11_550);
  assert.equal(r.cam.submissionCount("m1"), null);
});

test("an interruption right before the lock invalidates the count (video silent for longer than the lock stall limit)", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 2000, 8000);
  r.feed(SESSION.frames, 6000); // video stops 2 s before the end; the watchdog has not fired yet
  lockAt(r, 8100);
  assert.equal(r.cam.getView().invalidated, true);
  assert.equal(r.cam.submissionCount("m1"), null);
});

test("a stream that ends a moment before the lock is invalid, and a gap shorter than the lock stall limit is not", async () => {
  const a = rig();
  a.cam.prepare(); await a.ready();
  bindAt(a, 2000, 8000);
  a.feed(SESSION.frames, 7900);
  a.loops[0].handlers.onStreamEnded();
  lockAt(a, 8050);
  assert.equal(a.cam.submissionCount("m1"), null);
  const b = rig();
  b.cam.prepare(); await b.ready();
  bindAt(b, 2000, 8000);
  b.feed(SESSION.frames, 7700);
  lockAt(b, 7700 + LOCK_STALL_MS - 100);
  assert.equal(b.cam.getView().invalidated, false);
  assert.equal(typeof b.cam.submissionCount("m1"), "number");
});

test("an interruption after calibration but before any rep leaves no score, not a score of 0", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 500, 11_000);
  r.feed(SESSION.frames, 2400); // calibrated at about 1.6 s, the first rep starts at 2.5 s
  assert.equal(r.cam.getView().calibrated, true);
  assert.equal(r.cam.getView().count, 0);
  r.loops[0].handlers.onStreamEnded();
  lockAt(r, 11_050);
  assert.equal(r.cam.getView().count, 0);
  assert.equal(r.cam.submissionCount("m1"), null);
  assert.equal(r.cam.getView().submittable, false);
});

test("a camera that calibrates late and is never interrupted stays eligible with its detected count", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 500, 11_000); // calibration finishes about 1.6 s in, well after the race opened
  r.feed(SESSION.frames, 11_000);
  lockAt(r, 11_050);
  assert.equal(r.cam.getView().invalidated, false);
  assert.equal(r.cam.getView().submittable, true);
  assert.equal(r.cam.submissionCount("m1"), 5);
});

test("an interruption that is over before the race opens does not cost the player the match", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 5000, 11_500);
  r.feed(LONG.frames, 1000);
  r.loops[0].handlers.onStreamEnded(); // during the countdown
  r.setPerf(1100);
  r.cam.restart(); // restarted well before the race
  assert.equal(r.camReq.length, 2);
  await r.ready();
  r.feed(LONG.frames, 11_500);
  lockAt(r, 11_540);
  assert.equal(r.cam.getView().invalidated, false);
  assert.equal(r.cam.submissionCount("m1"), 3, "only reps the camera saw inside the race");
  const h = rig();
  h.cam.prepare(); await h.ready();
  bindAt(h, 5000, 11_500);
  h.setPerf(500); h.cam.setHidden(true);
  h.setPerf(900); h.cam.setHidden(false);
  h.cam.tick();
  assert.equal(h.cam.getView().invalidated, false, "a tab hidden and shown again before the race is fine");
  h.setPerf(5200); h.cam.setHidden(true); // hidden again when the race is running
  assert.equal(h.cam.getView().invalidated, true);
});

test("a tab that is still hidden when the race opens is caught by the next tick", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 5000, 11_500);
  r.setPerf(500);
  r.cam.setHidden(true);
  r.cam.tick();
  assert.equal(r.cam.getView().invalidated, false);
  r.setPerf(5100);
  r.cam.tick();
  assert.equal(r.cam.getView().invalidated, true);
});

test("the invalid flag is cleared only when the session is disposed, so the next match starts clean", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 2000, 11_000, "A");
  r.feed(SESSION.frames, 3000);
  r.loops[0].handlers.onStreamEnded();
  r.cam.lock();
  assert.equal(r.cam.getView().invalidated, true);
  r.cam.release();
  assert.equal(r.cam.getView().invalidated, false);
  r.cam.prepare();
  bindAt(r, 2000, 11_000, "B");
  assert.equal(r.cam.getView().invalidated, false);
});


// ---------------------------------------------------------------------------------------------- stuck-calibration path

test("a framed player who stands first and then gets into the top position still calibrates, and is told what to fix meanwhile", () => {
  // The reported path: the player is in view and tracked while still standing (hips far below the shoulders), then gets into the
  // top push-up position. M1's own plank rule must not be bypassed, and it must not leave the player stuck either.
  const mine = createM1FrameSession();
  mine.start();
  const rand = rng(3);
  const dt = 1000 / 17;
  let calibratedAt: number | null = null;
  const hints = new Set<string>();
  for (let t = dt; t <= 9000; t += dt) {
    const standing = t <= 3000;
    const info = mine.handle(asMediaPipeResult(makeFrame(t, 0, { hipDropSw: standing ? 1.2 : 0.1 }, rand)), t, SIZE);
    if (info.hint) hints.add(info.hint);
    if (info.calibrated && calibratedAt === null) calibratedAt = t;
  }
  assert.ok(calibratedAt !== null, "calibration completes once the player is in the top position");
  assert.ok(calibratedAt! >= 3000, "it does not calibrate from the standing frames");
  assert.ok(hints.has("Get into the top push-up position with the phone in front of you. Standing up won't calibrate."), "standing shows M1's guidance");
});

// ---------------------------------------------------------------------------------------------- depth guidance bar

/** Feeds the frames one at a time and records the depth reading after each. */
function depthTrace(r: ReturnType<typeof rig>): Array<DepthView | null> {
  const out: Array<DepthView | null> = [];
  for (const f of SESSION.frames) {
    r.feed(SESSION.frames, f.timestampMs);
    out.push(r.cam.readDepth());
  }
  return out;
}

test("depth bar: Multiplayer shows exactly what Workout's own DepthTracker computes from the same engine frames", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 500, 11_000);
  const mine = depthTrace(r);
  const direct = new PushUpSession();
  direct.start();
  const tracker = new DepthTracker();
  const expected = SESSION.frames.map((f) => tracker.update(direct.handleResult(asMediaPipeResult(f), f.timestampMs, SIZE), direct.engine.config));
  assert.equal(mine.length, expected.length);
  assert.deepEqual(mine, expected);
});

test("depth bar: it moves live, down to full depth and back up, as the player does a push-up", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 500, 11_000);
  const t = depthTrace(r).filter((v): v is DepthView => v !== null && v.progress !== null);
  const kinds = new Set(t.map((v) => v.kind));
  for (const k of ["ready", "down", "target", "up"] as const) assert.ok(kinds.has(k), `a ${k} reading appears`);
  const progress = t.map((v) => v.progress as number);
  assert.ok(Math.max(...progress) >= 0.99, "the bar reaches full depth");
  const peak = progress.indexOf(Math.max(...progress));
  assert.ok(progress.slice(0, peak).some((p) => p > 0.2 && p < 0.8), "it rises through the middle");
  assert.ok(progress.slice(peak).some((p) => p < 0.3), "it falls back toward the top");
  assert.equal(r.cam.getView().count >= 1, true, "the counter keeps counting alongside the bar");
});

test("depth bar: it never changes the rep count, and has no reading before video, after lock or after release", async () => {
  const r = rig();
  assert.equal(r.cam.readDepth(), null);
  r.cam.prepare(); await r.ready();
  assert.equal(r.cam.readDepth(), null, "no frame yet");
  bindAt(r, 500, 11_000);
  r.feed(SESSION.frames, 11_000);
  assert.notEqual(r.cam.readDepth(), null);
  lockAt(r, 11_050);
  assert.equal(r.cam.submissionCount("m1"), 5, "same count as without the bar");
  assert.equal(r.cam.readDepth(), null, "the camera is released at the lock");
  r.cam.release();
  assert.equal(r.cam.readDepth(), null);
});

test("depth bar: a stalled camera reads as unavailable through Workout's own staleness rule", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 500, 11_000);
  r.feed(SESSION.frames, 3000);
  const v = r.cam.readDepth();
  assert.ok(v);
  assert.notEqual(depthDisplay("active", v, v.tMs + 10).kind, "unavailable");
  const stale = depthDisplay("active", v, v.tMs + STALE_MS + 1);
  assert.equal(stale.kind, "unavailable");
  assert.equal(stale.progress, null);
});

test("depth bar and the strict interruption policy: after the stream is lost the bar stops updating and the count stays invalid", async () => {
  const r = rig();
  r.cam.prepare(); await r.ready();
  bindAt(r, 500, 11_000);
  r.feed(SESSION.frames, 4000);
  r.loops[0].handlers.onStreamEnded();
  const frozen = r.cam.readDepth();
  r.feed(SESSION.frames, 10_990);
  assert.deepEqual(r.cam.readDepth(), frozen, "frames after the loss are ignored, so the bar is not fed");
  assert.equal(r.cam.getView().invalidated, true);
  lockAt(r, 11_020);
  assert.equal(r.cam.submissionCount("m1"), null);
});

test("the depth bar is shown only where it means something, and never for an invalidated count", () => {
  const v = (status: typeof IDLE_VIEW.status, over: Partial<typeof IDLE_VIEW> = {}) => ({ ...IDLE_VIEW, status, ...over });
  assert.equal(depthMeterPhase(v("calibrating")), "calibrating");
  assert.equal(depthMeterPhase(v("ready")), "active");
  assert.equal(depthMeterPhase(v("counting")), "active");
  assert.equal(depthMeterPhase(v("hidden")), "paused");
  assert.equal(depthMeterPhase(v("interrupted")), "paused");
  for (const s of ["idle", "starting", "error", "locked"] as const) assert.equal(depthMeterPhase(v(s)), null);
  assert.equal(depthMeterPhase(v("counting", { invalidated: true })), null);
});
