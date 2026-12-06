/**
 * Pure ready-to-start countdown. No React, no DOM, no clock of its own: times are passed in (the same
 * performance.now clock as M1 frames). It only decides WHEN the existing start logic may run:
 *  - off: the starting state, and the state after a cancel, a finish or a discard. Nothing happens until the user arms it;
 *  - armed: the user enabled Auto Start; waiting for the existing readiness check (framing held for its hold time);
 *  - counting: a 3 second count. Readiness is ignored here, so brief framing fluctuations cannot cancel it;
 *  - waiting: "Get ready" is shown, and the start waits for valid tracking, so calibration never begins on unreliable data;
 *  - started: fired once. The page returns it to off when the attempt ends, so a new workout needs a new explicit arm.
 * It never starts calibration or the timer itself: the caller starts the existing attempt when onFrame returns true.
 */
export type CountdownState = "off" | "armed" | "counting" | "waiting" | "started";

export interface CountdownView {
  state: CountdownState;
  /** 3, 2 or 1 while counting, otherwise 0. */
  secondsLeft: number;
}

export const COUNTDOWN_MS = 3000;
/** "Get ready" stays on screen at least this long, so it is readable before calibration begins. */
export const GET_READY_MS = 600;

export class ReadyCountdown {
  private st: CountdownState = "off";
  private since = 0;

  get state(): CountdownState { return this.st; }

  /** The user pressed Enable Auto Start. Valid whatever the current readiness is. Only from off or started. */
  arm(): boolean {
    if (this.st !== "off" && this.st !== "started") return false;
    this.st = "armed";
    return true;
  }

  /** User cancelled. Only while armed, counting or waiting. */
  cancel(): boolean {
    if (this.st === "armed" || this.st === "counting" || this.st === "waiting") {
      this.st = "off";
      return true;
    }
    return false;
  }

  /** Camera, model or loop trouble: an in-progress count goes back to waiting for a valid position. */
  interrupt(): void {
    if (this.st === "counting" || this.st === "waiting") this.st = "armed";
  }

  /** Back to the starting state (page teardown, or an attempt ended). Never arms. */
  reset(): void {
    this.st = "off";
    this.since = 0;
  }

  /** One preview frame. Returns true exactly once: the caller must start the existing workout now. */
  onFrame(input: { nowMs: number; ready: boolean; trackingOk: boolean }): boolean {
    const { nowMs } = input;
    switch (this.st) {
      case "armed":
        if (input.ready) {
          this.st = "counting";
          this.since = nowMs;
        }
        return false;
      case "counting":
        if (nowMs < this.since) { // the clock went backwards: start over
          this.st = "armed";
          return false;
        }
        if (nowMs - this.since >= COUNTDOWN_MS) {
          this.st = "waiting";
          this.since = nowMs;
        }
        return false;
      case "waiting":
        if (nowMs < this.since) this.since = nowMs;
        if (input.trackingOk && nowMs - this.since >= GET_READY_MS) {
          this.st = "started";
          return true;
        }
        return false;
      default:
        return false;
    }
  }

  view(nowMs: number): CountdownView {
    if (this.st === "counting") {
      const remaining = COUNTDOWN_MS - Math.max(0, nowMs - this.since);
      return { state: "counting", secondsLeft: Math.min(3, Math.max(1, Math.ceil(remaining / 1000))) };
    }
    return { state: this.st, secondsLeft: 0 };
  }
}
