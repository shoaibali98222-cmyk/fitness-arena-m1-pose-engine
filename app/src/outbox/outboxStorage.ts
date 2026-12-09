import {
  OUTBOX_STORAGE_KEY,
  SERVER_STATUSES,
  type OutboxEntry,
  type ServerStatus,
  type StorageAdapter,
  type WorkoutPayload,
} from "./outboxTypes.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T/;

export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const isIsoTime = (v: unknown): v is string => typeof v === "string" && ISO.test(v) && !Number.isNaN(Date.parse(v));
export const isServerStatus = (v: unknown): v is ServerStatus =>
  typeof v === "string" && (SERVER_STATUSES as readonly string[]).includes(v);

export function validatePayload(p: unknown): p is WorkoutPayload {
  if (!p || typeof p !== "object") return false;
  const x = p as Record<string, unknown>;
  if (!isUuid(x.clientSessionId)) return false;
  if (!isInt(x.reps, 1, 100_000) || !isInt(x.durationSeconds, 1, 86_400)) return false;
  if (!isIsoTime(x.startedAt) || !isIsoTime(x.completedAt)) return false;
  return Date.parse(x.completedAt) >= Date.parse(x.startedAt);
}

/** Strict entry validation. Anything malformed returns null and is quarantined, never submitted. */
export function parseEntry(raw: unknown): OutboxEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const x = raw as Record<string, unknown>;
  if (!validatePayload(x)) return null;
  if (typeof x.id !== "string" || x.id.length === 0) return null;
  if (!isUuid(x.ownerId)) return null;
  if (x.exercise !== "push_up") return null;
  if (!isInt(x.attempts, 0, 1_000_000)) return null;
  if (x.state !== "queued" && x.state !== "sending") return null;
  const status = x.serverStatus;
  if (status !== null && !isServerStatus(status)) return null;
  if (x.serverId !== null && typeof x.serverId !== "string") return null;
  if (x.rejectionReason !== null && typeof x.rejectionReason !== "string") return null;
  return {
    id: x.id,
    ownerId: x.ownerId,
    clientSessionId: x.clientSessionId,
    reps: x.reps,
    durationSeconds: x.durationSeconds,
    startedAt: x.startedAt,
    completedAt: x.completedAt,
    exercise: "push_up",
    attempts: x.attempts,
    state: x.state,
    serverId: x.serverId,
    serverStatus: status,
    rejectionReason: x.rejectionReason,
  };
}

export interface Store {
  entries: OutboxEntry[];
  quarantine: unknown[];
}

export type LoadResult = { ok: true; store: Store } | { ok: false };

/**
 * Reads the whole store. Corrupt top-level JSON returns ok:false and mutations refuse, so the raw
 * value is never overwritten. Malformed individual entries move to quarantine.
 */
export function loadStore(storage: StorageAdapter): LoadResult {
  let raw: string | null;
  try {
    raw = storage.get(OUTBOX_STORAGE_KEY);
  } catch {
    return { ok: false };
  }
  if (raw === null) return { ok: true, store: { entries: [], quarantine: [] } };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false };
  }
  if (!parsed || typeof parsed !== "object") return { ok: false };
  const p = parsed as Record<string, unknown>;
  if (p.v !== 1 || !Array.isArray(p.entries) || !Array.isArray(p.quarantine)) return { ok: false };
  const entries: OutboxEntry[] = [];
  const quarantine: unknown[] = [...p.quarantine];
  for (const item of p.entries) {
    const e = parseEntry(item);
    if (e) entries.push(e);
    else quarantine.push(item);
  }
  return { ok: true, store: { entries, quarantine } };
}

/** Fixed key order, so stored bytes are stable across read/write cycles. */
export function canonicalEntry(e: OutboxEntry): OutboxEntry {
  return {
    id: e.id,
    ownerId: e.ownerId,
    clientSessionId: e.clientSessionId,
    exercise: e.exercise,
    reps: e.reps,
    durationSeconds: e.durationSeconds,
    startedAt: e.startedAt,
    completedAt: e.completedAt,
    attempts: e.attempts,
    state: e.state,
    serverId: e.serverId,
    serverStatus: e.serverStatus,
    rejectionReason: e.rejectionReason,
  };
}

/** One whole-value write. Returns false on any storage failure; the previous value is then intact. */
export function saveStore(storage: StorageAdapter, store: Store): boolean {
  try {
    storage.set(OUTBOX_STORAGE_KEY, JSON.stringify({ v: 1, entries: store.entries.map(canonicalEntry), quarantine: store.quarantine }));
    return true;
  } catch {
    return false;
  }
}
