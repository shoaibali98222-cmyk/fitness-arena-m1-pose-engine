import type { EngineConfig } from "./config.ts";
import { SIDES } from "./landmarks.ts";
import { mean, median, stdDev } from "./geometry.ts";
import type { FrameMeasure, SideMeasure } from "./quality.ts";
import type { PerSide, Side } from "./types.ts";

export interface CalibrationResult {
  sides: Side[];
  baseline: PerSide<number | null>;
}

interface Sample {
  t: number;
  /** Arm-span per side for this VALID frame, or null where that side was not usable. */
  n: PerSide<number | null>;
}

interface Gap {
  start: number;
  end: number;
}

/** Robust outlier cut: a value further than this many scaled MADs from the median is discarded. */
const OUTLIER_Z = 3.5;
/** 0.6745 maps a MAD to a standard-deviation scale, so OUTLIER_Z is a familiar z-score cut. */
const MAD_TO_Z = 0.6745;
/** If more than this fraction of a side's values are outliers, the measurements are unreliable. */
const MIN_INLIER_FRACTION = 0.8;

/**
 * A side may contribute a calibration sample when its SHOULDER and WRIST are reliable. The span does
 * not use the elbow, so a low-visibility elbow alone does not disqualify the side. This is the same rule
 * rep counting already applies (status !== "invalid"). Scale-held frames stay excluded, because the
 * shoulder width is then stale.
 */
export function usableForCalibration(m: SideMeasure): boolean {
  if (m.status === "good") return true;
  return m.status === "degraded" && m.spanNorm !== null && m.reasons.every((r) => r === "elbow_low_visibility");
}

/**
 * Collects a stable "top position" (arms extended) window and derives, per side, the baseline arm-span
 * (in shoulder widths). Only VALID frames become samples. Invalid frames are never stored and never
 * reused. A short invalid stretch is tolerated (a "gap"), but gaps are limited in length and in total
 * within the hold window, so repeated short dropouts cannot add up to a calibration.
 */
export class Calibrator {
  private cfg: EngineConfig;
  private window: Sample[] = [];
  private gaps: Gap[] = [];
  private gapStart: number | null = null;
  hint: string | null = "waiting_for_pose";
  progress = 0;

  constructor(cfg: EngineConfig) {
    this.cfg = cfg;
  }

  reset(): void {
    this.window = [];
    this.gaps = [];
    this.gapStart = null;
    this.hint = "waiting_for_pose";
    this.progress = 0;
  }

  /** Returns a result once a continuous, reliable window has been collected, else null. */
  push(t: number, m: FrameMeasure): CalibrationResult | null {
    const cfg = this.cfg;
    const anyUsable = SIDES.some((s) => usableForCalibration(m.sides[s]));
    const hipBad = m.hipDrop !== null && m.hipDrop > cfg.plankMaxHipDrop;
    const hipMissing = m.hipDrop === null && cfg.requireHipsForCalibration;
    const reason = !anyUsable ? "tracking_not_good" : hipBad ? "not_in_plank_position" : hipMissing ? "hips_not_visible" : null;

    if (reason !== null) return this.onGap(t, reason);

    // A valid frame closes any open gap. A gap that was already too long when it closed restarts the hold,
    // so a long dropout cannot slip through just because the frame after it is valid.
    if (this.gapStart !== null) {
      const closed: Gap = { start: this.gapStart, end: t };
      this.gapStart = null;
      if (closed.end - closed.start > cfg.calibrationMaxGapMs) {
        this.window = [];
        this.gaps = [];
        this.progress = 0;
      } else {
        this.gaps.push(closed);
      }
    }
    this.window.push({
      t,
      n: {
        left: usableForCalibration(m.sides.left) ? m.sides.left.spanNorm : null,
        right: usableForCalibration(m.sides.right) ? m.sides.right.spanNorm : null,
      },
    });
    const windowStart = t - cfg.calibrationHoldMs;
    while (this.window.length && this.window[0].t < windowStart) this.window.shift();
    this.gaps = this.gaps.filter((g) => g.end >= windowStart);

    const duration = t - this.window[0].t;
    this.progress = Math.min(1, duration / cfg.calibrationHoldMs);
    this.hint = "hold_still";
    // The window must span (almost) the whole hold time, and hold enough valid samples.
    if (duration < cfg.calibrationHoldMs * 0.95 || this.window.length < cfg.calibrationMinSamples) return null;
    // A window with too much dropout is not a continuous hold, however many samples it has.
    if (this.gapMsInWindow(t) > this.gapBudgetMs()) return null;

    return this.evaluate();
  }

  /** Handles one invalid stretch: tolerated up to the per-gap limit and the window budget, else restart. */
  private onGap(t: number, reason: string): null {
    const cfg = this.cfg;
    if (this.gapStart === null) this.gapStart = t;
    this.hint = reason;
    if (t - this.gapStart > cfg.calibrationMaxGapMs) return this.restart(reason);
    const windowStart = t - cfg.calibrationHoldMs;
    if (this.gapMsInWindow(t, windowStart) > this.gapBudgetMs()) return this.restart(reason);
    return null;
  }

  private gapBudgetMs(): number {
    return this.cfg.calibrationHoldMs * this.cfg.calibrationMaxGapFraction;
  }

  /** Total invalid time inside the hold window, including an open gap. */
  private gapMsInWindow(now: number, windowStart = now - this.cfg.calibrationHoldMs): number {
    let total = 0;
    for (const g of this.gaps) total += Math.max(0, Math.min(g.end, now) - Math.max(g.start, windowStart));
    if (this.gapStart !== null) total += Math.max(0, now - Math.max(this.gapStart, windowStart));
    return total;
  }

  /** Per side: keep the reliable samples, cut extreme outliers, then require a tight, unimodal spread. */
  private evaluate(): CalibrationResult | null {
    const cfg = this.cfg;
    const baseline: PerSide<number | null> = { left: null, right: null };
    const locked: Side[] = [];
    let unstable = false;
    for (const side of SIDES) {
      const vals = this.window.map((s) => s.n[side]).filter((v): v is number => v !== null);
      if (vals.length / this.window.length < cfg.calibrationMinSideCoverage) continue;
      const med = median(vals);
      if (med < cfg.calibrationMinTopSpan) {
        this.hint = "arms_not_extended_or_camera_angle";
        continue;
      }
      const inliers = robustInliers(vals, med);
      if (inliers === null || inliers.length < cfg.calibrationMinSamples) {
        unstable = true; // too many outliers: the measurements are not a reliable baseline
        continue;
      }
      if (stdDev(inliers) / mean(inliers) > cfg.calibrationMaxCv) {
        unstable = true; // genuinely moving or inconsistent arms
        continue;
      }
      baseline[side] = median(inliers);
      locked.push(side);
    }
    if (!locked.length) {
      if (unstable) this.hint = "hold_still";
      return null;
    }
    return { sides: locked, baseline };
  }

  private restart(hint: string): null {
    this.window = [];
    this.gaps = [];
    this.gapStart = null;
    this.progress = 0;
    this.hint = hint;
    return null;
  }
}

/**
 * Values within OUTLIER_Z scaled MADs of the median. Returns null when too few values survive, which means
 * the signal is not a reliable baseline. When the MAD is zero (most values are identical), the inliers are
 * the values equal to the median, so spikes are still cut. The caller's CV check then judges the rest.
 */
function robustInliers(vals: readonly number[], med: number): number[] | null {
  const mad = median(vals.map((v) => Math.abs(v - med)));
  const isInlier = mad === 0
    ? (v: number) => Math.abs(v - med) <= 1e-9
    : (v: number) => Math.abs((MAD_TO_Z * (v - med)) / mad) <= OUTLIER_Z;
  const kept = vals.filter(isInlier);
  return kept.length / vals.length >= MIN_INLIER_FRACTION ? kept : null;
}
