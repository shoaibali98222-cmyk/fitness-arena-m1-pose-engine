import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseMatchView, type MatchView } from "../app/src/multiplayer/protocol.ts";
import { createMultiplayerService, type RpcClient } from "../app/src/multiplayer/service.ts";
import { createSubmitController } from "../app/src/multiplayer/submit-controller.ts";
import { createResponseGuard } from "../app/src/multiplayer/response-guard.ts";
import {
  INITIAL_STATE, acceptsMatchUpdate, multiplayerReducer, type MultiplayerAction, type MultiplayerState, type Screen,
} from "../app/src/multiplayer/reducer.ts";

/**
 * Stale responses. An older answer can arrive after a newer one (or after one of the player's own actions) because the
 * requests overlap and the network does not keep order. Every test below pins one arrival order and checks that the
 * screen keeps the newer truth. Answers are controlled by hand: an RPC stays pending until the test answers it.
 */

// ----------------------------------------------------------------------------- fixtures

const BASE = {
  match_id: "m1", state: "submitting", seat: 1, source: "quick_play",
  starts_at: "2026-12-14T10:00:05Z", ends_at: "2026-12-14T10:01:05Z", submit_deadline: "2026-12-14T10:01:20Z",
  server_now: "2026-12-14T10:01:10Z", opponent: { display_name: "Rival" },
  me: { submitted: false, reps: null, forfeited: false, left: false }, opponent_submitted: false, result: null,
};
const SUBMITTED = { submitted: true, reps: 9, forfeited: false, left: false };
const LEFT_AFTER = { ...SUBMITTED, left: true };
const FORFEITED = { submitted: false, reps: null, forfeited: true, left: true };
const DECIDED = { end_reason: "both_submitted", outcome: "win", winner_seat: 1, is_draw: false, opponent_reps: 5 };
const FORFEIT_RESULT = { end_reason: "forfeit", outcome: "loss", winner_seat: 2, is_draw: false, opponent_reps: null };

const raw = (over: Record<string, unknown> = {}) => ({ ...BASE, ...over });
const view = (over: Record<string, unknown> = {}): MatchView => parseMatchView(raw(over));
const decidedRaw = (over: Record<string, unknown> = {}) => raw({ state: "decided", me: SUBMITTED, opponent_submitted: null, result: DECIDED, ...over });
const queuedRaw = { status: "queued", queue_expires_at: "2026-12-14T10:02:00Z", server_now: "2026-12-14T10:01:10Z" };
const noneRaw = { status: "none", server_now: "2026-12-14T10:01:10Z" };

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** An RPC client whose calls stay pending until the test answers them, oldest first, per function. */
function gatedClient() {
  const pending: Record<string, Array<(v: { data: unknown; error: null }) => void>> = {};
  const client: RpcClient = {
    rpc(fn) {
      return new Promise((resolve) => {
        (pending[fn] ??= []).push(resolve);
      });
    },
  };
  return {
    client,
    pendingCount: (fn: string) => pending[fn]?.length ?? 0,
    /** Answers the oldest pending call of `fn` and lets everything that depends on it run. */
    async answer(fn: string, data: unknown) {
      const next = pending[fn]?.shift();
      assert.ok(next, `no pending call of ${fn}`);
      next({ data, error: null });
      await flush();
    },
  };
}

/**
 * The hook's data flow without React: the real service, the real submit controller, the real reducer and the real
 * response guard, wired the way useMultiplayer wires them (the last test in this file checks the hook still is).
 */
function session() {
  const rpc = gatedClient();
  const service = createMultiplayerService(rpc.client);
  const controller = createSubmitController(service);
  const guard = createResponseGuard();
  let state: MultiplayerState = INITIAL_STATE;
  const dispatch = (action: MultiplayerAction) => {
    state = multiplayerReducer(state, action);
  };
  const s = {
    rpc,
    get state() { return state; },
    get screen(): Screen { return state.screen; },
    get match(): MatchView | null { return state.screen.kind === "match" ? state.screen.match : null; },

    /** The hook's three reads of get_my_match: initial restore, queue poll, check for a match. */
    readMyMatch: () => guard.read(() => service.getMyMatch(), (r) => {
      if (r.ok) {
        dispatch({ type: "restored", value: r.value });
        dispatch({ type: "succeeded" });
      } else {
        dispatch({ type: "failed", error: r.error });
      }
    }),
    /** The hook's match poll. */
    readMatch: (matchId: string) => guard.read(() => service.getMatch(matchId), (r) => {
      if (r.ok && r.value.status === "ok") {
        dispatch({ type: "match_updated", match: r.value.match });
        dispatch({ type: "succeeded" });
      } else if (r.ok) {
        dispatch({ type: "back_to_lobby", fromMatchId: matchId });
      } else {
        dispatch({ type: "failed", error: r.error });
      }
    }),
    async start() {
      guard.supersede();
      dispatch({ type: "start" });
      const r = await service.joinQuickPlay();
      if (r.ok) {
        guard.supersede();
        dispatch({ type: "joined", value: r.value });
        dispatch({ type: "succeeded" });
      } else {
        dispatch({ type: "failed", error: r.error });
      }
    },
    async leaveQueue() {
      const r = await service.leaveQuickPlay();
      if (r.ok) {
        guard.supersede();
        dispatch({ type: "queue_left" });
      } else {
        dispatch({ type: "failed", error: r.error });
      }
    },
    async leaveMatch() {
      const match = s.match;
      assert.ok(match);
      const r = await service.leaveMatch(match.matchId);
      if (r.ok && r.value.status !== "not_participant") {
        guard.supersede();
        dispatch({ type: "match_updated", match: r.value.match });
        dispatch({ type: "succeeded" });
      } else if (r.ok) {
        guard.supersede();
        dispatch({ type: "back_to_lobby", fromMatchId: match.matchId });
      } else {
        dispatch({ type: "failed", error: r.error });
      }
    },
    async submit(reps: number) {
      const match = s.match;
      assert.ok(match);
      const outcome = await controller.confirm({ matchId: match.matchId, reps, allowed: true });
      if (outcome.kind === "recorded") {
        guard.supersede();
        dispatch({ type: "match_updated", match: outcome.match });
        dispatch({ type: "succeeded" });
      } else if (outcome.kind === "refused" && outcome.match) {
        guard.supersede();
        dispatch({ type: "match_updated", match: outcome.match });
      }
      return outcome;
    },
    backToLobby() {
      guard.supersede();
      dispatch({ type: "back_to_lobby" });
    },
    enterMatch(match: MatchView) {
      guard.supersede();
      dispatch({ type: "joined", value: { status: "matched", match } });
    },
  };
  return s;
}
type Session = ReturnType<typeof session>;

/** A session with match m1 (or `matchId`) open on screen, entered the normal way: Start, answered "matched". */
async function inMatch(over: Record<string, unknown> = {}) {
  const s = session();
  const joining = s.start();
  await s.rpc.answer("join_quick_play", { status: "matched", match: raw(over) });
  await joining;
  assert.equal(s.match?.matchId, over["match_id"] ?? "m1");
  return s;
}

// ============================================================================= the response guard itself

test("guard: a read that is still the newest is applied", async () => {
  const g = createResponseGuard();
  const seen: number[] = [];
  assert.equal(await g.read(async () => 1, (v) => seen.push(v)), true);
  assert.deepEqual(seen, [1]);
});

test("guard: an older read that answers after a newer one is dropped", async () => {
  const g = createResponseGuard();
  const gates: Array<(v: string) => void> = [];
  const ask = () => new Promise<string>((resolve) => gates.push(resolve));
  const seen: string[] = [];
  const older = g.read(ask, (v) => seen.push(v));
  const newer = g.read(ask, (v) => seen.push(v));
  gates[1]("newer");
  assert.equal(await newer, true);
  gates[0]("older");
  assert.equal(await older, false, "the older answer reports that it was not applied");
  assert.deepEqual(seen, ["newer"]);
});

test("guard: reads that answer in the order they were sent are all applied", async () => {
  const g = createResponseGuard();
  const gates: Array<(v: string) => void> = [];
  const ask = () => new Promise<string>((resolve) => gates.push(resolve));
  const seen: string[] = [];
  const first = g.read(ask, (v) => seen.push(v));
  const second = g.read(ask, (v) => seen.push(v));
  gates[0]("first");
  await first;
  gates[1]("second");
  await second;
  assert.deepEqual(seen, ["first", "second"], "an older answer that arrives first is not wasted");
});

test("guard: supersede drops every read already on the way, and not the reads sent after it", async () => {
  const g = createResponseGuard();
  const gates: Array<(v: string) => void> = [];
  const ask = () => new Promise<string>((resolve) => gates.push(resolve));
  const seen: string[] = [];
  const before = g.read(ask, (v) => seen.push(v));
  g.supersede();
  const after = g.read(ask, (v) => seen.push(v));
  gates[0]("before");
  gates[1]("after");
  assert.equal(await before, false);
  assert.equal(await after, true);
  assert.deepEqual(seen, ["after"]);
});

test("guard: the answer is applied in the same turn it is checked, so nothing can slip in between", async () => {
  const g = createResponseGuard();
  let open!: (v: number) => void;
  const gate = new Promise<number>((resolve) => { open = resolve; });
  let appliedAt = "";
  const done = g.read(() => gate, () => { appliedAt = "applied"; });
  open(1);
  await done;
  assert.equal(appliedAt, "applied");
});

// ============================================================================= required: older poll vs a successful submission

test("stale: an older poll cannot undo a successful submission", async () => {
  const s = await inMatch();
  const poll = s.readMatch("m1");                                    // sent while nothing is submitted
  const sending = s.submit(9);
  await s.rpc.answer("submit_match_result", { status: "recorded", match: raw({ me: SUBMITTED }) });
  await sending;
  assert.equal(s.match?.me.submitted, true);
  await s.rpc.answer("get_match_by_id", { status: "ok", match: raw() });   // the older poll finally answers: submitted:false
  assert.equal(await poll, false, "the guard drops it");
  assert.equal(s.match?.me.submitted, true, "the screen must not allow a second submission");
  assert.equal(s.match?.me.reps, 9);
});

test("stale: a poll sent while the submission was in flight cannot undo it either", async () => {
  const s = await inMatch();
  const sending = s.submit(9);
  const poll = s.readMatch("m1");                                    // sent after the submit, before its answer
  await s.rpc.answer("submit_match_result", { status: "recorded", match: raw({ me: SUBMITTED }) });
  await sending;
  await s.rpc.answer("get_match_by_id", { status: "ok", match: raw() });   // the server had not stored the score yet when it read
  assert.equal(await poll, false);
  assert.equal(s.match?.me.submitted, true);
});

test("stale: a poll that answers BEFORE the submission is confirmed shows what the server had, then the score replaces it", async () => {
  const s = await inMatch();
  const poll = s.readMatch("m1");
  const sending = s.submit(9);
  await s.rpc.answer("get_match_by_id", { status: "ok", match: raw({ opponent_submitted: true }) });
  assert.equal(await poll, true, "nothing newer was known, so it is shown");
  assert.equal(s.match?.opponentSubmitted, true);
  await s.rpc.answer("submit_match_result", { status: "recorded", match: raw({ me: SUBMITTED, opponent_submitted: true }) });
  await sending;
  assert.equal(s.match?.me.submitted, true);
});

test("stale: the submission answer is never thrown away by a newer poll that was read before the score was stored", async () => {
  const s = await inMatch();
  const sending = s.submit(9);
  const poll = s.readMatch("m1");                                    // sent after the submit
  await s.rpc.answer("get_match_by_id", { status: "ok", match: raw() });   // answers first: server had not stored the score yet
  assert.equal(await poll, true);
  assert.equal(s.match?.me.submitted, false, "that is all the screen knew at that moment");
  await s.rpc.answer("submit_match_result", { status: "recorded", match: raw({ me: SUBMITTED }) });
  await sending;
  assert.equal(s.match?.me.submitted, true, "the authoritative answer to the player's own action always lands");
});

test("stale: overlapping polls that answer in reverse order leave the newest view on screen", async () => {
  const s = await inMatch();
  const older = s.readMatch("m1");
  const newer = s.readMatch("m1");
  await s.rpc.answer("get_match_by_id", { status: "ok", match: raw({ me: SUBMITTED, opponent_submitted: true }) });   // first pending call = the older poll
  await s.rpc.answer("get_match_by_id", { status: "ok", match: raw({ me: SUBMITTED, opponent_submitted: true, server_now: "2026-12-14T10:01:12Z" }) });
  assert.equal(await older, true);
  assert.equal(await newer, true);
  assert.equal(s.match?.opponentSubmitted, true);
});

// ============================================================================= required: older poll vs a completed leave or forfeit

test("stale: an older poll cannot undo a completed leave (left after submitting)", async () => {
  const s = await inMatch({ me: SUBMITTED });
  const poll = s.readMatch("m1");                                    // read left:false
  const leaving = s.leaveMatch();
  await s.rpc.answer("leave_match", { status: "left_after_submission", match: raw({ me: LEFT_AFTER }) });
  await leaving;
  assert.equal(s.match?.me.left, true);
  await s.rpc.answer("get_match_by_id", { status: "ok", match: raw({ me: SUBMITTED }) });
  assert.equal(await poll, false);
  assert.equal(s.match?.me.left, true);
  assert.equal(s.match?.me.submitted, true, "the score stands");
});

test("stale: an older poll cannot undo a completed forfeit", async () => {
  const s = await inMatch();
  const poll = s.readMatch("m1");                                    // read the open, un-forfeited match
  const leaving = s.leaveMatch();
  await s.rpc.answer("leave_match", { status: "forfeited", match: raw({ state: "decided", me: FORFEITED, opponent_submitted: null, result: FORFEIT_RESULT }) });
  await leaving;
  assert.equal(s.match?.state, "decided");
  await s.rpc.answer("get_match_by_id", { status: "ok", match: raw() });
  assert.equal(await poll, false);
  assert.equal(s.match?.state, "decided");
  assert.equal(s.match?.me.forfeited, true);
  assert.equal(s.match?.result?.outcome, "loss");
});

test("stale: an older poll cannot undo a leave that cancelled the match in the countdown", async () => {
  const s = await inMatch({ state: "countdown" });
  const poll = s.readMatch("m1");
  const leaving = s.leaveMatch();
  await s.rpc.answer("leave_match", { status: "cancelled", match: raw({ state: "cancelled", opponent_submitted: null, result: { ...FORFEIT_RESULT, end_reason: "cancelled_in_countdown", outcome: "cancelled", winner_seat: null } }) });
  await leaving;
  await s.rpc.answer("get_match_by_id", { status: "ok", match: raw({ state: "countdown" }) });
  await poll;
  assert.equal(s.match?.state, "cancelled");
});

test("stale: a poll that finds the player is not in the match is ignored once another match is on screen", async () => {
  const s = await inMatch();
  const poll = s.readMatch("m1");
  const leaving = s.leaveMatch();
  await s.rpc.answer("leave_match", { status: "forfeited", match: raw({ state: "decided", me: FORFEITED, opponent_submitted: null, result: FORFEIT_RESULT }) });
  await leaving;
  const joining = s.start();                                         // Play again
  await s.rpc.answer("join_quick_play", { status: "matched", match: raw({ match_id: "m2" }) });
  await joining;
  assert.equal(s.match?.matchId, "m2");
  await s.rpc.answer("get_match_by_id", { status: "not_participant" });
  await poll;
  assert.equal(s.match?.matchId, "m2", "the lobby redirect was about m1");
});

// ============================================================================= required: an old match cannot overwrite a newer match

test("stale: an old match's view cannot overwrite a newer match", async () => {
  const s = await inMatch();
  const poll = s.readMatch("m1");
  s.backToLobby();
  s.enterMatch(view({ match_id: "m2" }));                            // a friend challenge was accepted
  assert.equal(s.match?.matchId, "m2");
  await s.rpc.answer("get_match_by_id", { status: "ok", match: raw({ me: SUBMITTED, opponent_submitted: true }) });
  assert.equal(await poll, false);
  assert.equal(s.match?.matchId, "m2");
  assert.equal(s.match?.me.submitted, false);
});

test("stale: a slow first join answer for an older match cannot replace the newer match on screen", async () => {
  const s = session();
  const first = s.start();                                           // J1: slow
  const second = s.start();                                          // J2: the player pressed Start again
  await s.rpc.answer("join_quick_play", { status: "matched", match: raw({ match_id: "m2" }) });   // J1's slot answers m2 (newest)
  await first;
  assert.equal(s.match?.matchId, "m2");
  await s.rpc.answer("join_quick_play", { status: "matched", match: raw({ match_id: "m1" }) });   // the other, older one
  await second;
  assert.equal(s.match?.matchId, "m2", "an open match is not replaced by a different match from a join answer");
  assert.equal(s.state.busy, false, "and the screen is not left waiting for a join that is over");
});

test("stale: a join answer 'queued' that arrives after the match was found does not replace the match", async () => {
  const s = session();
  const joining = s.start();                                         // screen still idle, join pending
  const check = s.readMyMatch();                                     // checkForMatch: the other player accepted a challenge
  await s.rpc.answer("get_my_match", { status: "in_match", match: raw({ match_id: "m7", state: "countdown" }) });
  await check;
  assert.equal(s.match?.matchId, "m7");
  await s.rpc.answer("join_quick_play", queuedRaw);
  await joining;
  assert.equal(s.screen.kind, "match");
  assert.equal(s.match?.matchId, "m7");
});

// ============================================================================= restore, queue poll and the other paths that replace the whole screen

test("stale: a slow initial restore cannot undo a submission (the restore path has no match guard of its own)", async () => {
  const s = session();
  const restore = s.readMyMatch();                                   // mount: pending, slow
  const joining = s.start();
  await s.rpc.answer("join_quick_play", { status: "matched", match: raw() });
  await joining;
  const sending = s.submit(9);
  await s.rpc.answer("submit_match_result", { status: "recorded", match: raw({ me: SUBMITTED }) });
  await sending;
  await s.rpc.answer("get_my_match", { status: "in_match", match: raw() });   // the restore finally answers with the older view
  assert.equal(await restore, false);
  assert.equal(s.match?.me.submitted, true);
});

test("stale: a slow initial restore ('none') cannot wipe a search the player started after it", async () => {
  const s = session();
  const restore = s.readMyMatch();
  const joining = s.start();
  await s.rpc.answer("join_quick_play", queuedRaw);
  await joining;
  assert.equal(s.screen.kind, "searching");
  await s.rpc.answer("get_my_match", noneRaw);
  assert.equal(await restore, false);
  assert.equal(s.screen.kind, "searching");
});

test("stale: a queue poll that was on the way when the player left the queue cannot bring the search back", async () => {
  const s = session();
  const joining = s.start();
  await s.rpc.answer("join_quick_play", queuedRaw);
  await joining;
  const poll = s.readMyMatch();                                      // queue poll sent while queued
  const leaving = s.leaveQueue();
  await s.rpc.answer("leave_quick_play", { status: "left" });
  await leaving;
  assert.equal(s.screen.kind, "idle");
  await s.rpc.answer("get_my_match", queuedRaw);                     // it read the queue before the leave
  assert.equal(await poll, false);
  assert.equal(s.screen.kind, "idle");
});

test("stale: a queue poll sent while the leave was in flight, answering after the leave, cannot bring the search back", async () => {
  const s = session();
  const joining = s.start();
  await s.rpc.answer("join_quick_play", queuedRaw);
  await joining;
  const leaving = s.leaveQueue();
  const poll = s.readMyMatch();                                      // sent after the leave was sent
  await s.rpc.answer("leave_quick_play", { status: "left" });
  await leaving;
  await s.rpc.answer("get_my_match", queuedRaw);                     // read before the server processed the leave
  assert.equal(await poll, false);
  assert.equal(s.screen.kind, "idle");
});

test("stale: a leave-queue answer that arrives after a match was found does not pull the player out of the match", async () => {
  const s = session();
  const joining = s.start();
  await s.rpc.answer("join_quick_play", queuedRaw);
  await joining;
  const leaving = s.leaveQueue();
  const poll = s.readMyMatch();
  await s.rpc.answer("get_my_match", { status: "in_match", match: raw({ state: "countdown" }) });   // matched before the leave landed
  await poll;
  assert.equal(s.screen.kind, "match");
  await s.rpc.answer("leave_quick_play", { status: "in_match" });
  await leaving;
  assert.equal(s.screen.kind, "match", "queue_left never replaces a match");
});

// ============================================================================= required: legitimate current responses still update the UI

test("current: a poll sent after the submission settled updates the screen, step by step, to the final result", async () => {
  const s = await inMatch();
  const sending = s.submit(9);
  await s.rpc.answer("submit_match_result", { status: "recorded", match: raw({ me: SUBMITTED }) });
  await sending;
  const p1 = s.readMatch("m1");
  await s.rpc.answer("get_match_by_id", { status: "ok", match: raw({ me: SUBMITTED, opponent_submitted: true }) });
  assert.equal(await p1, true);
  assert.equal(s.match?.opponentSubmitted, true);
  const p2 = s.readMatch("m1");
  await s.rpc.answer("get_match_by_id", { status: "ok", match: decidedRaw() });
  assert.equal(await p2, true);
  assert.equal(s.match?.state, "decided");
  assert.equal(s.match?.result?.opponentReps, 5);
});

test("current: the restore on mount, the queue poll that finds a match and the check for a match all still apply", async () => {
  const restored = session();
  const r = restored.readMyMatch();
  await restored.rpc.answer("get_my_match", { status: "in_match", match: raw({ state: "active" }) });
  assert.equal(await r, true);
  assert.equal(restored.screen.kind, "match");

  const searching = session();
  const joining = searching.start();
  await searching.rpc.answer("join_quick_play", queuedRaw);
  await joining;
  const poll = searching.readMyMatch();
  await searching.rpc.answer("get_my_match", { status: "in_match", match: raw({ state: "countdown" }) });
  assert.equal(await poll, true);
  assert.equal(searching.screen.kind, "match");

  const idle = session();
  const check = idle.readMyMatch();
  await idle.rpc.answer("get_my_match", { status: "in_match", match: raw() });
  assert.equal(await check, true);
  assert.equal(idle.screen.kind, "match");
});

test("current: a failed current poll still shows the reconnect banner; a failed older poll does not", async () => {
  const s = await inMatch();
  const older = s.readMatch("m1");
  const newer = s.readMatch("m1");
  const failing = { status: "rate_limited", retry_after_seconds: 3 };
  await s.rpc.answer("get_match_by_id", { status: "ok", match: raw({ opponent_submitted: true }) });   // oldest call: answers
  await s.rpc.answer("get_match_by_id", failing);                                                      // newest call: fails
  await older;
  await newer;
  assert.deepEqual(s.state.banner, { kind: "rate_limited", seconds: 3 });
  const a = s.readMatch("m1");
  const b = s.readMatch("m1");
  await s.rpc.answer("get_match_by_id", { status: "ok", match: raw({ opponent_submitted: true }) });   // older sent: answers last, below
  await s.rpc.answer("get_match_by_id", { status: "ok", match: raw({ opponent_submitted: true }) });
  await a;
  await b;
  assert.equal(s.state.failures, 0, "a later success clears the failure count");
});

test("current: starting a new search from a finished match replaces the result screen", async () => {
  const s = await inMatch({ state: "decided", me: SUBMITTED, opponent_submitted: null, result: DECIDED });
  assert.equal(s.match?.state, "decided");
  const joining = s.start();
  await s.rpc.answer("join_quick_play", queuedRaw);
  await joining;
  assert.equal(s.screen.kind, "searching");
});

// ============================================================================= required: terminal states cannot be revived

test("terminal: no read or join answer can revive a decided match", async () => {
  const open = raw({ me: SUBMITTED });
  const s = await inMatch(decidedRaw());
  assert.equal(s.match?.state, "decided");
  const viaPoll = s.readMatch("m1");
  await s.rpc.answer("get_match_by_id", { status: "ok", match: open });
  await viaPoll;
  const viaRestore = s.readMyMatch();
  await s.rpc.answer("get_my_match", { status: "in_match", match: open });
  await viaRestore;
  assert.equal(s.match?.state, "decided");
  const viaNone = s.readMyMatch();
  await s.rpc.answer("get_my_match", noneRaw);
  await viaNone;
  assert.equal(s.match?.state, "decided", "a late 'nothing' does not wipe a result the player is looking at");
});

test("terminal: the reducer refuses to take a finished match back to any open state, by every action that carries a view", () => {
  const done: Screen = { kind: "match", match: view({ state: "decided", me: SUBMITTED, opponent_submitted: null, result: DECIDED }) };
  const at = { ...INITIAL_STATE, screen: done };
  for (const open of ["countdown", "active", "submitting"]) {
    const next = view({ state: open, me: SUBMITTED });
    assert.equal(acceptsMatchUpdate(done, next), false, open);
    assert.equal(multiplayerReducer(at, { type: "match_updated", match: next }), at);
    assert.equal(multiplayerReducer(at, { type: "restored", value: { status: "in_match", match: next } }), at);
    assert.equal(multiplayerReducer({ ...at, busy: true }, { type: "joined", value: { status: "already_in_match", match: next } }).screen, done);
  }
  assert.equal(multiplayerReducer(at, { type: "restored", value: { status: "queued", queueExpiresAt: "t", serverNow: "t" } }), at);
  assert.equal(multiplayerReducer(at, { type: "restored", value: { status: "none", serverNow: "t" } }), at);
  assert.equal(multiplayerReducer(at, { type: "restored", value: { status: "queue_expired", serverNow: "t" } }), at);
});

// ============================================================================= terminal states are final

const TERMINAL = ["decided", "void", "cancelled"] as const;
const terminalView = (state: string, over: Record<string, unknown> = {}) =>
  view({ state, me: SUBMITTED, opponent_submitted: null, result: state === "decided" ? DECIDED : null, ...over });

test("terminal: once a match is decided, void or cancelled, every later update is rejected, including another final state", () => {
  for (const from of TERMINAL) {
    const cur = screenOf(terminalView(from));
    const at = { ...INITIAL_STATE, screen: cur, banner: { kind: "reconnecting" } as const, failures: 2 };
    for (const to of TERMINAL) {
      const next = terminalView(to);
      assert.equal(acceptsMatchUpdate(cur, next), false, `${from} then ${to}`);
      assert.equal(multiplayerReducer(at, { type: "match_updated", match: next }), at, `match_updated ${from} then ${to}`);
      assert.equal(multiplayerReducer(at, { type: "restored", value: { status: "in_match", match: next } }), at, `restored ${from} then ${to}`);
      assert.equal(multiplayerReducer({ ...at, busy: true }, { type: "joined", value: { status: "already_in_match", match: next } }).screen, cur, `joined ${from} then ${to}`);
    }
  }
});

test("terminal: the first final view is kept even if a later final view carries different content", () => {
  const first = terminalView("decided");
  const later = terminalView("decided", { result: { ...DECIDED, opponent_reps: 99 } });
  const at = { ...INITIAL_STATE, screen: screenOf(first) };
  assert.equal(multiplayerReducer(at, { type: "match_updated", match: later }), at);
  assert.equal((multiplayerReducer(at, { type: "match_updated", match: later }).screen as { match: MatchView }).match.result?.opponentReps, 5);
});

test("terminal: an open match still moves forward into any final state (v3 forward transitions are kept)", () => {
  for (const open of ["countdown", "active", "submitting"]) {
    for (const to of TERMINAL) {
      const cur = screenOf(view({ state: open }));
      const next = terminalView(to, { me: { submitted: false, reps: null, forfeited: false, left: false } });
      assert.equal(acceptsMatchUpdate(cur, next), true, `${open} then ${to}`);
      assert.deepEqual(multiplayerReducer({ ...INITIAL_STATE, screen: cur }, { type: "match_updated", match: next }).screen, screenOf(next));
    }
  }
  assert.equal(acceptsMatchUpdate(screenOf(view({ state: "countdown" })), view({ state: "active" })), true);
  assert.equal(acceptsMatchUpdate(screenOf(view({ state: "active" })), view({ state: "submitting" })), true);
});

test("terminal: a match that ended is not replaced by a different final answer from a poll or a leave", async () => {
  const s = await inMatch();
  const poll = s.readMatch("m1");
  await s.rpc.answer("get_match_by_id", { status: "ok", match: decidedRaw() });
  await poll;
  assert.equal(s.match?.state, "decided");
  const leaving = s.leaveMatch();
  await s.rpc.answer("leave_match", { status: "already_finished", match: raw({ state: "void", me: SUBMITTED, opponent_submitted: null, result: null }) });
  await leaving;
  assert.equal(s.match?.state, "decided", "decided stays decided");
});

test("terminal: starting a new search from a finished match still works (it is a new match, not an update)", () => {
  const at = { ...INITIAL_STATE, screen: screenOf(terminalView("void")) };
  assert.equal(multiplayerReducer(at, { type: "joined", value: { status: "matched", match: view({ match_id: "m2" }) } }).screen.kind, "match");
  assert.equal(multiplayerReducer(at, { type: "joined", value: { status: "queued", queueExpiresAt: "t", serverNow: "t" } }).screen.kind, "searching");
});

// ============================================================================= reducer: what counts as "older"

const screenOf = (v: MatchView): Screen => ({ kind: "match", match: v });

test("reducer: a match never moves backwards through countdown, active and submitting", () => {
  const order = ["countdown", "active", "submitting"];
  for (let a = 0; a < order.length; a += 1) {
    for (let b = 0; b < order.length; b += 1) {
      assert.equal(acceptsMatchUpdate(screenOf(view({ state: order[a] })), view({ state: order[b] })), b >= a, `${order[a]} then ${order[b]}`);
    }
  }
});

test("reducer: a recorded leave or forfeit cannot be cleared on an open match", () => {
  const left = screenOf(view({ me: LEFT_AFTER }));
  assert.equal(acceptsMatchUpdate(left, view({ me: SUBMITTED })), false);
  assert.equal(acceptsMatchUpdate(left, view({ me: LEFT_AFTER })), true, "the same view again is fine");
  assert.equal(acceptsMatchUpdate(screenOf(view({ me: SUBMITTED })), view({ me: LEFT_AFTER })), true, "the leave arriving is progress");
  const forfeited = screenOf(view({ me: { ...FORFEITED } }));
  assert.equal(acceptsMatchUpdate(forfeited, view()), false);
});

test("reducer: once the opponent has submitted the screen does not go back to 'not yet'", () => {
  const seen = screenOf(view({ opponent_submitted: true }));
  assert.equal(acceptsMatchUpdate(seen, view({ opponent_submitted: false })), false);
  assert.equal(acceptsMatchUpdate(screenOf(view({ opponent_submitted: false })), view({ opponent_submitted: true })), true);
});

test("reducer: a final view is accepted whatever the open-match flags were (it is the last word)", () => {
  const cur = screenOf(view({ opponent_submitted: true, me: LEFT_AFTER }));
  assert.equal(acceptsMatchUpdate(cur, view({ state: "decided", me: LEFT_AFTER, opponent_submitted: null, result: DECIDED })), true);
  assert.equal(acceptsMatchUpdate(screenOf(view({ state: "countdown" })), view({ state: "cancelled", opponent_submitted: null, result: null })), true);
});

test("reducer: a submitted score is still never turned back into 'not submitted', not even by a final view", () => {
  const cur = screenOf(view({ me: SUBMITTED }));
  assert.equal(acceptsMatchUpdate(cur, view({ state: "decided", me: { submitted: false, reps: null, forfeited: false, left: false }, opponent_submitted: null, result: DECIDED })), false);
});

// ============================================================================= reducer: join and restore answers against what is on screen

test("reducer: a join or restore answer for the match on screen is judged like any view of it", () => {
  const cur = screenOf(view({ me: SUBMITTED }));
  const at = { ...INITIAL_STATE, screen: cur };
  const older = view();
  assert.equal(multiplayerReducer(at, { type: "restored", value: { status: "in_match", match: older } }), at);
  assert.equal(multiplayerReducer(at, { type: "joined", value: { status: "already_in_match", match: older } }).screen, cur);
  const newer = view({ me: SUBMITTED, opponent_submitted: true });
  assert.deepEqual(multiplayerReducer(at, { type: "restored", value: { status: "in_match", match: newer } }).screen, screenOf(newer));
  assert.deepEqual(multiplayerReducer(at, { type: "joined", value: { status: "already_in_match", match: newer } }).screen, screenOf(newer));
});

test("reducer: an open match is not pushed off the screen by a queue, nothing, an expired queue or a different match", () => {
  const cur = screenOf(view());
  const at = { ...INITIAL_STATE, screen: cur, busy: true };
  const answers = [
    { status: "queued", queueExpiresAt: "t", serverNow: "t" },
    { status: "none", serverNow: "t" },
    { status: "queue_expired", serverNow: "t" },
    { status: "in_match", match: view({ match_id: "other" }) },
  ] as const;
  for (const value of answers) {
    assert.equal(multiplayerReducer(at, { type: "restored", value }), at, `restored ${value.status}`);
  }
  assert.equal(multiplayerReducer(at, { type: "joined", value: { status: "queued", queueExpiresAt: "t", serverNow: "t" } }).screen, cur);
  assert.equal(multiplayerReducer(at, { type: "joined", value: { status: "matched", match: view({ match_id: "other" }) } }).screen, cur);
});

test("reducer: an ignored join answer still ends the busy state, so the screen is not left waiting", () => {
  const at = { ...INITIAL_STATE, screen: screenOf(view()), busy: true };
  assert.equal(multiplayerReducer(at, { type: "joined", value: { status: "queued", queueExpiresAt: "t", serverNow: "t" } }).busy, false);
});

test("reducer: a finished match is replaced by a join the player started on purpose, never by a restore", () => {
  const done = screenOf(view({ state: "decided", me: SUBMITTED, opponent_submitted: null, result: DECIDED }));
  const at = { ...INITIAL_STATE, screen: done };
  assert.equal(multiplayerReducer(at, { type: "joined", value: { status: "queued", queueExpiresAt: "t", serverNow: "t" } }).screen.kind, "searching");
  assert.equal(multiplayerReducer(at, { type: "joined", value: { status: "matched", match: view({ match_id: "m2" }) } }).screen.kind, "match");
  assert.equal(multiplayerReducer(at, { type: "restored", value: { status: "in_match", match: view({ match_id: "m2" }) } }), at);
});

test("reducer: away from a match, join and restore answers replace the screen as before (M1 behaviour)", () => {
  const match = view();
  for (const screen of [{ kind: "idle" }, { kind: "searching", queueExpiresAt: "t" }, { kind: "no_opponent" }] as Screen[]) {
    const at = { ...INITIAL_STATE, screen };
    assert.equal(multiplayerReducer(at, { type: "restored", value: { status: "in_match", match } }).screen.kind, "match");
    assert.equal(multiplayerReducer(at, { type: "restored", value: { status: "none", serverNow: "t" } }).screen.kind, "idle");
    assert.equal(multiplayerReducer(at, { type: "joined", value: { status: "matched", match } }).screen.kind, "match");
  }
});

test("reducer: leaving the queue never replaces a match, and still works from the search and no-opponent screens", () => {
  assert.equal(multiplayerReducer({ ...INITIAL_STATE, screen: screenOf(view()) }, { type: "queue_left" }).screen.kind, "match");
  assert.equal(multiplayerReducer({ ...INITIAL_STATE, screen: { kind: "searching", queueExpiresAt: "t" } }, { type: "queue_left" }).screen.kind, "idle");
  assert.equal(multiplayerReducer({ ...INITIAL_STATE, screen: { kind: "no_opponent" } }, { type: "queue_left" }).screen.kind, "idle");
});

test("reducer: an answer about one match sends the player to the lobby only while that match is on screen", () => {
  const onM2 = { ...INITIAL_STATE, screen: screenOf(view({ match_id: "m2" })) };
  assert.equal(multiplayerReducer(onM2, { type: "back_to_lobby", fromMatchId: "m1" }), onM2);
  assert.equal(multiplayerReducer(onM2, { type: "back_to_lobby", fromMatchId: "m2" }).screen.kind, "idle");
  const searching = { ...INITIAL_STATE, screen: { kind: "searching", queueExpiresAt: "t" } as Screen };
  assert.equal(multiplayerReducer(searching, { type: "back_to_lobby", fromMatchId: "m1" }), searching, "a search is not dropped by an old match's answer");
  assert.equal(multiplayerReducer(onM2, { type: "back_to_lobby" }).screen.kind, "idle", "the player's own Back to lobby always works");
});

// ============================================================================= the hook is wired the way this file models it

const hookSource = () => readFileSync(fileURLToPath(new URL("../app/src/multiplayer/useMultiplayer.ts", import.meta.url)), "utf8");

test("hook: every read of the server's current state goes through the response guard", () => {
  const src = hookSource();
  for (const call of ["service.getMyMatch()", "service.getMatch("]) {
    let from = 0;
    let found = 0;
    for (let at = src.indexOf(call, from); at !== -1; at = src.indexOf(call, from)) {
      found += 1;
      from = at + call.length;
      const opener = src.lastIndexOf("guard.read(", at);
      assert.ok(opener !== -1 && at - opener < 160, `${call} at offset ${at} is not inside guard.read(`);
    }
    assert.ok(found >= 1, `${call} not found`);
  }
});

test("hook: the player's own actions call supersede() when their answer is applied", () => {
  const src = hookSource();
  assert.ok((src.match(/guard\.supersede\(\)/g) ?? []).length >= 9, "start (twice), leaveQueue, leaveMatch (twice), backToLobby, enterMatch and submit (twice)");
  for (const type of ["joined", "queue_left"]) {
    for (let at = src.indexOf(`dispatch({ type: "${type}"`); at !== -1; at = src.indexOf(`dispatch({ type: "${type}"`, at + 1)) {
      assert.match(src.slice(Math.max(0, at - 90), at), /guard\.supersede\(\);\s*$/, `dispatch ${type} is not preceded by supersede()`);
    }
  }
});

test("hook: both poll loops re-arm in a finally, so a dropped or rejected answer cannot end the loop", () => {
  const src = hookSource();
  assert.equal((src.match(/finally \{\s*rearm\(\);\s*\}/g) ?? []).length, 2, "the queue poll and the match poll");
  assert.match(src, /pollTick\]\);/, "the effects depend on the tick");
  assert.equal((src.match(/\[[^\]]*\bpollTick\]/g) ?? []).length, 2);
});

test("hook: only the player's own Back to lobby leaves a match without naming the match the answer was about", () => {
  const src = hookSource();
  const plain = src.match(/dispatch\(\{ type: "back_to_lobby" \}\)/g) ?? [];
  assert.equal(plain.length, 1, "exactly one: the player's own backToLobby");
  assert.equal((src.match(/type: "back_to_lobby", fromMatchId: /g) ?? []).length, 2, "the match poll and leaveMatch");
});

test("hook: the match notice of a submission is not shown on a different match's screen", () => {
  const src = hookSource();
  assert.match(src, /latest\.current\.match\?\.matchId !== match\.matchId\) return;\s*setSubmitNotice\(submissionNotice\(outcome\)\)/);
});
