import type { Landmark, PoseFrame } from "../types.ts";

/** Structural subset of MediaPipe tasks-vision `PoseLandmarkerResult`. No MediaPipe import needed. */
export interface PoseResultLike {
  landmarks?: ReadonlyArray<ReadonlyArray<Landmark>> | null;
  worldLandmarks?: ReadonlyArray<ReadonlyArray<Landmark>> | null;
}

const copy = (l: Landmark): Landmark => ({ x: l.x, y: l.y, z: l.z, visibility: l.visibility });

/**
 * Convert one MediaPipe result into an engine PoseFrame.
 * - No pose (or empty result) -> `landmarks: null`.
 * - Only the first pose is used (the app should configure numPoses: 1).
 * - Landmarks are copied to plain objects, so the frame stays valid even if the runtime recycles its buffers.
 * - MediaPipe returns UNMIRRORED coordinates; a mirrored preview is a display concern only.
 */
export function toPoseFrame(
  result: PoseResultLike | null | undefined,
  timestampMs: number,
  imageSize?: { width: number; height: number },
): PoseFrame {
  const pose = result?.landmarks?.[0];
  const world = result?.worldLandmarks?.[0];
  const frame: PoseFrame = {
    timestampMs,
    landmarks: pose && pose.length ? pose.map(copy) : null,
  };
  if (frame.landmarks && world && world.length) frame.worldLandmarks = world.map(copy);
  if (imageSize && imageSize.width > 0 && imageSize.height > 0) {
    frame.imageSize = { width: imageSize.width, height: imageSize.height };
  }
  return frame;
}
