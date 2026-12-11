/**
 * Delivers queued Standard workouts to the server, one account at a time.
 *
 * Safety rules enforced here (each has a test in test/outbox-isolation.test.ts):
 *  1. A flush is always for ONE expected owner. It runs only while the live authenticated user IS that owner.
 *  2. The live user is re-read before EVERY entry. If it changed, the pass stops and nothing more is sent.
 *  3. The insert always uses the entry's own ownerId as user_id, never the current session's id. A session that is not
 *     that user is refused by the database (RLS) instead of silently re-owning the row.
 *  4. An entry is removed only after the server's own row for (user, session id) was read back as accepted or rejected.
 *     Network failures, rate limits, serialization failures, auth problems and unknown errors keep the entry.
 *  5. 23505 means "already submitted": the existing row is read and its status decides the outcome. No second insert.
 *  6. 40001 is retried a bounded number of times with a short delay; if it keeps failing the entry stays queued.
 *  7. Only ONE flush per owner runs at a time in this tab (concurrent callers share the running flush), and across
 *     tabs the optional lock runner serialises it. Neither is relied on for correctness: rule 5 covers a duplicate.
 *  8. The client never decides acceptance. `status` always comes from the database row.
 */
import { OutboxStore, type OutboxEntry } from "./outboxStore.ts";
import { classifySubmissionError, errorCodeFor, type ErrorCategory, type SubmissionError } from "./submissionErrors.ts";

/** The exact columns the F5 migration lets a client insert. Nothing else is ever sent. */
export interface SubmissionRow {
  user_id: string;
  client_session_id: string;
  exercise: "push_up";
  reps: number;
  duration_seconds: number;
  started_at: string;
  completed_at: string;
}

export interface ServerSubmission {
  status: "pending" | "accepted" | "rejected";
  rejection_reason: string | null;
}

export interface SubmissionApi {
  /** The id of the user the client is signed in as RIGHT NOW (from the session), or null when signed out. */
  currentUserId(): Promise<string | null>;
  insert(row: SubmissionRow): Promise<{ error: SubmissionError | null }>;
  /** Reads the server's row for this user and session id. `row: null` with no error means no such row. */
  readStatus(userId: string, clientSessionId: string): Promise<{ row: ServerSubmission | null; error: SubmissionError | null }>;
}

export interface ResolvedSubmission {
  ownerId: string;
  clientSessionId: string;
  status: "accepted" | "rejected";
  rejectionReason: string | null;
  /** True when the row already existed (a retry after an unconfirmed first attempt). */
  alreadySubmitted: boolean;
}

export type FlushStatus =
  | "done"            // every eligible entry was resolved
  | "signed_out"      // nobody is signed in: nothing was sent
  | "owner_mismatch"  // a different account is signed in: nothing of the owner's was sent
  | "stopped"         // a retryable problem ended the pass early; entries remain queued
  | "unavailable";    // the outbox storage could not be read

export interface FlushReport {
  status: FlushStatus;
  ownerId: string;
  resolved: ResolvedSubmission[];
  /** Entries of this owner still queued (including backing off) after the pass. */
  queued: number;
  /** Entries of this owner that a retry cannot fix and that need attention. */
  blocked: number;
  stoppedBy: ErrorCategory | "backoff" | "read_failed" | "identity" | null;
  /** True when this call joined a flush that was already running. */
  joined: boolean;
}

export type LockRunner = <T>(name: string, fn: () => Promise<T>) => Promise<T | "locked">;

/** Cross-tab lock via Web Locks. If another tab holds it, returns "locked" instead of waiting. No lock API: runs directly. */
export function webLockRunner(): LockRunner {
  return async (name, fn) => {
    const locks = (globalThis as { navigator?: { locks?: { request(n: string, o: { ifAvailable: boolean }, cb: (lock: unknown) => Promise<unknown>): Promise<unknown> } } }).navigator?.locks;
    if (!locks) return fn();
    const out = await locks.request(`fitness-arena:outbox-flush:${name}`, { ifAvailable: true }, async (lock) => (lock ? { ran: true as const, value: await fn() } : { ran: false as const }));
    const r = out as { ran: boolean; value?: unknown };
    return r.ran ? (r.value as never) : "locked";
  };
}

export interface FlusherOptions {
  store: OutboxStore;
  api: SubmissionApi;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  lock?: LockRunner;
  /** Total tries for one entry when the server answers 40001. */
  serializationTries?: number;
}

const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 3_600_000;

export function backoffMs(attemptsSoFar: number): number {
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.max(0, Math.min(attemptsSoFar, 20)));
}

export class OutboxFlusher {
  private readonly store: OutboxStore;
  private readonly api: SubmissionApi;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly lock: LockRunner | null;
  private readonly serializationTries: number;
  private readonly running = new Map<string, Promise<FlushReport>>();

  constructor(o: FlusherOptions) {
    this.store = o.store;
    this.api = o.api;
    this.now = o.now ?? (() => Date.now());
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.lock = o.lock ?? null;
    this.serializationTries = Math.max(1, o.serializationTries ?? 3);
  }

  /** Flush whoever is signed in now. Returns signed_out when nobody is. */
  async flushCurrent(opts: { force?: boolean } = {}): Promise<FlushReport | null> {
    const uid = await this.api.currentUserId();
    return uid ? this.flush(uid, opts) : null;
  }

  /**
   * Flush ONE owner's entries. `force` ignores retry back-off and retries blocked entries (a deliberate user action).
   * Concurrent calls for the same owner share one pass.
   */
  flush(expectedOwnerId: string, opts: { force?: boolean } = {}): Promise<FlushReport> {
    const owner = expectedOwnerId.toLowerCase();
    const existing = this.running.get(owner);
    if (existing) return existing.then((r) => ({ ...r, joined: true }));
    const p = (async () => {
      try {
        const run = () => this.pass(owner, opts.force === true);
        const out = this.lock ? await this.lock(owner, run) : await run();
        return out === "locked" ? this.report(owner, "stopped", [], null, "backoff") : out;
      } finally {
        this.running.delete(owner);
      }
    })();
    this.running.set(owner, p);
    return p;
  }

  private report(owner: string, status: FlushStatus, resolved: ResolvedSubmission[], _entry: OutboxEntry | null, stoppedBy: FlushReport["stoppedBy"]): FlushReport {
    const list = this.store.list(owner);
    return {
      status, ownerId: owner, resolved,
      queued: list.filter((e) => e.state === "queued").length,
      blocked: list.filter((e) => e.state === "blocked").length,
      stoppedBy, joined: false,
    };
  }

  private async liveIdentityOk(owner: string): Promise<"ok" | "signed_out" | "owner_mismatch"> {
    const uid = await this.api.currentUserId();
    if (!uid) return "signed_out";
    return uid.toLowerCase() === owner ? "ok" : "owner_mismatch";
  }

  private async pass(owner: string, force: boolean): Promise<FlushReport> {
    const resolved: ResolvedSubmission[] = [];
    if (this.store.status(owner) !== "ok") return this.report(owner, "unavailable", resolved, null, null);

    const first = await this.liveIdentityOk(owner);
    if (first !== "ok") return this.report(owner, first, resolved, null, "identity");

    for (const entry of this.store.list(owner)) {
      if (entry.ownerId !== owner) continue; // defence in depth: the store already filters this
      if (entry.state === "blocked" && !force) continue;
      if (!force && entry.nextAttemptAt !== null && Date.parse(entry.nextAttemptAt) > this.now()) {
        return this.report(owner, "stopped", resolved, entry, "backoff"); // keep order; do not hammer a failing server
      }

      const identity = await this.liveIdentityOk(owner);
      if (identity !== "ok") return this.report(owner, identity, resolved, entry, "identity");

      const outcome = await this.deliver(entry);
      if (outcome.kind === "resolved") {
        resolved.push(outcome.value);
        this.store.remove(owner, entry.clientSessionId); // only now: the server's row is confirmed
        continue;
      }
      if (outcome.kind === "blocked") {
        this.store.markAttempt(owner, entry.clientSessionId, { state: "blocked", nextAttemptAt: null, lastError: outcome.code });
        continue; // a retry cannot fix this entry, but it must not hold up the others
      }
      // Retryable: keep the entry, schedule the next automatic attempt, and stop this pass.
      const next = new Date(this.now() + backoffMs(entry.attempts)).toISOString();
      this.store.markAttempt(owner, entry.clientSessionId, { state: "queued", nextAttemptAt: next, lastError: outcome.code });
      return this.report(owner, "stopped", resolved, entry, outcome.category);
    }
    return this.report(owner, "done", resolved, null, null);
  }

  private async deliver(entry: OutboxEntry): Promise<
    | { kind: "resolved"; value: ResolvedSubmission }
    | { kind: "blocked"; code: string }
    | { kind: "retry"; category: ErrorCategory | "read_failed"; code: string }
  > {
    const row: SubmissionRow = {
      user_id: entry.ownerId, // the ORIGINAL owner, never the current session's id
      client_session_id: entry.clientSessionId,
      exercise: "push_up",
      reps: entry.reps,
      duration_seconds: entry.durationSeconds,
      started_at: entry.startedAt,
      completed_at: entry.completedAt,
    };

    let alreadySubmitted = false;
    for (let attempt = 1; ; attempt++) {
      let error: SubmissionError | null;
      try {
        ({ error } = await this.api.insert(row));
      } catch (e) {
        error = { message: e instanceof Error ? e.message : "network" };
      }
      if (!error) break;
      const category = classifySubmissionError(error);
      if (category === "duplicate") { alreadySubmitted = true; break; }
      if (category === "serialization" && attempt < this.serializationTries) {
        await this.sleep(100 * 2 ** (attempt - 1));
        continue;
      }
      const code = errorCodeFor(error, category);
      if (category === "permanent") return { kind: "blocked", code };
      return { kind: "retry", category, code };
    }

    // The INSERT ... RETURNING row still says "pending": the validator runs afterwards. Read the final decision.
    let read: Awaited<ReturnType<SubmissionApi["readStatus"]>>;
    try {
      read = await this.api.readStatus(entry.ownerId, entry.clientSessionId);
    } catch (e) {
      read = { row: null, error: { message: e instanceof Error ? e.message : "network" } };
    }
    if (read.error || !read.row) return { kind: "retry", category: "read_failed", code: "read_failed" };
    if (read.row.status === "pending") return { kind: "retry", category: "read_failed", code: "pending" };
    return {
      kind: "resolved",
      value: {
        ownerId: entry.ownerId, clientSessionId: entry.clientSessionId, status: read.row.status,
        rejectionReason: read.row.status === "rejected" ? read.row.rejection_reason : null, alreadySubmitted,
      },
    };
  }
}
