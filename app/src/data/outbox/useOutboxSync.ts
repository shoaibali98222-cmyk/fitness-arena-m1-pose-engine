import { useEffect, useSyncExternalStore } from "react";
import { EMPTY_SYNC, getOutboxSync, syncFor, type SyncState } from "./outboxSync.ts";

const noopSubscribe = () => () => {};
const emptySnapshot = () => EMPTY_SYNC;
const RETRY_EVERY_MS = 60_000;

/**
 * Runs the outbox for the signed-in user (mount it once, high in the tree). It flushes on sign-in, when the browser
 * comes back online, when the tab becomes visible, and once a minute; automatic flushes respect each entry's back-off.
 */
export function useOutboxSyncRunner(userId: string | null): void {
  useEffect(() => {
    const sync = getOutboxSync();
    if (!sync) return;
    if (!userId) { sync.stop(); return; }
    sync.start(userId);
    const kick = () => { void sync.run(false); };
    const onVisible = () => { if (document.visibilityState === "visible") kick(); };
    window.addEventListener("online", kick);
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(kick, RETRY_EVERY_MS);
    return () => {
      window.removeEventListener("online", kick);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
      sync.stop();
    };
  }, [userId]);
}

/** The outbox state for `userId` only. Anything belonging to another account reads as empty. */
export function useOutboxState(userId: string | null): SyncState & { retryNow: () => void } {
  const sync = getOutboxSync();
  const state = useSyncExternalStore(sync ? sync.subscribe : noopSubscribe, sync ? sync.getSnapshot : emptySnapshot, emptySnapshot);
  return { ...syncFor(state, userId), retryNow: () => { if (sync) void sync.run(true); } };
}
