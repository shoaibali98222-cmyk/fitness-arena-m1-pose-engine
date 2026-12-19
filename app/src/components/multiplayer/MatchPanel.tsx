import type { MatchView } from "../../multiplayer/protocol.ts";
import { TALLY_MAX, countEditable, leaveLabel, leaveWarning, submitControl, type Phase } from "../../multiplayer/match-logic.ts";
import type { SubmitNotice } from "../../multiplayer/submit-controller.ts";
import { SharedScoreBar } from "./SharedScoreBar.tsx";
import { TestModeBadge } from "./TestModeBadge.tsx";
import { CameraPanel, type CameraPanelProps } from "./MatchCameraView.tsx";

interface Props {
  match: MatchView;
  phase: Phase;
  tally: number;
  onTally: (n: number) => void;
  onSubmit: () => void;
  onLeave: () => void;
  /** A submission request is running. The count is locked and Submit cannot be pressed again. */
  inFlight: boolean;
  /** The server's answer to the last submission, when it was not a plain success. */
  notice: SubmitNotice | null;
  /** The page was reloaded mid-match, so the count restarted at 0 without the player entering it. */
  recovered: boolean;
  /** Opponent connection, for information only. Null means unknown, and nothing is shown. Never affects the result. */
  opponentPresent?: boolean | null;
  /**
   * Camera mode (M5, the real page): the count comes from the camera, the manual +1/-1 controls are not rendered, and the
   * submit button shows only a locked camera count. Absent means the manual test mode that M1 to M4 used.
   */
  camera?: CameraPanelProps;
}

const NOTICE_TONE: Record<SubmitNotice["tone"], string> = {
  info: "text-[var(--mp-muted)]",
  warn: "text-[var(--mp-warning)]",
  error: "text-[var(--mp-danger)]",
};

const button = "rounded-xl px-5 py-3 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50";
const primary = `${button} bg-[var(--mp-accent)] text-[var(--mp-accent-ink)] hover:opacity-90`;
const secondary = `${button} border border-[var(--mp-line)] bg-[var(--mp-surface)] text-[var(--mp-ink)] hover:bg-[var(--mp-raised)]`;

/**
 * The match screen. Scores here are the player's OWN self-reported count: it is not verified, and it is not an accepted
 * server score. The shared bar shows accepted scores only, so it stays pending until the server decides the match.
 */
export function MatchPanel({ match, phase, tally, onTally, onSubmit, onLeave, inFlight, notice, recovered, opponentPresent = null, camera }: Props) {
  const raceOpen = phase.kind === "active";
  const shownTally = camera ? camera.view.count : tally;
  const submit = submitControl(phase, shownTally, inFlight);
  const phaseAllowsSubmit = submit.visible;
  // In camera mode there must be an honest locked camera count; otherwise nothing can be submitted.
  const canSubmit = phaseAllowsSubmit && (!camera || camera.view.submittable);
  const noCameraScore = !!camera && phaseAllowsSubmit && camera.view.locked && !camera.view.submittable && !camera.view.invalidated;
  const editable = countEditable(phase, inFlight);
  const warning = leaveWarning(phase);
  const awaitingOpponent = phase.kind === "submitting" && phase.submitted;
  const acceptedMine = match.me.submitted ? match.me.reps : null;

  let headline: string;
  let detail: string;
  if (phase.kind === "starting") {
    headline = "Get ready";
    detail = "The race starts when the countdown ends.";
  } else if (phase.kind === "active") {
    headline = "Push-up race";
    detail = camera
      ? "Do your push-ups in view of the camera. They are counted automatically on your device, not verified by the server."
      : "Count your reps. Your score is your own count, not verified by the server.";
  } else if (canSubmit) {
    headline = "Submit your score";
    detail = camera
      ? "The race is over and your camera count is locked. Submit it before the window closes, or no score is recorded for you."
      : "The race is over. Adjust your count if you need to, then submit before the window closes, or no score is recorded for you.";
  } else if (awaitingOpponent) {
    headline = "Waiting for your opponent";
    detail = "Your score is recorded. The result appears when they submit or the window closes.";
  } else {
    headline = "Finishing the match";
    detail = "The server is deciding the result.";
  }

  return (
    <section aria-label="Match" className="space-y-6">
      <header className="text-center">
        <TestModeBadge />
        <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-[var(--mp-muted)]">{match.source === "challenge" ? "Friend match" : "Quick Play"} · vs {match.opponentName}</p>
        <h2 className="mt-1 text-xl font-semibold">{headline}</h2>
        <p className="mt-1 text-sm text-[var(--mp-muted)]">{detail}</p>
        {opponentPresent !== null && (
          <p data-testid="opponent-presence" className="mt-2 text-xs text-[var(--mp-muted)]">
            {opponentPresent ? `${match.opponentName} is connected` : `${match.opponentName} is not connected right now`}
          </p>
        )}
      </header>

      <div className="rounded-xl border border-[var(--mp-line)] bg-[var(--mp-surface)] p-6 text-center" data-testid="phase-clock">
        {phase.kind === "starting" && (
          <p className="text-7xl font-bold tabular-nums text-[var(--mp-ink)]" aria-live="assertive">{phase.secondsLeft}</p>
        )}
        {phase.kind === "active" && (
          <p className="text-7xl font-bold tabular-nums text-[var(--mp-you)]" aria-live="polite">{phase.secondsLeft}<span className="text-2xl text-[var(--mp-muted)]"> s</span></p>
        )}
        {canSubmit && phase.kind === "submitting" && (
          <p className="text-4xl font-bold tabular-nums text-[var(--mp-warning)]">{phase.secondsLeft}<span className="text-lg text-[var(--mp-muted)]"> s left to submit</span></p>
        )}
        {(awaitingOpponent || phase.kind === "resolving") && (
          <p className="text-sm text-[var(--mp-muted)]">{phase.kind === "resolving" ? "Deciding…" : `Window closes in ${phase.secondsLeft} s`}</p>
        )}
      </div>

      {camera && !match.me.submitted && (raceOpen || phase.kind === "starting" || phase.kind === "submitting" || phase.kind === "resolving") && (
        <CameraPanel
          {...camera}
          recovered={recovered}
          showCount={raceOpen || phase.kind !== "starting"}
        />
      )}

      {!camera && (raceOpen || canSubmit || phase.kind === "starting") && (
        <div className="rounded-xl border border-[var(--mp-line)] bg-[var(--mp-surface)] p-5">
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--mp-muted)]">Your count (self-reported)</p>
          <div className="mt-3 flex items-center justify-center gap-4">
            <button type="button" className={secondary} onClick={() => onTally(tally - 1)} disabled={!editable || tally <= 0} aria-label="Remove one push-up">−1</button>
            <output className="min-w-[4ch] text-center text-5xl font-bold tabular-nums" aria-label="Your push-up count">{tally}</output>
            <button type="button" className={secondary} onClick={() => onTally(tally + 1)} disabled={!editable || tally >= TALLY_MAX} aria-label="Add one push-up">+1</button>
          </div>
          <p className="mt-3 text-center text-xs text-[var(--mp-muted)]">Unverified. Count honestly; the server only checks the range and the time.</p>
          {recovered && (raceOpen || canSubmit) && (
            <p data-testid="count-recovered" role="status" className="mt-3 text-center text-sm text-[var(--mp-warning)]">
              This page was reloaded, so your count restarted at 0. Set the number you actually did. Nothing is sent until you press Submit.
            </p>
          )}
        </div>
      )}

      {noCameraScore && (
        <p data-testid="no-camera-score" role="status" className="text-center text-sm text-[var(--mp-danger)]">
          The camera did not count this race, so there is no score to submit. The match is decided without a score from you.
        </p>
      )}

      {canSubmit && (
        <div className="flex flex-col items-center gap-3">
          <button type="button" className={`${primary} w-full sm:w-auto`} onClick={onSubmit} disabled={submit.disabled} aria-busy={inFlight}>{submit.label}</button>
        </div>
      )}

      {notice && !inFlight && (
        <p data-testid="submit-notice" role="status" className={`text-center text-sm ${NOTICE_TONE[notice.tone]}`}>{notice.text}</p>
      )}

      <SharedScoreBar
        opponentName={match.opponentName}
        youReps={acceptedMine}
        opponentReps={null}
        pending
        pendingText="Accepted scores appear when the match is decided."
      />

      {warning && (
        <div className="flex flex-col items-center gap-3">
          <p data-testid="leave-warning" className="text-center text-xs text-[var(--mp-muted)]">{warning}</p>
          <button type="button" className={`${secondary} w-full sm:w-auto`} onClick={onLeave}>{leaveLabel(phase)}</button>
        </div>
      )}
    </section>
  );
}
