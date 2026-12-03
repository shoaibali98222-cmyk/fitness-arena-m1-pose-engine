import type { EngineConfig } from "./config.ts";
import { SIDES } from "./landmarks.ts";
import { mean, median, stdDev } from "./geometry.ts";
import type { FrameMeasure } from "./quality.ts";
import type { PerSide, Side } from "./types.ts";

export interface CalibrationResult {
  sides: Side[];
  baseline: PerSide<number | null>;
}

interface Sample {
  t: number;
  n: PerSide<number | null>;
}

/**
 * Collects a stable "top position" (arms extended) window and derives, per side,
 * the baseline arm-span (in shoulder widths). Sides that were not reliably tracked
 * are not locked in. The locked set is fixed for the workout.
 */
export class Calibrator {
  private cfg: EngineConfig;
  private window: Sample[] = [];
  hint: string | null = "waiting_for_pose";
  progress = 0;

  constructor(cfg: EngineConfig) {
    this.cfg = cfg;
  }

  reset(): void {
    this.window = [];
    this.hint = "waiting_for_pose";
    this.progress = 0;
  }

  /** Returns a result once a stable window has been collected, else null. */
  push(t: number, m: FrameMeasure): CalibrationResult | null {
    const cfg = this.cfg;
    const anyGood = SIDES.some((s) => m.sides[s].status === "good");
    if (!anyGood) return this.restart("tracking_not_good");

    if (m.hipDrop === null) {
      if (cfg.requireHipsForCalibration) return this.restart("hips_not_visible");
    } else if (m.hipDrop > cfg.plankMaxHipDrop) {
      return this.restart("not_in_plank_position");
    }

    this.window.push({
      t,
      n: {
        left: m.sides.left.status === "good" ? m.sides.left.spanNorm : null,
        right: m.sides.right.status === "good" ? m.sides.right.spanNorm : null,
      },
    });
    while (this.window.length && t - this.window[0].t > cfg.calibrationHoldMs) this.window.shift();

    const duration = t - this.window[0].t;
    this.progress = Math.min(1, duration / cfg.calibrationHoldMs);
    this.hint = "hold_still";
    if (duration < cfg.calibrationHoldMs * 0.95 || this.window.length < cfg.calibrationMinSamples) return null;

    const baseline: PerSide<number | null> = { left: null, right: null };
    const locked: Side[] = [];
    let unstable = false;
    for (const side of SIDES) {
      const vals = this.window.map((s) => s.n[side]).filter((v): v is number => v !== null);
      if (vals.length / this.window.length < cfg.calibrationMinSideCoverage) continue;
      const med = median(vals);
      if (med < cfg.calibrationMinTopSpan) { this.hint = "arms_not_extended_or_camera_angle"; continue; }
      if (stdDev(vals) / mean(vals) > cfg.calibrationMaxCv) { unstable = true; continue; }
      baseline[side] = med;
      locked.push(side);
    }
    if (!locked.length) {
      if (unstable) this.hint = "hold_still";
      return null; // keep sliding the window
    }
    return { sides: locked, baseline };
  }

  private restart(hint: string): null {
    this.window = [];
    this.progress = 0;
    this.hint = hint;
    return null;
  }
}
