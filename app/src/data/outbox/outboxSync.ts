/**
 * Keeps the signed-in user's outbox flowing, and exposes its state to the UI.
 *
 * Account scoping: the published state is tagged with the owner it describes. A reader that asks for another owner
 * (or for nobody) gets an empty state, so nothing about account A can appear while B is signed in. Stopping the sync
 * (sign-out or account change) clears the published state immediately; the entries themselves stay in storage under
 * their owner and are touched again only when that owner signs in.
 */
import { getOutboxRuntime } from "./outboxRuntime.ts";
import type { OutboxFlusher, FlushReport } from "./outboxFlush.ts";
import type { OutboxStore } from "./outboxStore.ts";

export interface SyncState {
  ownerId: string | null;
  queued: number;
  blocked: number;
  syncing: boolean;
  /** Increases whenever a flush confirmed at least one submission, so data views know to reload. */
  confirmedVersion: number;
}

export const EMPTY_SYNC: SyncState = { ownerId: null, queued: 0, blocked: 0, syncing: false, confirmedVersion: 0 };

/** What a reader for `userId` may see. */
export function syncFor(state: SyncState, userId: string | null): SyncState {
  return userId !== null && state.ownerId === userId ? state : EMPTY_SYNC;
}

export class OutboxSync {
  private state: SyncState = EMPTY_SYNC;
  private readonly listeners = new Set<() => void>();
  private owner: string | null = null;
  private version = 0;
  private generation = 0;
  private readonly store: OutboxStore;
  private readonly flusher: OutboxFlusher;

  constructor(store: OutboxStore, flusher: OutboxFlusher) {
    this.store = store;
    this.flusher = flusher;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  getSnapshot = (): SyncState => this.state;

  private publish(next: SyncState) {
    this.state = next;
    for (const l of this.listeners) l();
  }

  private counts(owner: string, syncing: boolean): SyncState {
    const list = this.store.list(owner);
    return {
      ownerId: owner, syncing,
      queued: list.filter((e) => e.state === "queued").length,
      blocked: list.filter((e) => e.state === "blocked").length,
      confirmedVersion: this.version,
    };
  }

  /** Begin syncing for ONE user. Switching users stops the previous one first and clears its published state. */
  start(ownerId: string): void {
    if (this.owner === ownerId) return;
    this.stop();
    this.owner = ownerId;
    this.publish(this.counts(ownerId, false));
    void this.run(false);
  }

  /** Sign-out or account change: forget the published state. Stored entries are not touched. */
  stop(): void {
    this.generation++;
    this.owner = null;
    this.publish(EMPTY_SYNC);
  }

  /** Flush now. `force` is a deliberate user retry. */
  async run(force: boolean): Promise<FlushReport | null> {
    const owner = this.owner;
    if (!owner) return null;
    const gen = this.generation;
    this.publish(this.counts(owner, true));
    let report: FlushReport | null = null;
    try {
      report = await this.flusher.flush(owner, { force });
    } catch {
      report = null;
    }
    if (gen !== this.generation || this.owner !== owner) return report; // the account changed meanwhile: publish nothing
    if (report && report.resolved.length > 0) this.version++;
    this.publish(this.counts(owner, false));
    return report;
  }
}

let shared: OutboxSync | null | undefined;
export function getOutboxSync(): OutboxSync | null {
  if (shared !== undefined) return shared;
  const rt = getOutboxRuntime();
  return (shared = rt ? new OutboxSync(rt.store, rt.flusher) : null);
}
