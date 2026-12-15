import { sharedBarSplit } from "../../multiplayer/match-logic.ts";

interface Props {
  opponentName: string;
  /** The caller's ACCEPTED score, or null when there is no accepted score yet. */
  youReps: number | null;
  /** The opponent's ACCEPTED score. The server reveals it only once the match is decided. */
  opponentReps: number | null;
  /** True while accepted scores are not yet known for both players. The bar then shows no split. */
  pending: boolean;
  pendingText: string;
}

/**
 * ONE horizontal bar for both players. The full width is 100%. Each player's section is proportional to their accepted
 * push-up score. Equal scores, and zero against zero, split 50/50. The leader is named in words, not only by colour.
 */
export function SharedScoreBar({ opponentName, youReps, opponentReps, pending, pendingText }: Props) {
  const split = !pending && youReps !== null && opponentReps !== null ? sharedBarSplit(youReps, opponentReps) : null;
  const youPct = split ? split.youPct : 50;
  const opponentPct = split ? split.opponentPct : 50;
  const leaderText = split === null
    ? null
    : split.leader === "level"
      ? "Level"
      : split.leader === "you"
        ? "You lead"
        : `${opponentName} leads`;

  return (
    <section aria-label="Shared score bar" className="w-full">
      <div className="flex items-end justify-between gap-3 text-sm">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--mp-muted)]">You</p>
          <p data-testid="you-count" className="mt-0.5 text-2xl font-bold tabular-nums text-[var(--mp-you)]">
            {youReps ?? "–"}
          </p>
        </div>
        <div className="text-right">
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--mp-muted)]">{opponentName}</p>
          <p data-testid="opponent-count" className="mt-0.5 text-2xl font-bold tabular-nums text-[var(--mp-ink)]">
            {opponentReps ?? "–"}
          </p>
        </div>
      </div>

      <div
        role="img"
        aria-label={split
          ? `You ${split.youPct.toFixed(2)}%, ${opponentName} ${split.opponentPct.toFixed(2)}%`
          : "Accepted scores not yet known"}
        className={`mt-3 flex h-4 w-full overflow-hidden rounded-full border border-[var(--mp-line)] ${pending ? "mp-pending" : "bg-[var(--mp-raised)]"}`}
      >
        <div
          data-testid="bar-you"
          className="mp-bar-you h-full bg-[var(--mp-you)]"
          style={{ width: `${youPct}%` }}
        />
        <div
          data-testid="bar-opponent"
          className="mp-bar-opponent h-full bg-[var(--mp-opponent)]"
          style={{ width: `${opponentPct}%` }}
        />
      </div>

      <div className="mt-2 flex items-center justify-between text-xs text-[var(--mp-muted)]">
        {pending ? (
          <span>{pendingText}</span>
        ) : (
          <span data-testid="leader" className="font-semibold text-[var(--mp-ink)]">{leaderText}</span>
        )}
        {split && <span className="tabular-nums">{split.youPct.toFixed(2)}% / {split.opponentPct.toFixed(2)}%</span>}
      </div>
    </section>
  );
}
