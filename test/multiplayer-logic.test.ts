import { test } from "node:test";
import assert from "node:assert/strict";
import { sharedBarSplit, serverOffsetMs, phaseOf, backoffMs } from "../app/src/multiplayer/match-logic.ts";
import { parseMatchView, parseHistory, outcomeFor, ProtocolError, statusOf, type MatchView } from "../app/src/multiplayer/protocol.ts";
import { createMultiplayerService, type RpcClient } from "../app/src/multiplayer/service.ts";
import { INITIAL_STATE, multiplayerReducer } from "../app/src/multiplayer/reducer.ts";

// ----------------------------------------------------------------------------- shared proportional bar

test("shared bar: 12 vs 8 gives 60% / 40% and the caller leads", () => {
  assert.deepEqual(sharedBarSplit(12, 8), { youPct: 60, opponentPct: 40, leader: "you" });
});

test("shared bar: both at 12 is an exact 50/50 with no leader", () => {
  assert.deepEqual(sharedBarSplit(12, 12), { youPct: 50, opponentPct: 50, leader: "level" });
});

test("shared bar: opponent catches up to 15 vs 12 gives 44.44% / 55.56% and the opponent leads", () => {
  assert.deepEqual(sharedBarSplit(12, 15), { youPct: 44.44, opponentPct: 55.56, leader: "opponent" });
});

test("shared bar: zero against zero splits 50/50 with no division by zero", () => {
  assert.deepEqual(sharedBarSplit(0, 0), { youPct: 50, opponentPct: 50, leader: "level" });
});

test("shared bar: one side at zero takes the whole bar", () => {
  assert.deepEqual(sharedBarSplit(0, 5), { youPct: 0, opponentPct: 100, leader: "opponent" });
  assert.deepEqual(sharedBarSplit(7, 0), { youPct: 100, opponentPct: 0, leader: "you" });
});

test("shared bar: shares always add up to exactly 100 and never go negative", () => {
  for (let a = 0; a <= 120; a += 7) {
    for (let b = 0; b <= 120; b += 11) {
      const s = sharedBarSplit(a, b);
      assert.equal(Math.round((s.youPct + s.opponentPct) * 100) / 100, 100, `a=${a} b=${b}`);
      assert.ok(s.youPct >= 0 && s.opponentPct >= 0, `a=${a} b=${b}`);
    }
  }
});

test("shared bar: invalid numbers are treated as zero, not NaN", () => {
  assert.deepEqual(sharedBarSplit(Number.NaN, 4), { youPct: 0, opponentPct: 100, leader: "opponent" });
  assert.deepEqual(sharedBarSplit(-3, 0), { youPct: 50, opponentPct: 50, leader: "level" });
});

// ----------------------------------------------------------------------------- server clock and phases

test("server clock offset is measured at the midpoint of the request", () => {
  // Request sent at 1000 ms, answered at 1200 ms (midpoint 1100). Server says 5100 ms, so it is 4000 ms ahead.
  assert.equal(serverOffsetMs("1970-01-01T00:00:05.100Z", 1000, 1200), 4000);
});

const T0 = Date.parse("2026-12-14T10:00:00.000Z");

function viewAt(overrides: Partial<MatchView>): MatchView {
  return {
    matchId: "m1",
    state: "countdown",
    seat: 1,
    startsAt: new Date(T0 + 5_000).toISOString(),
    endsAt: new Date(T0 + 65_000).toISOString(),
    submitDeadline: new Date(T0 + 80_000).toISOString(),
    serverNow: new Date(T0).toISOString(),
    opponentName: "Rival",
    me: { submitted: false, reps: null, forfeited: false, left: false },
    opponentSubmitted: null,
    result: null,
    ...overrides,
  };
}

test("phase: before the start the countdown shows whole seconds left (5 to 1)", () => {
  assert.deepEqual(phaseOf(viewAt({}), T0), { kind: "starting", secondsLeft: 5 });
  assert.deepEqual(phaseOf(viewAt({}), T0 + 4_200), { kind: "starting", secondsLeft: 1 });
});

test("phase: during the 60-second race the timer counts down to the end", () => {
  assert.deepEqual(phaseOf(viewAt({ state: "active" }), T0 + 10_000), { kind: "active", secondsLeft: 55 });
});

test("phase: a countdown that has passed its start is shown as active until the server confirms", () => {
  assert.deepEqual(phaseOf(viewAt({ state: "countdown" }), T0 + 6_000), { kind: "active", secondsLeft: 59 });
});

test("phase: after the race the submission window runs to the deadline, with submitted state", () => {
  assert.deepEqual(phaseOf(viewAt({ state: "active" }), T0 + 66_000), { kind: "submitting", secondsLeft: 14, submitted: false });
  assert.deepEqual(
    phaseOf(viewAt({ state: "submitting", me: { submitted: true, reps: 9, forfeited: false, left: false } }), T0 + 70_000),
    { kind: "submitting", secondsLeft: 10, submitted: true },
  );
});

test("phase: past the deadline with no decision yet the screen waits for the server", () => {
  assert.deepEqual(phaseOf(viewAt({ state: "submitting" }), T0 + 81_000), { kind: "resolving" });
});

test("phase: terminal server states are shown as they are, whatever the clock says", () => {
  assert.deepEqual(phaseOf(viewAt({ state: "decided" }), T0), { kind: "decided" });
  assert.deepEqual(phaseOf(viewAt({ state: "void" }), T0 + 999_999), { kind: "void" });
  assert.deepEqual(phaseOf(viewAt({ state: "cancelled" }), T0), { kind: "cancelled" });
});

test("backoff: 2 s, 4 s, 8 s, then 15 s at most; no delay without failures", () => {
  assert.equal(backoffMs(0), 0);
  assert.equal(backoffMs(1), 2_000);
  assert.equal(backoffMs(2), 4_000);
  assert.equal(backoffMs(3), 8_000);
  assert.equal(backoffMs(4), 15_000);
  assert.equal(backoffMs(20), 15_000);
});

// ----------------------------------------------------------------------------- protocol parsing

const VIEW_JSON = {
  match_id: "m1", state: "decided", seat: 2, source: "quick_play",
  starts_at: "2026-12-14T10:00:05Z", ends_at: "2026-12-14T10:01:05Z", submit_deadline: "2026-12-14T10:01:20Z",
  server_now: "2026-12-14T10:02:00Z", opponent: { display_name: "Rival" },
  me: { submitted: true, reps: 9, forfeited: false, left: false }, opponent_submitted: null,
  result: { end_reason: "both_submitted", outcome: "loss", winner_seat: 1, is_draw: false, opponent_reps: 14 },
};

test("protocol: a valid match view parses into typed fields, including the revealed opponent score", () => {
  const v = parseMatchView(VIEW_JSON);
  assert.equal(v.matchId, "m1");
  assert.equal(v.seat, 2);
  assert.equal(v.result?.outcome, "loss");
  assert.equal(v.result?.opponentReps, 14);
  assert.equal(v.opponentName, "Rival");
});

test("protocol: a missing field is a protocol error, never a silent default", () => {
  const { match_id: _drop, ...broken } = VIEW_JSON;
  assert.throws(() => parseMatchView(broken), ProtocolError);
});

test("protocol: unknown states and outcomes are rejected", () => {
  assert.throws(() => parseMatchView({ ...VIEW_JSON, state: "won_by_magic" }), ProtocolError);
  assert.throws(() => parseMatchView({ ...VIEW_JSON, result: { ...VIEW_JSON.result, outcome: "maybe" } }), ProtocolError);
});

test("protocol: a non-boolean opponent_submitted is rejected", () => {
  assert.throws(() => parseMatchView({ ...VIEW_JSON, opponent_submitted: "yes" }), ProtocolError);
});

test("protocol: an open match has no result and no opponent score", () => {
  const open = parseMatchView({ ...VIEW_JSON, state: "submitting", result: null, opponent_submitted: true });
  assert.equal(open.result, null);
  assert.equal(open.opponentSubmitted, true);
});

test("protocol: statusOf rejects a response that is not an object with a status", () => {
  assert.throws(() => statusOf(null), ProtocolError);
  assert.throws(() => statusOf({ status: 3 }), ProtocolError);
  assert.equal(statusOf({ status: "queued" }), "queued");
});

test("protocol: the caller's outcome is derived from the winner seat and the draw flag", () => {
  assert.equal(outcomeFor("decided", 1, 1, false), "win");
  assert.equal(outcomeFor("decided", 2, 1, false), "loss");
  assert.equal(outcomeFor("decided", 2, null, true), "draw");
  assert.equal(outcomeFor("void", 1, null, false), "void");
  assert.equal(outcomeFor("cancelled", 1, null, false), "cancelled");
  assert.equal(outcomeFor("submitting", 1, null, false), null);
});

test("protocol: history rows map to outcomes; open matches have none", () => {
  const items = parseHistory({
    matches: [
      { match_id: "a", state: "decided", seat: 1, source: "quick_play", created_at: "2026-12-14T09:00:00Z", submit_deadline: "x", my_reps: 12,
        result: { end_reason: "both_submitted", winner_seat: 1, is_draw: false, opponent_reps: 8 } },
      { match_id: "b", state: "submitting", seat: 2, source: "quick_play", created_at: "2026-12-14T09:05:00Z", submit_deadline: "x", my_reps: null, result: null },
      { match_id: "c", state: "cancelled", seat: 1, source: "quick_play", created_at: "2026-12-14T09:10:00Z", submit_deadline: "x", my_reps: null,
        result: { end_reason: "cancelled_in_countdown", winner_seat: null, is_draw: false, opponent_reps: null } },
    ],
  });
  assert.deepEqual(items.map((i) => i.outcome), ["win", null, "cancelled"]);
  assert.equal(items[0].opponentReps, 8);
});

test("protocol: an empty history is an empty list, not an error", () => {
  assert.deepEqual(parseHistory({ status: "ok", matches: [], server_now: "2026-12-14T10:00:00Z" }), []);
});

// ----------------------------------------------------------------------------- service contract

/** A scripted RPC client: records every call and answers from a queue. */
function fakeClient(answers: Array<{ data?: unknown; error?: { message: string } | null } | Error>) {
  const calls: Array<{ fn: string; args?: Record<string, unknown> }> = [];
  const client: RpcClient = {
    rpc(fn, args) {
      calls.push({ fn, args });
      const next = answers.shift();
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve({ data: next?.data ?? null, error: next?.error ?? null });
    },
  };
  return { client, calls };
}

test("service: join calls join_quick_play with no arguments and returns a matched view", async () => {
  const { client, calls } = fakeClient([{ data: { status: "matched", match: VIEW_JSON } }]);
  const r = await createMultiplayerService(client).joinQuickPlay();
  assert.deepEqual(calls, [{ fn: "join_quick_play", args: undefined }]);
  assert.ok(r.ok && r.value.status === "matched" && r.value.match.matchId === "m1");
});

test("service: a queued join returns the queue expiry, never a match", async () => {
  const { client } = fakeClient([{ data: { status: "queued", queue_expires_at: "2026-12-14T10:01:00Z", server_now: "2026-12-14T10:00:00Z" } }]);
  const r = await createMultiplayerService(client).joinQuickPlay();
  assert.ok(r.ok && r.value.status === "queued" && r.value.queueExpiresAt === "2026-12-14T10:01:00Z");
});

test("service: rate limits are reported as their own error kind with the retry delay", async () => {
  const { client } = fakeClient([{ data: { status: "rate_limited", retry_after_seconds: 42 } }]);
  const r = await createMultiplayerService(client).joinQuickPlay();
  assert.deepEqual(r, { ok: false, error: { kind: "rate_limited", retryAfterSeconds: 42 } });
});

test("service: a database error is a network error, not a protocol error", async () => {
  const { client } = fakeClient([{ data: null, error: { message: "connection reset" } }]);
  const r = await createMultiplayerService(client).getMyMatch();
  assert.deepEqual(r, { ok: false, error: { kind: "network", message: "connection reset" } });
});

test("service: a thrown transport error is a network error", async () => {
  const { client } = fakeClient([new Error("offline")]);
  const r = await createMultiplayerService(client).getMyMatch();
  assert.ok(!r.ok && r.error.kind === "network" && r.error.message === "offline");
});

test("service: an unknown status from the server is a protocol error", async () => {
  const { client } = fakeClient([{ data: { status: "accepted_by_magic" } }]);
  const r = await createMultiplayerService(client).leaveQuickPlay();
  assert.ok(!r.ok && r.error.kind === "protocol");
});

test("service: submit sends p_match_id and p_reps and returns the recorded view", async () => {
  const { client, calls } = fakeClient([{ data: { status: "recorded", match: VIEW_JSON } }]);
  const r = await createMultiplayerService(client).submitResult("m1", 9);
  assert.deepEqual(calls, [{ fn: "submit_match_result", args: { p_match_id: "m1", p_reps: 9 } }]);
  assert.ok(r.ok && r.value.status === "recorded");
});

test("service: a refused submission is returned as its status, with no view invented", async () => {
  const { client } = fakeClient([{ data: { status: "too_early" } }]);
  const r = await createMultiplayerService(client).submitResult("m1", 9);
  assert.deepEqual(r, { ok: true, value: { status: "too_early" } });
});

test("service: leave and get-by-id send the match id under the exact argument name", async () => {
  const { client, calls } = fakeClient([
    { data: { status: "not_participant" } },
    { data: { status: "not_participant" } },
  ]);
  const svc = createMultiplayerService(client);
  await svc.getMatch("m9");
  await svc.leaveMatch("m9");
  assert.deepEqual(calls.map((c) => [c.fn, c.args]), [
    ["get_match_by_id", { p_match_id: "m9" }],
    ["leave_match", { p_match_id: "m9" }],
  ]);
});

test("service: history sends p_limit and parses the rows", async () => {
  const { client, calls } = fakeClient([{ data: { status: "ok", matches: [], server_now: "2026-12-14T10:00:00Z" } }]);
  const r = await createMultiplayerService(client).listMyMatches(10);
  assert.deepEqual(calls, [{ fn: "list_my_matches", args: { p_limit: 10 } }]);
  assert.ok(r.ok && Array.isArray(r.value) && r.value.length === 0);
});

// ----------------------------------------------------------------------------- reducer transitions

test("reducer: start shows busy and clears any banner", () => {
  const s = multiplayerReducer({ ...INITIAL_STATE, banner: { kind: "reconnecting" } }, { type: "start" });
  assert.equal(s.busy, true);
  assert.equal(s.banner, null);
});

test("reducer: a queued join moves to searching with the expiry", () => {
  const s = multiplayerReducer(INITIAL_STATE, { type: "joined", value: { status: "queued", queueExpiresAt: "t", serverNow: "t" } });
  assert.deepEqual(s.screen, { kind: "searching", queueExpiresAt: "t" });
  assert.equal(s.busy, false);
});

test("reducer: a matched join moves straight into the match", () => {
  const match = parseMatchView(VIEW_JSON);
  const s = multiplayerReducer(INITIAL_STATE, { type: "joined", value: { status: "matched", match } });
  assert.deepEqual(s.screen, { kind: "match", match });
});

test("reducer: restore after a reload picks the real state (in match, queued, expired, none)", () => {
  const match = parseMatchView(VIEW_JSON);
  assert.equal(multiplayerReducer(INITIAL_STATE, { type: "restored", value: { status: "in_match", match } }).screen.kind, "match");
  assert.equal(multiplayerReducer(INITIAL_STATE, { type: "restored", value: { status: "queued", queueExpiresAt: "t", serverNow: "t" } }).screen.kind, "searching");
  assert.equal(multiplayerReducer(INITIAL_STATE, { type: "restored", value: { status: "queue_expired", serverNow: "t" } }).screen.kind, "no_opponent");
  assert.equal(multiplayerReducer(INITIAL_STATE, { type: "restored", value: { status: "none", serverNow: "t" } }).screen.kind, "idle");
});

test("reducer: a network failure shows reconnecting and counts the failure for backoff", () => {
  const s1 = multiplayerReducer(INITIAL_STATE, { type: "failed", error: { kind: "network", message: "x" } });
  const s2 = multiplayerReducer(s1, { type: "failed", error: { kind: "network", message: "x" } });
  assert.deepEqual(s2.banner, { kind: "reconnecting" });
  assert.equal(s2.failures, 2);
  assert.equal(multiplayerReducer(s2, { type: "succeeded" }).failures, 0);
});

test("reducer: a rate limit and a protocol error each have their own banner", () => {
  assert.deepEqual(
    multiplayerReducer(INITIAL_STATE, { type: "failed", error: { kind: "rate_limited", retryAfterSeconds: 9 } }).banner,
    { kind: "rate_limited", seconds: 9 },
  );
  assert.deepEqual(
    multiplayerReducer(INITIAL_STATE, { type: "failed", error: { kind: "protocol", message: "bad" } }).banner,
    { kind: "error", message: "bad" },
  );
});

test("reducer: a match update replaces the view and clears the reconnect banner", () => {
  // An open match: a finished match is final and takes no further updates (see multiplayer-stale.test.ts).
  const match = parseMatchView({ ...VIEW_JSON, state: "submitting", opponent_submitted: false, result: null });
  const s = multiplayerReducer({ ...INITIAL_STATE, screen: { kind: "match", match }, banner: { kind: "reconnecting" }, failures: 3 }, { type: "match_updated", match });
  assert.deepEqual(s.screen, { kind: "match", match });
  assert.equal(s.banner, null);
  assert.equal(s.failures, 0);
});

test("reducer: queue expiry, queue leave and back-to-lobby return to the right screens", () => {
  assert.equal(multiplayerReducer(INITIAL_STATE, { type: "queue_expired" }).screen.kind, "no_opponent");
  assert.equal(multiplayerReducer(INITIAL_STATE, { type: "queue_left" }).screen.kind, "idle");
  assert.equal(multiplayerReducer(INITIAL_STATE, { type: "back_to_lobby" }).screen.kind, "idle");
});
