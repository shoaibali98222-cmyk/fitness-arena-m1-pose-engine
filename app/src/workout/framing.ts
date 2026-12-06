import { DEFAULT_CONFIG, type Landmark } from "./m1Bridge.ts";
import { FRONT_VIEW_LANDMARKS } from "./m1Landmarks.ts";

/**
 * Pure framing and readiness for the FRONT-VIEW Beta. Given one frame's landmarks, it says whether
 * the user is positioned well enough to start. It does not touch the camera or MediaPipe.
 *
 * Positions are normalized (0..1 of the frame), as M1 landmarks are. The thresholds below are
 * starting values. They are NOT validated on a real camera and must be tuned in real-camera testing.
 */
export interface FramingLimits {
  /** Minimum shoulder-to-shoulder distance, as a fraction of frame width. Below this the user is too far away. */
  minShoulderWidth: number;
  /** Maximum shoulder-to-shoulder distance, as a fraction of frame width. Above this the user is too close. */
  maxShoulderWidth: number;
  /** Required points must stay this far inside every frame edge. */
  edgeMargin: number;
}

export const DEFAULT_FRAMING_LIMITS: FramingLimits = {
  minShoulderWidth: 0.12,
  maxShoulderWidth: 0.6,
  edgeMargin: 0.02,
};

export type FramingIssue = "not_visible" | "off_frame" | "too_far" | "too_close";

export interface FramingReport {
  state: "ready" | "adjust" | "no_pose";
  issues: FramingIssue[];
  /** Shoulder width as a fraction of frame width, or null when the shoulders are not both visible. */
  shoulderWidth: number | null;
}

const REQUIRED = Object.values(FRONT_VIEW_LANDMARKS);

export function evaluateFraming(
  landmarks: readonly Landmark[] | null | undefined,
  limits: FramingLimits = DEFAULT_FRAMING_LIMITS,
  visibilityThreshold: number = DEFAULT_CONFIG.visibilityThreshold,
): FramingReport {
  // Fewer landmarks than the MediaPipe pose model returns means there is no usable pose at all.
  if (!landmarks || landmarks.length <= Math.max(...REQUIRED)) {
    return { state: "no_pose", issues: [], shoulderWidth: null };
  }

  const issues = new Set<FramingIssue>();
  const { leftShoulder, rightShoulder } = FRONT_VIEW_LANDMARKS;
  const points = REQUIRED.map((i) => landmarks[i]);

  if (points.some((p) => (p.visibility ?? 0) < visibilityThreshold || !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
    issues.add("not_visible");
  }
  if (points.some((p) => p.x < limits.edgeMargin || p.x > 1 - limits.edgeMargin || p.y < limits.edgeMargin || p.y > 1 - limits.edgeMargin)) {
    issues.add("off_frame");
  }

  let shoulderWidth: number | null = null;
  const ls = landmarks[leftShoulder];
  const rs = landmarks[rightShoulder];
  const shouldersVisible = (ls.visibility ?? 0) >= visibilityThreshold && (rs.visibility ?? 0) >= visibilityThreshold;
  if (shouldersVisible) {
    // Front view: the horizontal distance between the shoulders is the size of the user in the frame.
    shoulderWidth = Math.abs(ls.x - rs.x);
    if (shoulderWidth < limits.minShoulderWidth) issues.add("too_far");
    if (shoulderWidth > limits.maxShoulderWidth) issues.add("too_close");
  }

  const ordered = (["not_visible", "off_frame", "too_far", "too_close"] as const).filter((i) => issues.has(i));
  return { state: ordered.length === 0 ? "ready" : "adjust", issues: ordered, shoulderWidth };
}

/** Ready only after the framing has stayed good for `holdMs`. Brief good frames do not start a session. */
export interface ReadinessState {
  /** Clock value when the current good streak began, or null when framing is not good. */
  goodSinceMs: number | null;
  /** Latest clock value seen, so a clock that goes backwards resets the streak. */
  lastMs: number | null;
  ready: boolean;
}

export const INITIAL_READINESS: ReadinessState = { goodSinceMs: null, lastMs: null, ready: false };

export function updateReadiness(
  prev: ReadinessState,
  report: FramingReport,
  nowMs: number,
  holdMs = 1000,
): ReadinessState {
  const clockWentBack = prev.lastMs !== null && nowMs < prev.lastMs;
  const base = clockWentBack ? INITIAL_READINESS : prev;
  if (report.state !== "ready") {
    return { goodSinceMs: null, lastMs: nowMs, ready: false };
  }
  const goodSinceMs = base.goodSinceMs ?? nowMs;
  return { goodSinceMs, lastMs: nowMs, ready: nowMs - goodSinceMs >= holdMs };
}
