// Test doubles for the Stage B1 outbox. Local only; nothing here touches Supabase or a browser.
import { Outbox } from "../app/src/outbox/outbox.ts";
import {
  OUTBOX_STORAGE_KEY,
  type AuthProvider, type InsertResult, type LockManager, type ReadBackResult,
  type ServerStatus, type StorageAdapter, type SubmissionRow, type SubmissionTransport, type WorkoutPayload,
} from "../app/src/outbox/outboxTypes.ts";

export const USER_A = "11111111-1111-4111-8111-111111111111";
export const USER_B = "22222222-2222-4222-8222-222222222222";
export const sessionId = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let seq = 0;
export function payload(): WorkoutPayload {
  seq += 1;
  return {
    clientSessionId: sessionId(seq + 1000),
    reps: 10,
    durationSeconds: 30,
    startedAt: "2026-12-01T10:00:00.000Z",
    completedAt: "2026-12-01T10:00:30.000Z",
  };
}

export class FakeAuth implements AuthProvider {
  user: string | null;
  constructor(user: string | null) {
    this.user = user;
  }
  async currentUserId(): Promise<string | null> {
    return this.user;
  }
}

export class FakeStorage implements StorageAdapter {
  data = new Map<string, string>();
  failSet = false;
  get(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  set(key: string, value: string): void {
    if (this.failSet) throw new Error("QuotaExceededError");
    this.data.set(key, value);
  }
  remove(key: string): void {
    this.data.delete(key);
  }
}

/** Real overlap semantics: waiters queue per lock name, and acquisition times out like Web Locks with a timeout. */
export class FakeLocks implements LockManager {
  enabled = true;
  holders = 0;
  peak = 0;
  contended = 0;
  private tails = new Map<string, Promise<void>>();
  available(): boolean {
    return this.enabled;
  }
  private waiting = 0;
  async withLock<T>(name: string, timeoutMs: number, fn: () => Promise<T>) {
    if (this.waiting > 0) this.contended += 1;
    this.waiting += 1;
    try {
      return await this.acquireAndRun(name, timeoutMs, fn);
    } finally {
      this.waiting -= 1;
    }
  }
  private async acquireAndRun<T>(name: string, timeoutMs: number, fn: () => Promise<T>) {
    const prev = this.tails.get(name) ?? Promise.resolve();
    let release: () => void = () => {};
    const mine = new Promise<void>((r) => {
      release = r;
    });
    this.tails.set(name, prev.then(() => mine));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<boolean>((r) => {
      timer = setTimeout(() => r(false), timeoutMs);
    });
    const got = await Promise.race([prev.then(() => true), timedOut]);
    clearTimeout(timer);
    if (!got) {
      release();
      return { acquired: false as const };
    }
    this.holders += 1;
    this.peak = Math.max(this.peak, this.holders);
    try {
      return { acquired: true as const, value: await fn() };
    } finally {
      this.holders -= 1;
      release();
    }
  }
}

export type Step = InsertResult | { commit: true; result: InsertResult };

export interface ServerRow {
  id: string;
  ownerId: string;
  clientSessionId: string;
  status: ServerStatus;
  rejectionReason: string | null;
}

/** Simulated server. Enforces the (owner, session) unique constraint and the live-session owner check. */
export class FakeServer implements SubmissionTransport {
  rows: ServerRow[] = [];
  calls: { owner: string; sessionId: string; userAtCall: string | null }[] = [];
  steps: Step[] = [];
  readBackSteps: ReadBackResult[] = [];
  defaultStatus: ServerStatus = "pending";
  delayMs = 0;
  beforeInsert: (() => void) | null = null;
  afterInsert: (() => void) | null = null;
  private n = 0;
  private readonly auth: FakeAuth;
  constructor(auth: FakeAuth) {
    this.auth = auth;
  }

  seed(owner: string, sessionIdValue: string, status: ServerStatus, reason: string | null = null): void {
    this.rows.push({ id: `srv-${++this.n}`, ownerId: owner, clientSessionId: sessionIdValue, status, rejectionReason: reason });
  }

  rowsFor(owner: string): ServerRow[] {
    return this.rows.filter((r) => r.ownerId === owner);
  }

  private realInsert(owner: string, row: SubmissionRow): InsertResult {
    const existing = this.rows.find((r) => r.ownerId === owner && r.clientSessionId === row.clientSessionId);
    if (existing) return { kind: "duplicate" };
    const created: ServerRow = { id: `srv-${++this.n}`, ownerId: owner, clientSessionId: row.clientSessionId, status: this.defaultStatus, rejectionReason: null };
    this.rows.push(created);
    return { kind: "stored", serverId: created.id, serverStatus: created.status, rejectionReason: null };
  }

  async insert({ expectedOwnerId, row }: { expectedOwnerId: string; row: SubmissionRow }): Promise<InsertResult> {
    this.calls.push({ owner: expectedOwnerId, sessionId: row.clientSessionId, userAtCall: this.auth.user });
    this.beforeInsert?.();
    if (this.delayMs) await sleep(this.delayMs);
    const user = this.auth.user;
    if (!user) return { kind: "auth-missing" };
    if (user !== expectedOwnerId) return { kind: "owner-mismatch" };
    const step = this.steps.shift();
    let result: InsertResult;
    if (step === undefined) result = this.realInsert(expectedOwnerId, row);
    else if ("commit" in step) {
      this.realInsert(expectedOwnerId, row);
      result = step.result;
    } else result = step;
    this.afterInsert?.();
    return result;
  }

  async readBack({ expectedOwnerId, clientSessionId }: { expectedOwnerId: string; clientSessionId: string }): Promise<ReadBackResult> {
    const user = this.auth.user;
    if (!user || user !== expectedOwnerId) return { kind: "failed" };
    const step = this.readBackSteps.shift();
    if (step) return step;
    const row = this.rows.find((r) => r.ownerId === expectedOwnerId && r.clientSessionId === clientSessionId);
    if (!row) return { kind: "not-found" };
    return { kind: "found", serverId: row.id, serverStatus: row.status, rejectionReason: row.rejectionReason };
  }
}

export function rig(opts: { user?: string | null; cap?: number; lockTimeoutMs?: number } = {}) {
  const auth = new FakeAuth(opts.user === undefined ? USER_A : opts.user);
  const storage = new FakeStorage();
  const locks = new FakeLocks();
  const server = new FakeServer(auth);
  let n = 0;
  const newId = () => `entry-${++n}`;
  const tab = (o: { lockTimeoutMs?: number } = {}) =>
    new Outbox({ auth, transport: server, storage, locks, newId, cap: opts.cap, lockTimeoutMs: o.lockTimeoutMs ?? opts.lockTimeoutMs });
  return { auth, storage, locks, server, outbox: tab(), tab };
}

export const raw = (s: FakeStorage): string | null => s.data.get(OUTBOX_STORAGE_KEY) ?? null;
export const parsed = (s: FakeStorage): { entries: any[]; quarantine: unknown[] } => JSON.parse(raw(s) ?? '{"v":1,"entries":[],"quarantine":[]}');
