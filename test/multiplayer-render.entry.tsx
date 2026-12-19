import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { SharedScoreBar } from "../app/src/components/multiplayer/SharedScoreBar.tsx";
import { MatchPanel } from "../app/src/components/multiplayer/MatchPanel.tsx";
import { ResultPanel } from "../app/src/components/multiplayer/ResultPanel.tsx";
import { LobbyPanel, SearchingPanel, NoOpponentPanel, HistoryList, StatusBanner } from "../app/src/components/multiplayer/LobbyPanels.tsx";
import { Multiplayer } from "../app/src/pages/Multiplayer.tsx";
import { AuthContext } from "../app/src/auth/AuthProvider.tsx";
import { parseMatchView, type MatchView } from "../app/src/multiplayer/protocol.ts";
import type { Phase } from "../app/src/multiplayer/match-logic.ts";

const html = (el: unknown) => renderToStaticMarkup(el as never);

/** The opening tag of the button with this aria-label, so attribute order never matters. */
function buttonTag(out: string, label: string): string {
  const m = out.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`));
  assert.ok(m, `button "${label}" is rendered`);
  return m[0];
}


const BASE = {
  match_id: "m1", state: "decided", seat: 1, source: "quick_play",
  starts_at: "2026-12-14T10:00:05Z", ends_at: "2026-12-14T10:01:05Z", submit_deadline: "2026-12-14T10:01:20Z",
  server_now: "2026-12-14T10:02:00Z", opponent: { display_name: "Rival" },
  me: { submitted: true, reps: 12, forfeited: false, left: false }, opponent_submitted: null,
  result: { end_reason: "both_submitted", outcome: "win", winner_seat: 1, is_draw: false, opponent_reps: 8 },
};
function view(over: Record<string, unknown>): MatchView {
  return parseMatchView({ ...BASE, ...over });
}

// ----------------------------------------------------------------------------- the shared bar

test("shared bar: 12 vs 8 shows 60% and 40% widths, both counts, and 'You lead'", () => {
  const out = html(h(SharedScoreBar, { opponentName: "Rival", youReps: 12, opponentReps: 8, pending: false, pendingText: "" }));
  assert.match(out, /width:60%/);
  assert.match(out, /width:40%/);
  assert.match(out, /data-testid="you-count"[^>]*>12</);
  assert.match(out, /data-testid="opponent-count"[^>]*>8</);
  assert.match(out, /data-testid="leader"[^>]*>You lead</);
  assert.match(out, /aria-label="You 60\.00%, Rival 40\.00%"/);
});

test("shared bar: equal scores show an exact 50/50 and 'Level'", () => {
  const out = html(h(SharedScoreBar, { opponentName: "Rival", youReps: 12, opponentReps: 12, pending: false, pendingText: "" }));
  assert.match(out, /width:50%/g);
  assert.match(out, /data-testid="leader"[^>]*>Level</);
});

test("shared bar: the opponent leading names the opponent in words, not only by colour", () => {
  const out = html(h(SharedScoreBar, { opponentName: "Rival", youReps: 12, opponentReps: 15, pending: false, pendingText: "" }));
  assert.match(out, /Rival leads/);
  assert.match(out, /44\.44% \/ 55\.56%/);
});

test("shared bar: zero against zero is 50/50 with no NaN and no division error", () => {
  const out = html(h(SharedScoreBar, { opponentName: "Rival", youReps: 0, opponentReps: 0, pending: false, pendingText: "" }));
  assert.doesNotMatch(out, /NaN|Infinity/);
  assert.match(out, /width:50%/g);
  assert.match(out, /data-testid="leader"[^>]*>Level</);
});

test("shared bar: while accepted scores are not known it shows the pending pattern and no split", () => {
  const out = html(h(SharedScoreBar, { opponentName: "Rival", youReps: 9, opponentReps: null, pending: true, pendingText: "Accepted scores appear when the match is decided." }));
  assert.match(out, /mp-pending/);
  assert.match(out, /Accepted scores appear when the match is decided\./);
  assert.doesNotMatch(out, /data-testid="leader"/);
  assert.match(out, /aria-label="Accepted scores not yet known"/);
});

test("shared bar: the two sections use distinct greens and the bar transitions its width", () => {
  const out = html(h(SharedScoreBar, { opponentName: "Rival", youReps: 3, opponentReps: 1, pending: false, pendingText: "" }));
  assert.match(out, /bg-\[var\(--mp-you\)\]/);
  assert.match(out, /bg-\[var\(--mp-opponent\)\]/);
  assert.match(out, /mp-bar-you/);
  assert.match(out, /mp-bar-opponent/);
});

// ----------------------------------------------------------------------------- the match screen

const ACTIVE = { kind: "active", secondsLeft: 42 } as const;
const IDLE_SUBMIT = { inFlight: false, notice: null, recovered: false } as const;

test("match: the countdown shows the start number and 'Get ready'", () => {
  const out = html(h(MatchPanel, { match: view({ state: "countdown" }), phase: { kind: "starting", secondsLeft: 5 }, tally: 0, onTally: () => {}, onSubmit: () => {}, onLeave: () => {}, ...IDLE_SUBMIT }));
  assert.match(out, /Get ready/);
  assert.match(out, />5</);
});

test("match: the active race shows the timer and an enabled tally", () => {
  const out = html(h(MatchPanel, { match: view({ state: "active", me: { submitted: false, reps: null, forfeited: false, left: false }, result: null }), phase: ACTIVE, tally: 7, onTally: () => {}, onSubmit: () => {}, onLeave: () => {}, ...IDLE_SUBMIT }));
  assert.match(out, /Push-up race/);
  assert.match(out, />42<\/span>|>42</);
  assert.match(out, /aria-label="Your push-up count"[^>]*>7</);
  assert.doesNotMatch(buttonTag(out, "Add one push-up"), /\sdisabled=""/);
  assert.doesNotMatch(buttonTag(out, "Remove one push-up"), /\sdisabled=""/);
  assert.match(out, /Forfeit and leave/);
});

test("match: the tally is clearly labelled as self-reported and unverified", () => {
  const out = html(h(MatchPanel, { match: view({ state: "active", result: null }), phase: ACTIVE, tally: 0, onTally: () => {}, onSubmit: () => {}, onLeave: () => {}, ...IDLE_SUBMIT }));
  assert.match(out, /self-reported/i);
  assert.match(out, /Unverified/);
});

test("match: before the race the tally buttons are disabled", () => {
  const out = html(h(MatchPanel, { match: view({ state: "countdown", result: null }), phase: { kind: "starting", secondsLeft: 3 }, tally: 0, onTally: () => {}, onSubmit: () => {}, onLeave: () => {}, ...IDLE_SUBMIT }));
  assert.match(buttonTag(out, "Add one push-up"), /\sdisabled=""/);
  assert.match(buttonTag(out, "Remove one push-up"), /\sdisabled=""/);
});

test("match: in the grace window the player can submit, with the count they entered", () => {
  const out = html(h(MatchPanel, { match: view({ state: "submitting", me: { submitted: false, reps: null, forfeited: false, left: false }, result: null }), phase: { kind: "submitting", secondsLeft: 11, submitted: false }, tally: 9, onTally: () => {}, onSubmit: () => {}, onLeave: () => {}, ...IDLE_SUBMIT }));
  assert.match(out, /Submit your score/);
  assert.match(out, /Submit 9 push-ups/);
  assert.match(out, /11<span[^>]*> s left to submit/);
});

test("match: after submitting it says the player is waiting, with no second submit button", () => {
  const out = html(h(MatchPanel, { match: view({ state: "submitting", me: { submitted: true, reps: 9, forfeited: false, left: false }, opponent_submitted: false, result: null }), phase: { kind: "submitting", secondsLeft: 8, submitted: true }, tally: 9, onTally: () => {}, onSubmit: () => {}, onLeave: () => {}, ...IDLE_SUBMIT }));
  assert.match(out, /Waiting for your opponent/);
  assert.doesNotMatch(out, /Submit 9 push-ups/);
});

test("match: the opponent's count is never shown while the match is open", () => {
  const out = html(h(MatchPanel, { match: view({ state: "active", result: null }), phase: ACTIVE, tally: 4, onTally: () => {}, onSubmit: () => {}, onLeave: () => {}, ...IDLE_SUBMIT }));
  assert.match(out, /data-testid="opponent-count"[^>]*>–</);
});

// ----------------------------------------------------------------------------- results

test("result: a win names the player's win and shows both accepted scores", () => {
  const out = html(h(ResultPanel, { match: view({}), onPlayAgain: () => {}, onBack: () => {}, busy: false }));
  assert.match(out, /You won/);
  assert.match(out, /data-testid="you-count"[^>]*>12</);
  assert.match(out, /data-testid="opponent-count"[^>]*>8</);
  assert.match(out, /Play again/);
});

test("result: a loss names the loss", () => {
  const out = html(h(ResultPanel, { match: view({ result: { end_reason: "both_submitted", outcome: "loss", winner_seat: 2, is_draw: false, opponent_reps: 14 }, me: { submitted: true, reps: 9, forfeited: false, left: false } }), onPlayAgain: () => {}, onBack: () => {}, busy: false }));
  assert.match(out, /You lost/);
  assert.match(out, /Rival leads/);
});

test("result: a draw is 50/50 and names the draw", () => {
  const out = html(h(ResultPanel, { match: view({ result: { end_reason: "both_submitted", outcome: "draw", winner_seat: null, is_draw: true, opponent_reps: 12 } }), onPlayAgain: () => {}, onBack: () => {}, busy: false }));
  assert.match(out, />Draw</);
  assert.match(out, /width:50%/g);
  assert.match(out, /data-testid="leader"[^>]*>Level</);
});

test("result: a forfeit by the opponent says so", () => {
  const out = html(h(ResultPanel, { match: view({ result: { end_reason: "forfeit", outcome: "win", winner_seat: 1, is_draw: false, opponent_reps: null }, me: { submitted: true, reps: 12, forfeited: false, left: false } }), onPlayAgain: () => {}, onBack: () => {}, busy: false }));
  assert.match(out, /Rival left the match, so you win by forfeit/);
});

test("result: a void match shows no split and says nobody submitted", () => {
  const out = html(h(ResultPanel, { match: view({ state: "void", result: { end_reason: "no_submission_at_deadline", outcome: "void", winner_seat: null, is_draw: false, opponent_reps: null }, me: { submitted: false, reps: null, forfeited: false, left: false } }), onPlayAgain: () => {}, onBack: () => {}, busy: false }));
  assert.match(out, /Match void/);
  assert.match(out, /Neither player submitted a score before the deadline/);
  assert.match(out, /No accepted scores to compare/);
  assert.doesNotMatch(out, /data-testid="leader"/);
});

test("result: a cancelled match says it ended before the race, with no result", () => {
  const out = html(h(ResultPanel, { match: view({ state: "cancelled", result: { end_reason: "cancelled_in_countdown", outcome: "cancelled", winner_seat: null, is_draw: false, opponent_reps: null }, me: { submitted: false, reps: null, forfeited: false, left: true } }), onPlayAgain: () => {}, onBack: () => {}, busy: false }));
  assert.match(out, /Match cancelled/);
  assert.match(out, /No result was recorded/);
});

test("result: the page states the match is casual, unrated and client-reported", () => {
  const out = html(h(ResultPanel, { match: view({}), onPlayAgain: () => {}, onBack: () => {}, busy: false }));
  assert.match(out, /Casual match · not ranked · client-reported counts/);
});

// ----------------------------------------------------------------------------- lobby, search and history

test("lobby: Start Playing is shown, and the copy says casual, unrated and self-reported", () => {
  const out = html(h(LobbyPanel, { onStart: () => {}, busy: false }));
  assert.match(out, /Start Playing/);
  assert.match(out, /casual and unrated/);
  assert.match(out, /self-reported/);
});

test("searching: shows the time left to find an opponent and a cancel control", () => {
  const out = html(h(SearchingPanel, { secondsLeft: 42, onCancel: () => {}, busy: false }));
  assert.match(out, /Waiting for an opponent/);
  assert.match(out, /Search ends in 42 s/);
  assert.match(out, /Cancel search/);
});

test("no opponent: says so honestly and offers a retry", () => {
  const out = html(h(NoOpponentPanel, { onRetry: () => {}, busy: false }));
  assert.match(out, /No opponent found/);
  assert.match(out, /Try again/);
});

test("history: loading, empty, error and rows with the caller's outcome", () => {
  assert.match(html(h(HistoryList, { items: null, error: null })), /aria-busy="true"/);
  assert.match(html(h(HistoryList, { items: [], error: null })), /No matches yet/);
  assert.match(html(h(HistoryList, { items: null, error: "Your match history could not be loaded." })), /could not be loaded/);
  const rows = html(h(HistoryList, {
    items: [
      { matchId: "a", state: "decided", seat: 1, createdAt: "2026-12-14T09:00:00Z", myReps: 12, outcome: "win", opponentReps: 8 },
      { matchId: "b", state: "submitting", seat: 1, createdAt: "2026-12-14T09:05:00Z", myReps: null, outcome: null, opponentReps: null },
    ],
    error: null,
  }));
  assert.match(rows, /Won/);
  assert.match(rows, /In progress/);
  assert.match(rows, /12 reps/);
});

// ----------------------------------------------------------------------------- banners

test("banner: a network failure says reconnecting, politely, with the match still saved", () => {
  const out = html(h(StatusBanner, { banner: { kind: "reconnecting" } }));
  assert.match(out, /role="status"/);
  assert.match(out, /Reconnecting… your match is still saved/);
});

test("banner: an error is an alert; a rate limit shows the wait", () => {
  assert.match(html(h(StatusBanner, { banner: { kind: "error", message: "Bad response" } })), /role="alert"/);
  assert.match(html(h(StatusBanner, { banner: { kind: "rate_limited", seconds: 30 } })), /Try again in 30 s/);
  assert.equal(html(h(StatusBanner, { banner: null })), "");
});

// ----------------------------------------------------------------------------- page states and layout

function pageIn(status: "loading" | "signed-out" | "not-configured") {
  const value = { status, user: null, session: null } as never;
  return html(h(MemoryRouter, null, h(AuthContext.Provider, { value }, h(Multiplayer))));
}

test("page: signed out shows a sign-in notice linked to the account screen, and no match controls", () => {
  const out = pageIn("signed-out");
  assert.match(out, /Sign in to play/);
  assert.match(out, /href="\/account"/);
  assert.doesNotMatch(out, /Start Playing/);
});

test("page: not configured explains the server is unavailable and shows no controls", () => {
  const out = pageIn("not-configured");
  assert.match(out, /not configured/);
  assert.doesNotMatch(out, /Start Playing/);
});

test("page: while the session loads it shows a loading state, never the lobby", () => {
  const out = pageIn("loading");
  assert.match(out, /Checking your session/);
  assert.doesNotMatch(out, /Start Playing/);
});

test("page: the whole Multiplayer experience uses the scoped green theme", () => {
  const out = pageIn("signed-out");
  assert.match(out, /class="mp-theme/);
});

test("layout: primary actions are full width on phones and auto width from sm up", () => {
  const out = html(h(ResultPanel, { match: view({}), onPlayAgain: () => {}, onBack: () => {}, busy: false }));
  assert.match(out, /sm:flex-row/);
  assert.match(out, /w-full sm:w-auto/);
});

test("layout: the match screen stacks on phones", () => {
  const out = html(h(MatchPanel, { match: view({ state: "active", result: null }), phase: ACTIVE, tally: 0, onTally: () => {}, onSubmit: () => {}, onLeave: () => {}, ...IDLE_SUBMIT }));
  assert.match(out, /space-y-6/);
  assert.match(out, /w-full sm:w-auto/);
});

// Phase type is imported to keep the example phases honest against the real type.
const _typecheck: Phase = ACTIVE;
void _typecheck;

// ----------------------------------------------------------------------------- explicit confirmation, in-flight state, warnings

const OPEN_ME = { submitted: false, reps: null, forfeited: false, left: false };
const GRACE: Phase = { kind: "submitting", secondsLeft: 9, submitted: false };
const graceView = () => view({ state: "submitting", me: OPEN_ME, result: null });
const panel = (over: Record<string, unknown> = {}, phase: Phase = GRACE, tally = 9) =>
  html(h(MatchPanel, { match: graceView(), phase, tally, onTally: () => {}, onSubmit: () => {}, onLeave: () => {}, ...IDLE_SUBMIT, ...over } as never));

test("test mode: the match and result screens say the counts are manual and not camera-verified", () => {
  assert.match(panel(), /data-testid="test-mode"[^>]*>Test mode · manual counts, not camera-verified</);
  const result = html(h(ResultPanel, { match: view({}), onPlayAgain: () => {}, onBack: () => {}, busy: false }));
  assert.match(result, /data-testid="test-mode"/);
  assert.doesNotMatch(panel(), /camera-verified push-ups|verified by the camera/i);
});

test("grace period: the count stays editable and Submit names the score that will be sent", () => {
  const out = panel();
  assert.doesNotMatch(buttonTag(out, "Add one push-up"), /\sdisabled=""/);
  assert.doesNotMatch(buttonTag(out, "Remove one push-up"), /\sdisabled=""/);
  assert.match(out, /aria-label="Your push-up count"[^>]*>9</);
  assert.match(out, /Submit 9 push-ups/);
});

test("in flight: the count is locked, Submit is disabled and says Submitting, and no stale notice is shown", () => {
  const out = panel({ inFlight: true, notice: { tone: "warn", text: "old message" } });
  assert.match(buttonTag(out, "Add one push-up"), /\sdisabled=""/);
  assert.match(buttonTag(out, "Remove one push-up"), /\sdisabled=""/);
  assert.match(out, /<button[^>]*disabled=""[^>]*aria-busy="true"[^>]*>Submitting…<\/button>|<button[^>]*aria-busy="true"[^>]*disabled=""[^>]*>Submitting…<\/button>/);
  assert.doesNotMatch(out, /old message/);
});

test("after submitting the count is locked and there is no Submit button", () => {
  const out = html(h(MatchPanel, {
    match: view({ state: "submitting", me: { submitted: true, reps: 9, forfeited: false, left: false }, result: null }),
    phase: { kind: "submitting", secondsLeft: 6, submitted: true }, tally: 9, onTally: () => {}, onSubmit: () => {}, onLeave: () => {}, ...IDLE_SUBMIT,
  } as never));
  assert.doesNotMatch(out, /Submit \d+ push-up/);
  assert.match(out, /data-testid="you-count"[^>]*>9</);
});

test("forfeit warning: in the grace period before submitting, leaving is labelled and warned as an immediate forfeit", () => {
  const out = panel();
  assert.match(out, /data-testid="leave-warning"[^>]*>Leaving before you submit your score forfeits the match immediately/);
  assert.match(out, />Forfeit and leave</);
});

test("warnings by phase: race = forfeit, countdown = cancel, submitted = score kept", () => {
  assert.match(panel({}, ACTIVE), /Leaving during the race forfeits/);
  assert.match(panel({}, { kind: "starting", secondsLeft: 3 }), /cancels the match/);
  const kept = html(h(MatchPanel, {
    match: view({ state: "submitting", me: { submitted: true, reps: 9, forfeited: false, left: false }, result: null }),
    phase: { kind: "submitting", secondsLeft: 6, submitted: true }, tally: 9, onTally: () => {}, onSubmit: () => {}, onLeave: () => {}, ...IDLE_SUBMIT,
  } as never));
  assert.match(kept, /score stands and no forfeit/);
  assert.match(kept, />Leave match</);
});

test("submission notices render with the server's answer, and the Submit button stays available after a refusal", () => {
  const out = panel({ notice: { tone: "error", text: "The submission window closed before your score arrived, so no score was recorded for you." } });
  assert.match(out, /data-testid="submit-notice"[^>]*role="status"|role="status"[^>]*data-testid="submit-notice"/);
  assert.match(out, /no score was recorded for you/);
  assert.match(out, /Submit 9 push-ups/);
});

test("reload: a recovered zero count is explained and nothing says it was submitted", () => {
  const out = panel({ recovered: true }, GRACE, 0);
  assert.match(out, /data-testid="count-recovered"/);
  assert.match(out, /restarted at 0/);
  assert.match(out, /Nothing is sent until you press Submit/);
  assert.match(out, /Submit 0 push-ups/);
  assert.doesNotMatch(panel({ recovered: false }, GRACE, 0), /data-testid="count-recovered"/);
});

test("the shared bar still shows accepted scores only: during the match the opponent score is a dash", () => {
  const out = panel();
  assert.match(out, /data-testid="opponent-count"[^>]*>–</);
  assert.match(out, /Accepted scores appear when the match is decided\./);
});

// ----------------------------------------------------------------------------- M5: camera mode

import { IDLE_VIEW, type CameraView } from "../app/src/multiplayer/camera-status.ts";

const CAM_BASE: CameraView = { ...IDLE_VIEW, status: "counting", stage: "running", calibrated: true, boundMatchId: "m1" };
const camProps = (over: Partial<CameraView> = {}) => ({ host: null, view: { ...CAM_BASE, ...over }, onRestart: () => {} });
const activeMatch = () => view({ state: "active", me: { submitted: false, reps: null, forfeited: false, left: false }, result: null });
const camPanel = (phase: Phase, over: Partial<CameraView> = {}, extra: Record<string, unknown> = {}) =>
  html(h(MatchPanel, { match: activeMatch(), phase, tally: 99, onTally: () => {}, onSubmit: () => {}, onLeave: () => {}, ...IDLE_SUBMIT, camera: camProps(over), ...extra }));

test("camera mode: no manual +1/-1 controls, and the camera count is shown, not the manual tally", () => {
  const out = camPanel(ACTIVE, { count: 7 });
  assert.doesNotMatch(out, /aria-label="(Add|Remove) one push-up"|>\+1<|>−1<|>-1</);
  assert.match(out, /data-testid="camera-count"[^>]*>7</);
  assert.doesNotMatch(out, />99</);
  assert.match(out, /not verified/);
  assert.doesNotMatch(out, /aria-label="Submit/);
});

test("camera mode: after the race a locked camera count is offered with one confirmation button and nothing auto-submits", () => {
  const out = camPanel({ kind: "submitting", secondsLeft: 12 } as Phase, { status: "locked", locked: true, count: 12, submittable: true });
  assert.match(out, /Submit 12 push-ups/);
  assert.match(out, /Your count \(locked\)/);
  assert.doesNotMatch(out, /Adjust your count/);
});

test("camera mode: a camera that counted nothing offers no submit button and says why", () => {
  const out = camPanel({ kind: "submitting", secondsLeft: 12 } as Phase, { status: "locked", locked: true, count: 0, submittable: false, calibrated: false });
  assert.doesNotMatch(out, /Submit \d+ push-up/);
  assert.match(out, /data-testid="no-camera-score"/);
});

test("camera mode: permission and error messages are plain and a restart is offered", () => {
  const out = camPanel(ACTIVE, { status: "error", problem: { kind: "camera", title: "Camera access was blocked", steps: ["Allow the camera in the address bar."] } });
  assert.match(out, /Camera access was blocked/);
  assert.match(out, /Allow the camera in the address bar\./);
  assert.match(out, /Restart camera/);
});

test("camera mode: a backgrounded tab and a stopped stream are announced", () => {
  assert.match(camPanel(ACTIVE, { status: "hidden" }), /tab is in the background/);
  assert.match(camPanel(ACTIVE, { status: "interrupted", interrupt: "stream_ended" }), /camera stopped sending video/);
});

test("camera mode: after a reload the page says earlier push-ups were lost and counting restarted from zero", () => {
  const out = camPanel(ACTIVE, { count: 0 }, { recovered: true });
  assert.match(out, /data-testid="count-recovered"/);
  assert.match(out, /lost/);
  assert.match(out, /from zero/);
  assert.doesNotMatch(out, /Set the number you actually did/);
});

test("manual mode is unchanged when no camera is given (the M1 to M4 test mode)", () => {
  const out = html(h(MatchPanel, { match: activeMatch(), phase: ACTIVE, tally: 7, onTally: () => {}, onSubmit: () => {}, onLeave: () => {}, ...IDLE_SUBMIT }));
  assert.match(out, /self-reported/i);
  assert.doesNotMatch(out, /data-testid="camera-panel"/);
});

test("camera mode: an interrupted race shows a clear explanation, no counter, no restart and no Submit button", () => {
  const out = camPanel({ kind: "submitting", secondsLeft: 12 } as Phase, { status: "locked", locked: true, calibrated: true, invalidated: true, submittable: false, count: 9 });
  assert.match(out, /data-testid="camera-invalid"/);
  assert.match(out, /interrupted during the race, so your count is invalid and cannot be submitted/);
  assert.doesNotMatch(out, /Submit \d+ push-up/);
  assert.doesNotMatch(out, /data-testid="camera-count"/);
  assert.doesNotMatch(out, /data-testid="no-camera-score"/);
  const mid = camPanel(ACTIVE, { status: "interrupted", interrupt: "stream_ended", invalidated: true, count: 4 });
  assert.match(mid, /data-testid="camera-invalid"/);
  assert.doesNotMatch(mid, /Restart camera/);
});

// ----------------------------------------------------------------------------- depth guidance bar

const FAKE_HOST = { video: {}, canvas: {} } as never;
const withDepth = (over: Partial<CameraView>, readDepth: (() => null) | null = () => null) =>
  html(h(MatchPanel, {
    match: activeMatch(), phase: ACTIVE, tally: 0, onTally: () => {}, onSubmit: () => {}, onLeave: () => {}, ...IDLE_SUBMIT,
    camera: { host: FAKE_HOST, view: { ...CAM_BASE, ...over }, onRestart: () => {}, readDepth: readDepth ?? undefined },
  }));

test("camera mode: the Workout depth bar sits under the preview, beside the skeleton preview, status and counter", () => {
  const out = withDepth({ status: "counting", count: 3 });
  assert.match(out, /role="progressbar"/);
  assert.match(out, /aria-label="Push-up depth"/);
  assert.match(out, /data-testid="camera-preview"/);
  assert.match(out, /data-testid="camera-status"/);
  assert.match(out, /data-testid="camera-count"[^>]*>3</);
  assert.ok(out.indexOf('data-testid="camera-preview"') < out.indexOf('aria-label="Push-up depth"'));
  assert.ok(out.indexOf('aria-label="Push-up depth"') < out.indexOf('data-testid="camera-status"'));
});

test("camera mode: the depth bar is hidden when the count is invalid, the camera is down or locked, or no reader is given", () => {
  assert.doesNotMatch(withDepth({ status: "counting", invalidated: true }), /aria-label="Push-up depth"/);
  assert.doesNotMatch(withDepth({ status: "error" }), /aria-label="Push-up depth"/);
  assert.doesNotMatch(withDepth({ status: "starting" }), /aria-label="Push-up depth"/);
  assert.doesNotMatch(withDepth({ status: "locked", locked: true, submittable: true }), /aria-label="Push-up depth"/);
  assert.doesNotMatch(withDepth({ status: "counting" }, null), /aria-label="Push-up depth"/);
  assert.match(withDepth({ status: "calibrating" }), /aria-label="Push-up depth"/);
});
