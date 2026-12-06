/**
 * Push-up depth meter logic. Pure: no React, no DOM, no clock of its own, no M1 imports.
 *
 * Source of truth: the M1 engine's own signal. FrameResult.signal.smoothedRatio is the arm span (shoulder to wrist,
 * in shoulder widths) divided by the span calibrated at the top position, so 1.0 is arms extended and it falls as the
 * user lowers. The engine counts reps from exactly this signal, so the meter shows what the engine sees.
 *
 * Progress is mapped onto the engine's OWN thresholds, taken from engine.config:
 *   progress = (topRatio - ratio) / (topRatio - bottomRatio), clamped to 0..1
 *   0 = at or above topRatio (the engine's "at top"), 1 = at or below bottomRatio (the engine's "at bottom").
 * So a full bar means the engine has reached the depth it requires. Nothing here changes a threshold or counts a rep:
 * only the engine's rep_counted event raises the rep count.
 *
 * The meter shows no value, and never a full bar, when the signal is not valid for the current frame.
 */
export type DepthKind = "unavailable" | "ready" | "down" | "target" | "up" | "reacquire";

export interface DepthView {
  kind: DepthKind;
  /** 0..1, or null when there is no valid measurement. */
  progress: number | null;
  /** Frame time (same clock as the frame loop), used to detect stale data. */
  tMs: number;
}

/** The part of the engine's FrameResult the meter reads. FrameResult satisfies it structurally. */
export interface DepthInput {
  timestampMs: number;
  state: "idle" | "calibrating" | "active";
  phase: "top" | "descending" | "bottom" | "ascending" | "reacquiring" | null;
  tracking: { status: "good" | "degraded" | "lost" };
  signal: { ratio: number | null; smoothedRatio: number | null };
}

export interface DepthThresholds {
  topRatio: number;
  bottomRatio: number;
}

/** After the bar has reached this far, a drop of this much means the user is on the way back up. */
const UP_DROP = 0.12;
/** Data older than this is treated as unavailable (loop stopped, paused or stalled). */
export const STALE_MS = 500;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

export function depthProgress(ratio: number, th: DepthThresholds): number {
  const span = th.topRatio - th.bottomRatio;
  return span > 0 ? clamp01((th.topRatio - ratio) / span) : 0;
}

export class DepthTracker {
  private peak = 0;

  reset(): void {
    this.peak = 0;
  }

  update(frame: DepthInput, th: DepthThresholds): DepthView {
    const tMs = frame.timestampMs;
    const unavailable: DepthView = { kind: "unavailable", progress: null, tMs };

    // ratio is null on any frame without a usable measurement. smoothedRatio alone can be a stale last value, so it is not enough.
    const valid =
      frame.state === "active" &&
      frame.tracking.status !== "lost" &&
      frame.signal.ratio !== null &&
      frame.signal.smoothedRatio !== null &&
      Number.isFinite(frame.signal.smoothedRatio);
    if (!valid || frame.phase === null) {
      this.peak = 0;
      return unavailable;
    }

    const progress = depthProgress(frame.signal.smoothedRatio as number, th);
    switch (frame.phase) {
      case "top":
        this.peak = 0;
        return { kind: "ready", progress, tMs };
      case "reacquiring": // the engine lost the rep and waits for the top position
        this.peak = 0;
        return { kind: "reacquire", progress, tMs };
      case "bottom":
        this.peak = 1;
        return { kind: "target", progress, tMs };
      case "ascending":
        return { kind: "up", progress, tMs };
      case "descending": {
        this.peak = Math.max(this.peak, progress);
        if (progress >= 1) return { kind: "target", progress, tMs };
        // A shallow attempt turning back before the bottom stays in "descending" in the engine: use the drop from the peak.
        if (progress < this.peak - UP_DROP) return { kind: "up", progress, tMs };
        return { kind: "down", progress, tMs };
      }
    }
  }
}

export type DepthDisplayKind = DepthKind | "inactive";

export interface DepthDisplay {
  kind: DepthDisplayKind;
  progress: number | null;
  label: string;
}

const LABELS: Record<DepthKind, string> = {
  unavailable: "Tracking unavailable",
  ready: "Top: ready",
  down: "Moving down",
  target: "Depth reached",
  up: "Returning up",
  reacquire: "Return to top",
};

/**
 * What to show right now. Anything other than a fresh, valid frame during an active workout shows no progress.
 * `phase` is the workout run phase (idle, calibrating, active, paused, finished, discarded).
 */
export function depthDisplay(phase: string, view: DepthView | null, nowMs: number): DepthDisplay {
  if (phase === "calibrating") return { kind: "inactive", progress: null, label: "Calibrating" };
  if (phase === "paused") return { kind: "inactive", progress: null, label: "Paused" };
  if (phase !== "active") return { kind: "inactive", progress: null, label: "Starts with your workout" };
  if (!view || nowMs - view.tMs > STALE_MS || view.progress === null) {
    return { kind: "unavailable", progress: null, label: LABELS.unavailable };
  }
  return { kind: view.kind, progress: view.progress, label: LABELS[view.kind] };
}
