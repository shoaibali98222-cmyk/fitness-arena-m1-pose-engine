import { ProtocolError, statusOf } from "./protocol.ts";

/**
 * Multiplayer M2 (handles and friend challenges) RPC response shapes. Mirrors
 * supabase/migrations/20261215000100_multiplayer_friend_challenges.sql exactly. A field or status the server did not
 * define is a protocol error, never a default. Pure: no React, no network.
 */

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
function optStr(obj: Json, key: string): string | null {
  const v = need(obj, key);
  if (v === null) return null;
  if (typeof v !== "string") throw new ProtocolError(`field "${key}" is not a string or null`);
  return v;
}
function bool(obj: Json, key: string): boolean {
  const v = need(obj, key);
  if (typeof v !== "boolean") throw new ProtocolError(`field "${key}" is not a boolean`);
  return v;
}

// ----------------------------------------------------------------------------- handle rules (mirror of the server)

/** The server's format rule (profiles_handle_format). The client uses it only for immediate feedback. */
export const HANDLE_PATTERN = /^[a-z0-9_]{3,20}$/;
export const HANDLE_MIN = 3;
export const HANDLE_MAX = 20;

export type HandleCheck = { ok: true; handle: string } | { ok: false; reason: "empty" | "too_short" | "too_long" | "bad_characters" };

/**
 * Normalises what the player typed (trim, one leading "@", lower case, as the server also lower-cases) and checks the
 * format. This is a convenience only: the server re-validates, applies the reserved-name policy and decides uniqueness.
 */
export function checkHandleInput(raw: string): HandleCheck {
  let v = raw.trim();
  if (v.startsWith("@")) v = v.slice(1);
  v = v.toLowerCase();
  if (v.length === 0) return { ok: false, reason: "empty" };
  if (!/^[a-z0-9_]*$/.test(v)) return { ok: false, reason: "bad_characters" };
  if (v.length < HANDLE_MIN) return { ok: false, reason: "too_short" };
  if (v.length > HANDLE_MAX) return { ok: false, reason: "too_long" };
  return { ok: true, handle: v };
}

export const HANDLE_CHECK_MESSAGE: Record<Exclude<HandleCheck, { ok: true }>["reason"], string> = {
  empty: "Enter a username.",
  too_short: `Usernames have at least ${HANDLE_MIN} characters.`,
  too_long: `Usernames have at most ${HANDLE_MAX} characters.`,
  bad_characters: "Use only lowercase letters, numbers and underscores.",
};

// ----------------------------------------------------------------------------- set_my_handle

export type SetHandleStatus = "ok" | "invalid_handle" | "reserved_handle" | "handle_taken" | "not_found";

export type SetHandleValue = { status: "ok"; handle: string } | { status: Exclude<SetHandleStatus, "ok"> };

export function parseSetHandle(raw: unknown): SetHandleValue {
  const status = statusOf(raw);
  if (status === "ok") return { status, handle: str(raw as Json, "handle") };
  if (status === "invalid_handle" || status === "reserved_handle" || status === "handle_taken" || status === "not_found") return { status };
  throw new ProtocolError(`set_my_handle returned unexpected status "${status}"`);
}

// ----------------------------------------------------------------------------- find_player_by_handle

export interface FoundPlayer {
  userId: string;
  displayName: string;
  /** Computed by the server (v_row.id = caller). The client never infers it from its own ids. */
  isSelf: boolean;
}

export type FindPlayerValue = { status: "found"; player: FoundPlayer } | { status: "not_found" | "invalid_handle" };

export function parseFindPlayer(raw: unknown): FindPlayerValue {
  const status = statusOf(raw);
  if (status === "not_found" || status === "invalid_handle") return { status };
  if (status === "found") {
    const o = raw as Json;
    return { status, player: { userId: str(o, "user_id"), displayName: str(o, "display_name"), isSelf: bool(o, "is_self") } };
  }
  throw new ProtocolError(`find_player_by_handle returned unexpected status "${status}"`);
}

// ----------------------------------------------------------------------------- send_challenge

export type PendingDirection = "from_caller" | "from_target";

export type SendChallengeValue =
  | { status: "sent"; challengeId: string; expiresAt: string; serverNow: string }
  | { status: "already_pending"; challengeId: string; direction: PendingDirection; expiresAt: string; serverNow: string }
  | { status: "busy" | "unavailable" | "not_found" | "invalid_target" };

export function parseSendChallenge(raw: unknown): SendChallengeValue {
  const status = statusOf(raw);
  const o = raw as Json;
  if (status === "sent") {
    return { status, challengeId: str(o, "challenge_id"), expiresAt: str(o, "expires_at"), serverNow: str(o, "server_now") };
  }
  if (status === "already_pending") {
    const d = str(o, "direction");
    if (d !== "from_caller" && d !== "from_target") throw new ProtocolError(`unknown challenge direction "${d}"`);
    return { status, challengeId: str(o, "challenge_id"), direction: d, expiresAt: str(o, "expires_at"), serverNow: str(o, "server_now") };
  }
  if (status === "busy" || status === "unavailable" || status === "not_found" || status === "invalid_target") return { status };
  throw new ProtocolError(`send_challenge returned unexpected status "${status}"`);
}

// ----------------------------------------------------------------------------- list_my_challenges

export type ChallengeStatus = "pending" | "accepted" | "declined" | "expired" | "cancelled";
export type ChallengeDirection = "sent" | "received";

export interface ChallengeItem {
  challengeId: string;
  direction: ChallengeDirection;
  status: ChallengeStatus;
  expiresAt: string;
  /** Set by the server once the challenge was accepted. */
  matchId: string | null;
  /** Null when the other account no longer exists. */
  otherUserId: string | null;
  otherDisplayName: string | null;
}

export interface ChallengeList {
  items: ChallengeItem[];
  serverNow: string;
}

function challengeStatus(v: unknown): ChallengeStatus {
  if (v === "pending" || v === "accepted" || v === "declined" || v === "expired" || v === "cancelled") return v;
  throw new ProtocolError(`unknown challenge status "${String(v)}"`);
}

export function parseChallengeList(raw: unknown): ChallengeList {
  const status = statusOf(raw);
  if (status !== "ok") throw new ProtocolError(`list_my_challenges returned unexpected status "${status}"`);
  const o = raw as Json;
  const list = need(o, "challenges");
  if (list !== null && !Array.isArray(list)) throw new ProtocolError("challenges is not an array");
  const items = (list ?? []).map((row: unknown): ChallengeItem => {
    if (!isRecord(row)) throw new ProtocolError("challenge row is not an object");
    const dir = str(row, "direction");
    if (dir !== "sent" && dir !== "received") throw new ProtocolError(`unknown challenge direction "${dir}"`);
    return {
      challengeId: str(row, "challenge_id"),
      direction: dir,
      status: challengeStatus(need(row, "status")),
      expiresAt: str(row, "expires_at"),
      matchId: optStr(row, "match_id"),
      otherUserId: optStr(row, "other_user_id"),
      otherDisplayName: optStr(row, "other_display_name"),
    };
  });
  return { items, serverNow: str(o, "server_now") };
}

// ----------------------------------------------------------------------------- cancel_challenge

export type CancelChallengeValue = { status: "cancelled" | "expired" | "already_responded" | "not_found" };

export function parseCancelChallenge(raw: unknown): CancelChallengeValue {
  const status = statusOf(raw);
  if (status === "cancelled" || status === "expired" || status === "already_responded" || status === "not_found") return { status };
  throw new ProtocolError(`cancel_challenge returned unexpected status "${status}"`);
}
