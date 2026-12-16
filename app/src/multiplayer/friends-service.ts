import { ProtocolError, parseMatchView, statusOf, type MatchView } from "./protocol.ts";
import {
  parseCancelChallenge, parseChallengeList, parseFindPlayer, parseSendChallenge, parseSetHandle,
  type CancelChallengeValue, type ChallengeList, type FindPlayerValue, type SendChallengeValue, type SetHandleValue,
} from "./friends-protocol.ts";
import type { RpcClient, ServiceResult } from "./service.ts";

/**
 * The M2 RPC boundary. It calls ONLY the functions in supabase/migrations/20261215000100_multiplayer_friend_challenges.sql
 * by their exact names and argument names. Every call returns a typed result or a typed error.
 */

export type RespondValue =
  | { status: "accepted"; match: MatchView }
  | { status: "declined" | "expired" | "cancelled" | "busy" | "not_found" };

function failure(e: unknown): { ok: false; error: { kind: "protocol"; message: string } } {
  return { ok: false, error: { kind: "protocol", message: e instanceof Error ? e.message : "unexpected response" } };
}

/** One RPC. A transport failure is "network"; the server's rate_limited status is "rate_limited"; anything else is parsed by the caller. */
async function call(client: RpcClient, fn: string, args?: Record<string, unknown>): Promise<ServiceResult<unknown>> {
  let response: { data: unknown; error: { message: string } | null };
  try {
    response = await client.rpc(fn, args);
  } catch (e) {
    return { ok: false, error: { kind: "network", message: e instanceof Error ? e.message : "request failed" } };
  }
  if (response.error) return { ok: false, error: { kind: "network", message: response.error.message } };
  try {
    const status = statusOf(response.data);
    if (status === "rate_limited") {
      const retry = (response.data as Record<string, unknown>)["retry_after_seconds"];
      return { ok: false, error: { kind: "rate_limited", retryAfterSeconds: typeof retry === "number" && retry > 0 ? retry : 1 } };
    }
    return { ok: true, value: response.data };
  } catch (e) {
    return failure(e);
  }
}

function parsed<T>(r: ServiceResult<unknown>, parse: (raw: unknown) => T): ServiceResult<T> {
  if (!r.ok) return r;
  try {
    return { ok: true, value: parse(r.value) };
  } catch (e) {
    return failure(e);
  }
}

export function createFriendsService(client: RpcClient) {
  return {
    /** set_my_handle(p_handle): claims or changes the caller's unique handle. The server validates and decides uniqueness. */
    async setMyHandle(handle: string): Promise<ServiceResult<SetHandleValue>> {
      return parsed(await call(client, "set_my_handle", { p_handle: handle }), parseSetHandle);
    },

    /** find_player_by_handle(p_handle): exact handle lookup. Returns the display name and whether it is the caller. */
    async findPlayerByHandle(handle: string): Promise<ServiceResult<FindPlayerValue>> {
      return parsed(await call(client, "find_player_by_handle", { p_handle: handle }), parseFindPlayer);
    },

    /** send_challenge(p_challenged_id): the id comes from find_player_by_handle. */
    async sendChallenge(challengedId: string): Promise<ServiceResult<SendChallengeValue>> {
      return parsed(await call(client, "send_challenge", { p_challenged_id: challengedId }), parseSendChallenge);
    },

    /** respond_to_challenge(p_challenge_id, p_accept): accepting returns the real match view the server created. */
    async respondToChallenge(challengeId: string, accept: boolean): Promise<ServiceResult<RespondValue>> {
      return parsed(await call(client, "respond_to_challenge", { p_challenge_id: challengeId, p_accept: accept }), (raw): RespondValue => {
        const status = statusOf(raw);
        if (status === "accepted") return { status, match: parseMatchView((raw as Record<string, unknown>)["match"]) };
        if (status === "declined" || status === "expired" || status === "cancelled" || status === "busy" || status === "not_found") return { status };
        throw new ProtocolError(`respond_to_challenge returned unexpected status "${status}"`);
      });
    },

    /** cancel_challenge(p_challenge_id): only the challenger, only while pending. */
    async cancelChallenge(challengeId: string): Promise<ServiceResult<CancelChallengeValue>> {
      return parsed(await call(client, "cancel_challenge", { p_challenge_id: challengeId }), parseCancelChallenge);
    },

    /** list_my_challenges(): the caller's sent and received challenges, newest first. Read-only. */
    async listMyChallenges(): Promise<ServiceResult<ChallengeList>> {
      return parsed(await call(client, "list_my_challenges"), parseChallengeList);
    },
  };
}

export type FriendsService = ReturnType<typeof createFriendsService>;

/** The part of the Supabase client used to read the caller's own handle. Row-level security limits it to the caller's row. */
export interface ProfilesReader {
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: string): { maybeSingle(): PromiseLike<{ data: unknown; error: unknown }> };
    };
  };
}

export type MyHandle = { status: "ok"; handle: string | null } | { status: "error" };

/** Reads profiles.handle for the signed-in user. Read-only; the handle is only ever written through set_my_handle. */
export async function readMyHandle(client: ProfilesReader, userId: string): Promise<MyHandle> {
  try {
    const { data, error } = await client.from("profiles").select("handle").eq("id", userId).maybeSingle();
    if (error) return { status: "error" };
    if (data === null) return { status: "ok", handle: null };
    if (typeof data !== "object" || Array.isArray(data) || !("handle" in data)) return { status: "error" };
    const h = (data as { handle: unknown }).handle;
    if (h === null) return { status: "ok", handle: null };
    return typeof h === "string" ? { status: "ok", handle: h } : { status: "error" };
  } catch {
    return { status: "error" };
  }
}
