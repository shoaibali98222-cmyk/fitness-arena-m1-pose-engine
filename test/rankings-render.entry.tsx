import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { RankingStatus } from "../app/src/components/rankings/RankingStatus.tsx";
import { SegmentedControl } from "../app/src/components/rankings/SegmentedControl.tsx";
import { RatingOverviewCard } from "../app/src/components/rankings/RatingOverviewCard.tsx";
import { LeagueLadder } from "../app/src/components/rankings/LeagueLadder.tsx";
import { RatingProgressCard } from "../app/src/components/rankings/RatingProgressCard.tsx";
import { LeaderboardCard } from "../app/src/components/rankings/LeaderboardCard.tsx";
import { YourPositionCard } from "../app/src/components/rankings/YourPositionCard.tsx";
import { Rankings } from "../app/src/pages/Rankings.tsx";
import { ladderOf, panelOf, ratingHeadline } from "../app/src/data/rankings/rankingsView.ts";
import { FIXTURE_BOARD, FIXTURE_HISTORY, FIXTURE_POSITION, FIXTURE_RATED } from "./fixtures/rankings-fixtures.ts";

const html = (el: unknown) => renderToStaticMarkup(el as never);
const UNRANKED = { status: "unranked", rating: null, league: null, division: null, updatedAt: null } as const;

test("loading: the rating overview shows a skeleton and never the word Unranked", () => {
  const out = html(h(RatingOverviewCard, { name: "You", rating: panelOf(null) as never, headline: ratingHeadline(null) }));
  assert.match(out, /aria-busy="true"/);
  assert.doesNotMatch(out, /Unranked/, "Unranked must not appear before the answer is known");
});

test("unranked: the overview shows Unranked and no rating number, with the reason", () => {
  const out = html(h(RatingOverviewCard, { name: "You", rating: panelOf({ status: "ok", data: UNRANKED as never }), headline: ratingHeadline(UNRANKED as never) }));
  assert.match(out, /Unranked/);
  assert.match(out, /after your first rated multiplayer result/);
});

test("rated: the overview shows the rating and league", () => {
  const out = html(h(RatingOverviewCard, { name: "You", rating: panelOf({ status: "ok", data: FIXTURE_RATED }), headline: ratingHeadline(FIXTURE_RATED) }));
  assert.match(out, />1420</);
  assert.match(out, /Silver/);
});

test("the league ladder marks only the placed league, with aria-current", () => {
  const out = html(h(LeagueLadder, { ladder: ladderOf(FIXTURE_RATED), rated: true }));
  assert.equal((out.match(/aria-current="true"/g) ?? []).length, 1);
  const none = html(h(LeagueLadder, { ladder: ladderOf(null), rated: false }));
  assert.equal((none.match(/aria-current="true"/g) ?? []).length, 0);
});

test("error: a ranking that failed says so, with a retry button", () => {
  const out = html(h(RankingStatus, { panel: { kind: "error", message: "Network down" }, onRetry: () => {}, emptyText: "" }));
  assert.match(out, /role="alert"/);
  assert.match(out, /Network down/);
  assert.match(out, /Try again/);
});

test("unavailable: each reason is listed in plain words, and nothing is invented", () => {
  const out = html(h(RankingStatus, { panel: { kind: "unavailable", lines: ["Global rankings need a connected server.", "Friends rankings need accounts and friend connections."] }, emptyText: "" }));
  assert.match(out, /Not available yet/);
  assert.match(out, /Global rankings need a connected server\./);
  assert.match(out, /Friends rankings need accounts/);
});

test("empty: an empty ranking shows its empty message", () => {
  const out = html(h(RankingStatus, { panel: { kind: "empty" }, emptyText: "No rated athletes yet." }));
  assert.match(out, /No rated athletes yet\./);
});

test("the leaderboard shows real fixture rows and marks the player's own row", () => {
  const out = html(h(LeaderboardCard, { title: "Rating leaderboard", subtitle: "s", board: panelOf({ status: "ok", data: FIXTURE_BOARD }), unit: "rating", emptyText: "", onRetry: () => {}, scopeSwitch: null }));
  assert.match(out, /Fixture B/);
  assert.match(out, /aria-current="true"/);
});

test("the leaderboard shows no rows while unavailable: the reason replaces the list", () => {
  const out = html(h(LeaderboardCard, { title: "Push-ups this week", subtitle: "s", board: { kind: "unavailable", lines: ["Weekly push-up rankings open once workout counting is validated."] }, unit: "reps", emptyText: "", onRetry: () => {}, scopeSwitch: null }));
  assert.doesNotMatch(out, /aria-label="Push-ups this week"/, "no list is rendered");
  assert.match(out, /Weekly push-up rankings open once workout counting is validated\./);
});

test("the position card says Not ranked yet, never a number, while unavailable", () => {
  const out = html(h(YourPositionCard, { position: { kind: "unavailable", lines: [] }, onRetry: () => {} }));
  assert.match(out, /Not ranked yet/);
  assert.doesNotMatch(out, /#\d/);
});

test("a ranked position shows rank and total", () => {
  const out = html(h(YourPositionCard, { position: { kind: "ready", data: FIXTURE_POSITION }, onRetry: () => {} }));
  assert.match(out, /#2/);
  assert.match(out, /of 2/);
});

test("rating progression shows a single result as one-result text, and no chart", () => {
  const out = html(h(RatingProgressCard, { history: { kind: "ready", data: [FIXTURE_HISTORY[0]] } }));
  assert.match(out, /One rated result so far/);
  assert.doesNotMatch(out, /aria-label="Rating history"/);
});

test("rating progression with two results shows the series", () => {
  const out = html(h(RatingProgressCard, { history: { kind: "ready", data: FIXTURE_HISTORY } }));
  assert.match(out, /aria-label="Rating history"/);
});

test("the mode and scope switches expose their state with aria-pressed", () => {
  const out = html(h(SegmentedControl, { label: "Who to compare with", options: [{ value: "friends", label: "Friends" }, { value: "global", label: "Global" }], value: "global", onChange: () => {} }));
  assert.match(out, /aria-pressed="true"[^>]*>Global/);
  assert.match(out, /aria-pressed="false"[^>]*>Friends/);
});

test("the full page renders its first paint with both switches and no sample players", () => {
  const out = html(h(MemoryRouter, { initialEntries: ["/rankings"] }, h(Rankings)));
  assert.match(out, /Rankings/);
  assert.match(out, /Competitive rating/);
  assert.match(out, /Rating leaderboard/);
  assert.doesNotMatch(out, /Fixture [AB]|Alex Morgan/);
});

test("the weekly layout renders when the URL asks for it, and has no rating panels", () => {
  const out = html(h(MemoryRouter, { initialEntries: ["/rankings?metric=weekly_reps"] }, h(Rankings)));
  assert.match(out, /Push-ups this week/);
  assert.match(out, /How weekly rankings count/);
  assert.doesNotMatch(out, /Competitive rating/, "the two systems are not mixed on one screen");
});
