import { ProtocolError, parseHistory, parseMatchView, statusOf, type HistoryItem, type MatchView, type Seat } from "./protocol.ts";

/**
 * The Multiplayer RPC boundary. It calls ONLY the existing M1 functions in
 * supabase/migrations/20261214000100_multiplayer_quick_play_core.sql, by their exact names and argument names.
 * Every call returns a typed result or a typed error. Nothing is invented on the client.
 */

/** The part of the Supabase client this service uses. The real client satisfies it structurally. */
export interface RpcClient {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

export type ServiceError =
  | { kind: "network"; message: string }
  | { kind: "protocol"; message: string }
  | { kind: "rate_limited"; retryAfterSeconds: number };

export type ServiceResult<T> = { ok: true; value: T } | { ok: false; error: ServiceError };

export type JoinValue =
  | { status: "matched" | "already_in_match"; match: MatchView }
  | { status: "queued"; queueExpiresAt: string; serverNow: string };

export type MyMatchValue =
  | { status: "in_match"; match: MatchView }
  | { status: "queued"; queueExpiresAt: string; serverNow: string }
  | { status: "queue_expired"; serverNow: string }
  | { status: "none"; serverNow: string };

export type MatchLookupValue = { status: "ok"; match: MatchView } | { status: "not_participant" };

export type SubmitValue =
  | { status: "recorded"; match: MatchView }
  | { status: "already_submitted" | "too_early" | "too_late" | "forfeited" | "not_participant" | "invalid_reps" };

export type LeaveValue =
  | { status: "cancelled" | "forfeited" | "left_after_submission" | "already_finished"; match: MatchView }
  | { status: "not_participant" };

export type QueueLeaveValue = { status: "left" | "not_queued" | "in_match" };

function toError(e: unknown): ServiceError {
  if (e instanceof ProtocolError) return { kind: "protocol", message: e.message };
  if (e instanceof Error) return { kind: "protocol", message: e.message };
  return { kind: "protocol", message: "unexpected response" };
}

async function call(client: RpcClient, fn: string, args?: Record<string, unknown>): Promise<ServiceResult<Record<string, unknown>>> {
  let response: { data: unknown; error: { message: string } | null };
  try {
    response = await client.rpc(fn, args);
  } catch (e) {
    return { ok: false, error: { kind: "network", message: e instanceof Error ? e.message : "request failed" } };
  }
  if (response.error) return { ok: false, error: { kind: "network", message: response.error.message } };
  try {
    const data = response.data;
    if (typeof data !== "object" || data === null || Array.isArray(data)) throw new ProtocolError(`${fn} returned no object`);
    const status = statusOf(data);
    if (status === "rate_limited") {
      const retry = (data as Record<string, unknown>)["retry_after_seconds"];
      return { ok: false, error: { kind: "rate_limited", retryAfterSeconds: typeof retry === "number" ? retry : 1 } };
    }
    return { ok: true, value: data as Record<string, unknown> };
  } catch (e) {
    return { ok: false, error: toError(e) };
  }
}

function unexpected(fn: string, status: string): ServiceResult<never> {
  return { ok: false, error: { kind: "protocol", message: `${fn} returned unexpected status "${status}"` } };
}

function stringField(data: Record<string, unknown>, key: string): string {
  const v = data[key];
  if (typeof v !== "string") throw new ProtocolError(`field "${key}" missing`);
  return v;
}

export function createMultiplayerService(client: RpcClient) {
  return {
    /** join_quick_play(): finds an opponent or joins the queue. Idempotent per user. */
    async joinQuickPlay(): Promise<ServiceResult<JoinValue>> {
      const r = await call(client, "join_quick_play");
      if (!r.ok) return r;
      try {
        const status = statusOf(r.value);
        if (status === "matched" || status === "already_in_match") {
          return { ok: true, value: { status, match: parseMatchView(r.value["match"]) } };
        }
        if (status === "queued") {
          return { ok: true, value: { status, queueExpiresAt: stringField(r.value, "queue_expires_at"), serverNow: stringField(r.value, "server_now") } };
        }
        return unexpected("join_quick_play", status);
      } catch (e) {
        return { ok: false, error: toError(e) };
      }
    },

    /** leave_quick_play(): leaves the queue. A live match is never left through this call. */
    async leaveQuickPlay(): Promise<ServiceResult<QueueLeaveValue>> {
      const r = await call(client, "leave_quick_play");
      if (!r.ok) return r;
      const status = statusOf(r.value);
      if (status === "left" || status === "not_queued" || status === "in_match") return { ok: true, value: { status } };
      return unexpected("leave_quick_play", status);
    },

    /** get_my_match(): restores the caller's current state after a reload or a lost connection. */
    async getMyMatch(): Promise<ServiceResult<MyMatchValue>> {
      const r = await call(client, "get_my_match");
      if (!r.ok) return r;
      try {
        const status = statusOf(r.value);
        if (status === "in_match") return { ok: true, value: { status, match: parseMatchView(r.value["match"]) } };
        if (status === "queued") {
          return { ok: true, value: { status, queueExpiresAt: stringField(r.value, "queue_expires_at"), serverNow: stringField(r.value, "server_now") } };
        }
        if (status === "queue_expired" || status === "none") {
          return { ok: true, value: { status, serverNow: stringField(r.value, "server_now") } };
        }
        return unexpected("get_my_match", status);
      } catch (e) {
        return { ok: false, error: toError(e) };
      }
    },

    /** get_match_by_id(p_match_id): the authoritative view of one match, for participants only. */
    async getMatch(matchId: string): Promise<ServiceResult<MatchLookupValue>> {
      const r = await call(client, "get_match_by_id", { p_match_id: matchId });
      if (!r.ok) return r;
      try {
        const status = statusOf(r.value);
        if (status === "ok") return { ok: true, value: { status, match: parseMatchView(r.value["match"]) } };
        if (status === "not_participant") return { ok: true, value: { status } };
        return unexpected("get_match_by_id", status);
      } catch (e) {
        return { ok: false, error: toError(e) };
      }
    },

    /**
     * submit_match_result(p_match_id, p_reps): the caller's own score, once. The score is client-reported and the server
     * only bounds it to 0..120 and the time window. It is never presented as verified.
     */
    async submitResult(matchId: string, reps: number): Promise<ServiceResult<SubmitValue>> {
      const r = await call(client, "submit_match_result", { p_match_id: matchId, p_reps: reps });
      if (!r.ok) return r;
      try {
        const status = statusOf(r.value);
        if (status === "recorded") return { ok: true, value: { status, match: parseMatchView(r.value["match"]) } };
        if (
          status === "already_submitted" || status === "too_early" || status === "too_late" ||
          status === "forfeited" || status === "not_participant" || status === "invalid_reps"
        ) {
          return { ok: true, value: { status } };
        }
        return unexpected("submit_match_result", status);
      } catch (e) {
        return { ok: false, error: toError(e) };
      }
    },

    /** leave_match(p_match_id): cancels in the countdown, forfeits when active without a score, keeps a score otherwise. */
    async leaveMatch(matchId: string): Promise<ServiceResult<LeaveValue>> {
      const r = await call(client, "leave_match", { p_match_id: matchId });
      if (!r.ok) return r;
      try {
        const status = statusOf(r.value);
        if (status === "not_participant") return { ok: true, value: { status } };
        if (status === "cancelled" || status === "forfeited" || status === "left_after_submission" || status === "already_finished") {
          return { ok: true, value: { status, match: parseMatchView(r.value["match"]) } };
        }
        return unexpected("leave_match", status);
      } catch (e) {
        return { ok: false, error: toError(e) };
      }
    },

    /** list_my_matches(p_limit): the caller's own match history, newest first. */
    async listMyMatches(limit: number): Promise<ServiceResult<HistoryItem[]>> {
      const r = await call(client, "list_my_matches", { p_limit: limit });
      if (!r.ok) return r;
      try {
        return { ok: true, value: parseHistory(r.value) };
      } catch (e) {
        return { ok: false, error: toError(e) };
      }
    },
  };
}

export type MultiplayerService = ReturnType<typeof createMultiplayerService>;
export type { Seat };
