import type { LeaderboardEntry, PositionInfo, RankingsResult, RatingPoint, RatingState, UnavailableReason, WeekBounds } from "./types.ts";
import { LEAGUE_NAMES } from "./types.ts";
import { WEEK_RULE_TEXT, describeServerWeek } from "./weekWindow.ts";

/**
 * Pure view-model for the Rankings page. It maps service results to what the page shows, and holds all of the
 * user-facing copy. It never invents a value: a missing result stays missing.
 */
export const REASON_COPY: Record<UnavailableReason, string> = {
  no_accounts: "Friends rankings need accounts and friend connections.",
  no_backend: "Global rankings need a connected server.",
  no_competitive_results: "Players stay unranked until they complete rated multiplayer matches.",
  no_validated_records: "Weekly push-up rankings open once workout counting is validated.",
  sign_in_required: "Sign in to see the weekly push-up leaderboard.",
  no_friend_system: "Friends rankings need a real friend system, which Fitness Arena does not have yet. Challenging someone does not make them a friend.",
};

export function reasonText(reasons: readonly UnavailableReason[]): string[] {
  return reasons.map((r) => REASON_COPY[r]);
}

export type Panel<T> =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "unavailable"; lines: string[] }
  | { kind: "empty" }
  | { kind: "ready"; data: T };

/** Maps any result to a panel. Loading is decided by the caller, which knows when a request is in flight. */
export function panelOf<T>(result: RankingsResult<T> | null): Panel<T> {
  if (result === null) return { kind: "loading" };
  switch (result.status) {
    case "ok": return { kind: "ready", data: result.data };
    case "empty": return { kind: "empty" };
    case "unavailable": return { kind: "unavailable", lines: reasonText(result.reasons) };
    case "error": return { kind: "error", message: result.message };
  }
}

/**
 * The line under the weekly board's title. Exact dates appear ONLY from a ready window that the server reported;
 * in every other state (loading, error, unavailable, session still being checked) it is the rule, with no dates.
 */
export function weekSubtitle(window: Panel<WeekBounds>, checking: boolean): string {
  return !checking && window.kind === "ready" ? describeServerWeek(window.data) : WEEK_RULE_TEXT;
}

export interface LadderRow {
  name: string;
  /** True only for the player's own league, and only after a rated result. */
  placed: boolean;
}

/** The league ladder's shape. Names only; a player is placed only once rated. */
export function ladderOf(rating: RatingState | null): LadderRow[] {
  const league = rating?.status === "rated" ? rating.league : null;
  return LEAGUE_NAMES.map((name) => ({ name, placed: league === name }));
}

export interface RatingHeadline {
  title: string;
  body: string;
  tone: "neutral" | "accent";
}

/** The headline for the rating overview. An unranked player never sees a number. */
export function ratingHeadline(rating: RatingState | null | "unavailable"): RatingHeadline {
  if (rating && rating !== "unavailable" && rating.status === "rated" && rating.rating !== null) {
    return { title: `${rating.rating}`, body: `${rating.league ?? ""}`.trim() || "Rated", tone: "accent" };
  }
  return { title: "Unranked", body: "Your rating appears after your first rated multiplayer result.", tone: "neutral" };
}

export interface BoardRow {
  key: string;
  rank: number;
  displayName: string;
  score: number;
  change: number | null;
  isSelf: boolean;
}

export function boardRows(entries: readonly LeaderboardEntry[]): BoardRow[] {
  return entries.map((e) => ({ key: e.playerId, rank: e.rank, displayName: e.displayName, score: e.score, change: e.change, isSelf: e.isSelf }));
}

export function positionLine(p: Panel<PositionInfo>): string {
  if (p.kind !== "ready") return "Not ranked yet";
  return `#${p.data.rank} of ${p.data.of}`;
}

/** Chart points are only meaningful with at least two rated results. */
export function progressionState(history: Panel<RatingPoint[]>): "empty" | "single" | "series" | "not_available" | "loading" | "error" {
  switch (history.kind) {
    case "loading": return "loading";
    case "error": return "error";
    case "unavailable": return "not_available";
    case "empty": return "empty";
    case "ready": return history.data.length >= 2 ? "series" : history.data.length === 1 ? "single" : "empty";
  }
}
