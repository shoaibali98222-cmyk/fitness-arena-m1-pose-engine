import type { HistoryItem, Outcome } from "../../multiplayer/protocol.ts";
import type { Banner } from "../../multiplayer/reducer.ts";

const button = "rounded-xl px-6 py-3 text-base font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50";
const primary = `${button} bg-[var(--mp-accent)] text-[var(--mp-accent-ink)] hover:opacity-90`;
const secondary = `${button} border border-[var(--mp-line)] bg-[var(--mp-surface)] text-[var(--mp-ink)] hover:bg-[var(--mp-raised)]`;

const OUTCOME_LABEL: Record<Outcome, string> = {
  win: "Won",
  loss: "Lost",
  draw: "Draw",
  void: "Void",
  cancelled: "Cancelled",
};

export function LobbyPanel({ onStart, busy }: { onStart: () => void; busy: boolean }) {
  return (
    <section aria-label="Quick Play" className="space-y-6">
      <div className="rounded-xl border border-[var(--mp-line)] bg-[var(--mp-surface)] p-6 sm:p-8">
        <p className="text-xs font-semibold uppercase tracking-wide text-[var(--mp-muted)]">Multiplayer</p>
        <h2 className="mt-2 text-2xl font-bold">Quick Play</h2>
        <p className="mt-2 max-w-prose text-sm text-[var(--mp-muted)]">
          A one-minute push-up race against another player. You are matched automatically. Matches are casual and unrated:
          no XP, rewards or rating changes. Your camera counts your push-ups on your device. Counts are self-reported: the server cannot verify them.
        </p>
        <div className="mt-6">
          <button type="button" className={`${primary} w-full sm:w-auto`} onClick={onStart} disabled={busy}>
            Start Playing
          </button>
        </div>
      </div>
    </section>
  );
}

export function SearchingPanel({ secondsLeft, onCancel, busy }: { secondsLeft: number | null; onCancel: () => void; busy: boolean }) {
  return (
    <section aria-label="Searching for an opponent" className="rounded-xl border border-[var(--mp-line)] bg-[var(--mp-surface)] p-6 text-center">
      <p className="text-xs font-semibold uppercase tracking-wide text-[var(--mp-muted)]">Quick Play</p>
      <h2 className="mt-2 text-xl font-semibold">Waiting for an opponent…</h2>
      <p className="mt-1 text-sm text-[var(--mp-muted)]">
        {secondsLeft === null ? "Searching…" : `Search ends in ${secondsLeft} s.`}
      </p>
      <div className="mt-6">
        <button type="button" className={`${secondary} w-full sm:w-auto`} onClick={onCancel} disabled={busy}>Cancel search</button>
      </div>
    </section>
  );
}

export function NoOpponentPanel({ onRetry, busy }: { onRetry: () => void; busy: boolean }) {
  return (
    <section aria-label="No opponent found" className="rounded-xl border border-[var(--mp-line)] bg-[var(--mp-surface)] p-6 text-center">
      <h2 className="text-xl font-semibold">No opponent found</h2>
      <p className="mt-1 text-sm text-[var(--mp-muted)]">No one joined the queue within 60 seconds. Try again when another player is searching.</p>
      <div className="mt-6">
        <button type="button" className={`${primary} w-full sm:w-auto`} onClick={onRetry} disabled={busy}>Try again</button>
      </div>
    </section>
  );
}

export function HistoryList({ items, error }: { items: HistoryItem[] | null; error: string | null }) {
  return (
    <section aria-label="Match history" className="rounded-xl border border-[var(--mp-line)] bg-[var(--mp-surface)] p-5">
      <h3 className="text-sm font-semibold">Recent matches</h3>
      {error && <p role="alert" className="mt-2 text-sm text-[var(--mp-danger)]">{error}</p>}
      {!error && items === null && <p aria-busy="true" className="mt-2 text-sm text-[var(--mp-muted)]">Loading…</p>}
      {!error && items !== null && items.length === 0 && <p className="mt-2 text-sm text-[var(--mp-muted)]">No matches yet.</p>}
      {!error && items !== null && items.length > 0 && (
        <ul className="mt-3 divide-y divide-[var(--mp-line)]">
          {items.map((m) => (
            <li key={m.matchId} className="flex items-center justify-between gap-3 py-3 text-sm">
              <span className="text-[var(--mp-muted)]">{new Date(m.createdAt).toLocaleDateString()}</span>
              {m.source && <span data-testid="history-source" className="text-xs text-[var(--mp-muted)]">{m.source === "challenge" ? "Friend" : "Quick Play"}</span>}
              <span className="font-semibold">{m.outcome ? OUTCOME_LABEL[m.outcome] : "In progress"}</span>
              <span className="tabular-nums text-[var(--mp-muted)]">{m.myReps ?? "–"} reps</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function StatusBanner({ banner }: { banner: Banner }) {
  if (!banner) return null;
  if (banner.kind === "reconnecting") {
    return <div role="status" className="rounded-xl border border-[var(--mp-warning)] bg-[var(--mp-surface)] px-4 py-3 text-sm text-[var(--mp-warning)]">Reconnecting… your match is still saved. We will retry automatically.</div>;
  }
  if (banner.kind === "rate_limited") {
    return <div role="status" className="rounded-xl border border-[var(--mp-warning)] bg-[var(--mp-surface)] px-4 py-3 text-sm text-[var(--mp-warning)]">Too many requests. Try again in {banner.seconds} s.</div>;
  }
  return <div role="alert" className="rounded-xl border border-[var(--mp-danger)] bg-[var(--mp-surface)] px-4 py-3 text-sm text-[var(--mp-danger)]">{banner.message}</div>;
}
