import { test } from "node:test";
import assert from "node:assert/strict";
import { localRankingsService, reasonsFor } from "../app/src/data/rankings/localRankingsService.ts";
import type { RankingsQuery } from "../app/src/data/rankings/types.ts";

const q = (metric: RankingsQuery["metric"], scope: RankingsQuery["scope"]): RankingsQuery => ({ metric, scope, weekStart: "2026-06-15" });

test("the local service never returns ok, players, scores or ratings", async () => {
  const results = [
    await localRankingsService.getRating(),
    await localRankingsService.getRatingHistory(),
    await localRankingsService.getLeaderboard(q("rating", "global")),
    await localRankingsService.getLeaderboard(q("weekly_reps", "friends")),
    await localRankingsService.getMyPosition(q("rating", "friends")),
    await localRankingsService.getMyPosition(q("weekly_reps", "global")),
  ];
  for (const r of results) {
    assert.equal(r.status, "unavailable", JSON.stringify(r));
    assert.equal("data" in r, false, "no data field is ever present");
  }
});

test("friends rankings are unavailable until accounts exist", () => {
  assert.ok(reasonsFor(q("rating", "friends")).includes("no_accounts"));
  assert.ok(reasonsFor(q("weekly_reps", "friends")).includes("no_accounts"));
});

test("global rankings are unavailable until a server exists", () => {
  assert.ok(reasonsFor(q("rating", "global")).includes("no_backend"));
  assert.ok(reasonsFor(q("weekly_reps", "global")).includes("no_backend"));
});

test("rating needs competitive results; weekly needs validated workout records", () => {
  assert.ok(reasonsFor(q("rating", "global")).includes("no_competitive_results"));
  assert.equal(reasonsFor(q("rating", "global")).includes("no_validated_records"), false, "rating does not depend on workout records");
  assert.ok(reasonsFor(q("weekly_reps", "global")).includes("no_validated_records"));
  assert.equal(reasonsFor(q("weekly_reps", "global")).includes("no_competitive_results"), false, "weekly does not depend on rated matches");
});

test("the two ranking systems never share a reason, so one can never stand in for the other", () => {
  const rating = reasonsFor(q("rating", "friends"));
  const weekly = reasonsFor(q("weekly_reps", "friends"));
  assert.ok(rating.every((r) => r !== "no_validated_records"));
  assert.ok(weekly.every((r) => r !== "no_competitive_results"));
});
