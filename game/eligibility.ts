import type { WorkoutRecord } from "./types.ts";

/**
 * The reward gate. Standard workouts may only grant XP, complete missions, extend streaks or unlock
 * reward-based achievements once their counting rules have been accepted by validation (M3).
 * Until then the gate is CLOSED, so no record is eligible for rewards.
 */
export interface RewardGate {
  /** Counting-rule versions accepted by validation. Empty while validation has not passed. */
  readonly acceptedRulesets: readonly string[];
}

export const REWARD_GATE: RewardGate = { acceptedRulesets: [] };

export function isGateOpen(gate: RewardGate): boolean {
  return gate.acceptedRulesets.length > 0;
}

/**
 * Records that may grant rewards. While the gate is closed the result is always empty.
 * An open gate is a mechanism only: records will carry their validated rule set once M3 adds that field.
 */
export function eligibleWorkouts(records: readonly WorkoutRecord[], gate: RewardGate = REWARD_GATE): WorkoutRecord[] {
  if (!isGateOpen(gate)) return [];
  return [...records];
}
