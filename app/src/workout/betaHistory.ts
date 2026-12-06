/**
 * Beta workout history: local, device-only, and completely separate from the normal progress system.
 * It has its own storage key and format, never reads or writes the progress records, and records no XP.
 *
 * Reliability rules:
 *  - one append per completed workout; a record needs at least one rep and is never written for a discard;
 *  - at most MAX_BETA_RECORDS records, and nothing is ever deleted to make room;
 *  - unreadable or future-version data is never overwritten: saving is refused and the stored text is left untouched;
 *  - entries inside a readable file that fail validation are kept as they are when a new record is appended;
 *  - every storage call is guarded, so a disabled, full or throwing storage returns a result instead of crashing.
 * Pure apart from browserBetaStorage() and newRecordId(); the storage and clock are passed in so tests can fake them.
 */
import { MAX_REPS_PER_SESSION } from "./sessionValidation.ts";

export const BETA_HISTORY_KEY = "fitness-arena:beta-workouts:v1";
export const BETA_FORMAT_VERSION = 1;
export const MAX_BETA_RECORDS = 100;
export const WARN_BETA_RECORDS = 80;
export const HISTORY_PATH = "/workout/history";
export const EXPORT_SCHEMA = "fitness-arena.beta-workout-history";

export interface BetaStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** window.localStorage when it can be used; null when it is missing, disabled, or throws on access. */
export function browserBetaStorage(): BetaStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export interface BetaWorkoutRecord {
  id: string;
  /** Wall-clock time the user pressed Finish, as an ISO string. */
  completedAt: string;
  exercise: "pushups";
  mode: "beta";
  reps: number;
  /** Active workout time in ms (the existing timer's final value; calibration and pauses are not included). */
  durationMs: number;
  recordVersion: 1;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function parseBetaRecord(item: unknown): BetaWorkoutRecord | null {
  if (!isObject(item)) return null;
  const { id, completedAt, exercise, mode, reps, durationMs, recordVersion } = item;
  if (typeof id !== "string" || id === "") return null;
  if (typeof completedAt !== "string" || Number.isNaN(Date.parse(completedAt))) return null;
  if (exercise !== "pushups" || mode !== "beta" || recordVersion !== 1) return null;
  if (typeof reps !== "number" || !Number.isInteger(reps) || reps < 1 || reps > MAX_REPS_PER_SESSION) return null;
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) return null;
  return { id, completedAt, exercise, mode, reps, durationMs, recordVersion };
}

export type BetaRead =
  | { status: "ok"; raw: unknown[]; records: BetaWorkoutRecord[]; unreadable: number }
  | { status: "unavailable" }
  | { status: "corrupt" }
  | { status: "unsupported" };

/** Reads the history. Never throws. A missing key is an empty history. */
export function readBetaHistory(storage: BetaStorage | null): BetaRead {
  if (!storage) return { status: "unavailable" };
  let text: string | null;
  try {
    text = storage.getItem(BETA_HISTORY_KEY);
  } catch {
    return { status: "unavailable" };
  }
  if (text === null) return { status: "ok", raw: [], records: [], unreadable: 0 };

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { status: "corrupt" };
  }
  if (!isObject(data) || typeof data.version !== "number") return { status: "corrupt" };
  if (data.version !== BETA_FORMAT_VERSION) return { status: "unsupported" };
  if (!Array.isArray(data.workouts)) return { status: "corrupt" };

  const seen = new Set<string>();
  const records: BetaWorkoutRecord[] = [];
  for (const item of data.workouts) {
    const r = parseBetaRecord(item);
    if (r && !seen.has(r.id)) {
      seen.add(r.id);
      records.push(r);
    }
  }
  return { status: "ok", raw: data.workouts, records, unreadable: data.workouts.length - records.length };
}

export type SaveFailure = "empty" | "invalid" | "full" | "unavailable" | "corrupt" | "unsupported" | "quota" | "write_failed";
export type SaveOutcome =
  | { ok: true; count: number; nearLimit: boolean }
  | { ok: false; reason: SaveFailure };

function isQuotaError(e: unknown): boolean {
  if (typeof e !== "object" || e === null) return false;
  const { name, code } = e as { name?: unknown; code?: unknown };
  return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED" || code === 22 || code === 1014;
}

/**
 * Appends ONE completed Beta workout. Call it only from the explicit Finish action.
 * On any failure nothing is written, so existing records are preserved exactly.
 */
export function appendBetaWorkout(
  storage: BetaStorage | null,
  input: { reps: number; activeMs: number },
  now: Date,
  makeId: () => string,
): SaveOutcome {
  if (!Number.isInteger(input.reps) || input.reps < 1) return { ok: false, reason: "empty" };
  if (input.reps > MAX_REPS_PER_SESSION || !Number.isFinite(input.activeMs) || input.activeMs < 0 || Number.isNaN(now.getTime())) {
    return { ok: false, reason: "invalid" };
  }

  const current = readBetaHistory(storage);
  if (current.status !== "ok") return { ok: false, reason: current.status };
  if (current.raw.length >= MAX_BETA_RECORDS) return { ok: false, reason: "full" };

  const used = new Set(current.records.map((r) => r.id));
  let id = makeId();
  if (used.has(id)) id = makeId();
  if (id === "" || used.has(id)) return { ok: false, reason: "write_failed" };

  const record: BetaWorkoutRecord = {
    id, completedAt: now.toISOString(), exercise: "pushups", mode: "beta",
    reps: input.reps, durationMs: Math.round(input.activeMs), recordVersion: 1,
  };
  const next = [...current.raw, record];
  try {
    (storage as BetaStorage).setItem(BETA_HISTORY_KEY, JSON.stringify({ version: BETA_FORMAT_VERSION, workouts: next }));
  } catch (e) {
    return { ok: false, reason: isQuotaError(e) ? "quota" : "write_failed" };
  }
  return { ok: true, count: next.length, nearLimit: next.length >= WARN_BETA_RECORDS };
}

/** Removes the whole Beta history. Only ever called by an explicit, confirmed user action. */
export function clearBetaHistory(storage: BetaStorage | null): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(BETA_HISTORY_KEY);
    return true;
  } catch {
    return false;
  }
}

/** Newest first. Equal times keep the later-saved record first. */
export function newestFirst(records: readonly BetaWorkoutRecord[]): BetaWorkoutRecord[] {
  return records
    .map((r, i) => ({ r, i, t: Date.parse(r.completedAt) }))
    .sort((a, b) => b.t - a.t || b.i - a.i)
    .map((x) => x.r);
}

export type LimitState = "ok" | "near" | "full";
export function limitState(count: number): LimitState {
  return count >= MAX_BETA_RECORDS ? "full" : count >= WARN_BETA_RECORDS ? "near" : "ok";
}

export type ExportResult =
  | { ok: true; json: string; filename: string; count: number }
  | { ok: false; reason: "unavailable" | "corrupt" | "unsupported" | "failed" };

/** Builds the downloadable JSON. Entries that could not be read are included as they were stored, so nothing is lost. */
export function buildBetaExport(read: BetaRead, now: Date): ExportResult {
  if (read.status !== "ok") return { ok: false, reason: read.status };
  try {
    const unreadable = read.raw.filter((item) => parseBetaRecord(item) === null);
    const doc: Record<string, unknown> = {
      schema: EXPORT_SCHEMA,
      schemaVersion: BETA_FORMAT_VERSION,
      exportedAt: now.toISOString(),
      count: read.records.length,
      workouts: read.records,
    };
    if (unreadable.length > 0) doc.unreadableEntries = unreadable;
    const day = now.toISOString().slice(0, 10);
    return { ok: true, json: JSON.stringify(doc, null, 2), filename: `fitness-arena-beta-history-${day}.json`, count: read.records.length };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

/** A unique id for one record. Session ids restart at every page load, so they cannot be used. */
export function newRecordId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c && typeof c.randomUUID === "function") {
    try {
      return c.randomUUID();
    } catch {
      // randomUUID needs a secure context: fall through
    }
  }
  return `beta-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Browser wiring for the Finish action. Never throws. */
export function saveBetaSummary(summary: { reps: number; activeMs: number }): SaveOutcome {
  try {
    return appendBetaWorkout(browserBetaStorage(), summary, new Date(), newRecordId);
  } catch {
    return { ok: false, reason: "write_failed" };
  }
}

export type SaveNoteTone = "success" | "warning" | "error";

/** The message shown on the summary after Finish. Null when nothing needs saying (a zero-rep workout). */
export function describeSave(outcome: SaveOutcome | null): { tone: SaveNoteTone; text: string } | null {
  if (!outcome) return null;
  if (outcome.ok) {
    return outcome.nearLimit
      ? { tone: "warning", text: `Saved to your Beta history. History is nearly full: ${outcome.count} of ${MAX_BETA_RECORDS} sessions. Export it before it fills up.` }
      : { tone: "success", text: "Saved to your Beta history on this device." };
  }
  switch (outcome.reason) {
    case "empty": return null;
    case "full": return { tone: "error", text: `Not saved: your Beta history is full (${MAX_BETA_RECORDS} sessions). Export or clear it in History to save more.` };
    case "unavailable": return { tone: "error", text: "Not saved: this browser is not allowing local storage." };
    case "quota": return { tone: "error", text: "Not saved: browser storage is full. Your existing history is unchanged." };
    case "corrupt": return { tone: "error", text: "Not saved: the stored history could not be read. It was left untouched. Open History to export or clear it." };
    case "unsupported": return { tone: "error", text: "Not saved: the stored history is from a newer version of the app. It was left untouched." };
    default: return { tone: "error", text: "Not saved: something went wrong while saving. Your existing history is unchanged." };
  }
}
