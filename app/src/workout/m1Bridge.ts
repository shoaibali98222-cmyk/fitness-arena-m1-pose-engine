/**
 * The single seam between the M2 Workout code and the existing M1 modules.
 *
 * Everything here is a DIRECT re-export: no copies, no wrappers. The M1 files stay where they are,
 * so /lab/ keeps using exactly the same source. Workout code imports M1 from this file only,
 * which keeps the dependency surface visible and easy to guard (see test/m1-reuse.test.ts).
 *
 * Paths are relative (not the @engine alias) so Node tests, tsc and Vite resolve the same modules.
 */

// M1 pose engine, adapters, video loop and trace recorder (src/, framework-independent)
export { DEFAULT_CONFIG, PushUpEngine, PushUpSession, TraceRecorder, runVideoLoop, toPoseFrame } from "../../../src/index.ts";
export type {
  EngineConfig, EngineEvent, FrameResult, Landmark, LandmarkerLike, LoopOptions, PoseFrame,
  PoseResultLike, RepPhase, Side, TrackingStatus, VideoLike,
} from "../../../src/index.ts";

// Camera access, shared with /lab/ (web/src/camera.ts)
export { openCamera } from "../../../web/src/camera.ts";
export type { CameraHandle, Facing } from "../../../web/src/camera.ts";

// MediaPipe Pose Landmarker loader, shared with /lab/ (web/src/mediapipe.ts)
export { MODEL_URLS, loadPoseLandmarker } from "../../../web/src/mediapipe.ts";
export type { LoadedModel, ModelKey } from "../../../web/src/mediapipe.ts";

// Pure UI logic: skeleton geometry, friendly errors, labels (web/src/ui-logic.ts)
export {
  FpsMeter, buildOverlay, calibrationHintText, describeCameraError, describeModelError,
  phaseLabel, statusHeadline, trackingLabel, trackingReasonText,
} from "../../../web/src/ui-logic.ts";
export type { FriendlyError, OverlayPoint, OverlaySegment } from "../../../web/src/ui-logic.ts";
