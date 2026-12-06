import type { RunPhase } from "./workoutRun.ts";

/**
 * Pure navigation guard decision. An unfinished attempt (calibrating, active or paused) is protected.
 * Idle, finished and discarded attempts are never blocked, so ordinary navigation is unchanged.
 */
export const DISCARD_PROMPT = "Leave and discard this workout?";

export function isUnfinished(phase: RunPhase): boolean {
  return phase === "calibrating" || phase === "active" || phase === "paused";
}

export function shouldBlockNavigation(phase: RunPhase, currentPath: string, nextPath: string): boolean {
  return isUnfinished(phase) && currentPath !== nextPath;
}
