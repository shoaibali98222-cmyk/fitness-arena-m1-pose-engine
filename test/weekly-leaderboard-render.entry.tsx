import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { LeaderboardCard } from "../app/src/components/rankings/LeaderboardCard.tsx";
import { RankingStatus } from "../app/src/components/rankings/RankingStatus.tsx";
import { YourPositionCard } from "../app/src/components/rankings/YourPositionCard.tsx";
import { Rankings } from "../app/src/pages/Rankings.tsx";
import { panelOf, reasonText, weekSubtitle } from "../app/src/data/rankings/rankingsView.ts";
import { createRankingsService } from "../app/src/data/rankings/supabaseRankingsService.ts";
import type { RankingsQuery } from "../app/src/data/rankings/types.ts";

const html = (el: unknown) => renderToStaticMarkup(el as never);
const Q: RankingsQuery = { metric: "weekly_reps", scope: "global", weekStart: "2026-12-14" };
const BOARD = {
  status: "ok", week_start: "2026-12-14T00:00:00Z", week_end: "2026-12-21T00:00:00Z", server_now: "2026-12-19T10:00:00Z", limit: 50, total_athletes: 3,
  entries: [
    { rank: 1, name: "delta_4", reps: 70, is_self: false },
    { rank: 2, name: "alpha_1", reps: 50, is_self: true },
    { rank: 3, name: "Athlete", reps: 15, is_self: false },
  ],
  me: { rank: 2, reps: 50 },
};
const serviceFor = (data: unknown) => createRankingsService({ rpc: async () => ({ data, error: null }), signedIn: true });
const week = "Mon 14 Dec 2026 00:00 UTC to Mon 21 Dec 2026 00:00 UTC. Resets every Monday at 00:00 UTC.";

test("real server rows render in rank order with handles, reps, the week window, and the player's row marked", async () => {
  const board = panelOf(await serviceFor(BOARD).getLeaderboard(Q));
  const out = html(h(LeaderboardCard, { title: "Push-ups this week", subtitle: week, board, unit: "reps", emptyText: "none", onRetry: () => {}, scopeSwitch: null }));
  assert.match(out, /delta_4[\s\S]*alpha_1[\s\S]*Athlete/);
  assert.match(out, />70</);
  assert.match(out, /Mon 14 Dec 2026 00:00 UTC to Mon 21 Dec 2026 00:00 UTC/);
  assert.equal((out.match(/aria-current="true"/g) ?? []).length, 1, "exactly one row is the player's");
  assert.match(out, /aria-current="true"[^>]*>[\s\S]*?alpha_1[\s\S]*?You/);
  assert.doesNotMatch(out, /Fixture|@|user_id/);
});

test("the player's position shows rank and field size from the server", async () => {
  const pos = panelOf(await serviceFor(BOARD).getMyPosition(Q));
  const out = html(h(YourPositionCard, { position: pos, onRetry: () => {}, title: "Your week" }));
  assert.match(out, />#2</);
  assert.match(out, /of 3/);
});

test("an empty week shows the empty message and no rows", async () => {
  const board = panelOf(await serviceFor({ ...BOARD, entries: [], total_athletes: 0, me: null }).getLeaderboard(Q));
  const out = html(h(LeaderboardCard, { title: "Push-ups this week", subtitle: week, board, unit: "reps", emptyText: "No accepted push-ups this week yet.", onRetry: () => {}, scopeSwitch: null }));
  assert.match(out, /No accepted push-ups this week yet\./);
  assert.doesNotMatch(out, /<li/);
  const pos = html(h(YourPositionCard, { position: panelOf(await serviceFor({ ...BOARD, entries: [], total_athletes: 0, me: null }).getMyPosition(Q)), onRetry: () => {}, title: "Your week" }));
  assert.match(pos, /Not ranked yet/);
});

test("Friends explains that it needs a real friend system, and shows no rows", async () => {
  const f = createRankingsService({ rpc: async () => { throw new Error("must not be called"); }, signedIn: true });
  const board = panelOf(await f.getLeaderboard({ ...Q, scope: "friends" }));
  const out = html(h(RankingStatus, { panel: board, emptyText: "" }));
  assert.match(out, /Not available yet/);
  assert.match(out, /real friend system/);
  assert.match(out, /does not make them a friend/);
  assert.equal(reasonText(["sign_in_required"])[0], "Sign in to see the weekly push-up leaderboard.");
});

test("the weekly board shows the exact window the SERVER reported, even when it is far from the device clock", async () => {
  const far = { ...BOARD, week_start: "2031-03-10T00:00:00Z", week_end: "2031-03-17T00:00:00Z" };
  const s = serviceFor(far);
  const win = panelOf(await s.getWeekWindow!(Q));
  const board = panelOf(await s.getLeaderboard(Q));
  const out = html(h(LeaderboardCard, { title: "Push-ups this week", subtitle: weekSubtitle(win, false), board, unit: "reps", emptyText: "none", onRetry: () => {}, scopeSwitch: null }));
  assert.match(out, /Mon 10 Mar 2031 00:00 UTC to Mon 17 Mar 2031 00:00 UTC/);
  assert.doesNotMatch(out, /Dec 2026/);
});

test("a malformed server window renders as an error and shows no dates", async () => {
  const s = serviceFor({ ...BOARD, week_start: "2026-12-15T00:00:00Z", week_end: "2026-12-22T00:00:00Z" });
  const win = panelOf(await s.getWeekWindow!(Q));
  const board = panelOf(await s.getLeaderboard(Q));
  const out = html(h(LeaderboardCard, { title: "Push-ups this week", subtitle: weekSubtitle(win, false), board, unit: "reps", emptyText: "none", onRetry: () => {}, scopeSwitch: null }));
  assert.match(out, /role="alert"/);
  assert.doesNotMatch(out, /Dec 2026|15 Dec|22 Dec/);
});

test("Rating -> Global for a signed-in user never claims that a server is missing", async () => {
  const s = serviceFor(BOARD);
  const out = html(h(RankingStatus, { panel: panelOf(await s.getLeaderboard({ metric: "rating", scope: "global", weekStart: "2026-12-14" })), emptyText: "" }));
  assert.match(out, /Not available yet/);
  assert.match(out, /rated multiplayer matches/);
  assert.doesNotMatch(out, /connected server/);
});

test("an error is shown as an error with retry, never as an empty or fake board", async () => {
  const s = createRankingsService({ rpc: async () => ({ data: null, error: { code: "XX000", message: "boom" } }), signedIn: true });
  const out = html(h(RankingStatus, { panel: panelOf(await s.getLeaderboard(Q)), emptyText: "", onRetry: () => {} }));
  assert.match(out, /role="alert"/);
  assert.match(out, /Try again/);
  assert.doesNotMatch(out, /boom/);
});

test("the weekly page names the exact UTC week, the counting rules, and marks Friends unavailable", () => {
  const out = html(h(MemoryRouter, { initialEntries: ["/rankings?metric=weekly_reps"] }, h(Rankings)));
  assert.match(out, /Push-ups this week/);
  assert.match(out, /Resets every Monday at 00:00 UTC/);
  // First paint: the server's window is not known yet, so the page shows the rule and NO dates.
  assert.match(out, /Monday 00:00 UTC to the next Monday 00:00 UTC\. Resets every Monday at 00:00 UTC\./);
  assert.doesNotMatch(out, /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} [A-Z][a-z]{2} \d{4}/, "no date is taken from the device clock");
  assert.match(out, /A workout counts in the week it was completed\./);
  assert.match(out, /your public handle and your weekly total are visible to other signed-in users/);
  assert.match(out, /Friends \(unavailable\)/);
  assert.match(out, /How weekly rankings count/);
  assert.match(out, /Beta practice and Multiplayer matches never count/);
  assert.match(out, /Only Standard workouts the server accepted count/);
  assert.doesNotMatch(out, /Competitive rating|League|Rating leaderboard/, "the weekly board does not mix in rating panels");
});

test("the rating page stays honest: casual unrated Multiplayer, no rating shown, with a way to the weekly board", () => {
  const out = html(h(MemoryRouter, { initialEntries: ["/rankings"] }, h(Rankings)));
  assert.match(out, /Rating is not active yet/);
  assert.match(out, /casual and unrated/);
  assert.match(out, /Open the weekly push-up leaderboard/);
  assert.match(out, /Competitive rating/);
  assert.match(out, /Rating leaderboard/);
  assert.doesNotMatch(out, /Resets every Monday|How weekly rankings count|Your week/, "the weekly panels are not mixed into the rating screen");
});
