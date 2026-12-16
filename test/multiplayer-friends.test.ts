import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HANDLE_CHECK_MESSAGE, checkHandleInput, parseChallengeList, parseFindPlayer, parseSendChallenge, parseSetHandle, type ChallengeItem,
} from "../app/src/multiplayer/friends-protocol.ts";
import { createFriendsService, readMyHandle, type ProfilesReader } from "../app/src/multiplayer/friends-service.ts";
import { createFriendsActions } from "../app/src/multiplayer/friends-actions.ts";
import {
  effectiveStatus, formatCountdown, groupChallenges, listPollDelayMs, newlyAcceptedOutgoing, otherName, secondsUntil, RECENT_LIMIT,
} from "../app/src/multiplayer/friends-logic.ts";
import { INITIAL_STATE, multiplayerReducer } from "../app/src/multiplayer/reducer.ts";
import { phaseOf } from "../app/src/multiplayer/match-logic.ts";
import { ProtocolError, parseHistory, parseMatchView } from "../app/src/multiplayer/protocol.ts";
import { createMultiplayerService, type RpcClient } from "../app/src/multiplayer/service.ts";

// ----------------------------------------------------------------------------- fake server

type Reply = unknown | ((args: Record<string, unknown> | undefined) => unknown);
interface Call { fn: string; args: Record<string, unknown> | undefined }

/** A fake RPC client. It records every call and answers with exactly the payload given, like the real server would. */
function fake(replies: Record<string, Reply>) {
  const calls: Call[] = [];
  const client: RpcClient = {
    async rpc(fn, args) {
      calls.push({ fn, args });
      const r = replies[fn];
      if (r === undefined) throw new Error(`unexpected rpc ${fn}`);
      const data = typeof r === "function" ? (r as (a: Record<string, unknown> | undefined) => unknown)(args) : r;
      if (data instanceof Error) return { data: null, error: { message: data.message } };
      return { data, error: null };
    },
  };
  return { client, calls };
}

const matchJson = (over: Record<string, unknown> = {}) => ({
  match_id: "m-friend", state: "countdown", seat: 2, source: "challenge",
  starts_at: "2026-12-16T10:00:05Z", ends_at: "2026-12-16T10:01:05Z", submit_deadline: "2026-12-16T10:01:20Z",
  server_now: "2026-12-16T10:00:00Z", opponent: { display_name: "Fiona" },
  me: { submitted: false, reps: null, forfeited: false, left: false }, opponent_submitted: false, result: null, ...over,
});

const actionsFor = (replies: Record<string, Reply>) => {
  const f = fake(replies);
  return { ...f, actions: createFriendsActions(createFriendsService(f.client)) };
};

// ----------------------------------------------------------------------------- A. username setup

test("handle input: trims, drops one leading @, lower-cases, and accepts the server's format", () => {
  assert.deepEqual(checkHandleInput("  @Fast_Fiona9 "), { ok: true, handle: "fast_fiona9" });
  assert.deepEqual(checkHandleInput("abc"), { ok: true, handle: "abc" });
  assert.deepEqual(checkHandleInput("a".repeat(20)), { ok: true, handle: "a".repeat(20) });
});

test("handle input: empty, short, long and bad characters are rejected with a reason", () => {
  assert.deepEqual(checkHandleInput("   "), { ok: false, reason: "empty" });
  assert.deepEqual(checkHandleInput("ab"), { ok: false, reason: "too_short" });
  assert.deepEqual(checkHandleInput("a".repeat(21)), { ok: false, reason: "too_long" });
  assert.deepEqual(checkHandleInput("fast fiona"), { ok: false, reason: "bad_characters" });
  assert.deepEqual(checkHandleInput("fiona-1"), { ok: false, reason: "bad_characters" });
  assert.deepEqual(checkHandleInput("@@fiona"), { ok: false, reason: "bad_characters" });
});

test("set_my_handle: a locally invalid handle never reaches the server", async () => {
  const { actions, calls } = actionsFor({ set_my_handle: { status: "ok", handle: "x" } });
  const o = await actions.saveHandle("a b");
  assert.equal(calls.length, 0);
  assert.equal(o.handle, null);
  assert.equal(o.notice.text, HANDLE_CHECK_MESSAGE.bad_characters);
  assert.equal(o.notice.tone, "error");
});

test("set_my_handle: sends the normalised handle with p_handle and reports the stored value", async () => {
  const { actions, calls } = actionsFor({ set_my_handle: { status: "ok", handle: "fast_fiona" } });
  const o = await actions.saveHandle("  @Fast_Fiona ");
  assert.deepEqual(calls, [{ fn: "set_my_handle", args: { p_handle: "fast_fiona" } }]);
  assert.equal(o.handle, "fast_fiona");
  assert.equal(o.notice.tone, "success");
  assert.match(o.notice.text, /@fast_fiona/);
});

test("set_my_handle: reserved_handle, invalid_handle, handle_taken and not_found each get their own message and set nothing", async () => {
  const texts = new Set<string>();
  for (const status of ["reserved_handle", "invalid_handle", "handle_taken", "not_found"]) {
    const { actions } = actionsFor({ set_my_handle: { status } });
    const o = await actions.saveHandle("valid_name");
    assert.equal(o.handle, null, status);
    assert.equal(o.notice.tone, "error", status);
    texts.add(o.notice.text);
  }
  assert.equal(texts.size, 4, "four different messages");
  const { actions } = actionsFor({ set_my_handle: { status: "reserved_handle" } });
  assert.match((await actions.saveHandle("admin")).notice.text, /reserved/i);
  const taken = actionsFor({ set_my_handle: { status: "handle_taken" } });
  assert.match((await taken.actions.saveHandle("fiona")).notice.text, /already taken/i);
});

test("set_my_handle: rate_limited shows the retry time and sets nothing", async () => {
  const { actions } = actionsFor({ set_my_handle: { status: "rate_limited", retry_after_seconds: 12 } });
  const o = await actions.saveHandle("fiona");
  assert.equal(o.handle, null);
  assert.equal(o.notice.tone, "warn");
  assert.match(o.notice.text, /12 s/);
});

test("set_my_handle: network and protocol failures never expose internal text", async () => {
  const net = actionsFor({ set_my_handle: new Error("FATAL: relation profiles secret_table") });
  const n = await net.actions.saveHandle("fiona");
  assert.equal(n.handle, null);
  assert.doesNotMatch(n.notice.text, /FATAL|secret_table|relation/);

  const odd = actionsFor({ set_my_handle: { status: "surprise" } });
  const p = await odd.actions.saveHandle("fiona");
  assert.equal(p.handle, null);
  assert.doesNotMatch(p.notice.text, /surprise|status/);
});

test("set_my_handle: an ok answer without a handle is a protocol error, not a success", () => {
  assert.throws(() => parseSetHandle({ status: "ok" }), ProtocolError);
});

test("profiles reader: returns the stored handle, null when unset, and error on any failure", async () => {
  const reader = (result: { data: unknown; error: unknown } | Error): ProfilesReader => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => { if (result instanceof Error) throw result; return result; } }) }) }),
  });
  assert.deepEqual(await readMyHandle(reader({ data: { handle: "fiona" }, error: null }), "u1"), { status: "ok", handle: "fiona" });
  assert.deepEqual(await readMyHandle(reader({ data: { handle: null }, error: null }), "u1"), { status: "ok", handle: null });
  assert.deepEqual(await readMyHandle(reader({ data: null, error: null }), "u1"), { status: "ok", handle: null });
  assert.deepEqual(await readMyHandle(reader({ data: null, error: { message: "boom" } }), "u1"), { status: "error" });
  assert.deepEqual(await readMyHandle(reader({ data: { other: 1 }, error: null }), "u1"), { status: "error" });
  assert.deepEqual(await readMyHandle(reader(new Error("offline")), "u1"), { status: "error" });
});

// ----------------------------------------------------------------------------- B. player search

test("search: a found player shows the server's display name and user id, and the server's is_self flag", async () => {
  const { actions, calls } = actionsFor({ find_player_by_handle: { status: "found", user_id: "u-2", display_name: "Fiona", is_self: false } });
  const o = await actions.search("@Fiona");
  assert.deepEqual(calls, [{ fn: "find_player_by_handle", args: { p_handle: "fiona" } }]);
  assert.deepEqual(o.player, { userId: "u-2", displayName: "Fiona", isSelf: false });
  assert.equal(o.query, "fiona");
  assert.equal(o.notice, null);
});

test("search: the current user is distinguished by the server's is_self flag", async () => {
  const { actions } = actionsFor({ find_player_by_handle: { status: "found", user_id: "me", display_name: "Me", is_self: true } });
  assert.equal((await actions.search("me_me")).player?.isSelf, true);
});

test("search: not_found returns no player and an info message; nothing is invented", async () => {
  const { actions } = actionsFor({ find_player_by_handle: { status: "not_found" } });
  const o = await actions.search("ghost");
  assert.equal(o.player, null);
  assert.equal(o.notice?.tone, "info");
  assert.match(o.notice?.text ?? "", /No player/);
});

test("search: invalid_handle from the server and invalid local input are both errors", async () => {
  const server = actionsFor({ find_player_by_handle: { status: "invalid_handle" } });
  const a = await server.actions.search("valid_name");
  assert.equal(a.player, null);
  assert.equal(a.notice?.tone, "error");

  const local = actionsFor({});
  const b = await local.actions.search("x");
  assert.equal(local.calls.length, 0);
  assert.equal(b.notice?.text, HANDLE_CHECK_MESSAGE.too_short);
});

test("search: rate_limited shows the retry time and returns no player", async () => {
  const { actions } = actionsFor({ find_player_by_handle: { status: "rate_limited", retry_after_seconds: 30 } });
  const o = await actions.search("fiona");
  assert.equal(o.player, null);
  assert.match(o.notice?.text ?? "", /30 s/);
});

test("search: a found answer missing a field is a protocol error, not a partial player", async () => {
  assert.throws(() => parseFindPlayer({ status: "found", user_id: "u" }), ProtocolError);
  const { actions } = actionsFor({ find_player_by_handle: { status: "found", user_id: "u" } });
  const o = await actions.search("fiona");
  assert.equal(o.player, null);
  assert.equal(o.notice?.tone, "error");
});

// ----------------------------------------------------------------------------- C. sending challenges

test("send_challenge: sent passes p_challenged_id and asks for a refresh", async () => {
  const { actions, calls } = actionsFor({ send_challenge: { status: "sent", challenge_id: "c1", expires_at: "2026-12-16T10:05:00Z", server_now: "2026-12-16T10:00:00Z" } });
  const o = await actions.challenge("u-2");
  assert.deepEqual(calls, [{ fn: "send_challenge", args: { p_challenged_id: "u-2" } }]);
  assert.equal(o.sent, true);
  assert.equal(o.refresh, true);
  assert.equal(o.notice.tone, "success");
});

test("send_challenge: already_pending explains which side holds it and refreshes", async () => {
  const base = { status: "already_pending", challenge_id: "c1", expires_at: "2026-12-16T10:05:00Z", server_now: "2026-12-16T10:00:00Z" };
  const mine = await actionsFor({ send_challenge: { ...base, direction: "from_caller" } }).actions.challenge("u-2");
  const theirs = await actionsFor({ send_challenge: { ...base, direction: "from_target" } }).actions.challenge("u-2");
  assert.equal(mine.sent, false);
  assert.match(mine.notice.text, /already have a pending/i);
  assert.match(theirs.notice.text, /already challenged you/i);
  assert.equal(mine.refresh && theirs.refresh, true);
});

test("send_challenge: busy, unavailable, not_found and invalid_target each have their own message and send nothing", async () => {
  const seen = new Map<string, string>();
  for (const status of ["busy", "unavailable", "not_found", "invalid_target"]) {
    const o = await actionsFor({ send_challenge: { status } }).actions.challenge("u-2");
    assert.equal(o.sent, false, status);
    seen.set(status, o.notice.text);
  }
  assert.equal(new Set(seen.values()).size, 4);
  assert.match(seen.get("busy") ?? "", /in a match or searching/i);
  assert.match(seen.get("unavailable") ?? "", /in a match right now/i);
});

test("send_challenge: rate_limited shows the retry time, sent is false and no refresh is forced", async () => {
  const o = await actionsFor({ send_challenge: { status: "rate_limited", retry_after_seconds: 1800 } }).actions.challenge("u-2");
  assert.equal(o.sent, false);
  assert.equal(o.refresh, false);
  assert.match(o.notice.text, /1800 s/);
});

test("send_challenge: an unknown status or direction is a protocol error", () => {
  assert.throws(() => parseSendChallenge({ status: "maybe" }), ProtocolError);
  assert.throws(() => parseSendChallenge({ status: "already_pending", challenge_id: "c", direction: "sideways", expires_at: "x", server_now: "y" }), ProtocolError);
});

// ----------------------------------------------------------------------------- D. incoming and outgoing challenges

const NOW = Date.parse("2026-12-16T10:00:00Z");
const item = (over: Partial<ChallengeItem> = {}): ChallengeItem => ({
  challengeId: "c1", direction: "received", status: "pending", expiresAt: "2026-12-16T10:05:00Z", matchId: null,
  otherUserId: "u-2", otherDisplayName: "Fiona", ...over,
});

const listJson = (rows: Record<string, unknown>[]) => ({ status: "ok", challenges: rows, server_now: "2026-12-16T10:00:00Z" });
const row = (over: Record<string, unknown> = {}) => ({
  challenge_id: "c1", direction: "received", status: "pending", expires_at: "2026-12-16T10:05:00Z", match_id: null,
  other_user_id: "u-2", other_display_name: "Fiona", ...over,
});

test("list_my_challenges: parses sent and received rows and the server clock", () => {
  const list = parseChallengeList(listJson([row(), row({ challenge_id: "c2", direction: "sent", status: "accepted", match_id: "m1" })]));
  assert.equal(list.items.length, 2);
  assert.equal(list.items[0]?.direction, "received");
  assert.equal(list.items[1]?.matchId, "m1");
  assert.equal(list.serverNow, "2026-12-16T10:00:00Z");
});

test("list_my_challenges: a deleted account (null name and id) is shown as an unknown player", () => {
  const list = parseChallengeList(listJson([row({ other_user_id: null, other_display_name: null })]));
  assert.equal(otherName(list.items[0]!), "Unknown player");
});

test("list_my_challenges: an empty list and a null list are both empty", () => {
  assert.deepEqual(parseChallengeList(listJson([])).items, []);
  assert.deepEqual(parseChallengeList({ status: "ok", challenges: null, server_now: "x" }).items, []);
});

test("list_my_challenges: unknown challenge status or direction is a protocol error", () => {
  assert.throws(() => parseChallengeList(listJson([row({ status: "mystery" })])), ProtocolError);
  assert.throws(() => parseChallengeList(listJson([row({ direction: "both" })])), ProtocolError);
  assert.throws(() => parseChallengeList({ status: "rate_limited" }), ProtocolError);
});

test("groups: pending received are incoming, pending sent are outgoing, everything else is recent", () => {
  const g = groupChallenges([
    item({ challengeId: "in", direction: "received" }),
    item({ challengeId: "out", direction: "sent" }),
    item({ challengeId: "dec", status: "declined" }),
    item({ challengeId: "can", direction: "sent", status: "cancelled" }),
  ], NOW);
  assert.deepEqual(g.incoming.map((c) => c.challengeId), ["in"]);
  assert.deepEqual(g.outgoing.map((c) => c.challengeId), ["out"]);
  assert.deepEqual(g.recent.map((c) => c.challengeId), ["dec", "can"]);
});

test("groups: the recent list is capped", () => {
  const many = Array.from({ length: 12 }, (_, i) => item({ challengeId: `d${i}`, status: "declined" }));
  assert.equal(groupChallenges(many, NOW).recent.length, RECENT_LIMIT);
});

test("accept: respond_to_challenge(accept=true) returns the real match, which opens as a friend match", async () => {
  const { actions, calls } = actionsFor({ respond_to_challenge: { status: "accepted", match: matchJson() } });
  const o = await actions.respond("c1", true);
  assert.deepEqual(calls, [{ fn: "respond_to_challenge", args: { p_challenge_id: "c1", p_accept: true } }]);
  assert.equal(o.match?.matchId, "m-friend");
  assert.equal(o.match?.source, "challenge");
  assert.equal(o.match?.opponentName, "Fiona");
  assert.equal(o.refresh, true);
  assert.equal(o.notice, null);
});

test("accept: an accepted answer without a valid match is a protocol error and opens nothing", async () => {
  const { actions } = actionsFor({ respond_to_challenge: { status: "accepted" } });
  const o = await actions.respond("c1", true);
  assert.equal(o.match, null);
  assert.equal(o.notice?.tone, "error");
});

test("decline: respond_to_challenge(accept=false) declines, opens no match and refreshes the list", async () => {
  const { actions, calls } = actionsFor({ respond_to_challenge: { status: "declined" } });
  const o = await actions.respond("c1", false);
  assert.deepEqual(calls[0]?.args, { p_challenge_id: "c1", p_accept: false });
  assert.equal(o.match, null);
  assert.equal(o.refresh, true);
  assert.match(o.notice?.text ?? "", /declined/i);
});

test("respond: terminal answers (expired, cancelled, not_found) open no match and refresh the list", async () => {
  for (const status of ["expired", "cancelled", "not_found"]) {
    const o = await actionsFor({ respond_to_challenge: { status } }).actions.respond("c1", true);
    assert.equal(o.match, null, status);
    assert.equal(o.refresh, true, status);
    assert.ok(o.notice, status);
  }
});

test("cancel: cancel_challenge passes p_challenge_id and refreshes after every answer", async () => {
  for (const status of ["cancelled", "expired", "already_responded", "not_found"]) {
    const { actions, calls } = actionsFor({ cancel_challenge: { status } });
    const o = await actions.cancel("c9");
    assert.deepEqual(calls, [{ fn: "cancel_challenge", args: { p_challenge_id: "c9" } }]);
    assert.equal(o.refresh, true, status);
    assert.ok(o.notice.text.length > 0, status);
  }
});

test("cancel: an unknown status is a protocol error with a safe message", async () => {
  const o = await actionsFor({ cancel_challenge: { status: "vanished" } }).actions.cancel("c1");
  assert.equal(o.refresh, false);
  assert.doesNotMatch(o.notice.text, /vanished/);
});

test("after sending, the next list shows the pending outgoing challenge with its server expiry", async () => {
  const { client } = fake({
    send_challenge: { status: "sent", challenge_id: "c1", expires_at: "2026-12-16T10:05:00Z", server_now: "2026-12-16T10:00:00Z" },
    list_my_challenges: listJson([row({ direction: "sent" })]),
  });
  const service = createFriendsService(client);
  const actions = createFriendsActions(service);
  const sent = await actions.challenge("u-2");
  assert.equal(sent.refresh, true);
  const list = await service.listMyChallenges();
  assert.ok(list.ok);
  const g = groupChallenges(list.ok ? list.value.items : [], Date.parse(list.ok ? list.value.serverNow : ""));
  assert.equal(g.outgoing.length, 1);
  assert.equal(secondsUntil(g.outgoing[0]!.expiresAt, NOW), 300);
  assert.equal(formatCountdown(300), "5:00");
});

// ----------------------------------------------------------------------------- E. expiry and terminal states

test("expiry: a pending challenge past its expiry on the server clock is expired, before and at the boundary", () => {
  const c = item({ expiresAt: "2026-12-16T10:00:30Z" });
  assert.equal(effectiveStatus(c, NOW), "pending");
  assert.equal(effectiveStatus(c, Date.parse("2026-12-16T10:00:29.001Z")), "pending");
  assert.equal(effectiveStatus(c, Date.parse("2026-12-16T10:00:30Z")), "expired");
  assert.equal(effectiveStatus(c, Date.parse("2026-12-16T10:01:00Z")), "expired");
});

test("expiry: terminal statuses are never changed by the clock", () => {
  for (const status of ["accepted", "declined", "cancelled", "expired"] as const) {
    assert.equal(effectiveStatus(item({ status, expiresAt: "2026-12-16T09:00:00Z" }), NOW), status);
  }
});

test("expiry: an expired pending challenge leaves incoming and outgoing and appears as expired in recent", () => {
  const g = groupChallenges([item({ expiresAt: "2026-12-16T09:59:00Z" }), item({ challengeId: "o", direction: "sent", expiresAt: "2026-12-16T09:59:00Z" })], NOW);
  assert.equal(g.incoming.length + g.outgoing.length, 0);
  assert.equal(g.recent.length, 2);
});

test("expiry: the countdown never goes negative and rounds up", () => {
  assert.equal(secondsUntil("2026-12-16T10:00:00.400Z", NOW), 1);
  assert.equal(secondsUntil("2026-12-16T09:00:00Z", NOW), 0);
  assert.equal(secondsUntil("not a date", NOW), 0);
  assert.equal(formatCountdown(65), "1:05");
  assert.equal(formatCountdown(-4), "0:00");
});

test("expiry: accepting an expired challenge on the server shows the expiry message and opens nothing", async () => {
  const o = await actionsFor({ respond_to_challenge: { status: "expired" } }).actions.respond("c1", true);
  assert.equal(o.match, null);
  assert.match(o.notice?.text ?? "", /expired/i);
});

test("expiry: cancelling an expired challenge says so", async () => {
  const o = await actionsFor({ cancel_challenge: { status: "expired" } }).actions.cancel("c1");
  assert.match(o.notice.text, /expired/i);
});

// ----------------------------------------------------------------------------- F. busy and rate-limited states

test("busy: accepting while in a match keeps the challenge pending and opens no match", async () => {
  const o = await actionsFor({ respond_to_challenge: { status: "busy" } }).actions.respond("c1", true);
  assert.equal(o.match, null);
  assert.equal(o.refresh, true);
  assert.match(o.notice?.text ?? "", /in a match already/i);
  assert.match(o.notice?.text ?? "", /stays open/i);
});

test("rate limit: every M2 call maps rate_limited to a retry message and no state change", async () => {
  const rl = { status: "rate_limited", retry_after_seconds: 7 };
  const f = actionsFor({ respond_to_challenge: rl, cancel_challenge: rl, send_challenge: rl, find_player_by_handle: rl, set_my_handle: rl });
  const results = [
    (await f.actions.respond("c", true)).notice,
    (await f.actions.cancel("c")).notice,
    (await f.actions.challenge("u")).notice,
    (await f.actions.search("fiona")).notice,
    (await f.actions.saveHandle("fiona")).notice,
  ];
  for (const n of results) {
    assert.equal(n?.tone, "warn");
    assert.match(n?.text ?? "", /7 s/);
  }
  assert.equal((await f.actions.respond("c", true)).match, null);
});

test("rate limit: a missing or zero retry time falls back to one second", async () => {
  const o = await actionsFor({ send_challenge: { status: "rate_limited" } }).actions.challenge("u");
  assert.match(o.notice.text, /1 s/);
});

test("polling: quick while an outgoing challenge waits, relaxed otherwise, backs off on failure and honours retry-after", () => {
  assert.equal(listPollDelayMs(true, 0, 0), 3_000);
  assert.equal(listPollDelayMs(false, 0, 0), 8_000);
  assert.ok(listPollDelayMs(true, 2, 0) > 3_000);
  assert.ok(listPollDelayMs(false, 9, 0) <= 30_000);
  assert.equal(listPollDelayMs(true, 0, 20), 20_000);
});

// ----------------------------------------------------------------------------- G. friend match navigation and state

test("friend match: the challenger learns of the match only when a sent challenge turns from pending to accepted", () => {
  const before = [item({ challengeId: "a", direction: "sent" }), item({ challengeId: "old", direction: "sent", status: "accepted", matchId: "m0" })];
  const after = [item({ challengeId: "a", direction: "sent", status: "accepted", matchId: "m1" }), item({ challengeId: "old", direction: "sent", status: "accepted", matchId: "m0" })];
  assert.deepEqual(newlyAcceptedOutgoing(before, after).map((c) => c.challengeId), ["a"]);
  assert.deepEqual(newlyAcceptedOutgoing(after, after), [], "already accepted rows are not reported again");
  assert.deepEqual(newlyAcceptedOutgoing(null, after), [], "the first load never triggers");
  assert.deepEqual(newlyAcceptedOutgoing([item({ challengeId: "r", direction: "received" })], [item({ challengeId: "r", direction: "received", status: "accepted", matchId: "m" })]), [], "received challenges are handled by the accept response");
});

test("friend match: the server's match view parses with its source and real opponent", () => {
  const v = parseMatchView(matchJson());
  assert.equal(v.source, "challenge");
  assert.equal(v.opponentName, "Fiona");
  assert.equal(v.seat, 2);
});

test("friend match: an unknown source is a protocol error; a view without one stays valid and unlabelled", () => {
  assert.throws(() => parseMatchView(matchJson({ source: "ranked" })), ProtocolError);
  const { source: _omit, ...noSource } = matchJson();
  assert.equal(parseMatchView(noSource).source, undefined);
});

test("friend match: the reducer opens the match screen from the accepted view, and the 5 s countdown comes from the server times", () => {
  const view = parseMatchView(matchJson());
  const s = multiplayerReducer(INITIAL_STATE, { type: "joined", value: { status: "matched", match: view } });
  assert.equal(s.screen.kind, "match");
  const serverNow = Date.parse(view.serverNow);
  assert.deepEqual(phaseOf(view, serverNow), { kind: "starting", secondsLeft: 5 });
  assert.deepEqual(phaseOf(view, serverNow + 5_000), { kind: "active", secondsLeft: 60 });
  // The submission window opens once the server reports the match as submitting; the 15 s grace comes from the server deadline.
  const submitting = parseMatchView(matchJson({ state: "submitting" }));
  assert.deepEqual(phaseOf(submitting, serverNow + 65_000), { kind: "submitting", secondsLeft: 15, submitted: false });
});

test("friend match: a restored in-match answer (the challenger's path) opens the same screen", () => {
  const view = parseMatchView(matchJson({ seat: 1, opponent: { display_name: "Me2" } }));
  const s = multiplayerReducer(INITIAL_STATE, { type: "restored", value: { status: "in_match", match: view } });
  assert.equal(s.screen.kind, "match");
  assert.equal(s.screen.kind === "match" && s.screen.match.source, "challenge");
});

test("friend match: late updates never revive or switch a finished friend match", () => {
  const live = parseMatchView(matchJson({ state: "active" }));
  const done = parseMatchView(matchJson({
    state: "decided", opponent_submitted: null, me: { submitted: true, reps: 10, forfeited: false, left: false },
    result: { end_reason: "both_submitted", outcome: "win", winner_seat: 2, is_draw: false, opponent_reps: 7 },
  }));
  let s = multiplayerReducer(INITIAL_STATE, { type: "joined", value: { status: "matched", match: live } });
  s = multiplayerReducer(s, { type: "match_updated", match: done });
  const stale = multiplayerReducer(s, { type: "match_updated", match: live });
  assert.equal(stale.screen.kind === "match" && stale.screen.match.state, "decided");
  const other = parseMatchView(matchJson({ match_id: "other" }));
  assert.equal(multiplayerReducer(s, { type: "match_updated", match: other }), s);
});

test("friend match: the final result shows only the server's numbers", () => {
  const done = parseMatchView(matchJson({
    state: "decided", opponent_submitted: null, me: { submitted: true, reps: 10, forfeited: false, left: false },
    result: { end_reason: "both_submitted", outcome: "loss", winner_seat: 1, is_draw: false, opponent_reps: 14 },
  }));
  assert.equal(done.result?.outcome, "loss");
  assert.equal(done.me.reps, 10);
  assert.equal(done.result?.opponentReps, 14);
});

// ----------------------------------------------------------------------------- H. match history

test("history: friend matches arrive in the same list, labelled by source, with the server's results", () => {
  const items = parseHistory({
    matches: [
      { match_id: "a", state: "decided", source: "challenge", seat: 2, created_at: "2026-12-16T10:00:00Z", submit_deadline: "x", my_reps: 11,
        result: { end_reason: "both_submitted", winner_seat: 2, is_draw: false, opponent_reps: 9 } },
      { match_id: "b", state: "decided", source: "quick_play", seat: 1, created_at: "2026-12-15T10:00:00Z", submit_deadline: "x", my_reps: 5,
        result: { end_reason: "both_submitted", winner_seat: 2, is_draw: false, opponent_reps: 8 } },
    ],
  });
  assert.deepEqual(items.map((i) => [i.matchId, i.source, i.outcome, i.myReps, i.opponentReps]), [
    ["a", "challenge", "win", 11, 9],
    ["b", "quick_play", "loss", 5, 8],
  ]);
});

test("history: rows without a source still parse (older views), and an unknown source is refused", () => {
  const base = { match_id: "a", state: "void", seat: 1, created_at: "x", submit_deadline: "x", my_reps: null, result: null };
  assert.equal(parseHistory({ matches: [base] })[0]?.source, undefined);
  assert.throws(() => parseHistory({ matches: [{ ...base, source: "ranked" }] }), ProtocolError);
});

test("history: the existing M1 list_my_matches call is unchanged (name and argument)", async () => {
  const f = fake({ list_my_matches: { status: "ok", matches: [] } });
  const r = await createMultiplayerService(f.client).listMyMatches(10);
  assert.ok(r.ok);
  assert.deepEqual(f.calls, [{ fn: "list_my_matches", args: { p_limit: 10 } }]);
});

// ----------------------------------------------------------------------------- isolation

test("scope: friend code calls only the six M2 RPCs and never touches Standard, rewards or rankings code", async () => {
  const { readFileSync } = await import("node:fs");
  const files = ["friends-protocol", "friends-service", "friends-actions", "friends-logic", "useFriends"].map((n) => readFileSync(new URL(`../app/src/multiplayer/${n}.ts`, import.meta.url), "utf8"));
  const text = files.join("\n");
  const rpcs = new Set([...text.matchAll(/(?:call|rpc)\(\s*(?:client\s*,\s*)?"([a-z_]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...rpcs].sort(), ["cancel_challenge", "find_player_by_handle", "list_my_challenges", "respond_to_challenge", "send_challenge", "set_my_handle"]);
  assert.doesNotMatch(text, /outbox|rewardsData|rankings|workout_submissions|localStorage|realtime|room_?code/i);
});
