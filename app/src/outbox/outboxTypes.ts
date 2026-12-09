// Stage B1: account-bound Standard workout outbox. Types and injectable boundaries only.
// No Beta history, no Dashboard, no UI. Ownership is always derived from AuthProvider, never from callers.

export const OUTBOX_STORAGE_KEY = "fitness-arena:standard-outbox:v1";
export const OUTBOX_LOCK_NAME = "fitness-arena:standard-outbox";
export const OUTBOX_PER_ACCOUNT_CAP = 50;
export const OUTBOX_MAX_SERIALIZATION_ATTEMPTS = 3;
export const OUTBOX_LOCK_TIMEOUT_MS = 5000;

export const SERVER_STATUSES = ["pending", "accepted", "rejected"] as const;
export type ServerStatus = (typeof SERVER_STATUSES)[number];

/** Caller-supplied workout fields. Deliberately contains no owner. */
export interface WorkoutPayload {
  clientSessionId: string;
  reps: number;
  durationSeconds: number;
  startedAt: string;
  completedAt: string;
}

export interface OutboxEntry extends WorkoutPayload {
  id: string;
  /** Captured from AuthProvider at enqueue. Never rewritten. */
  ownerId: string;
  exercise: "push_up";
  attempts: number;
  state: "queued" | "sending";
  serverId: string | null;
  /** Exactly what the server returned. Never invented on the client. */
  serverStatus: ServerStatus | null;
  rejectionReason: string | null;
}

export type OutboxEntryView = Omit<OutboxEntry, "ownerId">;

export interface SubmissionRow {
  clientSessionId: string;
  exercise: "push_up";
  reps: number;
  durationSeconds: number;
  startedAt: string;
  completedAt: string;
}

export interface AuthProvider {
  /** The active authenticated user ID, or null when signed out or the session is unusable. */
  currentUserId(): Promise<string | null>;
}

export type InsertResult =
  | { kind: "stored"; serverId: string; serverStatus: ServerStatus | null; rejectionReason: string | null }
  | { kind: "duplicate" } // 23505
  | { kind: "rate-limited" } // P0001
  | { kind: "serialization" } // 40001
  | { kind: "network" }
  | { kind: "http-temp" }
  | { kind: "auth-missing" }
  | { kind: "owner-mismatch" };

export type ReadBackResult =
  | { kind: "found"; serverId: string; serverStatus: ServerStatus | null; rejectionReason: string | null }
  | { kind: "not-found" }
  | { kind: "failed" };

export interface SubmissionTransport {
  /** Must verify the live session user equals expectedOwnerId immediately before sending. RLS remains final. */
  insert(args: { expectedOwnerId: string; row: SubmissionRow }): Promise<InsertResult>;
  readBack(args: { expectedOwnerId: string; clientSessionId: string }): Promise<ReadBackResult>;
}

export interface StorageAdapter {
  get(key: string): string | null;
  /** Throws on quota or other failure. */
  set(key: string, value: string): void;
  remove(key: string): void;
}

export interface LockManager {
  /** False means cross-tab safe locking is unavailable. Mutations must then be disabled. */
  available(): boolean;
  /** acquired:false when the lock could not be obtained within timeoutMs. */
  withLock<T>(
    name: string,
    timeoutMs: number,
    fn: () => Promise<T>,
  ): Promise<{ acquired: true; value: T } | { acquired: false }>;
}

export type EnqueueResult =
  | { ok: true; id: string }
  | { ok: false; error: "signed-out" | "invalid" | "full" | "unavailable" | "busy" | "storage-error" };

export type RemoveResult =
  | { ok: true }
  | { ok: false; error: "signed-out" | "not-found" | "not-owner" | "unavailable" | "busy" | "storage-error" };

export interface SubmittedEntry {
  entryId: string;
  serverId: string;
  serverStatus: ServerStatus;
  rejectionReason: string | null;
}

export type FlushOutcome = "completed" | "stopped" | "unavailable" | "busy" | "signed-out" | "storage-error";

export interface FlushReport {
  outcome: FlushOutcome;
  submitted: SubmittedEntry[];
  /** Entries still queued for the active owner, or null when unknown. */
  remaining: number | null;
  stopReason: string | null;
}
