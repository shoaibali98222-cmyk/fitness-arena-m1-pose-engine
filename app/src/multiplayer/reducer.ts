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
  | { type: "back_to_lobby" }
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

/**
 * Whether an incoming view may replace the one on screen. A late or out-of-order response (a slow poll, a duplicate
 * request) never revives a match the player left, switches to another match, reopens a finished match or turns a
 * recorded score back into "not submitted".
 */
export function acceptsMatchUpdate(screen: Screen, next: MatchView): boolean {
  if (screen.kind !== "match") return false;
  const cur = screen.match;
  if (cur.matchId !== next.matchId) return false;
  if (isTerminalState(cur.state) && !isTerminalState(next.state)) return false;
  if (cur.me.submitted && !next.me.submitted) return false;
  return true;
}

export function multiplayerReducer(state: MultiplayerState, action: MultiplayerAction): MultiplayerState {
  switch (action.type) {
    case "start":
      return { ...state, busy: true, banner: null };
    case "joined": {
      const v = action.value;
      const screen: Screen = v.status === "queued"
        ? { kind: "searching", queueExpiresAt: v.queueExpiresAt }
        : { kind: "match", match: v.match };
      return { screen, busy: false, failures: 0, banner: null };
    }
    case "restored": {
      const v = action.value;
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
    case "back_to_lobby":
      return { ...state, screen: { kind: "idle" }, busy: false, banner: null };
    case "failed":
      return { ...state, busy: false, failures: state.failures + 1, banner: failureBanner(action.error) };
    case "succeeded":
      return { ...state, failures: 0, banner: null };
  }
}
