/**
 * TEST-ONLY ranking fixtures. They exist so the view-model and components can be exercised in the "ready" state.
 * This file must never be imported by app/src. test/rankings-protection.test.ts enforces that.
 */
import type { LeaderboardEntry, PositionInfo, RatingPoint, RatingState } from "../../app/src/data/rankings/types.ts";

export const FIXTURE_RATED: RatingState = { status: "rated", rating: 1420, league: "Silver", division: null, updatedAt: "2026-06-01T10:00:00.000Z" };
export const FIXTURE_HISTORY: RatingPoint[] = [
  { at: "2026-05-20", rating: 1380 },
  { at: "2026-06-01", rating: 1420 },
];
export const FIXTURE_BOARD: LeaderboardEntry[] = [
  { playerId: "t1", displayName: "Fixture A", rank: 1, score: 1500, change: 0, isSelf: false },
  { playerId: "t2", displayName: "Fixture B", rank: 2, score: 1420, change: 1, isSelf: true },
];
export const FIXTURE_POSITION: PositionInfo = { rank: 2, of: 2, score: 1420 };
