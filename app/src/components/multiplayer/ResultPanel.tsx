import type { MatchView } from "../../multiplayer/protocol.ts";
import { SharedScoreBar } from "./SharedScoreBar.tsx";
import { TestModeBadge } from "./TestModeBadge.tsx";

interface Props {
  match: MatchView;
  onPlayAgain: () => void;
  onBack: () => void;
  busy: boolean;
}

const button = "rounded-xl px-5 py-3 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50";

function headlineOf(match: MatchView): { title: string; note: string | null } {
  const r = match.result;
  if (!r) return { title: "Result pending", note: null };
  switch (r.outcome) {
    case "win":
      if (r.endReason === "forfeit") return { title: "You won", note: `${match.opponentName} left the match, so you win by forfeit.` };
      return { title: "You won", note: null };
    case "loss":
      if (match.me.forfeited) return { title: "You lost", note: "You left the match, so it counts as a forfeit." };
      return { title: "You lost", note: null };
    case "draw":
      return { title: "Draw", note: "Both players recorded the same number of push-ups." };
    case "void":
      return { title: "Match void", note: "Neither player submitted a score before the deadline." };
    case "cancelled":
      return { title: "Match cancelled", note: "The match ended before the race started. No result was recorded." };
  }
}

/**
 * The final result. Every number is an ACCEPTED server value. The shared bar animates to the final split only now,
 * because the opponent's score is revealed by the server only after the match is decided.
 */
export function ResultPanel({ match, onPlayAgain, onBack, busy }: Props) {
  const { title, note } = headlineOf(match);
  const r = match.result;
  const scored = r !== null && r.outcome !== "void" && r.outcome !== "cancelled";
  const youReps = scored ? match.me.reps : null;
  const opponentReps = scored && r ? r.opponentReps : null;
  const pending = !(youReps !== null && opponentReps !== null);

  const isFriendMatch = match.source === "challenge";
  const tone = r?.outcome === "win" ? "text-[var(--mp-you)]" : r?.outcome === "loss" ? "text-[var(--mp-danger)]" : "text-[var(--mp-ink)]";

  return (
    <section aria-label="Match result" className="space-y-6">
      <div className="rounded-xl border border-[var(--mp-line)] bg-[var(--mp-surface)] p-6 text-center" data-testid="result-headline">
        <TestModeBadge />
        <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-[var(--mp-muted)]">{isFriendMatch ? "Friend match" : "Casual match"} · not ranked · client-reported counts</p>
        <h2 className={`mt-2 text-3xl font-bold ${tone}`}>{title}</h2>
        {note && <p className="mt-2 text-sm text-[var(--mp-muted)]">{note}</p>}
      </div>

      <div className="rounded-xl border border-[var(--mp-line)] bg-[var(--mp-surface)] p-6">
        <SharedScoreBar
          opponentName={match.opponentName}
          youReps={youReps}
          opponentReps={opponentReps}
          pending={pending}
          pendingText={pending ? "No accepted scores to compare for this match." : ""}
        />
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:justify-center">
        {isFriendMatch ? (
          <button type="button" className={`${button} bg-[var(--mp-accent)] text-[var(--mp-accent-ink)] hover:opacity-90 w-full sm:w-auto`} onClick={onBack}>
            Back to Multiplayer
          </button>
        ) : (
          <>
            <button type="button" className={`${button} bg-[var(--mp-accent)] text-[var(--mp-accent-ink)] hover:opacity-90 w-full sm:w-auto`} onClick={onPlayAgain} disabled={busy}>
              Play again
            </button>
            <button type="button" className={`${button} border border-[var(--mp-line)] bg-[var(--mp-surface)] text-[var(--mp-ink)] hover:bg-[var(--mp-raised)] w-full sm:w-auto`} onClick={onBack}>
              Back to Quick Play
            </button>
          </>
        )}
      </div>
    </section>
  );
}
