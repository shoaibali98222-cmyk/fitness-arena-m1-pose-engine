import { useCallback, useEffect, useState } from "react";
import { localRankingsService } from "./localRankingsService.ts";
import type { RankingsService } from "./rankingsService.ts";
import { panelOf, type Panel } from "./rankingsView.ts";
import type { LeaderboardEntry, PositionInfo, RankingsQuery, RankingsResult, RatingPoint, RatingState, WeekBounds } from "./types.ts";

export interface RankingsModel {
  rating: Panel<RatingState>;
  history: Panel<RatingPoint[]>;
  board: Panel<LeaderboardEntry[]>;
  position: Panel<PositionInfo>;
  /** The week the server used. Unavailable for a source that has no server. */
  window: Panel<WeekBounds>;
  retry: () => void;
}

type Slots = {
  rating: RankingsResult<RatingState> | null;
  history: RankingsResult<RatingPoint[]> | null;
  board: RankingsResult<LeaderboardEntry[]> | null;
  position: RankingsResult<PositionInfo> | null;
  window: RankingsResult<WeekBounds> | null;
};

const EMPTY: Slots = { rating: null, history: null, board: null, position: null, window: null };

/** Turns a rejected request into an error result, so a failure can never be mistaken for data or silence. */
function settle<T>(p: Promise<RankingsResult<T>>): Promise<RankingsResult<T>> {
  return p.catch((err: unknown) => ({ status: "error" as const, message: err instanceof Error ? err.message : "Something went wrong." }));
}

/**
 * Loads the five independent results for one query, in parallel. Rating data does not depend on the weekly
 * query, and the weekly query does not depend on rating: each result is kept in its own slot.
 */
export function useRankings(query: RankingsQuery, service: RankingsService = localRankingsService): RankingsModel {
  const [slots, setSlots] = useState<Slots>(EMPTY);
  const [attempt, setAttempt] = useState(0);
  const { metric, scope, weekStart } = query;

  useEffect(() => {
    let cancelled = false;
    setSlots(EMPTY);
    const q: RankingsQuery = { metric, scope, weekStart };
    Promise.all([
      settle(service.getRating()),
      settle(service.getRatingHistory()),
      settle(service.getLeaderboard(q)),
      settle(service.getMyPosition(q)),
      settle(service.getWeekWindow ? service.getWeekWindow(q) : Promise.resolve<RankingsResult<WeekBounds>>({ status: "unavailable", reasons: [] })),
    ]).then(([rating, history, board, position, window]) => {
      if (!cancelled) setSlots({ rating, history, board, position, window });
    });
    return () => { cancelled = true; };
  }, [service, metric, scope, weekStart, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return {
    rating: panelOf(slots.rating),
    history: panelOf(slots.history),
    board: panelOf(slots.board),
    position: panelOf(slots.position),
    window: panelOf(slots.window),
    retry,
  };
}
