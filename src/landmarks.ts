import type { Side } from "./types.ts";

/** MediaPipe Pose 33-landmark indices per body side. */
export const SIDE_LANDMARKS: Record<
  Side,
  { shoulder: number; elbow: number; wrist: number; hip: number; knee: number; ankle: number }
> = {
  left: { shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25, ankle: 27 },
  right: { shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26, ankle: 28 },
};

/**
 * Role tiers (project decision).
 * A: drives the rep signal. B: posture check at calibration only. C: unused in v0.1
 * (knees/ankles are often out of frame or occluded in front view).
 */
export const TIERS = {
  A: ["shoulder", "elbow", "wrist"],
  B: ["hip"],
  C: ["knee", "ankle"],
} as const;

export const SIDES: readonly Side[] = ["left", "right"];
