import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseWorkoutRecords } from "../app/src/data/workoutStorage.ts";
import { STOPPED_TIMER, activeMs, formatElapsed, pauseTimer, startTimer } from "../app/src/workout/activeTimer.ts";
import { createSession, elapsedMs, transition } from "../app/src/workout/sessionMachine.ts";
import { MAX_REPS_PER_SESSION, evaluateForProgress } from "../app/src/workout/sessionValidation.ts";
import type { SessionAction, WorkoutSession } from "../app/src/workout/sessionTypes.ts";
import { FRONT_VIEW_LANDMARKS } from "../app/src/workout/m1Landmarks.ts";
import { SIDE_LANDMARKS } from "../src/landmarks.ts";

const T0 = 1_000_000;
const SEC = 1000;

/** Apply actions in order; fail the test if any transition is rejected. */
function run(actions: SessionAction[], mode: "beta" | "standard" = "standard", id = "s1"): WorkoutSession {
  let s = createSession(id, mode);
  for (const a of actions) {
    const r = transition(s, a);
    assert.equal(r.ok, true, `unexpected rejection for ${a.type}: ${JSON.stringify(r)}`);
    if (r.ok) s = r.session;
  }
  return s;
}

// ---------- active-duration timer ----------

test("timer counts only running time: pause excludes the gap, resume continues", () => {
  let t = startTimer(STOPPED_TIMER, T0);
  assert.equal(activeMs(t, T0 + 10 * SEC), 10 * SEC);
  t = pauseTimer(t, T0 + 10 * SEC);
  assert.equal(activeMs(t, T0 + 60 * SEC), 10 * SEC, "time while paused must not count");
  t = startTimer(t, T0 + 60 * SEC);
  assert.equal(activeMs(t, T0 + 65 * SEC), 15 * SEC);
});

test("timer is never negative and pausing a stopped timer changes nothing", () => {
  assert.equal(activeMs(STOPPED_TIMER, T0 + 99 * SEC), 0);
  assert.equal(pauseTimer(STOPPED_TIMER, T0), STOPPED_TIMER);
  assert.equal(activeMs(startTimer(STOPPED_TIMER, T0), T0 - 5 * SEC), 0);
});

test("formatElapsed shows m:ss, h:mm:ss, floors to whole seconds", () => {
  assert.equal(formatElapsed(0), "0:00");
  assert.equal(formatElapsed(9_999), "0:09");
  assert.equal(formatElapsed(65 * SEC), "1:05");
  assert.equal(formatElapsed(3_600 * SEC + 2 * SEC), "1:00:02");
  assert.equal(formatElapsed(-1), "0:00");
});

// ---------- state machine: valid transitions ----------

test("normal lifecycle: ready -> active -> paused -> active -> finished", () => {
  const s = run([
    { type: "start", nowMs: T0 },
    { type: "reps", count: 3, nowMs: T0 + 5 * SEC },
    { type: "pause", nowMs: T0 + 10 * SEC },
    { type: "resume", nowMs: T0 + 40 * SEC },
    { type: "finish", nowMs: T0 + 50 * SEC },
  ]);
  assert.equal(s.status, "finished");
  assert.equal(s.reps, 3);
  assert.equal(s.pauseCount, 1);
  assert.equal(s.startedAtMs, T0);
  assert.equal(s.timer.accumulatedMs, 20 * SEC, "10s before pause + 10s after resume");
});

test("finishing while paused stops the timer at the pause point", () => {
  const s = run([
    { type: "start", nowMs: T0 },
    { type: "pause", nowMs: T0 + 8 * SEC },
    { type: "finish", nowMs: T0 + 100 * SEC },
  ]);
  assert.equal(s.status, "finished");
  assert.equal(s.timer.accumulatedMs, 8 * SEC);
  assert.equal(elapsedMs(s, T0 + 500 * SEC), 8 * SEC, "a finished session never keeps running");
});

test("discard from ready, active and paused: status, endedAtMs and no-op timer when stopped", () => {
  // ready: never started, so no time at all and the timer stays stopped
  const fromReady = transition(createSession("r", "standard"), { type: "discard", nowMs: T0 + 7 * SEC });
  assert.equal(fromReady.ok, true);
  if (fromReady.ok) {
    assert.equal(fromReady.session.status, "discarded");
    assert.equal(fromReady.session.endedAtMs, T0 + 7 * SEC, "endedAtMs is the supplied discard time");
    assert.equal(fromReady.session.startedAtMs, null, "a never-started session has no start time");
    assert.equal(activeMs(fromReady.session.timer, T0 + 999 * SEC), 0, "no time accrues after discarding a ready session");
    assert.equal(fromReady.session.lastEventMs, T0 + 7 * SEC);
  }

  // paused: discard must not add the paused gap to the timer
  const paused = run([{ type: "start", nowMs: T0 }, { type: "pause", nowMs: T0 + 10 * SEC }]);
  const fromPaused = transition(paused, { type: "discard", nowMs: T0 + 60 * SEC });
  assert.equal(fromPaused.ok, true);
  if (fromPaused.ok) {
    assert.equal(fromPaused.session.status, "discarded");
    assert.equal(fromPaused.session.endedAtMs, T0 + 60 * SEC);
    assert.equal(fromPaused.session.timer.accumulatedMs, 10 * SEC, "the 50s paused gap is not counted");
    assert.equal(fromPaused.session.timer.runningSinceMs, null);
    assert.equal(activeMs(fromPaused.session.timer, T0 + 999 * SEC), 10 * SEC);
  }
});

test("discard from active stops the timer at the actual discard time", () => {
  const active = run([{ type: "start", nowMs: T0 }, { type: "reps", count: 4, nowMs: T0 + 5 * SEC }]);
  const r = transition(active, { type: "discard", nowMs: T0 + 12 * SEC });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.session.status, "discarded");
  assert.equal(r.session.endedAtMs, T0 + 12 * SEC, "endedAtMs is the discard time, not the last rep time");
  assert.equal(r.session.timer.accumulatedMs, 12 * SEC, "timer stopped at the discard time");
  assert.equal(r.session.timer.runningSinceMs, null);
  assert.equal(elapsedMs(r.session, T0 + 500 * SEC), 12 * SEC, "time does not keep running after discard");
  assert.equal(r.session.reps, 4, "reps are preserved on the discarded session for reference");
});

test("discard timestamps must be finite and must not go backwards", () => {
  const active = run([{ type: "start", nowMs: T0 }, { type: "reps", count: 2, nowMs: T0 + 10 * SEC }]);
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const r = transition(active, { type: "discard", nowMs: bad });
    assert.equal(r.ok, false, `discard with ${bad} must be refused`);
    if (!r.ok) assert.equal(r.reason, "invalid_clock");
  }
  const back = transition(active, { type: "discard", nowMs: T0 + 9 * SEC });
  assert.equal(back.ok, false, "a discard earlier than the last event is refused");
  if (!back.ok) assert.equal(back.reason, "invalid_clock");

  const paused = run([{ type: "start", nowMs: T0 }, { type: "pause", nowMs: T0 + 10 * SEC }]);
  assert.equal(transition(paused, { type: "discard", nowMs: T0 + 9 * SEC }).ok, false, "not before the pause either");
  // a discard exactly at the last event is allowed (zero-length gap)
  const sameTime = transition(paused, { type: "discard", nowMs: T0 + 10 * SEC });
  assert.equal(sameTime.ok, true);
});

test("a discard refused for an invalid timestamp leaves the session unchanged", () => {
  const active = run([{ type: "start", nowMs: T0 }]);
  const before = JSON.stringify(active);
  transition(active, { type: "discard", nowMs: Number.NaN });
  transition(active, { type: "discard", nowMs: T0 - 1 });
  assert.equal(JSON.stringify(active), before, "transition never mutates its input");
});

test("a discard with no timestamp at all is refused rather than guessed", () => {
  const active = run([{ type: "start", nowMs: T0 }]);
  const r = transition(active, { type: "discard" } as unknown as SessionAction);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "invalid_clock");
});

// ---------- state machine: invalid transitions change nothing ----------

test("invalid transitions are rejected with the current status and leave the session untouched", () => {
  const ready = createSession("x", "standard");
  const cases: Array<[WorkoutSession, SessionAction]> = [
    [ready, { type: "pause", nowMs: T0 }],
    [ready, { type: "resume", nowMs: T0 }],
    [ready, { type: "finish", nowMs: T0 }],
    [ready, { type: "reps", count: 1, nowMs: T0 }],
  ];
  for (const [s, a] of cases) {
    const r = transition(s, a);
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reason, "invalid_transition");
  }
  const active = run([{ type: "start", nowMs: T0 }]);
  assert.equal(transition(active, { type: "start", nowMs: T0 + SEC }).ok, false, "cannot start twice");
  assert.equal(transition(active, { type: "resume", nowMs: T0 + SEC }).ok, false, "cannot resume a running session");
  const paused = run([{ type: "start", nowMs: T0 }, { type: "pause", nowMs: T0 + SEC }]);
  assert.equal(transition(paused, { type: "reps", count: 1, nowMs: T0 + 2 * SEC }).ok, false, "reps ignored while paused");
  assert.equal(transition(paused, { type: "pause", nowMs: T0 + 2 * SEC }).ok, false, "cannot pause twice");
});

test("finished and discarded are terminal", () => {
  const fin = run([{ type: "start", nowMs: T0 }, { type: "finish", nowMs: T0 + SEC }]);
  for (const a of [{ type: "resume", nowMs: T0 + 2 * SEC }, { type: "finish", nowMs: T0 + 2 * SEC }, { type: "discard", nowMs: T0 + 3 * SEC }] as const) {
    assert.equal(transition(fin, a).ok, false, `${a.type} must not leave finished`);
  }
  const dis = transition(createSession("d", "standard"), { type: "discard", nowMs: T0 });
  assert.equal(dis.ok, true);
  if (dis.ok) {
    assert.equal(transition(dis.session, { type: "start", nowMs: T0 + SEC }).ok, false, "discarded is terminal");
    assert.equal(transition(dis.session, { type: "discard", nowMs: T0 + 2 * SEC }).ok, false, "cannot discard twice");
  }
});

// ---------- reps and clock safety ----------

test("reps are monotonic: duplicates are harmless, decreases are refused", () => {
  const s = run([{ type: "start", nowMs: T0 }, { type: "reps", count: 5, nowMs: T0 + SEC }]);
  const dup = transition(s, { type: "reps", count: 5, nowMs: T0 + 2 * SEC });
  assert.equal(dup.ok, true, "same count is a harmless duplicate");
  const down = transition(s, { type: "reps", count: 4, nowMs: T0 + 2 * SEC });
  assert.equal(down.ok, false);
  if (!down.ok) assert.equal(down.reason, "invalid_reps");
  for (const bad of [-1, 2.5, Number.NaN]) {
    const r = transition(s, { type: "reps", count: bad, nowMs: T0 + 2 * SEC });
    assert.equal(r.ok, false, `count ${bad} must be refused`);
  }
});

test("a clock that goes backwards or is not finite is refused", () => {
  const s = run([{ type: "start", nowMs: T0 }, { type: "reps", count: 1, nowMs: T0 + 10 * SEC }]);
  const back = transition(s, { type: "pause", nowMs: T0 + 5 * SEC });
  assert.equal(back.ok, false);
  if (!back.ok) assert.equal(back.reason, "invalid_clock");
  assert.equal(transition(s, { type: "pause", nowMs: Number.NaN }).ok, false);
});

// ---------- progress validation against Stage 2 limits ----------

test("a finished standard session with reps becomes a record that Stage 2 storage accepts", () => {
  const s = run([
    { type: "start", nowMs: T0 },
    { type: "reps", count: 12, nowMs: T0 + 30 * SEC },
    { type: "finish", nowMs: T0 + 90 * SEC },
  ]);
  const ev = evaluateForProgress(s);
  assert.equal(ev.eligible, true);
  if (!ev.eligible) return;
  assert.equal(ev.record.reps, 12);
  assert.equal(ev.record.durationSec, 90);
  assert.equal(ev.record.xpEarned, 60, "XP comes from the Stage 2 rule (5 per rep)");
  assert.equal(parseWorkoutRecords([ev.record]).length, 1, "must pass the Stage 2 read validation");
});

test("zero-rep, unfinished, beta and over-limit sessions never become records", () => {
  const zero = run([{ type: "start", nowMs: T0 }, { type: "finish", nowMs: T0 + SEC }]);
  assert.deepEqual(evaluateForProgress(zero), { eligible: false, problems: ["no_reps"] });

  const active = run([{ type: "start", nowMs: T0 }, { type: "reps", count: 3, nowMs: T0 + SEC }]);
  assert.deepEqual(evaluateForProgress(active), { eligible: false, problems: ["not_finished"] });

  const beta = run([{ type: "start", nowMs: T0 }, { type: "reps", count: 3, nowMs: T0 + SEC }, { type: "finish", nowMs: T0 + 2 * SEC }], "beta");
  assert.deepEqual(evaluateForProgress(beta), { eligible: false, problems: ["beta_session"] }, "beta never produces progress");

  const discarded = transition(run([{ type: "start", nowMs: T0 }, { type: "reps", count: 3, nowMs: T0 + SEC }]), { type: "discard", nowMs: T0 + 2 * SEC });
  if (discarded.ok) assert.deepEqual(evaluateForProgress(discarded.session), { eligible: false, problems: ["not_finished"] });

  const huge = run([{ type: "start", nowMs: T0 }, { type: "reps", count: MAX_REPS_PER_SESSION + 1, nowMs: T0 + SEC }, { type: "finish", nowMs: T0 + 2 * SEC }]);
  assert.deepEqual(evaluateForProgress(huge), { eligible: false, problems: ["reps_over_limit"] });
});

test("the reps limit is exactly the Stage 2 read limit", () => {
  const edge = run([{ type: "start", nowMs: T0 }, { type: "reps", count: MAX_REPS_PER_SESSION, nowMs: T0 + SEC }, { type: "finish", nowMs: T0 + 2 * SEC }]);
  const ev = evaluateForProgress(edge);
  assert.equal(ev.eligible, true);
  if (ev.eligible) assert.equal(parseWorkoutRecords([ev.record]).length, 1, "the largest accepted session must still be readable");
});

test("beta sessions and their pause/timer data stay out of progress entirely", () => {
  const beta = run([{ type: "start", nowMs: T0 }, { type: "reps", count: 20, nowMs: T0 + SEC }, { type: "finish", nowMs: T0 + 2 * SEC }], "beta");
  assert.equal(evaluateForProgress(beta).eligible, false);
});

// ---------- M1 landmark indices must match M1 ----------

test("framing landmark indices match M1's SIDE_LANDMARKS exactly", () => {
  assert.equal(FRONT_VIEW_LANDMARKS.leftShoulder, SIDE_LANDMARKS.left.shoulder);
  assert.equal(FRONT_VIEW_LANDMARKS.rightShoulder, SIDE_LANDMARKS.right.shoulder);
  assert.equal(FRONT_VIEW_LANDMARKS.leftElbow, SIDE_LANDMARKS.left.elbow);
  assert.equal(FRONT_VIEW_LANDMARKS.rightElbow, SIDE_LANDMARKS.right.elbow);
  assert.equal(FRONT_VIEW_LANDMARKS.leftWrist, SIDE_LANDMARKS.left.wrist);
  assert.equal(FRONT_VIEW_LANDMARKS.rightWrist, SIDE_LANDMARKS.right.wrist);
});

test("the workout domain does not import M1 or React except through the bridge", () => {
  const files = ["sessionTypes", "activeTimer", "sessionMachine", "sessionValidation", "framing", "feedback", "m1Landmarks"];
  for (const f of files) {
    const src = readFileSync(new URL(`../app/src/workout/${f}.ts`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /from\s+["'](react|react-dom)/, `${f} must not import React`);
    assert.doesNotMatch(src, /\bdocument\.|\bwindow\.|localStorage|Date\.now|performance\.now|Math\.random/, `${f} must not touch browser or clock APIs`);
    for (const m of src.matchAll(/from\s+["']([^"']*src\/[^"']*|[^"']*web\/src\/[^"']*)["']/g)) {
      assert.equal(m[1], "./m1Bridge.ts", `${f} reaches M1 directly: ${m[1]}`);
    }
  }
});
