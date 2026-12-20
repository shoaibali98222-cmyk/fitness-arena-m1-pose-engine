import type { PoseResultLike } from "../workout/m1Bridge.ts";
import type { FrameInfo, FrameSession } from "./match-camera.ts";

/**
 * The Multiplayer calibration gate. Pure and generic: the position check and the engine session are injected, so it is
 * unit-tested in Node without a camera, a model or the M1 engine.
 *
 * WHY IT EXISTS. The Workout never starts M1 calibration on an unpositioned player: its attempt session is started only after
 * the player has been framed and tracked well (see readyCountdown.ts: "calibration never begins on unreliable data"), and the
 * player sees framing guidance the whole time. The Multiplayer camera used to start the engine the instant the frame loop began,
 * which is while the player is still on the lobby or search screen. This gate gives Multiplayer the same ordering:
 *
 *   1. frames go to a position check (an unstarted M1 session plus the Workout's own framing rules), never to the engine;
 *   2. on the first frame where the player is positioned and tracked (framing and tracking good on that frame), the engine session
 *      is created and started, exactly once, and that same frame is its first frame. The hold time is not added here: a
 *      framing hold delayed calibration by a full second, which cut into the calibration window and made the depth bar and
 *      the calibrated state disagree with the M1 engine's own timeline;
 *   3. from then on every frame goes to the engine, exactly as before. Position is not re-checked: like the Workout, a started
 *      calibration is never taken away from the player by a framing wobble.
 *
 * The gate changes no threshold and decides nothing about push-ups. It only decides WHEN the engine's calibration may begin.
 */
export interface PositionCheck {
  /**
   * Framing and tracking are good on this frame. Calibration begins on the first frame where this is true, so the engine sees
   * the same frames a Workout-style session would. The M1 calibrator itself still requires a stable, plank-position hold.
   * Optional: a check that does not set it falls back to `ready`.
   */
  positioned?: boolean;
  /** Framing has been good for the hold time and tracking is good. Used for the guidance wording, not to gate the engine. */
  ready: boolean;
  tracking: string;
  /** What to tell the player while waiting, in the Workout's own words. Null when there is nothing to add. */
  hint: string | null;
}

export type PositionCheckFn = (
  raw: PoseResultLike | null | undefined,
  tsMs: number,
  size: { width: number; height: number },
) => PositionCheck;

export interface GateOptions {
  checkPosition: PositionCheckFn;
  /** Builds the real engine session for this run. Not called until the player is positioned. */
  createEngine(): FrameSession;
}

export function createGatedSession(opts: GateOptions): FrameSession {
  let armed = false;
  let engine: FrameSession | null = null;
  return {
    /** Arms the run. The engine itself is NOT started here: it starts on the first frame where the player is positioned. */
    start() {
      armed = true;
    },
    handle(raw, tsMs, size): FrameInfo {
      if (!engine) {
        const c = opts.checkPosition(raw, tsMs, size);
        if (!armed || !(c.positioned ?? c.ready)) {
          return { events: [], calibrated: false, tracking: c.tracking, hint: c.hint, depth: null };
        }
        const next = opts.createEngine();
        next.start(); // M1 calibration begins, exactly once for this run, on a positioned and tracked player
        engine = next;
      }
      return engine.handle(raw, tsMs, size);
    },
  };
}
