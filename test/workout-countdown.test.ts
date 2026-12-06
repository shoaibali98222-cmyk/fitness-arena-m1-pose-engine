import { test } from "node:test";
import assert from "node:assert/strict";
import { COUNTDOWN_MS, GET_READY_MS, ReadyCountdown } from "../app/src/workout/readyCountdown.ts";

const T = 5000;
const armed = () => {
  const c = new ReadyCountdown();
  c.arm();
  return c;
};

test("it starts off: valid readiness alone never starts a countdown, and reset never arms", () => {
  const c = new ReadyCountdown();
  assert.equal(c.state, "off");
  assert.equal(c.onFrame({ nowMs: T, ready: true, trackingOk: true }), false);
  assert.equal(c.state, "off");
  c.arm();
  c.onFrame({ nowMs: T, ready: true, trackingOk: true });
  c.reset();
  assert.equal(c.state, "off");
});

test("armed does nothing until readiness is valid, then counts 3 to 1", () => {
  const c = armed();
  assert.equal(c.onFrame({ nowMs: T, ready: false, trackingOk: true }), false);
  assert.equal(c.state, "armed");
  c.onFrame({ nowMs: T + 10, ready: true, trackingOk: true });
  assert.equal(c.state, "counting");
  assert.equal(c.view(T + 10).secondsLeft, 3);
  assert.equal(c.view(T + 10 + 1100).secondsLeft, 2);
  assert.equal(c.view(T + 10 + 2100).secondsLeft, 1);
});

test("readiness fluctuations never reset or cancel a running countdown", () => {
  const c = armed();
  c.onFrame({ nowMs: T, ready: true, trackingOk: true });
  for (let t = T + 100; t < T + COUNTDOWN_MS; t += 100) {
    assert.equal(c.onFrame({ nowMs: t, ready: t % 300 === 0, trackingOk: false }), false);
    assert.equal(c.state, "counting");
  }
});

test("after the count it shows Get ready and waits for valid tracking before firing, exactly once", () => {
  const c = armed();
  c.onFrame({ nowMs: T, ready: true, trackingOk: true });
  c.onFrame({ nowMs: T + COUNTDOWN_MS, ready: false, trackingOk: false });
  assert.equal(c.state, "waiting");
  assert.equal(c.onFrame({ nowMs: T + COUNTDOWN_MS + GET_READY_MS + 500, ready: false, trackingOk: false }), false, "no start without tracking");
  assert.equal(c.state, "waiting");
  assert.equal(c.onFrame({ nowMs: T + COUNTDOWN_MS + GET_READY_MS + 600, ready: false, trackingOk: true }), true);
  assert.equal(c.state, "started");
  assert.equal(c.onFrame({ nowMs: T + 9000, ready: true, trackingOk: true }), false, "fires once");
});

test("cancel stops it until armed again; interrupt returns a running count to armed", () => {
  const c = armed();
  c.onFrame({ nowMs: T, ready: true, trackingOk: true });
  assert.equal(c.cancel(), true);
  assert.equal(c.state, "off");
  assert.equal(c.onFrame({ nowMs: T + 50, ready: true, trackingOk: true }), false);
  assert.equal(c.state, "off");
  assert.equal(c.arm(), true);
  assert.equal(c.arm(), false, "no duplicate arming");
  c.onFrame({ nowMs: T + 100, ready: true, trackingOk: true });
  c.interrupt();
  assert.equal(c.state, "armed");
});

test("a clock that goes backwards restarts the count instead of firing", () => {
  const c = armed();
  c.onFrame({ nowMs: T, ready: true, trackingOk: true });
  c.onFrame({ nowMs: T - 1, ready: true, trackingOk: true });
  assert.equal(c.state, "armed");
});
