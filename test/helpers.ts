import type { PoseFrame } from "../src/index.ts";
import type { PoseResultLike } from "../src/index.ts";

/** Shape a synthetic PoseFrame like a MediaPipe PoseLandmarkerResult. */
export function asMediaPipeResult(f: PoseFrame): PoseResultLike {
  return f.landmarks ? { landmarks: [f.landmarks], worldLandmarks: [f.landmarks] } : { landmarks: [], worldLandmarks: [] };
}
