import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSharedResource } from "../app/src/workout/sharedResource.ts";
import { LiveController, isVideoUsable, type LiveError, type LiveStage } from "../app/src/workout/liveController.ts";

// ---------- fakes ----------

class Deferred<T> {
  readonly promise: Promise<T>;
  resolve!: (v: T) => void;
  reject!: (e: unknown) => void;
  constructor() {
    this.promise = new Promise<T>((res, rej) => { this.resolve = res; this.reject = rej; });
  }
}

interface Stream { id: number; stops: number }
interface Model { id: number; closes: number }
interface Loop { cam: Stream; model: Model; stops: number }

const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

/**
 * A complete fake rig: camera and model requests are deferred so tests control when they resolve.
 * The fake getUserMedia counts REQUESTS, which is what must not be duplicated under StrictMode.
 */
function rig(opts: { videoGate?: boolean; videoError?: Error } = {}) {
  const camRequests: Deferred<Stream>[] = [];
  const streams: Stream[] = [];
  const modelRequests: Deferred<Model>[] = [];
  const models: Model[] = [];
  const loops: Loop[] = [];
  const stages: Array<{ stage: LiveStage; error?: LiveError }> = [];
  let videoGate: Deferred<void> | null = opts.videoGate ? new Deferred<void>() : null;
  let waitCalls = 0;

  const camera = createSharedResource<Stream>(() => {
    const d = new Deferred<Stream>();
    camRequests.push(d);
    return d.promise;
  }, (s) => { s.stops++; });

  const model = createSharedResource<Model>(() => {
    const d = new Deferred<Model>();
    modelRequests.push(d);
    return d.promise;
  }, (m) => { m.closes++; });

  const controller = new LiveController<Stream, Model>({
    camera,
    model,
    waitForVideo(signal) {
      waitCalls++;
      if (opts.videoError) return Promise.reject(opts.videoError);
      if (!videoGate) return Promise.resolve();
      const gate = videoGate;
      return new Promise<void>((res, rej) => {
        gate.promise.then(res, rej);
        signal.addEventListener("abort", () => rej(new Error("aborted")));
      });
    },
    startLoop(cam, mdl) {
      const loop: Loop = { cam, model: mdl, stops: 0 };
      loops.push(loop);
      return { stop: () => { loop.stops++; } };
    },
    onStage: (stage, error) => { stages.push({ stage, error }); },
  });

  const newStream = (): Stream => {
    const s: Stream = { id: streams.length + 1, stops: 0 };
    streams.push(s);
    return s;
  };
  const newModel = (): Model => {
    const m: Model = { id: models.length + 1, closes: 0 };
    models.push(m);
    return m;
  };

  return {
    controller, camera, model, camRequests, modelRequests, loops, stages, streams, models,
    newStream, newModel,
    openVideoGate: () => videoGate?.resolve(),
    waitCalls: () => waitCalls,
    lastStage: () => stages[stages.length - 1]?.stage,
  };
}

// ---------- video readiness ----------

test("video is usable only with a current frame and a real size", () => {
  assert.equal(isVideoUsable({ readyState: 0, videoWidth: 640, videoHeight: 480 }), false, "no data yet");
  assert.equal(isVideoUsable({ readyState: 1, videoWidth: 640, videoHeight: 480 }), false, "metadata only");
  assert.equal(isVideoUsable({ readyState: 2, videoWidth: 0, videoHeight: 0 }), false, "no size yet");
  assert.equal(isVideoUsable({ readyState: 2, videoWidth: 640, videoHeight: 0 }), false, "zero height");
  assert.equal(isVideoUsable({ readyState: 2, videoWidth: 640, videoHeight: 480 }), true);
  assert.equal(isVideoUsable({ readyState: 4, videoWidth: 640, videoHeight: 480 }), true);
});

// ---------- shared resource (the StrictMode lease) ----------

test("overlapping acquires share ONE underlying request", async () => {
  let requests = 0;
  const pending = new Deferred<{ id: number }>();
  const res = createSharedResource<{ id: number }>(() => { requests++; return pending.promise; }, () => {});
  const a = res.acquire();
  const b = res.acquire();
  assert.equal(requests, 1);
  assert.equal(res.holders, 2);
  pending.resolve({ id: 1 });
  const [la, lb] = await Promise.all([a, b]);
  assert.equal(la.value, lb.value);
  assert.equal(requests, 1);
});

test("the resource is released only when the last lease goes; a stale lease cannot stop a newer owner", async () => {
  const pending = new Deferred<{ id: number }>();
  let disposed = 0;
  const res = createSharedResource<{ id: number }>(() => pending.promise, () => { disposed++; });
  const first = res.acquire();
  const second = res.acquire();
  pending.resolve({ id: 7 });
  const [l1, l2] = await Promise.all([first, second]);
  l1.release();
  assert.equal(disposed, 0, "one holder is still live");
  l2.release();
  assert.equal(disposed, 1, "last holder releases it");
  l1.release();
  l2.release();
  assert.equal(disposed, 1, "releases are idempotent");
});

test("a lease released before the request settles releases the value as soon as it arrives", async () => {
  const pending = new Deferred<{ id: number }>();
  let disposed = 0;
  const res = createSharedResource<{ id: number }>(() => pending.promise, () => { disposed++; });
  const lease = res.acquire();
  // The only holder gives up before the request settles.
  const p = lease.then((l) => l.release());
  pending.resolve({ id: 9 });
  await p;
  await flush();
  assert.equal(disposed, 1, "nothing may keep a stream alive once every holder left");
  assert.equal(res.holders, 0);
});

test("a failed request rejects every waiter, holds nothing, and a later acquire retries", async () => {
  let requests = 0;
  const first = new Deferred<{ id: number }>();
  const res = createSharedResource<{ id: number }>(() => { requests++; return requests === 1 ? first.promise : Promise.resolve({ id: 2 }); }, () => {});
  const a = res.acquire();
  const b = res.acquire();
  first.reject(new Error("NotAllowedError"));
  await assert.rejects(a);
  await assert.rejects(b);
  assert.equal(res.holders, 0, "failed acquires must not hold the resource");
  const retry = await res.acquire();
  assert.equal(retry.value.id, 2);
  assert.equal(requests, 2);
});

test("a synchronous throw from the request becomes a rejection, not a leaked holder", async () => {
  const res = createSharedResource<{ id: number }>(() => { throw new Error("no video element"); }, () => {});
  await assert.rejects(res.acquire(), /no video element/);
  assert.equal(res.holders, 0);
});

// ---------- controller lifecycle ----------

test("the camera is not requested until start() is called", async () => {
  const r = rig();
  await flush();
  assert.equal(r.camRequests.length, 0, "creating the controller must not touch the camera");
  assert.equal(r.modelRequests.length, 0);
});

test("happy path: one camera, one model, one loop, in order", async () => {
  const r = rig();
  r.controller.start();
  await flush();
  assert.equal(r.camRequests.length, 1);
  r.camRequests[0].resolve(r.newStream());
  await flush();
  assert.equal(r.modelRequests.length, 1);
  r.modelRequests[0].resolve(r.newModel());
  await flush();
  assert.equal(r.loops.length, 1);
  assert.deepEqual(r.stages.map((s) => s.stage), ["starting-camera", "waiting-video", "loading-model", "running"]);
});

test("the loop does not start until the video has usable data", async () => {
  const r = rig({ videoGate: true });
  r.controller.start();
  await flush();
  r.camRequests[0].resolve(r.newStream());
  await flush();
  assert.equal(r.lastStage(), "waiting-video");
  assert.equal(r.modelRequests.length, 0, "the model is not even requested while the video is not ready");
  assert.equal(r.loops.length, 0, "no loop before the video is ready");
  r.openVideoGate();
  await flush();
  assert.equal(r.modelRequests.length, 1, "the model is requested once the video is ready");
  assert.equal(r.loops.length, 0, "still no loop: the model has not arrived");
  r.modelRequests[0].resolve(r.newModel());
  await flush();
  assert.equal(r.loops.length, 1, "the loop starts only after camera, video and model are all ready");
});

test("STRICTMODE RACE: dev remount while getUserMedia is pending does not request a second stream", async () => {
  const r = rig();
  // React StrictMode in development: mount -> effect -> cleanup -> mount again, synchronously.
  r.controller.start();
  r.controller.dispose();
  r.controller.start();
  await flush();
  assert.equal(r.camRequests.length, 1, "exactly one getUserMedia request, even across the remount");
  assert.equal(r.camera.requests, 1);
  assert.equal(r.camera.requests, 1);
  assert.equal(r.camera.holders, 2, "the stale generation and the live one both hold the shared request");
});

test("STRICTMODE RACE: the stale generation's cleanup does not stop the stream owned by the live generation", async () => {
  const r = rig();
  r.controller.start();
  r.controller.dispose();   // stale generation cleaned up while its request is pending
  r.controller.start();     // live generation
  await flush();
  const stream = r.newStream();
  r.camRequests[0].resolve(stream);
  await flush();
  assert.equal(stream.stops, 0, "the stale lease was released, but the live owner still holds the stream");
  assert.equal(r.camera.holders, 1, "only the live generation remains a holder");
  assert.equal(r.waitCalls(), 1, "the video wait happened once, for the live generation only");
  assert.equal(r.modelRequests.length, 1, "the live generation requests the model exactly once");
  r.modelRequests[0].resolve(r.newModel());
  await flush();
  assert.equal(r.loops.length, 1, "exactly one loop, owned by the live generation");
  assert.equal(r.loops[0].cam, stream, "the loop runs on the stream the live generation owns");
  assert.equal(stream.stops, 0, "still live while the loop runs");
  assert.equal(r.loops.length, 1);
  r.controller.dispose();
  assert.equal(stream.stops, 1, "stopped exactly once, when the live generation is disposed");
  assert.equal(r.loops[0].stops, 1, "loop stopped");
  assert.equal(r.models[0].closes, 1, "landmarker closed exactly once");
});

test("STRICTMODE RACE: when nothing restarts, the late stream is released once and never used", async () => {
  const r = rig();
  r.controller.start();
  r.controller.dispose();
  await flush();
  const stream = r.newStream();
  r.camRequests[0].resolve(stream);
  await flush();
  assert.equal(stream.stops, 1, "released at settlement: no owner remains");
  assert.equal(r.camera.holders, 0);
  assert.equal(r.loops.length, 0);
  assert.equal(r.modelRequests.length, 0, "no model load for a cancelled generation");
  assert.equal(r.stages.some((s) => s.stage === "error"), false, "a cancelled generation reports no error");
});

test("disposing while the camera is pending releases its stream and starts nothing else", async () => {
  const r = rig();
  r.controller.start();
  r.controller.dispose();
  const stream = r.newStream();
  r.camRequests[0].resolve(stream);
  await flush();
  assert.equal(stream.stops, 1);
  assert.equal(r.waitCalls(), 0);
  assert.equal(r.loops.length, 0);
});

test("disposing during the video wait aborts it, releases the camera, and reports nothing", async () => {
  const r = rig({ videoGate: true });
  r.controller.start();
  await flush();
  const stream = r.newStream();
  r.camRequests[0].resolve(stream);
  await flush();
  assert.equal(r.lastStage(), "waiting-video");
  r.controller.dispose();
  await flush();
  assert.equal(stream.stops, 1, "camera released when the wait is aborted");
  assert.equal(r.loops.length, 0);
  assert.equal(r.stages.some((s) => s.stage === "error"), false, "an abort is not an error");
});

test("disposing while the model loads closes the late landmarker and never starts a loop", async () => {
  const r = rig();
  r.controller.start();
  await flush();
  const stream = r.newStream();
  r.camRequests[0].resolve(stream);
  await flush();
  r.controller.dispose();
  const m = r.newModel();
  r.modelRequests[0].resolve(m);
  await flush();
  assert.equal(m.closes, 1, "a model that arrives after dispose is closed");
  assert.equal(stream.stops, 1, "camera released too");
  assert.equal(r.loops.length, 0);
});

test("landmarker is closed exactly once on cleanup, and dispose is idempotent", async () => {
  const r = rig();
  r.controller.start();
  await flush();
  const stream = r.newStream();
  r.camRequests[0].resolve(stream);
  await flush();
  const m = r.newModel();
  r.modelRequests[0].resolve(m);
  await flush();
  r.controller.dispose();
  r.controller.dispose();
  assert.equal(m.closes, 1);
  assert.equal(stream.stops, 1);
  assert.equal(r.loops[0].stops, 1);
});

test("a camera permission denial reports the camera stage and holds nothing", async () => {
  const r = rig();
  r.controller.start();
  await flush();
  const denied = Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
  r.camRequests[0].reject(denied);
  await flush();
  assert.equal(r.lastStage(), "error");
  const err = r.stages[r.stages.length - 1].error;
  assert.equal(err?.kind, "camera");
  assert.equal(r.camera.holders, 0);
  assert.equal(r.loops.length, 0);
});

test("a model load failure reports the model stage and releases the camera", async () => {
  const r = rig();
  r.controller.start();
  await flush();
  const stream = r.newStream();
  r.camRequests[0].resolve(stream);
  await flush();
  r.modelRequests[0].reject(new Error("Model load failed"));
  await flush();
  assert.equal(r.stages[r.stages.length - 1].error?.kind, "model");
  assert.equal(stream.stops, 1, "no camera left running after a model failure");
  assert.equal(r.loops.length, 0);
});

test("a video that never arrives reports the video stage, releases the camera, and starts no loop", async () => {
  const r = rig({ videoError: new Error("The camera did not start sending video.") });
  r.controller.start();
  await flush();
  const stream = r.newStream();
  r.camRequests[0].resolve(stream);
  await flush();
  const last = r.stages[r.stages.length - 1];
  assert.equal(last.stage, "error");
  assert.equal(last.error?.kind, "video");
  assert.equal(stream.stops, 1);
  assert.equal(r.modelRequests.length, 0, "no model load if the video never arrived");
  assert.equal(r.loops.length, 0);
});

test("retry after a camera error issues one new request, not a duplicate of the failed one", async () => {
  const r = rig();
  r.controller.start();
  await flush();
  r.camRequests[0].reject(Object.assign(new Error("denied"), { name: "NotAllowedError" }));
  await flush();
  assert.equal(r.lastStage(), "error");
  r.controller.start();   // the Retry button
  await flush();
  assert.equal(r.camRequests.length, 2, "one fresh request");
  assert.equal(r.camera.holders, 1, "only the retry holds the camera");
  const stream = r.newStream();
  r.camRequests[1].resolve(stream);
  await flush();
  r.modelRequests[0].resolve(r.newModel());
  await flush();
  assert.equal(r.loops.length, 1, "exactly one loop after retry");
});

test("restarting a running session releases the old loop and stream before starting one new loop", async () => {
  const r = rig();
  r.controller.start();
  await flush();
  const s1 = r.newStream();
  r.camRequests[0].resolve(s1);
  await flush();
  r.modelRequests[0].resolve(r.newModel());
  await flush();
  assert.equal(r.loops.length, 1);
  r.controller.start();
  assert.equal(r.loops[0].stops, 1, "old loop stopped");
  assert.equal(s1.stops, 1, "old stream released");
  await flush();
  assert.equal(r.camRequests.length, 2, "a restart is an explicit new request, made once");
});

test("no stage is reported after dispose, even if a late rejection arrives", async () => {
  const r = rig();
  r.controller.start();
  await flush();
  const before = r.stages.length;
  r.controller.dispose();
  r.camRequests[0].reject(new Error("late"));
  await flush();
  assert.equal(r.stages.length, before, "a disposed generation is silent");
});

test("the stage sequence on a camera error is starting-camera then error, with no loop", async () => {
  const r = rig();
  r.controller.start();
  await flush();
  r.camRequests[0].reject(new Error("x"));
  await flush();
  assert.deepEqual(r.stages.map((s) => s.stage), ["starting-camera", "error"]);
});

// ---------- boundaries ----------

test("the lifecycle modules are pure: no React, no DOM, no clock, no M1 imports", () => {
  for (const f of ["sharedResource", "liveController"]) {
    const raw = readFileSync(new URL(`../app/src/workout/${f}.ts`, import.meta.url), "utf8");
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(code, /from\s+["'](react|react-dom)/, `${f} must not import React`);
    assert.doesNotMatch(code, /\b(document|window|navigator|localStorage|requestAnimationFrame)\b/, `${f} must not touch browser APIs`);
    assert.doesNotMatch(code, /Date\.now|performance\.now|Math\.random|new Date/, `${f} must not read a clock`);
    for (const m of code.matchAll(/from\s+["']([^"']+)["']/g)) {
      assert.match(m[1], /^\.\/(sharedResource|liveController)\.ts$/, `${f} imports ${m[1]}`);
    }
  }
});

test("the live wiring reaches M1 only through the bridge, and the pages never import it directly", () => {
  const wiring = readFileSync(new URL("../app/src/workout/liveWiring.ts", import.meta.url), "utf8");
  const specs = [...wiring.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
  assert.ok(specs.includes("./m1Bridge.ts"));
  assert.ok(!specs.some((s) => /web\/src|\.\.\/\.\.\/src|\.\.\/src/.test(s)), `direct M1 import in liveWiring: ${specs.join(", ")}`);
  for (const f of ["pages/WorkoutLive.tsx", "components/workout/LiveCameraView.tsx"]) {
    const src = readFileSync(new URL(`../app/src/${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /from\s+["'][^"']*(web\/src|src\/)/, `${f} imports M1 directly`);
  }
});

// ---------- suspend and resume (pause/resume of the frame loop) ----------

test("suspend stops the loop once and keeps the camera and model held", async () => {
  const r = rig();
  r.controller.start();
  await flush();
  const stream = r.newStream();
  r.camRequests[0].resolve(stream);
  await flush();
  r.modelRequests[0].resolve(r.newModel());
  await flush();
  assert.equal(r.loops.length, 1);
  assert.equal(r.controller.suspend(), true);
  assert.equal(r.loops[0].stops, 1, "inference stops");
  assert.equal(r.controller.suspend(), false, "suspending twice is a no-op");
  assert.equal(stream.stops, 0, "camera kept");
  assert.equal(r.camera.holders, 1);
  assert.equal(r.models[0].closes, 0, "model kept");
});

test("resume starts exactly one new loop on the same camera and model, with no new acquisition", async () => {
  const r = rig();
  r.controller.start();
  await flush();
  const stream = r.newStream();
  r.camRequests[0].resolve(stream);
  await flush();
  const model = r.newModel();
  r.modelRequests[0].resolve(model);
  await flush();
  r.controller.suspend();
  assert.equal(r.controller.resume(), true);
  assert.equal(r.loops.length, 2, "one new loop");
  assert.equal(r.loops[1].cam, stream, "same camera");
  assert.equal(r.loops[1].model, model, "same model");
  assert.equal(r.camRequests.length, 1, "no new camera request");
  assert.equal(r.modelRequests.length, 1, "no new model load");
  assert.equal(r.controller.resume(), false, "resuming a running loop is a no-op: no duplicate loop");
  assert.equal(r.loops.length, 2);
});

test("disposing while suspended releases everything exactly once", async () => {
  const r = rig();
  r.controller.start();
  await flush();
  const stream = r.newStream();
  r.camRequests[0].resolve(stream);
  await flush();
  const model = r.newModel();
  r.modelRequests[0].resolve(model);
  await flush();
  r.controller.suspend();
  r.controller.dispose();
  r.controller.dispose();
  assert.equal(stream.stops, 1);
  assert.equal(model.closes, 1);
  assert.equal(r.loops[0].stops, 1, "no second stop of the already-stopped loop by dispose");
  assert.equal(r.controller.resume(), false, "nothing to resume after dispose");
});
