import type { EngineConfig } from "./config.ts";
import type { EngineEvent, RepPhase } from "./types.ts";

/**
 * Hysteresis state machine over the smoothed arm-span ratio (1 = top).
 *
 *   top -> descending -> bottom -> ascending -> top  (counts one rep)
 *
 * A rep is counted only on returning to top after having reached bottom, so a rep
 * can never be counted twice from one cycle. Shallow cycles and too-fast cycles are
 * rejected; interruptions invalidate the in-progress rep.
 */
export class RepCounter {
  phase: RepPhase = "top";
  count = 0;
  private cfg: EngineConfig;
  private repStartMs = 0;
  private minRatio = Infinity;

  constructor(cfg: EngineConfig) {
    this.cfg = cfg;
  }

  reset(phase: RepPhase = "top"): void {
    this.phase = phase;
    this.count = 0;
    this.repStartMs = 0;
    this.minRatio = Infinity;
  }

  /** Call when tracking was lost longer than maxGapMs. */
  interrupt(tMs: number): EngineEvent[] {
    const events: EngineEvent[] = [];
    if (this.phase === "descending" || this.phase === "bottom" || this.phase === "ascending") {
      events.push({ type: "rep_rejected", tMs, reason: "tracking_gap", minRatio: this.finiteMin() });
    }
    this.phase = "reacquiring";
    this.minRatio = Infinity;
    return events;
  }

  update(r: number, tMs: number): EngineEvent[] {
    const c = this.cfg;
    const events: EngineEvent[] = [];
    if (this.phase !== "top" && this.phase !== "reacquiring") this.minRatio = Math.min(this.minRatio, r);

    switch (this.phase) {
      case "reacquiring":
        if (r >= c.topRatio) this.phase = "top";
        break;
      case "top":
        if (r < c.descendStartRatio) {
          this.phase = "descending";
          this.repStartMs = tMs;
          this.minRatio = r;
        }
        break;
      case "descending":
        if (r <= c.bottomRatio) this.phase = "bottom";
        else if (r >= c.topRatio) {
          events.push({ type: "rep_rejected", tMs, reason: "shallow", minRatio: this.finiteMin() });
          this.phase = "top";
        }
        break;
      case "bottom":
        if (r > c.ascendStartRatio) this.phase = "ascending";
        break;
      case "ascending":
        if (r <= c.bottomRatio) this.phase = "bottom";
        else if (r >= c.topRatio) {
          const durationMs = tMs - this.repStartMs;
          if (durationMs < c.minRepMs) {
            events.push({ type: "rep_rejected", tMs, reason: "too_fast", minRatio: this.finiteMin() });
          } else {
            this.count++;
            events.push({ type: "rep_counted", tMs, repNumber: this.count, durationMs, minRatio: this.minRatio });
          }
          this.phase = "top";
        }
        break;
    }
    return events;
  }

  private finiteMin(): number | null {
    return Number.isFinite(this.minRatio) ? this.minRatio : null;
  }
}
