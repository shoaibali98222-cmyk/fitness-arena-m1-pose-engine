import type { MatchView } from "./protocol.ts";
import type { ServiceError, JoinValue, MyMatchValue } from "./service.ts";

/** The Quick Play screen. Each value is one state of the flow; nothing is shown that the server did not report. */
export type Screen =
  | { kind: "idle" }
  | { kind: "searching"; queueExpiresAt: string }
  | { kind: "no_opponent" }
  | { kind: "match"; match: MatchView };

export type Banner =
  | null
  | { kind: "reconnecting" }
  | { kind: "error"; message: string }
  | { kind: "rate_limited"; seconds: number };

export interface MultiplayerState {
  screen: Screen;
  busy: boolean;
  /** Consecutive failed requests. Drives the reconnect backoff. Resets on the first success. */
  failures: number;
  banner: Banner;
}

export const INITIAL_STATE: MultiplayerState = { screen: { kind: "idle" }, busy: false, failures: 0, banner: null };

export type MultiplayerAction =
  | { type: "start" }
  | { type: "joined"; value: JoinValue }
  | { type: "restored"; value: MyMatchValue }
  | { type: "match_updated"; match: MatchView }
  | { type: "queue_expired" }
  | { type: "queue_left" }
  /** `fromMatchId` is set when a server answer about that match sends the player back (a lookup or leave that found them not in it). */
  | { type: "back_to_lobby"; fromMatchId?: string }
  | { type: "failed"; error: ServiceError }
  | { type: "succeeded" };

function failureBanner(error: ServiceError): Banner {
  if (error.kind === "network") return { kind: "reconnecting" };
  if (error.kind === "rate_limited") return { kind: "rate_limited", seconds: error.retryAfterSeconds };
  return { kind: "error", message: error.message };
}

function isTerminalState(state: MatchView["state"]): boolean {
  return state === "decided" || state === "void" || state === "cancelled";
}

/** How far a match has got. The server only moves forward through these; the three final states share the last step. */
const STATE_ORDER: Record<MatchView["state"], number> = { countdown: 0, active: 1, submitting: 2, decided: 3, void: 3, cancelled: 3 };

/**
 * Whether an incoming view may replace the one on screen. A late or out-of-order response (a slow poll, a duplicate
 * request) never switches to another match, moves a match backwards or takes back something the server already
 * recorded. The server only moves a match forward: its state advances and the flags below are set and never cleared,
 * so a view that is behind the one on screen in any of them is an older snapshot, whatever request it came from.
 */
export function acceptsMatchUpdate(screen: Screen, next: MatchView): boolean {
  if (screen.kind !== "match") return false;
  const cur = screen.match;
  if (cur.matchId !== next.matchId) return false;
  // A finished match is final: nothing after the first final view changes it, not even another final state.
  if (isTerminalState(cur.state)) return false;
  if (STATE_ORDER[next.state] < STATE_ORDER[cur.state]) return false;
  if (cur.me.submitted && !next.me.submitted) return false;
  // A final view is the last word on the match, so it is never held back by the open-match flags below.
  if (isTerminalState(next.state)) return true;
  if (cur.me.forfeited && !next.me.forfeited) return false;
  if (cur.me.left && !next.me.left) return false;
  if (cur.opponentSubmitted === true && next.opponentSubmitted !== true) return false;
  return true;
}

function matchIn(value: JoinValue | MyMatchValue): MatchView | null {
  return value.status === "matched" || value.status === "already_in_match" || value.status === "in_match" ? value.match : null;
}

/**
 * Whether a join or restore answer may replace the screen. These answers describe the player's whole situation, so when
 * a match is already on screen they are only trusted for that same match, and then like any other view of it. An open
 * match is never pushed off the screen by a queue, another match or "nothing". A finished match is only replaced when
 * the player started a new search on purpose (`explicit`), never by a late restore.
 */
function acceptsFullAnswer(screen: Screen, value: JoinValue | MyMatchValue, explicit: boolean): boolean {
  if (screen.kind !== "match") return true;
  const next = matchIn(value);
  if (next && next.matchId === screen.match.matchId) return acceptsMatchUpdate(screen, next);
  return explicit && isTerminalState(screen.match.state);
}

export function multiplayerReducer(state: MultiplayerState, action: MultiplayerAction): MultiplayerState {
  switch (action.type) {
    case "start":
      return { ...state, busy: true, banner: null };
    case "joined": {
      const v = action.value;
      // The join is finished either way, so the screen is not left busy.
      if (!acceptsFullAnswer(state.screen, v, true)) return { ...state, busy: false };
      const screen: Screen = v.status === "queued"
        ? { kind: "searching", queueExpiresAt: v.queueExpiresAt }
        : { kind: "match", match: v.match };
      return { screen, busy: false, failures: 0, banner: null };
    }
    case "restored": {
      const v = action.value;
      if (!acceptsFullAnswer(state.screen, v, false)) return state;
      let screen: Screen = { kind: "idle" };
      if (v.status === "in_match") screen = { kind: "match", match: v.match };
      else if (v.status === "queued") screen = { kind: "searching", queueExpiresAt: v.queueExpiresAt };
      else if (v.status === "queue_expired") screen = { kind: "no_opponent" };
      return { screen, busy: false, failures: 0, banner: null };
    }
    case "match_updated":
      if (!acceptsMatchUpdate(state.screen, action.match)) return state;
      return { ...state, screen: { kind: "match", match: action.match }, busy: false, failures: 0, banner: null };
    case "queue_expired":
      return { ...state, screen: { kind: "no_opponent" }, busy: false, failures: 0, banner: null };
    case "queue_left":
      // Leaving the queue says nothing about a match that has since been found.
      if (state.screen.kind === "match") return state;
      return { ...state, screen: { kind: "idle" }, busy: false, banner: null };
    case "back_to_lobby":
      // An answer about one match only sends the player back while that match is still the one on screen.
      if (action.fromMatchId !== undefined && !(state.screen.kind === "match" && state.screen.match.matchId === action.fromMatchId)) return state;
      return { ...state, screen: { kind: "idle" }, busy: false, banner: null };
    case "failed":
      return { ...state, busy: false, failures: state.failures + 1, banner: failureBanner(action.error) };
    case "succeeded":
      return { ...state, failures: 0, banner: null };
  }
}
