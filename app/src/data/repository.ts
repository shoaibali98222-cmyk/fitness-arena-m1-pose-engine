import type { ProgressSnapshot } from "../game.ts";

/** Where progress data comes from. The mock below is replaced by an API-backed version when the backend exists. */
export interface ProgressRepository {
  load(): Promise<ProgressSnapshot>;
}
