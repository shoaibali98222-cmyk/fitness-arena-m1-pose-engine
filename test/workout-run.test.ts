import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkoutRun } from "../app/src/workout/workoutRun.ts";
import { REJECTION_MESSAGES, rejectionMessage } from "../app/src/workout/workoutFeedback.ts";
import { DISCARD_PROMPT, isUnfinished, shouldBlockNavigation } from "../app/src/workout/workoutGuard.ts";
import type { EngineEvent } from "../app/src/workout/m1Bridge.ts";

const T = 10_000;
const calDone: EngineEvent[] = [{ type: "calibration_complete", tMs: T, sides: ["left", "right"], baseline: { left: 1, right: 1 } }];

/** A started attempt, calibrated at T. */
function calibrated(): WorkoutRun {
  const r = new WorkoutRun("w1");
  assert.equal(r.begin(), true);
  r.onFrame({ tMs: T, repCount: 0, events: calDone });
  assert.equal(r.phase, "active");
  return r;
}

// ---------- phases and calibration ----------

test("a new attempt is idle until begin(), then calibrating", () => {
  const r = new WorkoutRun("w");
  assert.equal(r.phase, "idle");
  assert.equal(r.begin(), true);
  assert.equal(r.phase, "calibrating");
  assert.equal(r.begin(), false, "begin is once only");
});

test("the timer starts at calibration_complete, so calibration time is not workout time", () => {
  const r = new WorkoutRun("w");
  r.begin();
  // 6 seconds of calibration frames with no count
  for (let t = T - 6000; t < T; t += 500) r.onFrame({ tMs: t, repCount: 0, events: [] });
  assert.equal(r.elapsed(T), 0, "no workout time before calibration completes");
  r.onFrame({ tMs: T, repCount: 0, events: calDone });
  assert.equal(r.elapsed(T + 5000), 5000);
});

test("calibrating frames never count reps, even if a count appears", () => {
  const r = new WorkoutRun("w");
  r.begin();
  r.onFrame({ tMs: T, repCount: 3, events: [] });
  assert.equal(r.reps, 0);
  assert.equal(r.phase, "calibrating");
});

// ---------- reps ----------

test("reps follow M1's count and only rise", () => {
  const r = calibrated();
  r.onFrame({ tMs: T + 1000, repCount: 1, events: [] });
  r.onFrame({ tMs: T + 2000, repCount: 1, events: [] });
  r.onFrame({ tMs: T + 3000, repCount: 2, events: [] });
  assert.equal(r.reps, 2);
});

test("a decreasing rep count is an invariant error: the attempt is discarded, not continued", () => {
  const r = calibrated();
  r.onFrame({ tMs: T + 1000, repCount: 3, events: [] });
  r.onFrame({ tMs: T + 2000, repCount: 2, events: [] });
  assert.equal(r.phase, "discarded");
  assert.match(r.failure ?? "", /went backwards/);
  assert.equal(r.finalSummary, null, "an invariant error never produces a summary");
});

test("rejections are recorded for feedback and do not change the count", () => {
  const r = calibrated();
  r.onFrame({ tMs: T + 1000, repCount: 0, events: [{ type: "rep_rejected", tMs: T + 1000, reason: "shallow", minRatio: 0.9 }] });
  assert.equal(r.lastRejection, "shallow");
  assert.equal(r.reps, 0);
  r.onFrame({ tMs: T + 2000, repCount: 0, events: [{ type: "rep_rejected", tMs: T + 2000, reason: "tracking_gap", minRatio: null }] });
  assert.equal(r.lastRejection, "tracking_gap");
  assert.equal(r.reps, 0, "tracking_gap never adds or removes a rep");
});

// ---------- pause and resume ----------

test("pause excludes paused time and resume keeps the same count", () => {
  const r = calibrated();
  r.onFrame({ tMs: T + 1000, repCount: 4, events: [] });
  assert.equal(r.pause(T + 4000), true);
  assert.equal(r.phase, "paused");
  assert.equal(r.elapsed(T + 60_000), 4000, "the 56 seconds of pause are not counted");
  assert.equal(r.resume(T + 60_000), true);
  assert.equal(r.reps, 4, "resume never resets the count");
  assert.equal(r.elapsed(T + 61_000), 5000);
});

test("pause and resume are only valid in their own phase", () => {
  const r = new WorkoutRun("w");
  r.begin();
  assert.equal(r.pause(T), false, "cannot pause while calibrating");
  const a = calibrated();
  assert.equal(a.resume(T + 1), false, "cannot resume an active attempt");
  a.pause(T + 1);
  assert.equal(a.pause(T + 2), false, "cannot pause twice");
});

test("stale frames cannot change a paused attempt", () => {
  const r = calibrated();
  r.pause(T + 1000);
  r.onFrame({ tMs: T + 1500, repCount: 9, events: [] });
  assert.equal(r.reps, 0);
  assert.equal(r.phase, "paused");
});

// ---------- finish ----------

test("finish records reps and active duration and is never automatic", () => {
  const r = calibrated();
  r.onFrame({ tMs: T + 1000, repCount: 2, events: [] });
  assert.equal(r.finalSummary === null, true, "no summary until the user finishes");
  assert.equal(r.finish(T + 6000), true);
  assert.equal(r.phase, "finished");
  const summary = r.finalSummary;
  assert.ok(summary);
  assert.equal(summary.reps, 2);
  assert.equal(summary.activeMs, 6000);
});

test("finish while paused stops the timer at the pause point", () => {
  const r = calibrated();
  r.pause(T + 3000);
  assert.equal(r.finish(T + 90_000), true);
  assert.equal(r.finalSummary?.activeMs, 3000);
});

test("a zero-rep workout finishes but is never eligible for progress", () => {
  const r = calibrated();
  r.finish(T + 2000);
  assert.equal(r.finalSummary?.reps, 0);
  assert.equal(r.finalSummary?.progress.eligible, false);
});

test("Beta workouts are never eligible for progress, even with reps", () => {
  const r = calibrated();
  r.onFrame({ tMs: T + 1000, repCount: 10, events: [] });
  r.finish(T + 5000);
  assert.equal(r.finalSummary?.progress.eligible, false);
  const progress = r.finalSummary?.progress;
  assert.ok(progress && progress.eligible === false);
  assert.deepEqual(progress.problems, ["beta_session"]);
});

test("a finished attempt ignores frames, pause, resume and discard", () => {
  const r = calibrated();
  r.onFrame({ tMs: T + 1000, repCount: 1, events: [] });
  r.finish(T + 2000);
  r.onFrame({ tMs: T + 3000, repCount: 99, events: [] });
  assert.equal(r.reps, 1);
  assert.equal(r.pause(T + 4000), false);
  assert.equal(r.resume(T + 4000), false);
  assert.equal(r.discard(T + 4000), false, "a finished attempt cannot be discarded");
  assert.equal(r.phase, "finished");
});

// ---------- discard and cancel ----------

test("cancel while calibrating discards: no finish, no summary", () => {
  const r = new WorkoutRun("w");
  r.begin();
  assert.equal(r.discard(T), true);
  assert.equal(r.phase, "discarded");
  assert.equal(r.finalSummary, null);
});

test("discard is idempotent and blocks all later frames", () => {
  const r = calibrated();
  r.onFrame({ tMs: T + 1000, repCount: 2, events: [] });
  assert.equal(r.discard(T + 2000), true);
  assert.equal(r.discard(T + 3000), false, "second discard is a no-op");
  r.onFrame({ tMs: T + 4000, repCount: 5, events: [] });
  assert.equal(r.reps, 2);
  assert.equal(r.finalSummary, null);
});

test("an idle attempt can be discarded without ever starting", () => {
  const r = new WorkoutRun("w");
  assert.equal(r.discard(T), true);
  assert.equal(r.phase, "discarded");
});

// ---------- exact copy ----------

test("rejection messages are exactly the approved wording", () => {
  assert.equal(rejectionMessage("shallow"), "Go a little lower to complete the rep.");
  assert.equal(rejectionMessage("too_fast"), "Slow down slightly for a valid rep.");
  assert.equal(rejectionMessage("tracking_gap"), "Tracking was interrupted. Check your position and camera view.");
  assert.equal(Object.keys(REJECTION_MESSAGES).length, 3);
});

// ---------- navigation guard ----------

test("the guard protects only unfinished attempts", () => {
  assert.equal(isUnfinished("calibrating"), true);
  assert.equal(isUnfinished("active"), true);
  assert.equal(isUnfinished("paused"), true);
  for (const p of ["idle", "finished", "discarded"] as const) assert.equal(isUnfinished(p), false, p);
});

test("the guard is inactive with no unfinished workout, and blocks only real path changes while active", () => {
  assert.equal(shouldBlockNavigation("idle", "/workout/live", "/"), false);
  assert.equal(shouldBlockNavigation("finished", "/workout/live", "/"), false);
  assert.equal(shouldBlockNavigation("active", "/workout/live", "/"), true);
  assert.equal(shouldBlockNavigation("paused", "/workout/live", "/workout"), true);
  assert.equal(shouldBlockNavigation("active", "/workout/live", "/workout/live"), false, "same page is not a leave");
});

test("the confirmation text is exactly as approved", () => {
  assert.equal(DISCARD_PROMPT, "Leave and discard this workout?");
});
