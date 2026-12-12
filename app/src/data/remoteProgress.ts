// Pure mapping from server rows to the progress model. Only rows the server marks accepted count, and only
// rows that belong to the requested owner. Malformed or duplicate rows are dropped, never shown.
import { dayKeyInZone, dayKeyOf, type WorkoutRecord } from "../game.ts";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

export const ACCEPTED_STATUS = "accepted";

/**
 * Builds workout records from workout_submissions rows. Rows are kept only when status is "accepted",
 * user_id equals ownerId, and every field is in range. Account XP stays disabled: xpEarned is always 0, so
 * accepted workouts never grant XP, levels, missions or achievements. Only totals, personal best, weekly and
 * recent activity come from these rows.
 */
export function acceptedWorkoutRecords(rows: readonly unknown[], ownerId: string, timeZone?: string | null): WorkoutRecord[] {
  const dayOf = (d: Date): string => {
    if (timeZone) { try { return dayKeyInZone(d, timeZone); } catch { /* unknown zone: fall back to the browser day */ } }
    return dayKeyOf(d);
  };
  const out: WorkoutRecord[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isObject(row)) continue;
    if (row.status !== ACCEPTED_STATUS) continue;
    if (row.user_id !== ownerId) continue;
    if (typeof row.id !== "string" || row.id === "" || seen.has(row.id)) continue;
    if (!isInt(row.reps, 1, 100_000)) continue;
    if (!isInt(row.duration_seconds, 1, 86_400)) continue;
    if (typeof row.started_at !== "string") continue;
    const started = new Date(row.started_at);
    if (Number.isNaN(started.getTime())) continue;
    seen.add(row.id);
    out.push({
      id: row.id,
      dayKey: dayOf(started),
      startedAt: started.toISOString(),
      exercise: "pushups",
      reps: row.reps,
      durationSec: row.duration_seconds,
      xpEarned: 0,
    });
  }
  return out;
}

/** Display name from the profile row, or the same generic name local progress uses. */
export function profileDisplayName(data: unknown): string {
  if (!isObject(data)) return "Athlete";
  const name = data.display_name;
  return typeof name === "string" && name.trim() !== "" ? name.trim() : "Athlete";
}
