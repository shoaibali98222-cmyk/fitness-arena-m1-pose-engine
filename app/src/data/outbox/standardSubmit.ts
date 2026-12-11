/**
 * Standard workout submission. The only way a Standard workout reaches the server from the app:
 *   1. validate and QUEUE it in the owner's outbox (durable, survives a refresh),
 *   2. flush that owner's outbox,
 *   3. report only what the server confirmed.
 *
 * The client never decides "accepted". `accepted` and `rejected` are read back from the database row after the
 * Stage A validator ran. Anything else is "queued", which grants nothing.
 */
import { MemoryOutboxStorage, OutboxStore, type NewEntry } from "./outboxStore.ts";
import { OutboxFlusher, type FlushReport, type SubmissionApi } from "./outboxFlush.ts";
import { isUuid } from "./ids.ts";

export interface StandardWorkoutInput {
  /** The authenticated user captured when the workout was CREATED. */
  ownerId: string;
  /** The workout's stable UUID, generated when the attempt began. */
  clientSessionId: string;
  reps: number;
  /** Final active time in ms (calibration and pauses excluded). */
  activeMs: number;
  /** Real wall-clock start and completion, ISO. */
  startedAt: string;
  completedAt: string;
}

export type QueueFailure = "invalid" | "not_configured" | "storage_unavailable" | "storage_full" | "storage_unreadable" | "write_failed";

export type StandardOutcome =
  | { kind: "accepted"; persisted: boolean }
  | { kind: "rejected"; reason: string | null; persisted: boolean }
  /** Safely stored, not yet confirmed by the server. Grants nothing. */
  | { kind: "queued"; why: "signed_out" | "other_account" | "retry_later" | "blocked" | "storage_error" }
  /** Neither stored nor accepted by the server. The workout is lost unless the user does it again. */
  | { kind: "not_saved"; reason: QueueFailure };

/** Builds the queue entry. Pure. Returns null for a workout that must not be submitted. */
export function toOutboxEntry(input: StandardWorkoutInput): NewEntry | null {
  if (!isUuid(input.ownerId) || !isUuid(input.clientSessionId)) return null;
  if (!Number.isInteger(input.reps) || input.reps < 1 || input.reps > 100_000) return null;
  if (!Number.isFinite(input.activeMs) || input.activeMs < 0) return null;
  const s = Date.parse(input.startedAt), c = Date.parse(input.completedAt);
  if (Number.isNaN(s) || Number.isNaN(c) || c < s) return null;
  return {
    ownerId: input.ownerId.toLowerCase(),
    clientSessionId: input.clientSessionId.toLowerCase(),
    reps: input.reps,
    // The database requires > 0. A sub-second total rounds up to 1 and is then judged (and rejected) by the server.
    durationSeconds: Math.max(1, Math.round(input.activeMs / 1000)),
    startedAt: new Date(s).toISOString(),
    completedAt: new Date(c).toISOString(),
    createdAt: new Date(c).toISOString(),
  };
}

function failureFrom(reason: string): QueueFailure {
  switch (reason) {
    case "full": return "storage_full";
    case "unavailable": return "storage_unavailable";
    case "corrupt":
    case "unsupported": return "storage_unreadable";
    case "write_failed": return "write_failed";
    default: return "invalid";
  }
}

function outcomeFor(report: FlushReport, sessionId: string, persisted: boolean): StandardOutcome {
  const hit = report.resolved.find((r) => r.clientSessionId === sessionId);
  if (hit) return hit.status === "accepted" ? { kind: "accepted", persisted } : { kind: "rejected", reason: hit.rejectionReason, persisted };
  if (report.status === "signed_out") return { kind: "queued", why: "signed_out" };
  if (report.status === "owner_mismatch") return { kind: "queued", why: "other_account" };
  if (report.status === "unavailable") return { kind: "queued", why: "storage_error" };
  return { kind: "queued", why: report.blocked > 0 && report.queued === 0 ? "blocked" : "retry_later" };
}

export interface SubmitterDeps {
  store: OutboxStore;
  flusher: OutboxFlusher;
  api: SubmissionApi;
}

export class StandardSubmitter {
  private readonly deps: SubmitterDeps;
  constructor(deps: SubmitterDeps) {
    this.deps = deps;
  }

  async submit(input: StandardWorkoutInput): Promise<StandardOutcome> {
    const entry = toOutboxEntry(input);
    if (!entry) return { kind: "not_saved", reason: "invalid" };

    const queued = this.deps.store.enqueue(entry);
    if (queued.ok) {
      const report = await this.deps.flusher.flush(entry.ownerId, { force: true });
      return outcomeFor(report, entry.clientSessionId, true);
    }

    // The durable outbox could not take it. One best-effort send through a throw-away in-memory outbox, so a user
    // with unusable storage but a working connection is not punished. Nothing survives a refresh in this path.
    if (queued.reason === "invalid_entry" || queued.reason === "invalid_owner") return { kind: "not_saved", reason: "invalid" };
    const volatile = new OutboxStore(new MemoryOutboxStorage());
    volatile.enqueue(entry);
    const report = await new OutboxFlusher({ store: volatile, api: this.deps.api }).flush(entry.ownerId, { force: true });
    const out = outcomeFor(report, entry.clientSessionId, false);
    return out.kind === "queued" ? { kind: "not_saved", reason: failureFrom(queued.reason) } : out;
  }
}
