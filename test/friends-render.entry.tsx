import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChallengeLists, HandleCard, NoticeLine, PlayerSearchCard } from "../app/src/components/multiplayer/FriendPanels.tsx";
import { HistoryList } from "../app/src/components/multiplayer/LobbyPanels.tsx";
import { MatchPanel } from "../app/src/components/multiplayer/MatchPanel.tsx";
import { ResultPanel } from "../app/src/components/multiplayer/ResultPanel.tsx";
import type { ChallengeItem } from "../app/src/multiplayer/friends-protocol.ts";
import { groupChallenges, type Notice } from "../app/src/multiplayer/friends-logic.ts";
import { parseHistory, parseMatchView, type MatchView } from "../app/src/multiplayer/protocol.ts";
import type { Phase } from "../app/src/multiplayer/match-logic.ts";

const html = (el: unknown) => renderToStaticMarkup(el as never);
const NOW = Date.parse("2026-12-16T10:00:00Z");
const noop = () => {};

const item = (over: Partial<ChallengeItem> = {}): ChallengeItem => ({
  challengeId: "c1", direction: "received", status: "pending", expiresAt: "2026-12-16T10:04:32Z", matchId: null,
  otherUserId: "u2", otherDisplayName: "Fiona", ...over,
});

function lists(items: ChallengeItem[] | null, over: Record<string, unknown> = {}) {
  return html(h(ChallengeLists, {
    groups: items ? groupChallenges(items, NOW) : { incoming: [], outgoing: [], recent: [] },
    serverNow: NOW, loaded: items !== null, listNotice: null, stale: false, busy: false, busyKey: null,
    onAccept: noop, onDecline: noop, onCancel: noop, ...over,
  } as never));
}

/** The opening tag of the button with this aria-label, so attribute order never matters. */
function tag(out: string, label: string): string {
  const m = out.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`));
  assert.ok(m, `button "${label}" is rendered`);
  return m[0];
}

/** True when the tag carries the disabled attribute (not merely Tailwind's disabled: variant classes). */
const disabled = (t: string) => /\sdisabled(?:=""|\s|>)/.test(t);

// ----------------------------------------------------------------------------- username

test("handle card: unset shows a labelled input, help text and a save button", () => {
  const out = html(h(HandleCard, { state: { kind: "unset" }, notice: null, busy: false, onSave: noop }));
  assert.match(out, /<label[^>]*for="mp-handle"[^>]*>Username<\/label>/);
  assert.match(out, /<input[^>]*id="mp-handle"/);
  assert.match(out, /aria-describedby="mp-handle-help"/);
  assert.match(out, /3 to 20 characters/);
  assert.match(out, /Save username/);
});

test("handle card: a saved handle is shown with a Change button and no form", () => {
  const out = html(h(HandleCard, { state: { kind: "set", handle: "fast_fiona" }, notice: null, busy: false, onSave: noop }));
  assert.match(out, /data-testid="my-handle"[^>]*>@fast_fiona</);
  assert.match(out, />Change</);
  assert.doesNotMatch(out, /<input/);
});

test("handle card: loading and error states are distinct and show no form", () => {
  const loading = html(h(HandleCard, { state: { kind: "loading" }, notice: null, busy: false, onSave: noop }));
  const error = html(h(HandleCard, { state: { kind: "error" }, notice: null, busy: false, onSave: noop }));
  assert.match(loading, /aria-busy="true"/);
  assert.match(error, /role="alert"[^>]*>Your username could not be loaded/);
  assert.doesNotMatch(loading + error, /<input/);
});

test("handle card: the server's answer is announced; saving disables the input and button", () => {
  const err: Notice = { tone: "error", text: "That username is already taken. Choose another one." };
  const out = html(h(HandleCard, { state: { kind: "unset" }, notice: err, busy: true, onSave: noop }));
  assert.match(out, /role="alert"[^>]*>That username is already taken/);
  assert.equal(disabled(out.match(/<input[^>]*>/)?.[0] ?? ""), true);
  assert.equal(disabled(out.match(/<button[^>]*type="submit"[^>]*>/)?.[0] ?? ""), true);
  assert.match(out, /Saving…/);
});

test("notice line: success and info are polite status messages, errors are alerts, null renders nothing", () => {
  assert.match(html(h(NoticeLine, { notice: { tone: "success", text: "ok" } })), /role="status"/);
  assert.match(html(h(NoticeLine, { notice: { tone: "warn", text: "w" } })), /role="status"/);
  assert.match(html(h(NoticeLine, { notice: { tone: "error", text: "e" } })), /role="alert"/);
  assert.equal(html(h(NoticeLine, { notice: null })), "");
});

// ----------------------------------------------------------------------------- search

const player = { userId: "u2", displayName: "Fiona", isSelf: false };

test("search card: a found player shows display name, handle and a named Challenge button", () => {
  const out = html(h(PlayerSearchCard, { state: { kind: "found", player, query: "fast_fiona" }, notice: null, busy: false, busyKey: null, onSearch: noop, onChallenge: noop }));
  assert.match(out, /data-testid="search-result"/);
  assert.match(out, />Fiona</);
  assert.match(out, /@fast_fiona/);
  assert.doesNotMatch(out, /data-testid="self-badge"/);
  assert.equal(disabled(tag(out, "Challenge Fiona")), false);
});

test("search card: the current user gets a You badge, an explanation and no Challenge button", () => {
  const out = html(h(PlayerSearchCard, { state: { kind: "found", player: { ...player, isSelf: true }, query: "me_me" }, notice: null, busy: false, busyKey: null, onSearch: noop, onChallenge: noop }));
  assert.match(out, /data-testid="self-badge"[^>]*>You</);
  assert.match(out, /cannot challenge yourself/);
  assert.doesNotMatch(out, /aria-label="Challenge /);
});

test("search card: not found and rate limited show the server's message and no result", () => {
  for (const text of ["No player has that username.", "Too many requests. Try again in 30 s."]) {
    const out = html(h(PlayerSearchCard, { state: { kind: "empty", query: "ghost" }, notice: { tone: "info", text }, busy: false, busyKey: null, onSearch: noop, onChallenge: noop }));
    assert.match(out, new RegExp(text.replace(/[.]/g, "\\.")));
    assert.doesNotMatch(out, /data-testid="search-result"/);
  }
});

test("search card: while a request runs the field and buttons are disabled; the input has a label", () => {
  const out = html(h(PlayerSearchCard, { state: { kind: "searching" }, notice: null, busy: true, busyKey: "search", onSearch: noop, onChallenge: noop }));
  assert.match(out, /<label[^>]*for="mp-search"/);
  assert.equal(disabled(out.match(/<input[^>]*id="mp-search"[^>]*>/)?.[0] ?? ""), true);
  assert.match(out, /Searching…/);
});

test("search card: sending shows progress on the right button and disables it", () => {
  const out = html(h(PlayerSearchCard, { state: { kind: "found", player, query: "fast_fiona" }, notice: null, busy: true, busyKey: "send:u2", onSearch: noop, onChallenge: noop }));
  assert.equal(disabled(tag(out, "Challenge Fiona")), true);
  assert.match(out, /Sending…/);
});

// ----------------------------------------------------------------------------- incoming and outgoing challenges

test("incoming: shows who challenged, the expiry countdown and Accept and Decline buttons", () => {
  const out = lists([item()]);
  assert.match(out, /data-testid="incoming"/);
  assert.match(out, /Fiona challenged you/);
  assert.match(out, /Expires in 4:32/);
  assert.equal(disabled(tag(out, "Accept challenge from Fiona")), false);
  assert.equal(disabled(tag(out, "Decline challenge from Fiona")), false);
  assert.doesNotMatch(out, /data-testid="outgoing"/);
});

test("outgoing: a pending challenge shows its pending state, expiry and a Cancel button, and no Accept", () => {
  const out = lists([item({ direction: "sent", otherDisplayName: "Rival" })]);
  assert.match(out, /data-testid="outgoing"/);
  assert.match(out, /You challenged Rival/);
  assert.match(out, /data-testid="pending-label"[^>]*>Waiting for an answer</);
  assert.match(out, /Expires in 4:32/);
  assert.equal(disabled(tag(out, "Cancel challenge to Rival")), false);
  assert.doesNotMatch(out, /Accept challenge/);
});

test("expired: a pending challenge past its expiry has no Accept, Decline or Cancel and is listed as Expired", () => {
  const out = lists([item({ expiresAt: "2026-12-16T09:59:00Z" }), item({ challengeId: "c2", direction: "sent", expiresAt: "2026-12-16T09:59:00Z" })]);
  assert.doesNotMatch(out, /<button/);
  assert.doesNotMatch(out, /data-testid="incoming"|data-testid="outgoing"/);
  assert.match(out, /data-testid="recent"/);
  assert.equal((out.match(/>Expired</g) ?? []).length, 2);
});

test("terminal states: declined, cancelled and accepted are shown as read-only history with no actions", () => {
  const out = lists([
    item({ challengeId: "a", status: "declined" }),
    item({ challengeId: "b", direction: "sent", status: "cancelled" }),
    item({ challengeId: "c", direction: "sent", status: "accepted", matchId: "m1" }),
  ]);
  assert.match(out, />Declined</);
  assert.match(out, />Cancelled</);
  assert.match(out, />Accepted</);
  assert.doesNotMatch(out, /<button/);
});

test("challenges: loading, empty and stale states are each shown honestly", () => {
  assert.match(lists(null), /aria-busy="true"/);
  assert.match(lists([]), /data-testid="challenges-empty"/);
  assert.doesNotMatch(lists(null), /data-testid="challenges-empty"/);
  const stale = lists([item()], { stale: true });
  assert.match(stale, /data-testid="list-stale"/);
  assert.match(stale, /Fiona challenged you/);
  const failed = lists(null, { listNotice: { tone: "warn", text: "Could not reach the server. Check your connection and try again." } });
  assert.match(failed, /data-testid="list-notice"/);
  assert.doesNotMatch(failed, /aria-busy="true"/);
});

test("challenges: while an action runs every button is disabled so nothing can be sent twice", () => {
  const out = lists([item(), item({ challengeId: "c2", direction: "sent", otherDisplayName: "Rival" })], { busy: true, busyKey: "respond:c1" });
  assert.equal(disabled(tag(out, "Accept challenge from Fiona")), true);
  assert.match(tag(out, "Accept challenge from Fiona"), /aria-busy="true"/);
  assert.equal(disabled(tag(out, "Decline challenge from Fiona")), true);
  assert.equal(disabled(tag(out, "Cancel challenge to Rival")), true);
});

test("challenges: a challenge from a deleted account is named an unknown player", () => {
  assert.match(lists([item({ otherDisplayName: null, otherUserId: null })]), /Unknown player challenged you/);
});

// ----------------------------------------------------------------------------- friend match screens

const BASE = {
  match_id: "m1", state: "countdown", seat: 2, source: "challenge",
  starts_at: "2026-12-16T10:00:05Z", ends_at: "2026-12-16T10:01:05Z", submit_deadline: "2026-12-16T10:01:20Z",
  server_now: "2026-12-16T10:00:00Z", opponent: { display_name: "Fiona" },
  me: { submitted: false, reps: null, forfeited: false, left: false }, opponent_submitted: false, result: null,
};
const view = (over: Record<string, unknown> = {}): MatchView => parseMatchView({ ...BASE, ...over });

const matchProps = (m: MatchView, phase: Phase) => ({ match: m, phase, tally: 0, onTally: noop, onSubmit: noop, onLeave: noop, inFlight: false, notice: null, recovered: false });

test("friend match: the countdown screen names the real opponent, shows the 5 s countdown and keeps the testing-only label", () => {
  const out = html(h(MatchPanel, matchProps(view(), { kind: "starting", secondsLeft: 5 })));
  assert.match(out, /Friend match · vs Fiona/);
  assert.match(out, /data-testid="phase-clock"[^>]*>[\s\S]*>5</);
  assert.match(out, /data-testid="test-mode"[^>]*>Test mode · manual counts, not camera-verified/);
});

test("friend match: the race and the submission window use the same 60 s and 15 s clocks; the opponent score stays pending", () => {
  const race = html(h(MatchPanel, matchProps(view({ state: "active" }), { kind: "active", secondsLeft: 60 })));
  assert.match(race, />60</);
  assert.match(race, /Accepted scores appear when the match is decided/);
  assert.doesNotMatch(race, /data-testid="opponent-count"[^>]*>\d/);
  const submit = html(h(MatchPanel, matchProps(view({ state: "submitting" }), { kind: "submitting", secondsLeft: 15, submitted: false })));
  assert.match(submit, /15<[^>]*> s left to submit/);
  assert.match(submit, /Submit/);
});

test("quick play match screen keeps its own label (M1 regression)", () => {
  const out = html(h(MatchPanel, matchProps(view({ source: "quick_play" }), { kind: "starting", secondsLeft: 5 })));
  assert.match(out, /Quick Play · vs Fiona/);
  assert.doesNotMatch(out, /Friend match/);
});

const RESULT = { end_reason: "both_submitted", outcome: "win", winner_seat: 2, is_draw: false, opponent_reps: 8 };
const decided = (over: Record<string, unknown> = {}) => view({ state: "decided", opponent_submitted: null, me: { submitted: true, reps: 12, forfeited: false, left: false }, result: RESULT, ...over });

test("friend result: shows the server's win, both counts, the casual label, and only a Back button", () => {
  const out = html(h(ResultPanel, { match: decided(), onPlayAgain: noop, onBack: noop, busy: false }));
  assert.match(out, /You won/);
  assert.match(out, /Friend match · not ranked · client-reported counts/);
  assert.match(out, /data-testid="you-count"[^>]*>12</);
  assert.match(out, /data-testid="opponent-count"[^>]*>8</);
  assert.match(out, /Back to Multiplayer/);
  assert.doesNotMatch(out, /Play again/);
});

test("friend result: loss, draw, void and cancelled come only from the server's outcome", () => {
  const loss = html(h(ResultPanel, { match: decided({ result: { ...RESULT, outcome: "loss", winner_seat: 1 } }), onPlayAgain: noop, onBack: noop, busy: false }));
  assert.match(loss, /You lost/);
  const draw = html(h(ResultPanel, { match: decided({ result: { ...RESULT, outcome: "draw", winner_seat: null, is_draw: true, opponent_reps: 12 } }), onPlayAgain: noop, onBack: noop, busy: false }));
  assert.match(draw, /Draw/);
  const voided = html(h(ResultPanel, { match: view({ state: "void", opponent_submitted: null, result: { ...RESULT, outcome: "void", winner_seat: null, opponent_reps: null } }), onPlayAgain: noop, onBack: noop, busy: false }));
  assert.match(voided, /Match void/);
  const cancelled = html(h(ResultPanel, { match: view({ state: "cancelled", opponent_submitted: null, result: { ...RESULT, outcome: "cancelled", winner_seat: null, opponent_reps: null } }), onPlayAgain: noop, onBack: noop, busy: false }));
  assert.match(cancelled, /Match cancelled/);
});

test("quick play result keeps Play again and Back to Quick Play (M1 regression)", () => {
  const out = html(h(ResultPanel, { match: decided({ source: "quick_play" }), onPlayAgain: noop, onBack: noop, busy: false }));
  assert.match(out, /Play again/);
  assert.match(out, /Back to Quick Play/);
  assert.match(out, /Casual match · not ranked/);
});

// ----------------------------------------------------------------------------- history

test("history: friend and Quick Play matches share one list, labelled by source, with the server's results", () => {
  const items = parseHistory({ matches: [
    { match_id: "a", state: "decided", source: "challenge", seat: 2, created_at: "2026-12-16T10:00:00Z", submit_deadline: "x", my_reps: 11, result: { end_reason: "both_submitted", winner_seat: 2, is_draw: false, opponent_reps: 9 } },
    { match_id: "b", state: "decided", source: "quick_play", seat: 1, created_at: "2026-12-15T10:00:00Z", submit_deadline: "x", my_reps: 5, result: { end_reason: "both_submitted", winner_seat: 2, is_draw: false, opponent_reps: 8 } },
  ] });
  const out = html(h(HistoryList, { items, error: null }));
  assert.match(out, /data-testid="history-source"[^>]*>Friend</);
  assert.match(out, /data-testid="history-source"[^>]*>Quick Play</);
  assert.match(out, /Won/);
  assert.match(out, /Lost/);
  assert.match(out, /11 reps/);
});

test("history: rows without a source show no source label, and the empty state no longer says Quick Play only", () => {
  const items = parseHistory({ matches: [{ match_id: "a", state: "void", seat: 1, created_at: "2026-12-16T10:00:00Z", submit_deadline: "x", my_reps: null, result: null }] });
  assert.doesNotMatch(html(h(HistoryList, { items, error: null })), /history-source/);
  assert.match(html(h(HistoryList, { items: [], error: null })), /No matches yet/);
});
