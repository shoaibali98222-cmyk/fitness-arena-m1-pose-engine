/** Minimal landmark shape. Compatible with MediaPipe NormalizedLandmark / Landmark. */
export interface Landmark {
  x: number; // normalized 0..1 (image width)
  y: number; // normalized 0..1 (image height), grows downward
  z: number;
  visibility?: number;
}

/** One pose-estimation result. `landmarks: null` means no pose was detected. */
export interface PoseFrame {
  timestampMs: number;
  landmarks: readonly Landmark[] | null;
  /** Optional MediaPipe world landmarks (metres, hip-centred). Diagnostic only in v0.1. */
  worldLandmarks?: readonly Landmark[] | null;
  /** Actual pixel size of the frame these landmarks came from. Overrides config.imageSize when present. */
  imageSize?: { width: number; height: number };
}

export type Side = "left" | "right";
export type PerSide<T> = Record<Side, T>;
export type Phase = "top" | "descending" | "bottom" | "ascending";
/** `reacquiring`: position unknown after a tracking gap; waits for the top position. */
export type RepPhase = Phase | "reacquiring";
export type EngineState = "idle" | "calibrating" | "active";
export type TrackingStatus = "good" | "degraded" | "lost";
export type SideStatus = "good" | "degraded" | "invalid";

export type RejectReason = "shallow" | "too_fast" | "tracking_gap";

export type EngineEvent =
  | { type: "calibration_complete"; tMs: number; sides: Side[]; baseline: PerSide<number | null> }
  | { type: "rep_counted"; tMs: number; repNumber: number; durationMs: number; minRatio: number }
  | { type: "rep_rejected"; tMs: number; reason: RejectReason; minRatio: number | null }
  | { type: "tracking_lost"; tMs: number }
  | { type: "tracking_recovered"; tMs: number; gapMs: number };

export interface FrameResult {
  timestampMs: number;
  state: EngineState;
  phase: RepPhase | null;
  repCount: number;
  tracking: { status: TrackingStatus; sides: PerSide<SideStatus>; reasons: string[] };
  signal: {
    /** Arm-span ratio vs. calibrated top position (1 = arms extended). Mean of usable locked sides. */
    ratio: number | null;
    smoothedRatio: number | null;
    perSide: PerSide<number | null>;
  };
  /** Diagnostics only. Not used for counting in v0.1. */
  angles: { elbow2D: PerSide<number | null>; elbow3D: PerSide<number | null> };
  calibration: { progress: number; hint: string | null } | null;
  events: EngineEvent[];
  /** True if the frame was ignored (non-monotonic timestamp). */
  dropped?: boolean;
}
