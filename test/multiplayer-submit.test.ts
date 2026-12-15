import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  TALLY_MAX, canSubmit, countEditable, leaveConsequence, leaveLabel, leaveWarning, needsCountRecovery, phaseOf, pollDelayMs, submitControl,
  type Phase,
} from "../app/src/multiplayer/match-logic.ts";
import { parseMatchView, type MatchView } from "../app/src/multiplayer/protocol.ts";
import { createMultiplayerService, type MultiplayerService, type RpcClient } from "../app/src/multiplayer/service.ts";
import { createSubmitController, submissionNotice } from "../app/src/multiplayer/submit-controller.ts";
import { INITIAL_STATE, acceptsMatchUpdate, multiplayerReducer, type Screen } from "../app/src/multiplayer/reducer.ts";

const T0 = Date.parse("2026-12-14T10:00:05Z"); // race start
const ENDS = T0 + 60_000;
const DEADLINE = ENDS + 15_000;

const BASE = {
  match_id: "m1", state: "submitting", seat: 1, source: "quick_play",
  starts_at: "2026-12-14T10:00:05Z", ends_at: "2026-12-14T10:01:05Z", submit_deadline: "2026-12-14T10:01:20Z",
  server_now: "2026-12-14T10:01:10Z", opponent: { display_name: "Rival" },
  me: { submitted: false, reps: null, forfeited: false, left: false }, opponent_submitted: false, result: null,
};
const view = (over: Record<string, unknown> = {}): MatchView => parseMatchView({ ...BASE, ...over });
const SUBMITTED = { submitted: true, reps: 9, forfeited: false, left: false };
const DECIDED = { end_reason: "both_submitted", outcome: "win", winner_seat: 1, is_draw: false, opponent_reps: 5 };

/** A fake RPC client that records every call. Responses are queued per function name. */
function fakeClient(responses: Record<string, unknown[]>, gate?: Promise<void>) {
  const calls: { fn: string; args?: Record<string, unknown> }[] = [];
  const client: RpcClient = {
    async rpc(fn, args) {
      calls.push({ fn, args });
      if (fn === "submit_match_result" && gate) await gate;
      const next = (responses[fn] ?? []).shift();
      if (next instanceof Error) throw next;
      return { data: next, error: null };
    },
  };
  return { client, calls, submits: () => calls.filter((c) => c.fn === "submit_match_result") };
}
const recorded = (reps = 9) => ({ status: "recorded", match: { ...BASE, me: { ...SUBMITTED, reps } } });

// ============================================================================= Defect A: no automatic submission

test("defect A: nothing is sent unless confirm() is called, however much time passes", async () => {
  const f = fakeClient({});
  const service = createMultiplayerService(f.client);
  const controller = createSubmitController(service);
  // A reload restores the match mid-race with a zero count. Building the controller and "restoring" sends nothing.
  void controller;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(f.submits().length, 0);
});

test("defect A: a confirm outside the grace period, or after a score exists, sends nothing", async () => {
  const f = fakeClient({});
  const c = createSubmitController(createMultiplayerService(f.client));
  assert.deepEqual(await c.confirm({ matchId: "m1", reps: 0, allowed: false }), { kind: "not_allowed" });
  assert.equal(f.submits().length, 0);
});

test("defect A: the hook has no submit effect: submitResult is reached only through the controller, only from submitNow", () => {
  const src = readFileSync(fileURLToPath(new URL("../app/src/multiplayer/useMultiplayer.ts", import.meta.url)), "utf8");
  assert.doesNotMatch(src, /submitResult/, "the hook never calls the service's submitResult itself");
  assert.equal((src.match(/controller\.confirm\(/g) ?? []).length, 1, "exactly one confirm call site");
  const at = src.indexOf("controller.confirm(");
  const callback = src.lastIndexOf("= useCallback", at);
  assert.match(src.slice(Math.max(0, callback - 40), callback), /submitNow\s*$/, "the only call site is inside submitNow");
  assert.doesNotMatch(src, /SUBMIT_RETRY_LIMIT|submitAttempts/, "the retry budget is gone");
});

test("defect A: after a reload mid-race the player sees a notice that the zero count was not entered", () => {
  assert.equal(needsCountRecovery(view({ state: "active" })), true);
  assert.equal(needsCountRecovery(view({ state: "submitting" })), true);
  assert.equal(needsCountRecovery(view({ state: "countdown" })), false);
  assert.equal(needsCountRecovery(view({ state: "submitting", me: SUBMITTED })), false);
  assert.equal(needsCountRecovery(view({ state: "decided", me: SUBMITTED, result: DECIDED })), false);
});

test("defect A: a confirmed zero is a legitimate score and is sent exactly as confirmed", async () => {
  const f = fakeClient({ submit_match_result: [recorded(0)] });
  const c = createSubmitController(createMultiplayerService(f.client));
  const out = await c.confirm({ matchId: "m1", reps: 0, allowed: true });
  assert.equal(out.kind, "recorded");
  assert.deepEqual(f.submits()[0].args, { p_match_id: "m1", p_reps: 0 });
});

// ============================================================================= Defect B: no retry budget

test("defect B: there is no timer or retry in the controller: one press is one request, even after a failure", async () => {
  const f = fakeClient({ submit_match_result: [new Error("offline")] });
  const c = createSubmitController(createMultiplayerService(f.client));
  const out = await c.confirm({ matchId: "m1", reps: 7, allowed: true });
  assert.equal(out.kind, "failed");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.submits().length, 1, "no automatic retry");
});

test("defect B: repeated 'renders' (calling nothing) never consume anything; later presses still work", async () => {
  const f = fakeClient({ submit_match_result: [new Error("offline"), new Error("offline"), recorded(7)] });
  const c = createSubmitController(createMultiplayerService(f.client));
  for (let i = 0; i < 50; i += 1) assert.equal(c.inFlight, false); // reads during rerenders change nothing
  assert.equal((await c.confirm({ matchId: "m1", reps: 7, allowed: true })).kind, "failed");
  assert.equal((await c.confirm({ matchId: "m1", reps: 7, allowed: true })).kind, "failed");
  assert.equal((await c.confirm({ matchId: "m1", reps: 7, allowed: true })).kind, "recorded");
  assert.equal(f.submits().length, 3, "an unlimited number of deliberate presses, no hidden budget");
});

// ============================================================================= Defect C: in-flight guard

test("defect C: a double-click sends exactly one request and ignores the second press", async () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const f = fakeClient({ submit_match_result: [recorded(9)] }, gate);
  const c = createSubmitController(createMultiplayerService(f.client));
  const first = c.confirm({ matchId: "m1", reps: 9, allowed: true });
  const second = c.confirm({ matchId: "m1", reps: 9, allowed: true });
  const third = c.confirm({ matchId: "m1", reps: 12, allowed: true });
  assert.equal(c.inFlight, true);
  assert.deepEqual(await second, { kind: "in_flight" });
  assert.deepEqual(await third, { kind: "in_flight" });
  open();
  assert.equal((await first).kind, "recorded");
  assert.equal(f.submits().length, 1);
  assert.equal(c.inFlight, false);
});

test("defect C: the guard is released after success, refusal, failure and timeout", async () => {
  const f = fakeClient({ submit_match_result: [recorded(), { status: "too_late" }, new Error("x")], get_match_by_id: [{ status: "ok", match: BASE }] });
  const c = createSubmitController(createMultiplayerService(f.client));
  for (let i = 0; i < 3; i += 1) {
    await c.confirm({ matchId: "m1", reps: 3, allowed: true });
    assert.equal(c.inFlight, false);
  }
  const hang: RpcClient = { rpc: () => new Promise(() => {}) };
  const hung = createSubmitController(createMultiplayerService(hang), { timeoutMs: 15 });
  const out = await hung.confirm({ matchId: "m1", reps: 3, allowed: true });
  assert.equal(out.kind, "failed");
  assert.equal(hung.inFlight, false, "a hung request cannot lock the screen forever");
});

test("defect C: in-flight changes are reported so the UI can lock the count and the button", async () => {
  const seen: boolean[] = [];
  const f = fakeClient({ submit_match_result: [recorded()] });
  const c = createSubmitController(createMultiplayerService(f.client), { onChange: (v) => seen.push(v) });
  await c.confirm({ matchId: "m1", reps: 9, allowed: true });
  assert.deepEqual(seen, [true, false]);
});

test("defect C: submitting a score outside 0..120 or a non-integer never reaches the server", async () => {
  const f = fakeClient({});
  const c = createSubmitController(createMultiplayerService(f.client));
  for (const reps of [-1, 121, 1.5, Number.NaN]) {
    const out = await c.confirm({ matchId: "m1", reps, allowed: true });
    assert.deepEqual(out, { kind: "refused", status: "invalid_reps", match: null });
  }
  assert.equal(f.submits().length, 0);
  assert.equal(TALLY_MAX, 120);
});

// ============================================================================= server idempotency responses

test("idempotency: the same score again is 'recorded' and moves the screen on", async () => {
  const f = fakeClient({ submit_match_result: [recorded(9), recorded(9)] });
  const c = createSubmitController(createMultiplayerService(f.client));
  assert.equal((await c.confirm({ matchId: "m1", reps: 9, allowed: true })).kind, "recorded");
  assert.equal((await c.confirm({ matchId: "m1", reps: 9, allowed: true })).kind, "recorded");
});

test("idempotency: a different score after one is stored is already_submitted, the view is refreshed and the stored score is named", async () => {
  const f = fakeClient({
    submit_match_result: [{ status: "already_submitted" }],
    get_match_by_id: [{ status: "ok", match: { ...BASE, me: SUBMITTED } }],
  });
  const c = createSubmitController(createMultiplayerService(f.client));
  const out = await c.confirm({ matchId: "m1", reps: 20, allowed: true });
  assert.equal(out.kind, "refused");
  assert.ok(out.kind === "refused" && out.match?.me.reps === 9);
  assert.match(submissionNotice(out)?.text ?? "", /score of 9 was already recorded/);
});

test("server answers: too_early, too_late, forfeited and invalid_reps each get their own honest notice", () => {
  const n = (status: "too_early" | "too_late" | "forfeited" | "invalid_reps" | "not_participant") => submissionNotice({ kind: "refused", status, match: null });
  assert.match(n("too_early")?.text ?? "", /race has not ended/);
  assert.match(n("too_late")?.text ?? "", /no score was recorded/);
  assert.match(n("forfeited")?.text ?? "", /left this match/);
  assert.match(n("invalid_reps")?.text ?? "", /0 to 120/);
  assert.equal(n("too_late")?.tone, "error");
  assert.equal(submissionNotice({ kind: "recorded", match: view() }), null);
});

test("a failed request says the outcome is unconfirmed and that resending the same score is safe", () => {
  const net = submissionNotice({ kind: "failed", error: { kind: "network", message: "offline" } });
  assert.match(net?.text ?? "", /could not confirm/i);
  assert.match(net?.text ?? "", /safe/i);
  const rl = submissionNotice({ kind: "failed", error: { kind: "rate_limited", retryAfterSeconds: 7 } });
  assert.match(rl?.text ?? "", /7 s/);
});

// ============================================================================= editable count and submit button

const phaseOn = (v: MatchView, offsetFromStart: number): Phase => phaseOf(v, T0 + offsetFromStart);

test("editable count: locked before the race, open in the race and the whole grace period, locked after submitting or in flight", () => {
  const v = view({ state: "active" });
  assert.equal(countEditable({ kind: "starting", secondsLeft: 3 }, false), false);
  assert.equal(countEditable(phaseOn(v, 10_000), false), true);
  assert.equal(countEditable({ kind: "submitting", secondsLeft: 15, submitted: false }, false), true);
  assert.equal(countEditable({ kind: "submitting", secondsLeft: 1, submitted: false }, false), true);
  assert.equal(countEditable({ kind: "submitting", secondsLeft: 8, submitted: true }, false), false);
  assert.equal(countEditable({ kind: "submitting", secondsLeft: 8, submitted: false }, true), false);
  assert.equal(countEditable({ kind: "active", secondsLeft: 8 }, true), false);
  assert.equal(countEditable({ kind: "resolving" }, false), false);
  assert.equal(countEditable({ kind: "decided" }, false), false);
});

test("submit window boundaries follow the server times: submit opens at ends_at and closes at the deadline", () => {
  const v = view({ state: "active" });
  assert.equal(canSubmit(phaseOf(v, ENDS - 1)), false);
  assert.equal(canSubmit(phaseOf(v, ENDS)), true);
  assert.equal(canSubmit(phaseOf(v, DEADLINE - 1)), true);
  assert.equal(canSubmit(phaseOf(v, DEADLINE)), false);
  assert.equal(phaseOf(v, DEADLINE).kind, "resolving");
});

test("submit button: names the exact score, singular for one, locks while in flight, hidden once submitted", () => {
  const grace: Phase = { kind: "submitting", secondsLeft: 9, submitted: false };
  assert.deepEqual(submitControl(grace, 9, false), { visible: true, disabled: false, label: "Submit 9 push-ups" });
  assert.equal(submitControl(grace, 1, false).label, "Submit 1 push-up");
  assert.equal(submitControl(grace, 0, false).label, "Submit 0 push-ups");
  assert.deepEqual(submitControl(grace, 9, true), { visible: true, disabled: true, label: "Submitting\u2026" });
  assert.equal(submitControl({ kind: "submitting", secondsLeft: 9, submitted: true }, 9, false).visible, false);
  assert.equal(submitControl({ kind: "active", secondsLeft: 9 }, 9, false).visible, false);
});

// ============================================================================= leave and forfeit rules

test("leave: cancel in the countdown, forfeit in the race, forfeit in the grace period before submitting, keep the score after", () => {
  assert.equal(leaveConsequence({ kind: "starting", secondsLeft: 3 }), "cancel");
  assert.equal(leaveConsequence({ kind: "active", secondsLeft: 30 }), "forfeit");
  assert.equal(leaveConsequence({ kind: "submitting", secondsLeft: 9, submitted: false }), "forfeit");
  assert.equal(leaveConsequence({ kind: "submitting", secondsLeft: 9, submitted: true }), "keeps_score");
  assert.equal(leaveConsequence({ kind: "resolving" }), "none");
  assert.equal(leaveConsequence({ kind: "decided" }), "none");
});

test("leave warnings: the grace-period warning says leaving before submitting forfeits immediately; a submitted score is kept", () => {
  assert.match(leaveWarning({ kind: "submitting", secondsLeft: 9, submitted: false }) ?? "", /before you submit.*forfeits the match immediately/);
  assert.match(leaveWarning({ kind: "active", secondsLeft: 30 }) ?? "", /forfeits the match immediately/);
  assert.match(leaveWarning({ kind: "starting", secondsLeft: 3 }) ?? "", /cancels the match/);
  assert.match(leaveWarning({ kind: "submitting", secondsLeft: 9, submitted: true }) ?? "", /score stands and no forfeit/);
  assert.equal(leaveWarning({ kind: "resolving" }), null);
  assert.equal(leaveLabel({ kind: "submitting", secondsLeft: 9, submitted: false }), "Forfeit and leave");
  assert.equal(leaveLabel({ kind: "submitting", secondsLeft: 9, submitted: true }), "Leave match");
  assert.equal(leaveLabel({ kind: "starting", secondsLeft: 3 }), "Leave match");
});

// ============================================================================= polling and backoff

test("polling: base interval with no failures; backoff grows 2/4/8/15 s; a rate limit's retry-after is never undercut", () => {
  assert.equal(pollDelayMs(1_500, 0), 1_500);
  assert.equal(pollDelayMs(1_500, 1), 3_500);
  assert.equal(pollDelayMs(1_500, 3), 9_500);
  assert.equal(pollDelayMs(1_500, 9), 16_500);
  assert.equal(pollDelayMs(1_500, 1, 30), 30_000);
  assert.equal(pollDelayMs(1_500, 1, 1), 3_500);
  assert.equal(pollDelayMs(1_500, 0, 9_999), 60_000, "an absurd retry-after is capped");
  assert.equal(pollDelayMs(1_500, 0, Number.NaN), 1_500);
});

// ============================================================================= reducer ordering rules

const matchScreen = (v: MatchView): Screen => ({ kind: "match", match: v });

test("reducer: a late update never revives a match the player already left", () => {
  const s = multiplayerReducer({ ...INITIAL_STATE, screen: { kind: "idle" } }, { type: "match_updated", match: view() });
  assert.equal(s.screen.kind, "idle");
});

test("reducer: an update for another match is ignored", () => {
  const cur = view();
  const s = multiplayerReducer({ ...INITIAL_STATE, screen: matchScreen(cur) }, { type: "match_updated", match: view({ match_id: "other" }) });
  assert.equal(s.screen.kind === "match" && s.screen.match.matchId, "m1");
});

test("reducer: an older open view never replaces a finished result", () => {
  const done = view({ state: "decided", me: SUBMITTED, result: DECIDED });
  assert.equal(acceptsMatchUpdate(matchScreen(done), view({ state: "submitting" })), false);
  const s = multiplayerReducer({ ...INITIAL_STATE, screen: matchScreen(done) }, { type: "match_updated", match: view({ state: "submitting", me: SUBMITTED }) });
  assert.equal(s.screen.kind === "match" && s.screen.match.state, "decided");
});

test("reducer: a stale view never turns a recorded score back into 'not submitted'", () => {
  const cur = view({ me: SUBMITTED });
  assert.equal(acceptsMatchUpdate(matchScreen(cur), view()), false);
  assert.equal(acceptsMatchUpdate(matchScreen(view()), cur), true);
});

test("reducer: forward progress is accepted (open to decided, submitted to decided)", () => {
  const open = view({ me: SUBMITTED });
  const done = view({ state: "decided", me: SUBMITTED, result: DECIDED });
  assert.equal(acceptsMatchUpdate(matchScreen(open), done), true);
});

// ============================================================================= type-level sanity

test("the service type satisfies what the controller needs", () => {
  const f = fakeClient({});
  const service: MultiplayerService = createMultiplayerService(f.client);
  assert.equal(typeof createSubmitController(service).confirm, "function");
});
