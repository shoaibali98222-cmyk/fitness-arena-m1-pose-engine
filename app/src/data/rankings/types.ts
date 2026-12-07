/**
 * Rankings data types. Two SEPARATE ranking systems share this file:
 *  - competitive RATING, changed only by validated multiplayer results (stage 4);
 *  - WEEKLY push-up rankings, built only from validated Standard workout records.
 * Beta practice never feeds either system.
 *
 * Thresholds, divisions and scoring formulas are NOT defined here. They are decided later, with the backend.
 */
export type RankMetric = "rating" | "weekly_reps";
export type RankScope = "friends" | "global";

/** Why a ranking cannot be shown. Each reason has user-facing copy in rankingsView.ts. */
export type UnavailableReason = "no_accounts" | "no_backend" | "no_competitive_results" | "no_validated_records";

export type RankingsResult<T> =
  | { status: "ok"; data: T }
  | { status: "empty" }
  | { status: "unavailable"; reasons: readonly UnavailableReason[] }
  | { status: "error"; message: string };

export interface RatingState {
  status: "unranked" | "rated";
  rating: number | null;
  league: string | null;
  division: number | null;
  updatedAt: string | null;
}

export interface RatingPoint {
  at: string;
  rating: number;
}

export interface LeaderboardEntry {
  playerId: string;
  displayName: string;
  rank: number;
  score: number;
  /** Change since the previous period, or null when unknown. */
  change: number | null;
  isSelf: boolean;
}

export interface PositionInfo {
  rank: number;
  of: number;
  score: number;
}

export interface RankingsQuery {
  metric: RankMetric;
  scope: RankScope;
  /** Monday of the weekly period (YYYY-MM-DD). Ignored for rating. */
  weekStart: string;
}

/**
 * League NAMES only, for the ladder's shape. No rating thresholds and no divisions: those are a later
 * decision. A player is shown on the ladder only once they have a rated result.
 */
export const LEAGUE_NAMES: readonly string[] = ["Bronze", "Silver", "Gold", "Platinum", "Diamond"];
