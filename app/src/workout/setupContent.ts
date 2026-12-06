/**
 * Copy and checklist data for the Workout setup page. Pure data: no React, no camera, no M1.
 * Kept separate so the wording can be reviewed and tested without rendering anything.
 */
export const EXERCISE = { id: "pushups", label: "Push-ups" } as const;

/** Route of the live session. Step 3 only prepares the user; the live screen is a placeholder until live tracking exists. */
export const LIVE_PATH = "/workout/live";

export const POSITIONING_STEPS: readonly string[] = [
  "Prop your phone or laptop facing you, with the lens at about hand height.",
  "Stand back far enough that your shoulders, elbows and wrists all fit in the frame.",
  "Face the camera from the front and stay in the middle of the frame.",
  "Get into the top push-up position with your arms straight, so your upper body is visible.",
];

export const READINESS_ITEMS: readonly string[] = [
  "Clear space in front of the camera, with no one else in the frame.",
  "Light on your upper body. Avoid standing with a bright window behind you.",
  "Fitted clothing that shows your shoulders and arms.",
  "A firm, level surface for the device, so it does not move during the set.",
];

export const CAMERA_STATUS_LABEL = "Not checked";

export const CAMERA_NOTE =
  "The camera is not requested on this page. It is requested only when a live session starts, and you can decline.";

export const START_NOTE =
  "Starting opens the live workout and asks for camera access. Beta sessions are counted but not saved to progress.";
