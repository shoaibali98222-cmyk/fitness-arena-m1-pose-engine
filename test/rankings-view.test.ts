import { test } from "node:test";
import assert from "node:assert/strict";
import {
  REASON_COPY, boardRows, ladderOf, panelOf, positionLine, progressionState, ratingHeadline, reasonText,
} from "../app/src/data/rankings/rankingsView.ts";
import { LEAGUE_NAMES, type RatingState } from "../app/src/data/rankings/types.ts";
import { FIXTURE_BOARD, FIXTURE_HISTORY, FIXTURE_POSITION, FIXTURE_RATED } from "./fixtures/rankings-fixtures.ts";

test("panelOf maps every result status, and null means loading", () => {
  assert.deepEqual(panelOf(null), { kind: "loading" });
  assert.deepEqual(panelOf({ status: "ok", data: 1 }), { kind: "ready", data: 1 });
  assert.deepEqual(panelOf({ status: "empty" }), { kind: "empty" });
  assert.deepEqual(panelOf({ status: "error", message: "x" }), { kind: "error", message: "x" });
  assert.deepEqual(panelOf({ status: "unavailable", reasons: ["no_backend"] }), { kind: "unavailable", lines: [REASON_COPY.no_backend] });
});

test("the approved reason copy is exact and complete", () => {
  assert.equal(REASON_COPY.no_accounts, "Friends rankings need accounts and friend connections.");
  assert.equal(REASON_COPY.no_backend, "Global rankings need a connected server.");
  assert.equal(REASON_COPY.no_competitive_results, "Players stay unranked until they complete rated multiplayer matches.");
  assert.equal(REASON_COPY.no_validated_records, "Weekly push-up rankings open once workout counting is validated.");
  assert.equal(reasonText(["no_accounts", "no_backend"]).length, 2);
});

test("an unranked player never sees a rating number", () => {
  const h = ratingHeadline({ status: "unranked", rating: null, league: null, division: null, updatedAt: null });
  assert.equal(h.title, "Unranked");
  assert.equal(h.tone, "neutral");
  assert.equal(/\d/.test(h.title), false);
  assert.equal(ratingHeadline(null).title, "Unranked");
});

test("a rated player sees their rating and league", () => {
  const h = ratingHeadline(FIXTURE_RATED);
  assert.equal(h.title, "1420");
  assert.equal(h.body, "Silver");
  assert.equal(h.tone, "accent");
});

test("a rated status with no rating value still shows Unranked, never a blank number", () => {
  const broken: RatingState = { status: "rated", rating: null, league: "Gold", division: null, updatedAt: null };
  assert.equal(ratingHeadline(broken).title, "Unranked");
});

test("the league ladder places the player only after a rated result, and only in their own league", () => {
  assert.equal(ladderOf(null).filter((r) => r.placed).length, 0);
  const unranked: RatingState = { status: "unranked", rating: null, league: null, division: null, updatedAt: null };
  assert.equal(ladderOf(unranked).filter((r) => r.placed).length, 0, "unranked is never placed");
  const placed = ladderOf(FIXTURE_RATED).filter((r) => r.placed);
  assert.deepEqual(placed.map((r) => r.name), ["Silver"]);
  assert.deepEqual(ladderOf(null).map((r) => r.name), [...LEAGUE_NAMES], "the ladder shape is always shown");
});

test("progression needs at least two rated results before a line is shown", () => {
  assert.equal(progressionState({ kind: "loading" }), "loading");
  assert.equal(progressionState({ kind: "unavailable", lines: [] }), "not_available");
  assert.equal(progressionState({ kind: "ready", data: [] }), "empty");
  assert.equal(progressionState({ kind: "ready", data: [FIXTURE_HISTORY[0]] }), "single");
  assert.equal(progressionState({ kind: "ready", data: FIXTURE_HISTORY }), "series");
});

test("the leaderboard marks the player's own row from the service's isSelf flag", () => {
  const rows = boardRows(FIXTURE_BOARD);
  assert.equal(rows.filter((r) => r.isSelf).length, 1);
  assert.equal(rows.find((r) => r.isSelf)!.rank, 2);
});

test("a player's position is shown only when ranked", () => {
  assert.equal(positionLine({ kind: "loading" }), "Not ranked yet");
  assert.equal(positionLine({ kind: "unavailable", lines: [] }), "Not ranked yet");
  assert.equal(positionLine({ kind: "ready", data: FIXTURE_POSITION }), "#2 of 2");
});
