/**
 * MediaPipe Pose indices used by the framing check. These match M1's SIDE_LANDMARKS (src/landmarks.ts);
 * test/workout-domain.test.ts checks them against M1 directly, so they cannot silently drift.
 * Only the shoulders, elbows and wrists are needed for the front-view push-up check.
 */
export const FRONT_VIEW_LANDMARKS = {
  leftShoulder: 11,
  rightShoulder: 12,
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
} as const;
