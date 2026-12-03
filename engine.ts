import { Calibrator } from "./calibration.ts";
import { mergeConfig, type EngineConfig } from "./config.ts";
import { SIDES } from "./landmarks.ts";
import { FrameAnalyzer, type FrameMeasure } from "./quality.ts";
import { RepCounter } from "./repCounter.ts";
import type {
  EngineEvent, EngineState, FrameResult, PerSide, PoseFrame, Side, SideStatus, TrackingStatus,
} from "./types.ts";

/**
 * Push-up engine. Pure TypeScript, no DOM/React/network. Feed it one PoseFrame per
 * pose-estimation result; it returns a FrameResult. Camera frames never enter this module.
 *
 *   const engine = new PushUpEngine();
 *   engine.startCalibration();            // user holds the top position
 *   const r = engine.processFrame(frame); // r.repCount, r.phase, r.events ...
 */
export class PushUpEngine {
  readonly config: EngineConfig;
  private analyzer: FrameAnalyzer;
  private calibrator: Calibrator;
  private counter: RepCounter;
  private state: EngineState = "idle";
  private lockedSides: Side[] = [];
  private baseline: PerSide<number | null> = { left: null, right: null };
  private smoothed: number | null = null;
  private lastSmoothT = 0;
  private lastUsableT: number | null = null;
  private lost = false;
  private lastT = -Infinity;

  constructor(overrides: Partial<EngineConfig> = {}) {
    this.config = mergeConfig(overrides);
    this.analyzer = new FrameAnalyzer(this.config);
    this.calibrator = new Calibrator(this.config);
    this.counter = new RepCounter(this.config);
  }

  get repCount(): number { return this.counter.count; }
  get engineState(): EngineState { return this.state; }

  /** Begin (or restart) calibration. Clears the rep count. */
  startCalibration(): void {
    this.analyzer.reset();
    this.calibrator.reset();
    this.counter.reset();
    this.state = "calibrating";
    this.lockedSides = [];
    this.baseline = { left: null, right: null };
    this.smoothed = null;
    this.lastUsableT = null;
    this.lost = false;
    this.lastT = -Infinity;
  }

  /** Back to idle; clears everything. */
  reset(): void {
    this.startCalibration();
    this.state = "idle";
  }

  processFrame(frame: PoseFrame): FrameResult {
    const events: EngineEvent[] = [];
    const t = frame.timestampMs;
    if (!(t > this.lastT)) return this.emptyResult(t, events, true);
    this.lastT = t;

    const m = this.analyzer.analyze(frame);

    if (this.state === "calibrating") {
      const res = this.calibrator.push(t, m);
      if (res) {
        this.lockedSides = res.sides;
        this.baseline = res.baseline;
        this.state = "active";
        this.counter.reset("top");
        this.lastUsableT = t;
        events.push({ type: "calibration_complete", tMs: t, sides: res.sides, baseline: res.baseline });
      }
      return this.buildResult(t, m, events, {
        ratio: null, smoothed: null, perSide: { left: null, right: null }, status: statusOf(m, SIDES),
      });
    }

    if (this.state !== "active") return this.buildResult(t, m, events, {
      ratio: null, smoothed: null, perSide: { left: null, right: null }, status: statusOf(m, SIDES),
    });

    // Active: usable = good or degraded among locked sides (no dynamic side switching).
    const perSide: PerSide<number | null> = { left: null, right: null };
    const usable: number[] = [];
    for (const s of this.lockedSides) {
      const sm = m.sides[s];
      const base = this.baseline[s];
      if (sm.status !== "invalid" && sm.spanNorm !== null && base) {
        perSide[s] = sm.spanNorm / base;
        usable.push(perSide[s]!);
      }
    }
    const status = statusOf(m, this.lockedSides);

    if (!usable.length) {
      if (!this.lost && this.lastUsableT !== null) {
        this.lost = true;
        events.push({ type: "tracking_lost", tMs: t });
      }
      return this.buildResult(t, m, events, { ratio: null, smoothed: this.smoothed, perSide, status });
    }

    // Usable frame.
    if (this.lost && this.lastUsableT !== null) {
      events.push({ type: "tracking_recovered", tMs: t, gapMs: t - this.lastUsableT });
    }
    const gap = this.lastUsableT === null ? 0 : t - this.lastUsableT;
    const interrupted = gap > this.config.maxGapMs;
    if (interrupted) {
      events.push(...this.counter.interrupt(t));
      this.smoothed = null;
    }
    this.lost = false;
    this.lastUsableT = t;

    const ratio = usable.reduce((a, b) => a + b, 0) / usable.length;
    this.smoothed = this.smooth(ratio, t);
    events.push(...this.counter.update(this.smoothed, t));

    return this.buildResult(t, m, events, { ratio, smoothed: this.smoothed, perSide, status });
  }

  /** Time-aware EMA: alpha = 1 - exp(-dt / tau). */
  private smooth(x: number, t: number): number {
    if (this.smoothed === null) { this.lastSmoothT = t; return x; }
    const dt = Math.max(0, t - this.lastSmoothT);
    this.lastSmoothT = t;
    const a = 1 - Math.exp(-dt / this.config.smoothingTauMs);
    return this.smoothed + a * (x - this.smoothed);
  }

  private buildResult(
    t: number, m: FrameMeasure, events: EngineEvent[],
    sig: { ratio: number | null; smoothed: number | null; perSide: PerSide<number | null>; status: TrackingStatus },
  ): FrameResult {
    const reasons = [...new Set(SIDES.flatMap((s) => m.sides[s].reasons))];
    return {
      timestampMs: t,
      state: this.state,
      phase: this.state === "active" ? this.counter.phase : null,
      repCount: this.counter.count,
      tracking: {
        status: sig.status,
        sides: { left: m.sides.left.status, right: m.sides.right.status },
        reasons,
      },
      signal: { ratio: sig.ratio, smoothedRatio: sig.smoothed, perSide: sig.perSide },
      angles: {
        elbow2D: { left: m.sides.left.elbow2D, right: m.sides.right.elbow2D },
        elbow3D: { left: m.sides.left.elbow3D, right: m.sides.right.elbow3D },
      },
      calibration: this.state === "calibrating"
        ? { progress: this.calibrator.progress, hint: this.calibrator.hint } : null,
      events,
    };
  }

  private emptyResult(t: number, events: EngineEvent[], dropped: boolean): FrameResult {
    const none: PerSide<SideStatus> = { left: "invalid", right: "invalid" };
    return {
      timestampMs: t, state: this.state, phase: this.state === "active" ? this.counter.phase : null,
      repCount: this.counter.count,
      tracking: { status: "lost", sides: none, reasons: ["non_monotonic_timestamp"] },
      signal: { ratio: null, smoothedRatio: this.smoothed, perSide: { left: null, right: null } },
      angles: { elbow2D: { left: null, right: null }, elbow3D: { left: null, right: null } },
      calibration: null, events, dropped,
    };
  }
}

function statusOf(m: FrameMeasure, sides: readonly Side[]): TrackingStatus {
  const ss = sides.map((s) => m.sides[s].status);
  if (ss.includes("good")) return "good";
  if (ss.includes("degraded")) return "degraded";
  return "lost";
}
