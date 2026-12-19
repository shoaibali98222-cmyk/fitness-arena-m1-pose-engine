import type { EngineEvent } from "../workout/m1Bridge.ts";
import { TALLY_MAX } from "./match-logic.ts";

/**
 * The Multiplayer rep window. Pure and framework-free.
 *
 * The M1 engine decides WHAT a push-up is (its thresholds are not touched here). This class only decides WHICH of the
 * engine's counted reps belong to the match: the ones that began no earlier than the server's race start and finished no
 * later than the server's race end, measured on the server clock. Reps that finish after the end, or began in the
 * countdown, are ignored. The count only ever rises, never exceeds the server maximum, and is frozen by `lock()`.
 *
 * Nothing here can invent a repetition: the count changes only on an engine `rep_counted` event.
 */
export class RepWindow {
  readonly startsAtMs: number;
  readonly endsAtMs: number;
  private n = 0;
  private frozen = false;

  constructor(startsAtMs: number, endsAtMs: number) {
    this.startsAtMs = startsAtMs;
    this.endsAtMs = endsAtMs;
  }

  get count(): number { return this.n; }
  get locked(): boolean { return this.frozen; }

  /**
   * Offers one frame's engine events. `serverTimeOf` maps an engine timestamp (the performance clock) to server time in ms.
   * Returns true when the count rose.
   */
  offer(events: readonly EngineEvent[], serverTimeOf: (engineMs: number) => number): boolean {
    if (this.frozen) return false;
    let rose = false;
    for (const e of events) {
      if (e.type !== "rep_counted") continue;
      const end = serverTimeOf(e.tMs);
      const start = end - e.durationMs;
      if (!Number.isFinite(end) || !Number.isFinite(start)) continue;
      if (start < this.startsAtMs || end > this.endsAtMs) continue;
      if (this.n >= TALLY_MAX) continue;
      this.n++;
      rose = true;
    }
    return rose;
  }

  /** Freezes the count and returns it. Idempotent. */
  lock(): number {
    this.frozen = true;
    return this.n;
  }
}
