import { useEffect } from "react";
import { useOutboxState } from "../../data/outbox/useOutboxSync.ts";

/**
 * Shows how many of this account's Standard workouts are still waiting to be sent, and reports when the server
 * confirmed some, so the Dashboard can reload. It is presentation only: it reads nothing but the signed-in user's own
 * queue, and nothing it shows counts toward any statistic.
 */
export function SyncNotice({ userId, onConfirmed }: { userId: string; onConfirmed: (version: number) => void }) {
  const sync = useOutboxState(userId);
  useEffect(() => {
    if (sync.confirmedVersion > 0) onConfirmed(sync.confirmedVersion);
  }, [sync.confirmedVersion, onConfirmed]);
  if (sync.queued === 0 && sync.blocked === 0) return null;
  return (
    <p role="status" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-energy/40 bg-energy/10 px-4 py-2.5 text-sm text-energy">
      <span>
        {sync.queued > 0 && `${sync.queued} ${sync.queued === 1 ? "workout is" : "workouts are"} waiting to be sent. `}
        {sync.blocked > 0 && `${sync.blocked} could not be sent. `}
        They do not count until the server accepts them.
      </span>
      <button type="button" onClick={sync.retryNow} disabled={sync.syncing} className="font-semibold underline underline-offset-2 disabled:opacity-60">
        {sync.syncing ? "Sending…" : "Retry now"}
      </button>
    </p>
  );
}
