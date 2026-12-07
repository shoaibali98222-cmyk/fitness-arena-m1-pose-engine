import type { LeaderboardEntry, PositionInfo, RankingsQuery, RankingsResult, RatingPoint, RatingState } from "./types.ts";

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
}
