import { isUuid, loadStore, saveStore, validatePayload } from "./outboxStorage.ts";
import {
  OUTBOX_LOCK_NAME,
  OUTBOX_LOCK_TIMEOUT_MS,
  OUTBOX_MAX_SERIALIZATION_ATTEMPTS,
  OUTBOX_PER_ACCOUNT_CAP,
  type AuthProvider,
  type EnqueueResult,
  type FlushOutcome,
  type FlushReport,
  type InsertResult,
  type LockManager,
  type OutboxEntry,
  type OutboxEntryView,
  type ReadBackResult,
  type RemoveResult,
  type ServerStatus,
  type StorageAdapter,
  type SubmissionTransport,
  type SubmittedEntry,
  type WorkoutPayload,
} from "./outboxTypes.ts";

export interface OutboxDeps {
  auth: AuthProvider;
  transport: SubmissionTransport;
  storage: StorageAdapter;
  locks: LockManager;
  newId?: () => string;
  cap?: number;
  lockTimeoutMs?: number;
}

/** Kinds that stop the flush immediately and keep the entry queued. */
const HALTING = new Set(["rate-limited", "network", "http-temp", "auth-missing", "owner-mismatch"]);

function report(outcome: FlushOutcome, remaining: number | null, stopReason: string | null = null,
  submitted: SubmittedEntry[] = []): FlushReport {
  return { outcome, submitted, remaining, stopReason };
}

/**
 * Account-bound Standard workout outbox. Ownership comes only from AuthProvider. Every mutation and
 * flush runs under the cross-tab Web Lock. Without Web Locks, all mutations are disabled; list stays read-only.
 */
export class Outbox {
  private readonly auth: AuthProvider;
  private readonly transport: SubmissionTransport;
  private readonly storage: StorageAdapter;
  private readonly locks: LockManager;
  private readonly newId: () => string;
  private readonly cap: number;
  private readonly lockTimeoutMs: number;

  constructor(deps: OutboxDeps) {
    this.auth = deps.auth;
    this.transport = deps.transport;
    this.storage = deps.storage;
    this.locks = deps.locks;
    this.newId = deps.newId ?? (() => crypto.randomUUID());
    this.cap = deps.cap ?? OUTBOX_PER_ACCOUNT_CAP;
    this.lockTimeoutMs = deps.lockTimeoutMs ?? OUTBOX_LOCK_TIMEOUT_MS;
  }

  async enqueue(payload: WorkoutPayload): Promise<EnqueueResult> {
    if (!validatePayload(payload)) return { ok: false, error: "invalid" };
    if (!this.locks.available()) return { ok: false, error: "unavailable" };
    const r = await this.locks.withLock(OUTBOX_LOCK_NAME, this.lockTimeoutMs, async (): Promise<EnqueueResult> => {
      const owner = await this.auth.currentUserId();
      if (!owner || !isUuid(owner)) return { ok: false, error: "signed-out" };
      const loaded = loadStore(this.storage);
      if (!loaded.ok) return { ok: false, error: "storage-error" };
      const mine = loaded.store.entries.filter((e) => e.ownerId === owner);
      if (mine.some((e) => e.clientSessionId === payload.clientSessionId)) return { ok: false, error: "invalid" };
      if (mine.length >= this.cap) return { ok: false, error: "full" };
      const entry: OutboxEntry = {
        id: this.newId(),
        ownerId: owner,
        clientSessionId: payload.clientSessionId,
        exercise: "push_up",
        reps: payload.reps,
        durationSeconds: payload.durationSeconds,
        startedAt: payload.startedAt,
        completedAt: payload.completedAt,
        attempts: 0,
        state: "queued",
        serverId: null,
        serverStatus: null,
        rejectionReason: null,
      };
      const saved = saveStore(this.storage, { entries: [...loaded.store.entries, entry], quarantine: loaded.store.quarantine });
      return saved ? { ok: true, id: entry.id } : { ok: false, error: "storage-error" };
    });
    return r.acquired ? r.value : { ok: false, error: "busy" };
  }

  /** Read-only. Returns only the active account's entries. */
  async list(): Promise<OutboxEntryView[]> {
    const owner = await this.auth.currentUserId();
    if (!owner) return [];
    const loaded = loadStore(this.storage);
    if (!loaded.ok) return [];
    return loaded.store.entries
      .filter((e) => e.ownerId === owner)
      .map((e) => ({
        id: e.id,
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
      }));
  }

  async remove(entryId: string): Promise<RemoveResult> {
    if (!this.locks.available()) return { ok: false, error: "unavailable" };
    const r = await this.locks.withLock(OUTBOX_LOCK_NAME, this.lockTimeoutMs, async (): Promise<RemoveResult> => {
      const owner = await this.auth.currentUserId();
      if (!owner || !isUuid(owner)) return { ok: false, error: "signed-out" };
      const loaded = loadStore(this.storage);
      if (!loaded.ok) return { ok: false, error: "storage-error" };
      const target = loaded.store.entries.find((e) => e.id === entryId);
      if (!target) return { ok: false, error: "not-found" };
      if (target.ownerId !== owner) return { ok: false, error: "not-owner" };
      const saved = saveStore(this.storage, {
        entries: loaded.store.entries.filter((e) => e.id !== entryId),
        quarantine: loaded.store.quarantine,
      });
      return saved ? { ok: true } : { ok: false, error: "storage-error" };
    });
    return r.acquired ? r.value : { ok: false, error: "busy" };
  }

  async flush(): Promise<FlushReport> {
    if (!this.locks.available()) return report("unavailable", null);
    const r = await this.locks.withLock(OUTBOX_LOCK_NAME, this.lockTimeoutMs, () => this.flushLocked());
    return r.acquired ? r.value : report("busy", null);
  }

  private ownedCount(owner: string): number | null {
    const loaded = loadStore(this.storage);
    return loaded.ok ? loaded.store.entries.filter((e) => e.ownerId === owner).length : null;
  }

  /** Applies change to one entry. A null return removes it. Returns false on storage failure. */
  private writeEntry(id: string, change: (e: OutboxEntry) => OutboxEntry | null): boolean {
    const loaded = loadStore(this.storage);
    if (!loaded.ok) return false;
    const entries: OutboxEntry[] = [];
    for (const e of loaded.store.entries) {
      if (e.id !== id) {
        entries.push(e);
        continue;
      }
      const next = change(e);
      if (next) entries.push(next);
    }
    return saveStore(this.storage, { entries, quarantine: loaded.store.quarantine });
  }

  private async flushLocked(): Promise<FlushReport> {
    const owner = await this.auth.currentUserId();
    if (!owner || !isUuid(owner)) return report("signed-out", this.ownedCount(owner ?? "") ?? null);
    const initial = loadStore(this.storage);
    if (!initial.ok) return report("storage-error", null);

    const queue = initial.store.entries.filter((e) => e.ownerId === owner).map((e) => e.id);
    const submitted: SubmittedEntry[] = [];
    let halt: string | null = null;

    for (const id of queue) {
      // Recheck owner before touching the next entry. An account change stops the flush.
      if ((await this.auth.currentUserId()) !== owner) {
        halt = "account-changed";
        break;
      }
      const current = loadStore(this.storage);
      if (!current.ok) {
        halt = "storage-error";
        break;
      }
      const entry = current.store.entries.find((e) => e.id === id);
      if (!entry) continue;
      if (!this.writeEntry(id, (e) => ({ ...e, state: "sending" }))) {
        halt = "storage-error";
        break;
      }

      const result = await this.insertWithRetry(owner, entry);
      let confirmed: { serverId: string; serverStatus: ServerStatus | null; rejectionReason: string | null } | null = null;
      let failure: { halt: boolean; reason: string } | null = null;

      if (result.kind === "stored") {
        confirmed = result;
      } else if (result.kind === "duplicate") {
        const rb = await this.readBackSafe(owner, entry.clientSessionId);
        if (rb.kind === "found") confirmed = rb;
        else failure = { halt: false, reason: `duplicate-${rb.kind}` };
      } else if (result.kind === "serialization") {
        failure = { halt: false, reason: "serialization" };
      } else if (HALTING.has(result.kind)) {
        failure = { halt: true, reason: result.kind };
      }

      if (confirmed) {
        if (confirmed.serverStatus === null) {
          // Stored but no usable status: unconfirmed. Keep queued and stop.
          this.writeEntry(id, (e) => ({ ...e, state: "queued", attempts: e.attempts + 1 }));
          halt = "unconfirmed-status";
          break;
        }
        // Server has confirmed storage and status. Only now is the local entry removed.
        if (!this.writeEntry(id, () => null)) {
          halt = "storage-error";
          break;
        }
        submitted.push({
          entryId: id,
          serverId: confirmed.serverId,
          serverStatus: confirmed.serverStatus,
          rejectionReason: confirmed.rejectionReason,
        });
        continue;
      }

      if (failure) {
        if (!this.writeEntry(id, (e) => ({ ...e, state: "queued", attempts: e.attempts + 1 }))) {
          halt = "storage-error";
          break;
        }
        if (failure.halt) {
          halt = failure.reason;
          break;
        }
      }
    }

    return report(halt ? "stopped" : "completed", this.ownedCount(owner), halt, submitted);
  }

  private async insertWithRetry(owner: string, entry: OutboxEntry): Promise<InsertResult> {
    const row = {
      clientSessionId: entry.clientSessionId,
      exercise: entry.exercise,
      reps: entry.reps,
      durationSeconds: entry.durationSeconds,
      startedAt: entry.startedAt,
      completedAt: entry.completedAt,
    } as const;
    let last: InsertResult = { kind: "serialization" };
    for (let attempt = 0; attempt < OUTBOX_MAX_SERIALIZATION_ATTEMPTS; attempt++) {
      try {
        last = await this.transport.insert({ expectedOwnerId: owner, row });
      } catch {
        return { kind: "network" };
      }
      if (last.kind !== "serialization") return last;
    }
    return last;
  }

  private async readBackSafe(owner: string, clientSessionId: string): Promise<ReadBackResult> {
    try {
      return await this.transport.readBack({ expectedOwnerId: owner, clientSessionId });
    } catch {
      return { kind: "failed" };
    }
  }
}
