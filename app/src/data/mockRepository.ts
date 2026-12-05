import type { ProgressSnapshot } from "../game.ts";
import { createMockSnapshot } from "./mockData.ts";
import type { ProgressRepository } from "./repository.ts";

/** DEMO ONLY. Never the default: real users always go through LocalProgressRepository. */
export class MockProgressRepository implements ProgressRepository {
  private clock: () => Date;
  private latencyMs: number;

  constructor(opts: { clock?: () => Date; latencyMs?: number } = {}) {
    this.clock = opts.clock ?? (() => new Date());
    this.latencyMs = opts.latencyMs ?? 120; // a short, realistic delay so loading states are exercised
  }

  async load(): Promise<ProgressSnapshot> {
    if (this.latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    return createMockSnapshot(this.clock());
  }
}
