import { evaluateFraming, INITIAL_READINESS, updateReadiness, type ReadinessState } from "../workout/framing.ts";
import { liveFeedback } from "../workout/feedback.ts";
import type { FrameResult, Landmark, PoseResultLike } from "../workout/m1Bridge.ts";
import type { PositionCheckFn } from "./calibration-gate.ts";

/**
 * The position check behind the Multiplayer calibration gate. It applies the Workout's OWN rules, unchanged and unmodified:
 *  - evaluateFraming: shoulders, elbows and wrists visible, inside the frame, at a usable distance;
 *  - updateReadiness: that framing held for the Workout's hold time (1 s);
 *  - tracking from an UNSTARTED M1 session (the Workout's "preview" session pattern) must be "good", the same condition the
 *    Workout's ready countdown waits for before it starts calibration;
 *  - liveFeedback: the Workout's own guidance text, so the player is told what to fix.
 * Nothing here counts a repetition or touches an engine threshold.
 */
export interface PositionCheckDeps {
  /** One frame through an unstarted M1 session: tracking only, it never counts. */
  preview(raw: PoseResultLike | null | undefined, tsMs: number, size: { width: number; height: number }): FrameResult;
  /** The frame's landmarks, or null when there is no pose. */
  landmarksOf(raw: PoseResultLike | null | undefined, tsMs: number, size: { width: number; height: number }): readonly Landmark[] | null;
  trackingLabel(status: FrameResult["tracking"]["status"]): string;
}

export function createPositionCheck(deps: PositionCheckDeps): PositionCheckFn {
  let readiness: ReadinessState = INITIAL_READINESS;
  return (raw, tsMs, size) => {
    const result = deps.preview(raw, tsMs, size);
    const framing = evaluateFraming(deps.landmarksOf(raw, tsMs, size));
    readiness = updateReadiness(readiness, framing, tsMs);
    const trackingOk = framing.state !== "no_pose" && result.tracking.status === "good";
    // Positioned: framing and tracking are good on THIS frame. This is what starts calibration (see calibration-gate.ts).
    const positioned = framing.state === "ready" && trackingOk;
    // Ready: the same, held for the Workout's hold time. It drives the guidance wording and is kept for the Workout's rules.
    const ready = readiness.ready && trackingOk;
    const feedback = liveFeedback({ paused: false, framing, ready: readiness.ready, frame: result });
    return { positioned, ready, tracking: deps.trackingLabel(result.tracking.status), hint: ready ? null : feedback.message };
  };
}
