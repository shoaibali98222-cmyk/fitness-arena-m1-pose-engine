import { dayKeyOf, type PracticeEntry } from "../game.ts";
import type { BetaWorkoutRecord } from "../workout/betaHistory.ts";

/**
 * Converts stored Beta history into typed practice entries. Read-only: the Beta history itself is untouched.
 * The local calendar day is taken from completedAt. Entries with an unreadable time are skipped.
 */
export function betaToPractice(records: readonly BetaWorkoutRecord[]): PracticeEntry[] {
  const out: PracticeEntry[] = [];
  for (const r of records) {
    const at = new Date(r.completedAt);
    if (Number.isNaN(at.getTime())) continue;
    out.push({ kind: "practice", dayKey: dayKeyOf(at), reps: r.reps, completedAt: r.completedAt, durationMs: r.durationMs });
  }
  return out;
}
