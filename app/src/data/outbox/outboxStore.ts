/**
 * Per-account outbox for Standard workout submissions. Browser storage only; the Supabase client is not involved.
 *
 * Isolation model
 *  - One storage key PER OWNER (`fitness-arena:outbox:v1:<ownerId>`). Every method takes the owner id and touches only
 *    that key, so there is no API that lists, reads, changes or removes another account's entries.
 *  - Each entry also carries its own immutable `ownerId`. On read, an entry whose ownerId differs from the partition
 *    it was found in is ignored (never returned, never deleted).
 *  - The owner is fixed when the entry is enqueued. No method here changes `ownerId`, and the flush logic compares it
 *    with the live authenticated user before every submission.
 *  - Nothing secret is stored: no token, no email, no session. Only the workout data the server accepts.
 *
 * Durability
 *  - Unreadable or future-version data is never overwritten (writes are refused, the text is left as it was).
 *  - Entries are removed ONLY by remove(), which the flusher calls after the server confirmed a row exists.
 *  - Every storage call is guarded: a disabled, full or throwing storage returns a result instead of throwing.
 *
 * Browser Local Storage reads and writes are synchronous, so each read-modify-write below cannot interleave with
 * another in the same tab. Cross-tab flush races are prevented in outboxFlush.ts (Web Locks) and, as a last line
 * of defence, by the database's unique (user_id, client_session_id).
 */
import { isUuid } from "./ids.ts";

export const OUTBOX_KEY_PREFIX = "fitness-arena:outbox:v1:";
export const OUTBOX_FORMAT_VERSION = 1;
export const MAX_OUTBOX_ENTRIES = 200;

export interface OutboxStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** window.localStorage when usable, else null. */
export function browserOutboxStorage(): OutboxStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** A volatile fallback when browser storage is unavailable. Entries in it do NOT survive a refresh. */
export class MemoryOutboxStorage implements OutboxStorage {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null { return this.map.has(key) ? (this.map.get(key) as string) : null; }
  setItem(key: string, value: string): void { this.map.set(key, value); }
  removeItem(key: string): void { this.map.delete(key); }
}

export type EntryState = "queued" | "blocked";

export interface OutboxEntry {
  /** The authenticated user who created the workout. Immutable. */
  readonly ownerId: string;
  /** Stable UUID for the workout; with ownerId it is the server idempotency key. */
  readonly clientSessionId: string;
  readonly reps: number;
  readonly durationSeconds: number;
  /** ISO timestamps (UTC) of the real start and completion. */
  readonly startedAt: string;
  readonly completedAt: string;
  readonly createdAt: string;
  /** Delivery bookkeeping. Never part of what is sent to the server. */
  readonly state: EntryState;
  readonly attempts: number;
  /** Earliest time an automatic retry may run (ISO), or null. */
  readonly nextAttemptAt: string | null;
  /** A short machine code for the last failure (an SQLSTATE or a category). Never a message from the server. */
  readonly lastError: string | null;
}

export type NewEntry = Pick<OutboxEntry, "ownerId" | "clientSessionId" | "reps" | "durationSeconds" | "startedAt" | "completedAt" | "createdAt">;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const isIso = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));

/** Strict parser. Returns null for anything malformed; the caller keeps the raw item untouched. */
export function parseEntry(item: unknown): OutboxEntry | null {
  if (!isObject(item)) return null;
  const { ownerId, clientSessionId, reps, durationSeconds, startedAt, completedAt, createdAt, state, attempts, nextAttemptAt, lastError } = item;
  if (!isUuid(ownerId) || !isUuid(clientSessionId)) return null;
  if (!isInt(reps, 1, 100_000) || !isInt(durationSeconds, 1, 86_400)) return null;
  if (!isIso(startedAt) || !isIso(completedAt) || !isIso(createdAt)) return null;
  if (Date.parse(completedAt) < Date.parse(startedAt)) return null;
  if (state !== "queued" && state !== "blocked") return null;
  if (!isInt(attempts, 0, 1_000_000)) return null;
  if (nextAttemptAt !== null && !isIso(nextAttemptAt)) return null;
  if (lastError !== null && typeof lastError !== "string") return null;
  return {
    ownerId: ownerId.toLowerCase(), clientSessionId: clientSessionId.toLowerCase(), reps, durationSeconds,
    startedAt, completedAt, createdAt, state, attempts, nextAttemptAt, lastError: lastError === null ? null : lastError.slice(0, 40),
  };
}

type Read =
  | { status: "ok"; entries: OutboxEntry[]; raw: unknown[] }
  | { status: "unavailable" | "corrupt" | "unsupported" };

export type EnqueueResult =
  | { ok: true; added: boolean }
  | { ok: false; reason: "invalid_owner" | "invalid_entry" | "full" | "unavailable" | "corrupt" | "unsupported" | "write_failed" };

export class OutboxStore {
  private readonly storage: OutboxStorage | null;

  constructor(storage: OutboxStorage | null) {
    this.storage = storage;
  }

  static keyFor(ownerId: string): string {
    return `${OUTBOX_KEY_PREFIX}${ownerId.toLowerCase()}`;
  }

  private read(ownerId: string): Read {
    if (!this.storage) return { status: "unavailable" };
    let text: string | null;
    try {
      text = this.storage.getItem(OutboxStore.keyFor(ownerId));
    } catch {
      return { status: "unavailable" };
    }
    if (text === null) return { status: "ok", entries: [], raw: [] };
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return { status: "corrupt" };
    }
    if (!isObject(data) || typeof data.version !== "number") return { status: "corrupt" };
    if (data.version !== OUTBOX_FORMAT_VERSION) return { status: "unsupported" };
    if (!Array.isArray(data.entries)) return { status: "corrupt" };
    const owner = ownerId.toLowerCase();
    const seen = new Set<string>();
    const entries: OutboxEntry[] = [];
    for (const item of data.entries) {
      const e = parseEntry(item);
      // An entry found under the wrong owner is never surfaced and never deleted.
      if (!e || e.ownerId !== owner || seen.has(e.clientSessionId)) continue;
      seen.add(e.clientSessionId);
      entries.push(e);
    }
    return { status: "ok", entries, raw: data.entries };
  }

  private write(ownerId: string, raw: unknown[]): boolean {
    if (!this.storage) return false;
    try {
      this.storage.setItem(OutboxStore.keyFor(ownerId), JSON.stringify({ version: OUTBOX_FORMAT_VERSION, entries: raw }));
      return true;
    } catch {
      return false;
    }
  }

  /** This owner's entries, oldest first. Unreadable storage reads as empty; use status() to tell the difference. */
  list(ownerId: string): OutboxEntry[] {
    if (!isUuid(ownerId)) return [];
    const r = this.read(ownerId);
    return r.status === "ok" ? r.entries : [];
  }

  status(ownerId: string): "ok" | "unavailable" | "corrupt" | "unsupported" {
    return isUuid(ownerId) ? this.read(ownerId).status : "unavailable";
  }

  get(ownerId: string, clientSessionId: string): OutboxEntry | null {
    return this.list(ownerId).find((e) => e.clientSessionId === clientSessionId.toLowerCase()) ?? null;
  }

  /** Idempotent: enqueueing a session id that is already queued for this owner changes nothing. */
  enqueue(input: NewEntry): EnqueueResult {
    if (!isUuid(input.ownerId)) return { ok: false, reason: "invalid_owner" };
    const entry = parseEntry({ ...input, state: "queued", attempts: 0, nextAttemptAt: null, lastError: null });
    if (!entry) return { ok: false, reason: "invalid_entry" };
    const cur = this.read(entry.ownerId);
    if (cur.status !== "ok") return { ok: false, reason: cur.status };
    if (cur.entries.some((e) => e.clientSessionId === entry.clientSessionId)) return { ok: true, added: false };
    if (cur.raw.length >= MAX_OUTBOX_ENTRIES) return { ok: false, reason: "full" };
    return this.write(entry.ownerId, [...cur.raw, entry]) ? { ok: true, added: true } : { ok: false, reason: "write_failed" };
  }

  /** Changes ONLY delivery bookkeeping of one entry. The owner and the workout data are copied from the stored entry. */
  markAttempt(ownerId: string, clientSessionId: string, patch: { state: EntryState; nextAttemptAt: string | null; lastError: string | null }): boolean {
    if (!isUuid(ownerId)) return false;
    const cur = this.read(ownerId);
    if (cur.status !== "ok") return false;
    const id = clientSessionId.toLowerCase();
    let changed = false;
    const next = cur.raw.map((item) => {
      const e = parseEntry(item);
      if (!e || e.ownerId !== ownerId.toLowerCase() || e.clientSessionId !== id) return item;
      changed = true;
      return { ...e, state: patch.state, attempts: e.attempts + 1, nextAttemptAt: patch.nextAttemptAt, lastError: patch.lastError };
    });
    return changed ? this.write(ownerId, next) : false;
  }

  /** Removes one entry of THIS owner. Call only after the server confirmed the submission exists. */
  remove(ownerId: string, clientSessionId: string): boolean {
    if (!isUuid(ownerId)) return false;
    const cur = this.read(ownerId);
    if (cur.status !== "ok") return false;
    const id = clientSessionId.toLowerCase();
    const next = cur.raw.filter((item) => {
      const e = parseEntry(item);
      return !(e && e.ownerId === ownerId.toLowerCase() && e.clientSessionId === id);
    });
    if (next.length === cur.raw.length) return false;
    return next.length === 0 ? this.dropKey(ownerId) : this.write(ownerId, next);
  }

  private dropKey(ownerId: string): boolean {
    if (!this.storage) return false;
    try {
      this.storage.removeItem(OutboxStore.keyFor(ownerId));
      return true;
    } catch {
      return false;
    }
  }
}
