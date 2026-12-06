import type { EngineEvent } from "./m1Bridge.ts";

/**
 * User-facing text for the workout phase. These are the approved M2 messages. Calibration hints are
 * M1's own text (calibrationHintText in web/src/ui-logic.ts) and are not duplicated here.
 */
export type RejectionReason = Extract<EngineEvent, { type: "rep_rejected" }>["reason"];

export const REJECTION_MESSAGES: Record<RejectionReason, string> = {
  shallow: "Go a little lower to complete the rep.",
  too_fast: "Slow down slightly for a valid rep.",
  tracking_gap: "Tracking was interrupted. Check your position and camera view.",
};

export function rejectionMessage(reason: RejectionReason): string {
  return REJECTION_MESSAGES[reason];
}

export const CALIBRATION_CANCEL_NOTE = "Cancelling does not save anything.";
export const PAUSED_NOTE = "Paused. The timer and rep count are kept.";
