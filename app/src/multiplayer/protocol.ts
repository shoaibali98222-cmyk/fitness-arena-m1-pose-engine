/**
 * Multiplayer M1 RPC response shapes, parsed and validated. Mirrors supabase/migrations/20261214000100_multiplayer_quick_play_core.sql
 * exactly. Nothing is invented: a field the server did not send is a protocol error, not a default.
 * Pure: no React, no network, so it is unit-tested with node:test.
 */

export type MatchState = "countdown" | "active" | "submitting" | "decided" | "void" | "cancelled";
export type Seat = 1 | 2;
export type Outcome = "win" | "loss" | "draw" | "void" | "cancelled";
/** How a match came to exist. Both M1 and M2 views carry it; it only labels the screen and never changes a rule. */
export type MatchSource = "quick_play" | "challenge";

export interface MatchResult {
  endReason: string;
  outcome: Outcome;
  winnerSeat: Seat | null;
  isDraw: boolean;
  /** Revealed by the server only once the match is terminal. Null while the match is still open. */
  opponentReps: number | null;
}

export interface MatchView {
  matchId: string;
  state: MatchState;
  seat: Seat;
  /** Present when the server sent it. Absent means unknown, never a guessed default. */
  source?: MatchSource;
  startsAt: string;
  endsAt: string;
  submitDeadline: string;
  serverNow: string;
  opponentName: string;
  me: { submitted: boolean; reps: number | null; forfeited: boolean; left: boolean };
  /** Boolean only while the match is open. The opponent's score is never sent before the result. */
  opponentSubmitted: boolean | null;
  result: MatchResult | null;
}

export interface HistoryItem {
  matchId: string;
  state: MatchState;
  seat: Seat;
  /** Present when the server sent it. Absent means unknown, never a guessed default. */
  source?: MatchSource;
  createdAt: string;
  myReps: number | null;
  /** Derived from the terminal result. Null while the match is still open. */
  outcome: Outcome | null;
  opponentReps: number | null;
}

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolError";
  }
}

type Json = Record<string, unknown>;

function isRecord(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function need(obj: Json, key: string): unknown {
  if (!(key in obj)) throw new ProtocolError(`missing field "${key}"`);
  return obj[key];
}

function str(obj: Json, key: string): string {
  const v = need(obj, key);
  if (typeof v !== "string") throw new ProtocolError(`field "${key}" is not a string`);
  return v;
}

function bool(obj: Json, key: string): boolean {
  const v = need(obj, key);
  if (typeof v !== "boolean") throw new ProtocolError(`field "${key}" is not a boolean`);
  return v;
}

function optInt(obj: Json, key: string): number | null {
  const v = need(obj, key);
  if (v === null) return null;
  if (typeof v !== "number" || !Number.isInteger(v)) throw new ProtocolError(`field "${key}" is not an integer or null`);
  return v;
}

function seat(v: unknown): Seat {
  if (v === 1 || v === 2) return v;
  throw new ProtocolError("seat must be 1 or 2");
}

function state(v: unknown): MatchState {
  if (v === "countdown" || v === "active" || v === "submitting" || v === "decided" || v === "void" || v === "cancelled") return v;
  throw new ProtocolError(`unknown match state "${String(v)}"`);
}

function optSource(obj: Json): { source?: MatchSource } {
  if (!("source" in obj)) return {};
  const v = obj["source"];
  if (v === "quick_play" || v === "challenge") return { source: v };
  throw new ProtocolError(`unknown match source "${String(v)}"`);
}

function outcome(v: unknown): Outcome {
  if (v === "win" || v === "loss" || v === "draw" || v === "void" || v === "cancelled") return v;
  throw new ProtocolError(`unknown outcome "${String(v)}"`);
}

/** The status field every RPC returns. Unknown statuses are protocol errors. */
export function statusOf(raw: unknown): string {
  if (!isRecord(raw)) throw new ProtocolError("response is not an object");
  return str(raw, "status");
}

export function parseMatchView(raw: unknown): MatchView {
  if (!isRecord(raw)) throw new ProtocolError("match view is not an object");
  const me = need(raw, "me");
  if (!isRecord(me)) throw new ProtocolError("match view.me is not an object");
  const opponent = need(raw, "opponent");
  if (!isRecord(opponent)) throw new ProtocolError("match view.opponent is not an object");
  const resultRaw = need(raw, "result");
  let result: MatchResult | null = null;
  if (resultRaw !== null) {
    if (!isRecord(resultRaw)) throw new ProtocolError("match view.result is not an object");
    const winner = need(resultRaw, "winner_seat");
    result = {
      endReason: str(resultRaw, "end_reason"),
      outcome: outcome(need(resultRaw, "outcome")),
      winnerSeat: winner === null ? null : seat(winner),
      isDraw: bool(resultRaw, "is_draw"),
      opponentReps: optInt(resultRaw, "opponent_reps"),
    };
  }
  const oppSubmitted = need(raw, "opponent_submitted");
  if (oppSubmitted !== null && typeof oppSubmitted !== "boolean") throw new ProtocolError("opponent_submitted is not boolean or null");
  return {
    matchId: str(raw, "match_id"),
    state: state(need(raw, "state")),
    seat: seat(need(raw, "seat")),
    ...optSource(raw),
    startsAt: str(raw, "starts_at"),
    endsAt: str(raw, "ends_at"),
    submitDeadline: str(raw, "submit_deadline"),
    serverNow: str(raw, "server_now"),
    opponentName: str(opponent, "display_name"),
    me: {
      submitted: bool(me, "submitted"),
      reps: optInt(me, "reps"),
      forfeited: bool(me, "forfeited"),
      left: bool(me, "left"),
    },
    opponentSubmitted: oppSubmitted as boolean | null,
    result,
  };
}

/** The outcome for the caller, derived from the terminal result. Null while the match is open. */
export function outcomeFor(state: MatchState, seatNo: Seat, winnerSeat: Seat | null, isDraw: boolean): Outcome | null {
  if (state === "cancelled") return "cancelled";
  if (state === "void") return "void";
  if (state !== "decided") return null;
  if (isDraw) return "draw";
  return winnerSeat === seatNo ? "win" : "loss";
}

export function parseHistory(raw: unknown): HistoryItem[] {
  if (!isRecord(raw)) throw new ProtocolError("history is not an object");
  const list = need(raw, "matches");
  if (list === null) return [];
  if (!Array.isArray(list)) throw new ProtocolError("history.matches is not an array");
  return list.map((row) => {
    if (!isRecord(row)) throw new ProtocolError("history row is not an object");
    const st = state(need(row, "state"));
    const sn = seat(need(row, "seat"));
    const res = need(row, "result");
    let opponentReps: number | null = null;
    let outcomeValue: Outcome | null = null;
    if (res !== null) {
      if (!isRecord(res)) throw new ProtocolError("history result is not an object");
      const winner = need(res, "winner_seat");
      const winnerSeat = winner === null ? null : seat(winner);
      opponentReps = optInt(res, "opponent_reps");
      outcomeValue = outcomeFor(st, sn, winnerSeat, bool(res, "is_draw"));
    } else if (st === "cancelled" || st === "void") {
      outcomeValue = outcomeFor(st, sn, null, false);
    }
    return {
      matchId: str(row, "match_id"),
      state: st,
      seat: sn,
      ...optSource(row),
      createdAt: str(row, "created_at"),
      myReps: optInt(row, "my_reps"),
      outcome: outcomeValue,
      opponentReps,
    };
  });
}
