// Engine core (no DOM, no camera, no framework)
export { PushUpEngine } from "./engine.ts";
export { DEFAULT_CONFIG, mergeConfig } from "./config.ts";
export type { EngineConfig } from "./config.ts";
export { SIDE_LANDMARKS, TIERS } from "./landmarks.ts";
export type * from "./types.ts";

// Adapters and tooling (structural types only; still no DOM/MediaPipe imports)
export { toPoseFrame } from "./adapters/mediapipe.ts";
export type { PoseResultLike } from "./adapters/mediapipe.ts";
export { runVideoLoop } from "./adapters/videoLoop.ts";
export type { VideoLike, LandmarkerLike, LoopOptions, LoopStats } from "./adapters/videoLoop.ts";
export { PushUpSession } from "./session.ts";
export type { SessionOptions } from "./session.ts";
export { TraceRecorder } from "./trace/recorder.ts";
export type { RecorderOptions } from "./trace/recorder.ts";
export { parseTrace } from "./trace/format.ts";
export type { TraceFile, TraceMarker, TraceMeta } from "./trace/format.ts";
