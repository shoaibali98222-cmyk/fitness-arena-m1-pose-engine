/**
 * Test doubles for the outbox. FakeServer mimics the parts of the staging database that matter here:
 *  - RLS: an insert is refused (42501) unless row.user_id equals the signed-in user; reads only see own rows;
 *  - unique (user_id, client_session_id) -> 23505;
 *  - the Stage A validator decides the status AFTER the insert (the row is never "pending" when read back, unless forced);
 *  - injectable failures, including "committed but the response was lost".
 * Every insert attempt is recorded with the identity it was sent under (`authUser`), so tests can assert that no
 * entry was ever submitted under another account's session.
 */
import type { ServerSubmission, SubmissionApi, SubmissionRow } from "../app/src/data/outbox/outboxFlush.ts";
import type { OutboxStorage } from "../app/src/data/outbox/outboxStore.ts";
import type { SubmissionError } from "../app/src/data/outbox/submissionErrors.ts";

export const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const sid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export class FakeStorage implements OutboxStorage {
  readonly map = new Map<string, string>();
  failWrites = false;
  getItem(k: string) { return this.map.has(k) ? (this.map.get(k) as string) : null; }
  setItem(k: string, v: string) { if (this.failWrites) throw new DOMException("full", "QuotaExceededError"); this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}

interface Row extends SubmissionRow { status: "pending" | "accepted" | "rejected"; rejection_reason: string | null }
type Fault = { when: (row: SubmissionRow) => boolean; error: SubmissionError | null; commit?: boolean; times: number };

export class FakeServer {
  /** The user the client is signed in as right now. */
  sessionUser: string | null = null;
  readonly rows: Row[] = [];
  readonly attempts: Array<{ row: SubmissionRow; authUser: string | null }> = [];
  offline = false;
  readFails = false;
  forcePending = false;
  /** Rejects rows by predicate, the way the Stage A validator would. */
  rejectIf: (row: SubmissionRow) => string | null = () => null;
  private faults: Fault[] = [];
  /** Number of event-loop turns an insert takes, so concurrent calls genuinely interleave. */
  latency = 3;
  /** Called after an insert has been recorded in `attempts` and before it completes. */
  onInsertStart: (() => void) | null = null;
  /** Called after a status read completed (so the first entry is fully resolved). */
  onReadDone: (() => void) | null = null;

  fail(error: SubmissionError | null, opts: { times?: number; commit?: boolean; when?: (r: SubmissionRow) => boolean } = {}) {
    this.faults.push({ error, times: opts.times ?? 1, commit: opts.commit, when: opts.when ?? (() => true) });
  }
  clearFaults() { this.faults = []; }

  private async tick() { for (let i = 0; i < this.latency; i++) await Promise.resolve(); }

  readonly api: SubmissionApi = {
    currentUserId: async () => this.sessionUser,

    insert: async (row) => {
      const authUser = this.sessionUser;
      this.attempts.push({ row: { ...row }, authUser });
      this.onInsertStart?.();
      await this.tick();
      if (this.offline) return { error: { message: "TypeError: Failed to fetch" } };
      const fault = this.faults.find((f) => f.times > 0 && f.when(row));
      if (fault) {
        fault.times--;
        if (fault.commit) this.commit(row, authUser); // committed, but the client never hears about it
        return { error: fault.error };
      }
      if (authUser !== row.user_id) return { error: { code: "42501", message: "new row violates row-level security policy" } };
      if (this.rows.some((r) => r.user_id === row.user_id && r.client_session_id === row.client_session_id)) {
        return { error: { code: "23505", message: "duplicate key value" } };
      }
      this.commit(row, authUser);
      return { error: null };
    },

    readStatus: async (userId, clientSessionId) => {
      await this.tick();
      if (this.offline || this.readFails) return { row: null, error: { message: "Failed to fetch" } };
      if (this.sessionUser !== userId) return { row: null, error: null }; // RLS hides other users' rows
      const r = this.rows.find((x) => x.user_id === userId && x.client_session_id === clientSessionId);
      if (!r) return { row: null, error: null };
      const row: ServerSubmission = { status: this.forcePending ? "pending" : r.status, rejection_reason: r.rejection_reason };
      queueMicrotask(() => this.onReadDone?.());
      return { row, error: null };
    },
  };

  private commit(row: SubmissionRow, authUser: string | null) {
    if (authUser !== row.user_id) return;
    if (this.rows.some((r) => r.user_id === row.user_id && r.client_session_id === row.client_session_id)) return;
    const reason = this.rejectIf(row);
    this.rows.push({ ...row, status: reason ? "rejected" : "accepted", rejection_reason: reason });
  }

  rowsOf(user: string) { return this.rows.filter((r) => r.user_id === user); }
}

/** A flusher rig over shared storage. A fresh rig over the SAME storage models a browser refresh. */
import { OutboxStore } from "../app/src/data/outbox/outboxStore.ts";
import { OutboxFlusher, type LockRunner } from "../app/src/data/outbox/outboxFlush.ts";
import { StandardSubmitter, type StandardWorkoutInput } from "../app/src/data/outbox/standardSubmit.ts";

export function rig(server: FakeServer, storage: FakeStorage, opts: { now?: () => number; lock?: LockRunner } = {}) {
  const sleeps: number[] = [];
  const store = new OutboxStore(storage);
  const flusher = new OutboxFlusher({
    store, api: server.api, now: opts.now ?? (() => Date.parse("2026-12-10T12:00:00Z")), lock: opts.lock,
    sleep: async (ms) => { sleeps.push(ms); },
  });
  const submitter = new StandardSubmitter({ store, flusher, api: server.api });
  return { store, flusher, submitter, sleeps };
}

export function workout(owner: string, n: number, over: Partial<StandardWorkoutInput> = {}): StandardWorkoutInput {
  return {
    ownerId: owner, clientSessionId: sid(n), reps: 12, activeMs: 40_000,
    startedAt: `2026-12-10T10:${String(n % 50).padStart(2, "0")}:00.000Z`, completedAt: `2026-12-10T10:${String(n % 50).padStart(2, "0")}:45.000Z`, ...over,
  };
}
