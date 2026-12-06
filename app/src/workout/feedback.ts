import { trackingLabel, trackingReasonText, type FrameResult } from "./m1Bridge.ts";
import type { FramingIssue, FramingReport } from "./framing.ts";

/**
 * Short, practical guidance for the live screen. Pure text selection. The tracking wording comes
 * from M1 (trackingLabel, trackingReasonText) so the app and /lab/ never disagree about tracking.
 */
export type FeedbackLevel = "info" | "good" | "warning" | "error";
export interface Feedback { level: FeedbackLevel; message: string }

const FRAMING_TEXT: Record<FramingIssue, string> = {
  not_visible: "Keep your shoulders, elbows and wrists visible.",
  off_frame: "Move into the centre of the frame.",
  too_far: "Move a little closer to the camera.",
  too_close: "Move back a little from the camera.",
};

export interface FeedbackInput {
  paused: boolean;
  framing: FramingReport;
  /** True once framing has been good for the hold time. */
  ready: boolean;
  /** Latest M1 frame result while the session runs, or null before the first frame. */
  frame: FrameResult | null;
}

/** The single most useful message right now. Priority: pause, framing, tracking. */
export function liveFeedback(input: FeedbackInput): Feedback {
  if (input.paused) return { level: "info", message: "Paused. Resume when you are back in position." };

  if (input.framing.state === "no_pose") return { level: "warning", message: "Step into the camera view." };
  if (input.framing.issues.length > 0) {
    return { level: "warning", message: input.framing.issues.map((i) => FRAMING_TEXT[i]).join(" ") };
  }
  if (!input.ready) return { level: "info", message: "Hold still. Starting once you are in position." };

  const tracking = input.frame?.tracking;
  if (!tracking) return { level: "info", message: "Waiting for the first frame." };
  if (tracking.status === "lost") return { level: "error", message: `Tracking ${trackingLabel("lost").toLowerCase()}. Get back into view.` };
  if (tracking.status === "degraded") {
    const reasons = trackingReasonText(tracking.reasons);
    return { level: "warning", message: reasons ? `Tracking ${trackingLabel("degraded").toLowerCase()}: ${reasons}.` : `Tracking ${trackingLabel("degraded").toLowerCase()}.` };
  }
  return { level: "good", message: `Tracking ${trackingLabel("good").toLowerCase()}.` };
}
