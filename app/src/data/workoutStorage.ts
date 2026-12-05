/**
 * Browser Local Storage as TEMPORARY persistence for the frontend-only stage.
 *
 * Limitations (by design, until accounts and a backend exist):
 * - Progress lives in ONE browser profile on ONE device. It does not sync across devices.
 * - Clearing site data, using private browsing, or a full storage quota erases or blocks it.
 * - Nothing is authenticated: anyone using this browser sees the same progress.
 *
 * Only this file touches storage. Replace it with a remote store later and the rest of the app is unchanged.
 */
import { isDayKey, type WorkoutRecord } from "../game.ts";

export const WORKOUTS_STORAGE_KEY = "fitness-arena:workouts:v1";
const FORMAT_VERSION = 1;

/** The part of the Web Storage API this module needs, so tests can supply an in-memory fake. */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** window.localStorage when it can be used; null when it is missing, disabled, or throws on access. */
export function browserLocalStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/**
 * Keeps only well-formed workout records. Anything malformed, duplicated or of an unknown exercise is
 * dropped rather than shown, so a corrupted entry can never inflate progress.
 */
export function parseWorkoutRecords(input: unknown): WorkoutRecord[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: WorkoutRecord[] = [];
  for (const item of input) {
    if (!isObject(item)) continue;
    const { id, dayKey, startedAt, exercise, reps, durationSec, xpEarned } = item;
    if (typeof id !== "string" || id === "" || seen.has(id)) continue;
    if (typeof dayKey !== "string" || !isDayKey(dayKey)) continue;
    if (typeof startedAt !== "string" || Number.isNaN(Date.parse(startedAt))) continue;
    if (exercise !== "pushups") continue;
    if (!isCount(reps, 1, 100_000)) continue;
    if (typeof durationSec !== "number" || !Number.isFinite(durationSec) || durationSec < 0) continue;
    if (!isCount(xpEarned, 0, 100_000_000)) continue;
    seen.add(id);
    out.push({ id, dayKey, startedAt, exercise: "pushups", reps, durationSec, xpEarned });
  }
  return out;
}

/** Reads and writes the list of completed workouts. Reads never throw; unreadable data counts as empty. */
export class LocalWorkoutStore {
  private readonly storage: KeyValueStorage | null;

  constructor(storage: KeyValueStorage | null = browserLocalStorage()) {
    this.storage = storage;
  }

  /** All saved workouts that are still valid, in the order they were saved. */
  list(): WorkoutRecord[] {
    if (!this.storage) return [];
    let raw: string | null;
    try {
      raw = this.storage.getItem(WORKOUTS_STORAGE_KEY);
    } catch {
      return [];
    }
    if (!raw) return [];
    try {
      const data: unknown = JSON.parse(raw);
      return parseWorkoutRecords(isObject(data) ? data.workouts : undefined);
    } catch {
      return [];
    }
  }

  /**
   * Saves one completed workout (a record with the same id is replaced). Returns false when the browser
   * refused the write, for example because storage is full or disabled. Throws for an invalid record.
   */
  save(record: WorkoutRecord): boolean {
    if (parseWorkoutRecords([record]).length !== 1) throw new Error("Invalid workout record.");
    if (!this.storage) return false;
    const next = [...this.list().filter((w) => w.id !== record.id), record];
    try {
      this.storage.setItem(WORKOUTS_STORAGE_KEY, JSON.stringify({ version: FORMAT_VERSION, workouts: next }));
      return true;
    } catch {
      return false;
    }
  }
}
