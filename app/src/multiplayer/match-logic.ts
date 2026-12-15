import type { MatchView } from "./protocol.ts";

/**
 * Pure match logic: the shared score bar, the server clock, the phase of a match and the reconnect backoff.
 * No React and no network, so every rule here is unit-tested.
 */

export type Leader = "you" | "opponent" | "level";

export interface BarSplit {
  /** Share of the bar for seat A (the caller). The two shares always add up to exactly 100. */
  youPct: number;
  /** Share of the bar for seat B (the opponent). */
  opponentPct: number;
  leader: Leader;
}

function clampReps(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.floor(n));
}

/**
 * The shared bar split from ACCEPTED scores only. The full bar is 100%. Each side gets a share proportional to its score.
 * Zero and zero is a 50/50 split with no leader, so there is never a division by zero.
 */
export function sharedBarSplit(youReps: number, opponentReps: number): BarSplit {
  const you = clampReps(youReps);
  const opp = clampReps(opponentReps);
  const total = you + opp;
  if (total === 0) return { youPct: 50, opponentPct: 50, leader: "level" };
  const youPct = Math.round((you / total) * 10000) / 100;
  const opponentPct = Math.round((100 - youPct) * 100) / 100;
  const leader: Leader = you === opp ? "level" : you > opp ? "you" : "opponent";
  return { youPct, opponentPct, leader };
}

/**
 * Server clock offset from one request. The request was sent at localStartMs and answered at localEndMs, so the
 * server time is taken to be at the midpoint of the round trip. Positive means the server clock is ahead.
 */
export function serverOffsetMs(serverNowIso: string, localStartMs: number, localEndMs: number): number {
  const server = Date.parse(serverNowIso);
  if (!Number.isFinite(server)) return 0;
  return server - (localStartMs + localEndMs) / 2;
}

export type Phase =
  | { kind: "starting"; secondsLeft: number }
  | { kind: "active"; secondsLeft: number }
  | { kind: "submitting"; secondsLeft: number; submitted: boolean }
  | { kind: "resolving" }
  | { kind: "decided" }
  | { kind: "void" }
  | { kind: "cancelled" };

function secondsUntil(targetMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
}

/**
 * The phase the screen shows, from the server state and the server-clock time. The client never decides an outcome:
 * a terminal state comes only from the server. A time-based step (countdown to active, active to submitting) is shown
 * from the server times, and the next poll confirms it.
 */
export function phaseOf(view: MatchView, serverNowMs: number): Phase {
  if (view.state === "decided") return { kind: "decided" };
  if (view.state === "void") return { kind: "void" };
  if (view.state === "cancelled") return { kind: "cancelled" };

  const starts = Date.parse(view.startsAt);
  const ends = Date.parse(view.endsAt);
  const deadline = Date.parse(view.submitDeadline);

  if (view.state === "countdown" && serverNowMs < starts) {
    return { kind: "starting", secondsLeft: secondsUntil(starts, serverNowMs) };
  }
  if (view.state === "countdown" || view.state === "active") {
    if (serverNowMs < ends || view.state === "countdown") {
      return { kind: "active", secondsLeft: secondsUntil(ends, serverNowMs) };
    }
  }
  // Submission window: from the end of the race until the deadline.
  if (serverNowMs < deadline) {
    return { kind: "submitting", secondsLeft: secondsUntil(deadline, serverNowMs), submitted: view.me.submitted };
  }
  return { kind: "resolving" };
}

/** Reconnect backoff in milliseconds: 2 s, 4 s, 8 s, then 15 s at most. Zero failures means no delay. */
export function backoffMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(15_000, 2_000 * 2 ** (failures - 1));
}

// ----------------------------------------------------------------------------- explicit score confirmation

/** The server accepts 0..120 push-ups per player (Specification v3). */
export const TALLY_MAX = 120;

/**
 * The count can be changed from the start of the race until the player submits, through the whole submission grace
 * period, and never while a submission is in flight. It is never changed by anything except the player.
 */
export function countEditable(phase: Phase, inFlight: boolean): boolean {
  if (inFlight) return false;
  if (phase.kind === "active") return true;
  return phase.kind === "submitting" && !phase.submitted;
}

/** True only inside the grace period, before this player has a recorded score. */
export function canSubmit(phase: Phase): boolean {
  return phase.kind === "submitting" && !phase.submitted;
}

export interface SubmitControl {
  visible: boolean;
  disabled: boolean;
  /** The label always names the exact score that will be sent. */
  label: string;
}

export function submitControl(phase: Phase, tally: number, inFlight: boolean): SubmitControl {
  const reps = Math.min(TALLY_MAX, Math.max(0, Math.floor(Number.isFinite(tally) ? tally : 0)));
  return {
    visible: canSubmit(phase),
    disabled: inFlight,
    label: inFlight ? "Submitting\u2026" : `Submit ${reps} push-up${reps === 1 ? "" : "s"}`,
  };
}

/**
 * After a reload the in-memory count is back at zero. When the match is already running and this player has no
 * recorded score, the screen says so, because that zero was never entered by the player.
 */
export function needsCountRecovery(view: MatchView): boolean {
  return (view.state === "active" || view.state === "submitting") && !view.me.submitted;
}

// ----------------------------------------------------------------------------- leaving

export type LeaveConsequence = "cancel" | "forfeit" | "keeps_score" | "none";

/** What leave_match does right now (Specification v3): cancel in the countdown, forfeit before a score, keep a score. */
export function leaveConsequence(phase: Phase): LeaveConsequence {
  switch (phase.kind) {
    case "starting":
      return "cancel";
    case "active":
      return "forfeit";
    case "submitting":
      return phase.submitted ? "keeps_score" : "forfeit";
    default:
      return "none";
  }
}

export function leaveLabel(phase: Phase): string {
  return leaveConsequence(phase) === "forfeit" ? "Forfeit and leave" : "Leave match";
}

export function leaveWarning(phase: Phase): string | null {
  switch (leaveConsequence(phase)) {
    case "cancel":
      return "Leaving now cancels the match. No result is recorded.";
    case "forfeit":
      return phase.kind === "submitting"
        ? "Leaving before you submit your score forfeits the match immediately, even though the race is over."
        : "Leaving during the race forfeits the match immediately and your opponent wins.";
    case "keeps_score":
      return "You can leave now. Your submitted score stands and no forfeit is recorded.";
    default:
      return null;
  }
}

// ----------------------------------------------------------------------------- polling

const RATE_LIMIT_WAIT_CAP_MS = 60_000;

/** The next poll delay: the base interval plus reconnect backoff, and never sooner than a rate limit's retry-after. */
export function pollDelayMs(baseMs: number, failures: number, rateLimitedSeconds = 0): number {
  const wait = baseMs + backoffMs(failures);
  const limited = Number.isFinite(rateLimitedSeconds) && rateLimitedSeconds > 0
    ? Math.min(RATE_LIMIT_WAIT_CAP_MS, rateLimitedSeconds * 1000)
    : 0;
  return Math.max(wait, limited);
}
