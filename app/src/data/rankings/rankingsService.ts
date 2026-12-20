import type { LeaderboardEntry, PositionInfo, RankingsQuery, RankingsResult, RatingPoint, RatingState, WeekBounds } from "./types.ts";

/**
 * The boundary between the Rankings page and any data source. The page only ever calls these four methods.
 * Today the implementation is local and honest (localRankingsService). A real backend implements the same
 * interface later, without the page changing.
 */
export interface RankingsService {
  getRating(): Promise<RankingsResult<RatingState>>;
  getRatingHistory(): Promise<RankingsResult<RatingPoint[]>>;
  getLeaderboard(query: RankingsQuery): Promise<RankingsResult<LeaderboardEntry[]>>;
  getMyPosition(query: RankingsQuery): Promise<RankingsResult<PositionInfo>>;
  /**
   * The exact week the server used for the weekly board. Optional: a source with no server (the local service)
   * does not implement it, and the page then shows the rule text without dates. Dates are never taken from a clock.
   */
  getWeekWindow?(query: RankingsQuery): Promise<RankingsResult<WeekBounds>>;
}
