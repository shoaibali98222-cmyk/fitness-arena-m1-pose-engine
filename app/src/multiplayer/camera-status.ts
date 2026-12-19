import type { LiveErrorKind, LiveStage } from "../workout/liveController.ts";

/**
 * What the player is told about the camera. Pure: the camera view is data, the wording lives here, so it is unit-tested.
 */
export type CameraStatus =
  | "idle" | "starting" | "calibrating" | "ready" | "counting" | "interrupted" | "hidden" | "error" | "locked";

export type InterruptReason = "stream_ended" | "no_frames";

export interface CameraProblem {
  kind: LiveErrorKind;
  title: string;
  steps: readonly string[];
}

/** An immutable snapshot of the match camera, safe to hand to React. */
export interface CameraView {
  status: CameraStatus;
  stage: LiveStage;
  /** Push-ups counted inside the race window. This is the only count a player can submit. */
  count: number;
  /** The count is frozen (the race is over, or the match was already past the race when the page loaded). */
  locked: boolean;
  /** The engine finished calibrating at least once for this match, so the camera really did see the player. */
  calibrated: boolean;
  /**
   * The camera was interrupted during the race (stream lost, video stopped, or the tab hidden). The count is permanently
   * invalid for this match, through the lock, until the session is disposed.
   */
  invalidated: boolean;
  /** A locked count the player may confirm. False means there is nothing honest to submit. */
  submittable: boolean;
  boundMatchId: string | null;
  problem: CameraProblem | null;
  interrupt: InterruptReason | null;
  tracking: string | null;
  hint: string | null;
}

export const IDLE_VIEW: CameraView = {
  status: "idle", stage: "idle", count: 0, locked: false, calibrated: false, invalidated: false, submittable: false,
  boundMatchId: null, problem: null, interrupt: null, tracking: null, hint: null,
};

/** The view used where this browser cannot run a camera at all (no document). */
export const UNSUPPORTED_VIEW: CameraView = {
  ...IDLE_VIEW,
  status: "error",
  problem: { kind: "camera", title: "The camera is not available here", steps: ["Open Fitness Arena in a current desktop or mobile browser."] },
};

export type Tone = "good" | "info" | "warning" | "error";

export interface CameraNotice { tone: Tone; text: string }

const STAGE_TEXT: Partial<Record<LiveStage, string>> = {
  "starting-camera": "Starting the camera. Allow access if your browser asks.",
  "waiting-video": "Camera connected. Waiting for video.",
  "loading-model": "Loading the pose model. The first load can take a moment.",
};

/** One line that says what the camera is doing right now. */
export function cameraNotice(view: CameraView): CameraNotice {
  if (view.invalidated) return { tone: "error", text: "The camera was interrupted during the race." };
  switch (view.status) {
    case "idle":
      return { tone: "info", text: "The camera is not started." };
    case "starting":
      return { tone: "info", text: STAGE_TEXT[view.stage] ?? "Starting the camera." };
    case "calibrating":
      return { tone: "info", text: view.hint ?? "Get into the top push-up position with your arms straight and hold still. The camera is calibrating." };
    case "ready":
      return { tone: "good", text: "Camera ready. Push-ups are counted only while the race is running." };
    case "counting":
      return { tone: "good", text: view.tracking === "Good" || view.tracking === null ? "Counting your push-ups." : `Counting. Tracking is ${view.tracking.toLowerCase()}: keep your arms and shoulders in view.` };
    case "hidden":
      return { tone: "warning", text: "This tab is in the background, so push-ups are not counted. Come back to this tab." };
    case "interrupted":
      return view.interrupt === "stream_ended"
        ? { tone: "error", text: "The camera stopped sending video. Push-ups are not counted until it is back. Press Restart camera." }
        : { tone: "warning", text: "No video is arriving from the camera. Push-ups are not counted until it recovers." };
    case "error":
      return { tone: "error", text: view.problem ? `${view.problem.title}. Push-ups cannot be counted.` : "The camera could not start. Push-ups cannot be counted." };
    case "locked":
      return view.submittable
        ? { tone: "info", text: `Your count is locked at ${view.count}.` }
        : { tone: "error", text: "The camera did not count this race, so there is no score to submit." };
  }
}

/**
 * The phase string Workout's depth meter expects ("calibrating", "active", "paused"), or null where no meter should show.
 * The meter's own labels and logic are Workout's; this only says when it is relevant.
 */
export function depthMeterPhase(view: CameraView): "calibrating" | "active" | "paused" | null {
  if (view.invalidated) return null;
  switch (view.status) {
    case "calibrating": return "calibrating";
    case "ready":
    case "counting": return "active";
    case "hidden":
    case "interrupted": return "paused";
    default: return null;
  }
}

/** The camera can be restarted by the player while the count is still open. */
export function canRestartCamera(view: CameraView): boolean {
  return !view.invalidated && (view.status === "error" || view.status === "interrupted");
}

export const INVALID_NOTICE =
  "Your camera was interrupted during the race, so your count is invalid and cannot be submitted. The match will be decided without a score from you.";

export const COUNT_DISCLAIMER =
  "Detected by your camera on this device. The server checks only the range and the timing, so the count is not verified.";

export const RELOAD_NOTICE =
  "This page was reloaded, so push-ups counted before the reload were lost. Counting restarted from zero and includes only push-ups from now on.";
