import type { RankingsService } from "./rankingsService.ts";
import type { RankingsQuery, RankingsResult, UnavailableReason } from "./types.ts";

/**
 * The only ranking data source in production today. It NEVER returns players, scores or ratings, because no
 * account, server or validated result exists yet. Every call reports WHY the ranking is unavailable.
 */
export function reasonsFor(q: RankingsQuery): UnavailableReason[] {
  const reasons: UnavailableReason[] = [];
  if (q.scope === "friends") reasons.push("no_accounts");
  if (q.scope === "global") reasons.push("no_backend");
  reasons.push(q.metric === "rating" ? "no_competitive_results" : "no_validated_records");
  return reasons;
}

export const localRankingsService: RankingsService = {
  async getRating() {
    return { status: "unavailable", reasons: ["no_competitive_results"] };
  },
  async getRatingHistory() {
    return { status: "unavailable", reasons: ["no_competitive_results"] };
  },
  async getLeaderboard(q: RankingsQuery): Promise<RankingsResult<never[]>> {
    return { status: "unavailable", reasons: reasonsFor(q) };
  },
  async getMyPosition(q: RankingsQuery) {
    return { status: "unavailable", reasons: reasonsFor(q) };
  },
};
