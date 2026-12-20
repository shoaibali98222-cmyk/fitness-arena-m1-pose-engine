import { localRankingsService } from "./localRankingsService.ts";
import type { RankingsService } from "./rankingsService.ts";
import type { LeaderboardEntry, PositionInfo, RankingsQuery, RankingsResult, WeekBounds } from "./types.ts";
import { parseServerWeek } from "./weekWindow.ts";

/**
 * The real weekly push-up leaderboard, over one server RPC. The service never computes a total: the server sums the
 * accepted Standard workouts of the current UTC week and returns only public fields. The app sends nothing but a row
 * limit. No user id, week or time is ever sent, so a client cannot ask for anyone else's data or for a past week.
 *
 * What this service does NOT cover stays honest and local: the rating system is unavailable, and Friends is
 * unavailable because Fitness Arena has no friend relationship system (challenge recipients are not friends).
 *
 * Visibility (documented decision): the board is global. Every signed-in user can see every listed athlete's PUBLIC
 * HANDLE (or the word "Athlete" when none is set) and that athlete's weekly push-up total. A handle set so that
 * others can challenge an athlete therefore also appears here. There is no opt-out yet. Leaderboard privacy
 * preferences are to be reviewed before a public launch.
 *
 * Week: the window comes from the server's answer and is validated (Monday 00:00:00 UTC, exactly seven days). The
 * page displays only that window, never one computed from the device clock.
 */
export const WEEKLY_RPC = "get_weekly_pushup_leaderboard";
/** Rows requested from the server (it clamps to 1..100). */
export const WEEKLY_ROW_LIMIT = 50;

export interface RpcResponse {
  data: unknown;
  error: { message?: string; code?: string } | null;
}
/** The one capability this service needs from the database client. A test passes a fake; the app passes supabase.rpc. */
export type RpcCaller = (fn: string, args: Record<string, unknown>) => Promise<RpcResponse>;

export interface WeeklyBoard {
  /** The window the SERVER used, validated by parseServerWeek. */
  week: WeekBounds;
  totalAthletes: number;
  entries: LeaderboardEntry[];
  me: { rank: number; reps: number } | null;
}

const MAX_ROWS = 100;
const MAX_NAME = 40;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isRank = (v: unknown): v is number => isCount(v) && v >= 1;

/**
 * Validates the server answer field by field. Anything unexpected makes the whole answer unusable (null), so a
 * malformed or tampered payload is shown as an error and never as data. Only the documented fields are copied:
 * extra fields (for example an accidental id or email) are dropped here and can never reach the screen.
 */
export function parseWeeklyBoard(data: unknown): WeeklyBoard | null {
  if (!isRecord(data) || data.status !== "ok") return null;
  const { week_start, week_end, total_athletes, entries, me } = data;
  const week = parseServerWeek(week_start, week_end);
  if (!week || !isCount(total_athletes)) return null;
  if (!Array.isArray(entries) || entries.length > MAX_ROWS) return null;

  const rows: LeaderboardEntry[] = [];
  let lastRank = 0;
  let selfRows = 0;
  for (const e of entries) {
    if (!isRecord(e)) return null;
    const { rank, name, reps, is_self } = e;
    if (!isRank(rank) || rank <= lastRank) return null; // ranks are positive, distinct and ascending
    if (!isCount(reps)) return null;
    if (typeof name !== "string" || name.length < 1 || name.length > MAX_NAME || CONTROL_CHARS.test(name)) return null;
    if (typeof is_self !== "boolean") return null;
    lastRank = rank;
    if (is_self) selfRows += 1;
    // The server exposes no user id, so the row key is its (unique) rank.
    rows.push({ playerId: `rank-${rank}`, displayName: name, rank, score: reps, change: null, isSelf: is_self });
  }
  if (selfRows > 1) return null;
  if (total_athletes < rows.length) return null;

  let position: WeeklyBoard["me"] = null;
  if (me !== null && me !== undefined) {
    if (!isRecord(me) || !isRank(me.rank) || !isCount(me.reps)) return null;
    if (me.rank > total_athletes) return null;
    position = { rank: me.rank, reps: me.reps };
  }
  return { week, totalAthletes: total_athletes, entries: rows, me: position };
}

/** Plain, safe wording for a failed call. The raw database message is never shown. */
export function describeRpcFailure(error: { message?: string; code?: string }): string {
  const code = error.code ?? "";
  if (code === "28000" || code === "42501" || code === "PGRST301" || code === "401") return "Please sign in again.";
  if (code === "42883" || code === "PGRST202") return "The weekly leaderboard is not available on this server yet.";
  return "Check your connection and try again.";
}

export interface RankingsServiceDeps {
  /** Null when the app has no server configured. */
  rpc: RpcCaller | null;
  signedIn: boolean;
}

/**
 * Builds the rankings service for the current account state. Only the weekly, global board reaches the server.
 * Rating data stays with the local service (it reports unavailable), and Friends never calls the server.
 */
export function createRankingsService(deps: RankingsServiceDeps): RankingsService {
  // One server call serves both the board and the player's position of the same render.
  let inflight: Promise<RankingsResult<WeeklyBoard>> | null = null;

  async function fetchBoard(): Promise<RankingsResult<WeeklyBoard>> {
    if (!deps.rpc) return { status: "unavailable", reasons: ["no_backend"] };
    if (!deps.signedIn) return { status: "unavailable", reasons: ["sign_in_required"] };
    try {
      const res = await deps.rpc(WEEKLY_RPC, { p_limit: WEEKLY_ROW_LIMIT });
      if (res.error) return { status: "error", message: describeRpcFailure(res.error) };
      const board = parseWeeklyBoard(res.data);
      if (!board) return { status: "error", message: "The server sent an answer the app could not read." };
      return { status: "ok", data: board };
    } catch {
      return { status: "error", message: "Check your connection and try again." };
    }
  }

  function loadBoard(): Promise<RankingsResult<WeeklyBoard>> {
    if (!inflight) {
      inflight = fetchBoard().finally(() => { inflight = null; });
    }
    return inflight;
  }

  const usesServer = (q: RankingsQuery) => q.metric === "weekly_reps" && q.scope === "global";
  const noFriends = (q: RankingsQuery) => q.metric === "weekly_reps" && q.scope === "friends";
  // Rating has no data and no server source. With a server connected, "needs a connected server" would be false,
  // so the only reason given is the real one. The local service is left exactly as it was.
  const noRating = (q: RankingsQuery) => q.metric === "rating" && q.scope === "global";

  return {
    getRating: () => localRankingsService.getRating(),
    getRatingHistory: () => localRankingsService.getRatingHistory(),

    async getLeaderboard(q: RankingsQuery): Promise<RankingsResult<LeaderboardEntry[]>> {
      if (noFriends(q)) return { status: "unavailable", reasons: ["no_friend_system"] };
      if (noRating(q)) return { status: "unavailable", reasons: ["no_competitive_results"] };
      if (!usesServer(q)) return localRankingsService.getLeaderboard(q);
      const r = await loadBoard();
      if (r.status !== "ok") return r;
      return r.data.entries.length === 0 ? { status: "empty" } : { status: "ok", data: r.data.entries };
    },

    async getMyPosition(q: RankingsQuery): Promise<RankingsResult<PositionInfo>> {
      if (noFriends(q)) return { status: "unavailable", reasons: ["no_friend_system"] };
      if (noRating(q)) return { status: "unavailable", reasons: ["no_competitive_results"] };
      if (!usesServer(q)) return localRankingsService.getMyPosition(q);
      const r = await loadBoard();
      if (r.status !== "ok") return r;
      const me = r.data.me;
      return me ? { status: "ok", data: { rank: me.rank, of: r.data.totalAthletes, score: me.reps } } : { status: "empty" };
    },

    /** The week the server used, from the same single call as the board. Only the global weekly board has one. */
    async getWeekWindow(q: RankingsQuery): Promise<RankingsResult<WeekBounds>> {
      if (noFriends(q)) return { status: "unavailable", reasons: ["no_friend_system"] };
      if (!usesServer(q)) return { status: "unavailable", reasons: ["no_competitive_results"] };
      const r = await loadBoard();
      return r.status === "ok" ? { status: "ok", data: r.data.week } : r;
    },
  };
}
