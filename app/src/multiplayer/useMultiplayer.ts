import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { HistoryItem, MatchView } from "./protocol.ts";
import { TALLY_MAX, countEditable, needsCountRecovery, phaseOf, pollDelayMs, serverOffsetMs, type Phase } from "./match-logic.ts";
import { INITIAL_STATE, multiplayerReducer } from "./reducer.ts";
import { createResponseGuard } from "./response-guard.ts";
import type { MultiplayerService, ServiceResult } from "./service.ts";
import { createSubmitController, submissionNotice, type SubmitNotice } from "./submit-controller.ts";
import type { MatchCameraPort } from "./match-camera.ts";
import {
  createNudgeController, isRealtimeConfirmed, type MatchRealtimeSession, type RealtimeAdapter, type RealtimeStatus,
} from "./realtime-core.ts";

/**
 * Search and match polling intervals. Realtime only nudges reads and shows presence: the database stays the only source
 * of match state, and polling stays on as the fallback. The match poll slows to HEALTHY_MATCH_POLL_MS only while the
 * private channel is confirmed SUBSCRIBED; in every other state it is MATCH_POLL_MS, exactly as before.
 */
const SEARCH_POLL_MS = 2_000;
const MATCH_POLL_MS = 1_500;
const HEALTHY_MATCH_POLL_MS = 4_000;
const HISTORY_LIMIT = 10;

export { TALLY_MAX };

function terminal(kind: Phase["kind"]): boolean {
  return kind === "decided" || kind === "void" || kind === "cancelled";
}

/**
 * The Quick Play controller. It talks only to the M1 RPCs through the service and keeps every visible state in the
 * reducer. It never decides a result: the server's status and the server's match view are the only sources.
 *
 * With a `camera` (M5, the real page) the count comes only from the camera: manual edits are ignored here, the camera is
 * prepared from the player's click, bound to the match, locked when the race ends, and released when the match is over.
 * Without one (tests of the manual flow) nothing changes from M1 to M4.
 */
export function useMultiplayer(service: MultiplayerService | null, realtime: RealtimeAdapter | null = null, camera: MatchCameraPort | null = null) {
  const [state, dispatch] = useReducer(multiplayerReducer, INITIAL_STATE);
  const [realtimeStatus, setRealtimeStatus] = useState<RealtimeStatus>("off");
  const [opponentPresent, setOpponentPresent] = useState<boolean | null>(null);
  const realtimeSession = useRef<MatchRealtimeSession | null>(null);
  const rateLimited = useRef(false);
  const [history, setHistory] = useState<HistoryItem[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [tally, setTallyState] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const offsetRef = useRef(0);
  const tallyRef = useRef(0);
  const leaveBusy = useRef(false);
  const screenKind = useRef<string>("idle");
  const [submitInFlight, setSubmitInFlight] = useState(false);
  const [submitNotice, setSubmitNotice] = useState<SubmitNotice | null>(null);
  const [countRecovered, setCountRecovered] = useState(false);
  const latest = useRef<{ match: MatchView | null; phase: Phase | null }>({ match: null, phase: null });
  /** Orders every read against newer reads and against the player's own actions, so an older answer never overwrites newer state. */
  const [guard] = useState(createResponseGuard);
  /**
   * A poll loop continues when its effect runs again. An answer that is dropped, or rejected by the reducer, changes no
   * state, so every poll bumps this on completion. Without it a dropped answer would end the loop.
   */
  const [pollTick, setPollTick] = useState(0);
  const rearm = useCallback(() => setPollTick((n) => n + 1), []);
  /** The one place a score leaves the client. It runs only when the player presses Submit. */
  const controller = useMemo(() => (service ? createSubmitController(service, { onChange: setSubmitInFlight }) : null), [service]);

  // Redraw timers ~4 times a second while a match or search is open.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  /** Internal reset to zero for a new match. Not the player entering a score. */
  const resetCount = useCallback(() => {
    tallyRef.current = 0;
    setTallyState(0);
    setCountRecovered(false);
    setSubmitNotice(null);
  }, []);

  /** The player changing their own count. Ignored outside the editable window and while a submission is in flight. */
  const setTally = useCallback((n: number) => {
    if (camera) return; // camera mode: the count is never typed or adjusted by hand
    const phase = latest.current.phase;
    if (!phase || !countEditable(phase, controller?.inFlight ?? false)) return;
    const v = Math.min(TALLY_MAX, Math.max(0, Math.floor(Number.isFinite(n) ? n : 0)));
    tallyRef.current = v;
    setTallyState(v);
    setCountRecovered(false);
  }, [controller, camera]);

  /** Runs one RPC and measures the server clock from the round trip. */
  const measured = useCallback(async <T,>(run: () => Promise<ServiceResult<T>>, serverNowOf: (v: T) => string | null) => {
    const t0 = Date.now();
    const r = await run();
    const t1 = Date.now();
    if (r.ok) {
      const iso = serverNowOf(r.value);
      if (iso) offsetRef.current = serverOffsetMs(iso, t0, t1);
    }
    return r;
  }, []);

  const serverNowMs = useCallback(() => Date.now() + offsetRef.current, []);

  // Restore on mount: a reload or a lost connection shows the real state (in match, searching or nothing).
  useEffect(() => {
    if (!service) return;
    let cancelled = false;
    void guard.read(
      () => measured(() => service.getMyMatch(), (v) => ("serverNow" in v ? v.serverNow : v.match.serverNow)),
      (r) => {
        if (cancelled) return;
        if (r.ok) {
          dispatch({ type: "restored", value: r.value });
          dispatch({ type: "succeeded" });
          // A reload mid-match: the count restarts at 0 and was never entered by the player. Nothing is submitted.
          if (r.value.status === "in_match" && needsCountRecovery(r.value.match)) setCountRecovered(true);
        } else {
          dispatch({ type: "failed", error: r.error });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [service, measured, guard]);

  const retryAfterSeconds = state.banner?.kind === "rate_limited" ? state.banner.seconds : 0;

  // Searching: poll get_my_match; backoff after failures, and never sooner than a rate limit's retry-after.
  useEffect(() => {
    if (!service || state.screen.kind !== "searching") return;
    const delay = pollDelayMs(SEARCH_POLL_MS, state.failures, retryAfterSeconds);
    const id = setTimeout(async () => {
      try {
        await guard.read(
          () => measured(() => service.getMyMatch(), (v) => ("serverNow" in v ? v.serverNow : v.match.serverNow)),
          (r) => {
            if (r.ok) {
              dispatch({ type: "restored", value: r.value });
              dispatch({ type: "succeeded" });
            } else {
              dispatch({ type: "failed", error: r.error });
            }
          },
        );
      } finally {
        rearm();
      }
    }, delay);
    return () => clearTimeout(id);
  }, [service, state.screen, state.failures, retryAfterSeconds, measured, guard, rearm, pollTick]);

  // In a match: poll the authoritative view until the server reports a terminal state.
  const matchScreen = state.screen.kind === "match" ? state.screen.match : null;
  const phaseNow: Phase | null = matchScreen ? phaseOf(matchScreen, now + offsetRef.current) : null;
  const matchOpen = matchScreen !== null && phaseNow !== null && !terminal(phaseNow.kind);
  const matchId = matchScreen?.matchId ?? null;
  const matchSeat = matchScreen?.seat ?? null;

  /**
   * The one guarded read of the authoritative match. Polling, the catch-up read after a (re)connect and Realtime nudges all
   * use it, so every answer goes through the same response guard and can never overwrite newer state.
   */
  const readMatch = useCallback(
    (id: string): Promise<boolean> => {
      if (!service) return Promise.resolve(false);
      return guard.read(
        () => measured(() => service.getMatch(id), (v) => (v.status === "ok" ? v.match.serverNow : null)),
        (r) => {
          if (r.ok && r.value.status === "ok") {
            dispatch({ type: "match_updated", match: r.value.match });
            dispatch({ type: "succeeded" });
          } else if (r.ok) {
            dispatch({ type: "back_to_lobby", fromMatchId: id });
          } else {
            dispatch({ type: "failed", error: r.error });
          }
        },
      );
    },
    [service, measured, guard],
  );

  useEffect(() => {
    if (!service || !matchId || !matchOpen) return;
    const base = isRealtimeConfirmed(realtimeStatus) ? HEALTHY_MATCH_POLL_MS : MATCH_POLL_MS;
    const delay = pollDelayMs(base, state.failures, retryAfterSeconds);
    const id = setTimeout(async () => {
      try {
        await readMatch(matchId);
      } finally {
        rearm();
      }
    }, delay);
    return () => clearTimeout(id);
  }, [service, matchId, matchOpen, realtimeStatus, state.failures, retryAfterSeconds, readMatch, rearm, pollTick]);

  /**
   * The private match channel. Open only while a non-terminal match is on screen, and closed on leave, on a terminal
   * state and on unmount. It carries no match data: a nudge only asks for one guarded read, a confirmed (re)connect does
   * one catch-up read, and presence is shown for information only.
   */
  useEffect(() => {
    if (!realtime || !matchId || !matchSeat || !matchOpen) {
      setRealtimeStatus("off");
      setOpponentPresent(null);
      return;
    }
    const id = matchId;
    const nudger = createNudgeController({ read: () => readMatch(id), blocked: () => rateLimited.current });
    const session = realtime.open({ matchId: id, seat: matchSeat }, {
      onStatus: setRealtimeStatus,
      onSubscribed: () => void readMatch(id),
      onNudge: () => nudger.nudge(),
      onPresence: setOpponentPresent,
    });
    realtimeSession.current = session;
    return () => {
      session.close();
      nudger.dispose();
      if (realtimeSession.current === session) realtimeSession.current = null;
      setRealtimeStatus("off");
      setOpponentPresent(null);
    };
  }, [realtime, matchId, matchSeat, matchOpen, readMatch]);

  latest.current = { match: matchScreen, phase: phaseNow };
  screenKind.current = state.screen.kind;
  rateLimited.current = retryAfterSeconds > 0;

  const refreshHistory = useCallback(async () => {
    if (!service) return;
    const r = await service.listMyMatches(HISTORY_LIMIT);
    if (r.ok) {
      setHistory(r.value);
      setHistoryError(null);
    } else {
      setHistoryError(r.error.kind === "rate_limited" ? "Too many requests. Try again shortly." : "Your match history could not be loaded.");
    }
  }, [service]);

  useEffect(() => {
    if (state.screen.kind === "idle") void refreshHistory();
  }, [state.screen.kind, refreshHistory]);

  const start = useCallback(async () => {
    if (!service) return;
    camera?.prepare(); // synchronous, inside the click: camera and model setup begin before any countdown
    resetCount();
    guard.supersede();
    dispatch({ type: "start" });
    const r = await measured(() => service.joinQuickPlay(), (v) => ("serverNow" in v ? v.serverNow : v.match.serverNow));
    if (r.ok) {
      guard.supersede();
      dispatch({ type: "joined", value: r.value });
      dispatch({ type: "succeeded" });
    } else {
      camera?.release(); // the join failed, so no match is coming
      dispatch({ type: "failed", error: r.error });
    }
  }, [service, measured, resetCount, guard, camera]);

  const leaveQueue = useCallback(async () => {
    if (!service) return;
    const r = await service.leaveQuickPlay();
    if (r.ok) {
      guard.supersede();
      dispatch({ type: "queue_left" });
    } else {
      dispatch({ type: "failed", error: r.error });
    }
  }, [service, guard]);

  const leaveMatch = useCallback(async () => {
    const match = latest.current.match;
    if (!service || !match || leaveBusy.current) return;
    leaveBusy.current = true;
    try {
      const r = await service.leaveMatch(match.matchId);
      if (r.ok && r.value.status !== "not_participant") {
        realtimeSession.current?.poke();
        guard.supersede();
        dispatch({ type: "match_updated", match: r.value.match });
        dispatch({ type: "succeeded" });
      } else if (r.ok) {
        guard.supersede();
        dispatch({ type: "back_to_lobby", fromMatchId: match.matchId });
      } else {
        dispatch({ type: "failed", error: r.error });
      }
    } finally {
      leaveBusy.current = false;
    }
  }, [service, guard]);

  const backToLobby = useCallback(() => {
    guard.supersede();
    dispatch({ type: "back_to_lobby" });
  }, [guard]);

  /**
   * A friend challenge was accepted and the server returned the real match. It opens on the same match screen as a Quick
   * Play match, so the countdown, race, submission window and result all come from the same server-driven path.
   */
  const enterMatch = useCallback((match: MatchView) => {
    const t = Date.now();
    offsetRef.current = serverOffsetMs(match.serverNow, t, t);
    camera?.expectMatch();
    resetCount();
    guard.supersede();
    dispatch({ type: "joined", value: { status: "matched", match } });
  }, [resetCount, guard, camera]);

  /**
   * The other player accepted this player's challenge. Ask the server for the match it created. Only the lobby may be
   * replaced, so a late answer never pulls the player out of a Quick Play search or an open match.
   */
  const checkForMatch = useCallback(async () => {
    if (!service || screenKind.current !== "idle") return;
    await guard.read(
      () => measured(() => service.getMyMatch(), (v) => ("serverNow" in v ? v.serverNow : v.match.serverNow)),
      (r) => {
        if (!r.ok || screenKind.current !== "idle" || r.value.status !== "in_match") return;
        resetCount();
        dispatch({ type: "restored", value: r.value });
        if (needsCountRecovery(r.value.match)) setCountRecovered(true);
      },
    );
  }, [service, measured, resetCount, guard]);

  /** Submit the count on screen. Only ever called by the player pressing Submit. */
  const submitNow = useCallback(async () => {
    const { match, phase } = latest.current;
    if (!controller || !match || !phase) return;
    let reps = tallyRef.current;
    if (camera) {
      // Camera mode: only the locked camera count can be sent. No honest count means nothing is sent.
      const locked = camera.submissionCount(match.matchId);
      if (locked === null) return;
      reps = locked;
    }
    const outcome = await controller.confirm({
      matchId: match.matchId,
      reps,
      allowed: phase.kind === "submitting" && !phase.submitted,
    });
    if (outcome.kind === "in_flight" || outcome.kind === "not_allowed") return;
    if (outcome.kind === "recorded") {
      realtimeSession.current?.poke();
      guard.supersede();
      dispatch({ type: "match_updated", match: outcome.match });
      dispatch({ type: "succeeded" });
      setSubmitNotice(null);
      return;
    }
    if (outcome.kind === "refused" && outcome.match) {
      guard.supersede();
      dispatch({ type: "match_updated", match: outcome.match });
    }
    // The notice is about the match that was submitted to. If the player has moved on, it is not shown on another screen.
    if (latest.current.match?.matchId !== match.matchId) return;
    setSubmitNotice(submissionNotice(outcome));
  }, [controller, guard, camera]);

  // Camera lifetime. Bound to the open match, locked when the race is over, released when the match is over or left.
  // A search keeps a prepared camera; every other screen releases it.
  const matchStartsAt = matchScreen?.startsAt ?? null;
  const matchEndsAt = matchScreen?.endsAt ?? null;
  const screenKindNow = state.screen.kind;
  useEffect(() => {
    if (!camera) return;
    if (matchId && matchOpen && matchStartsAt && matchEndsAt) {
      camera.bind({ matchId, startsAtMs: Date.parse(matchStartsAt), endsAtMs: Date.parse(matchEndsAt) });
    } else if (screenKindNow !== "searching") {
      camera.release();
    }
  }, [camera, matchId, matchOpen, matchStartsAt, matchEndsAt, screenKindNow]);

  const raceOver = matchId !== null && phaseNow !== null && phaseNow.kind !== "starting" && phaseNow.kind !== "active";
  useEffect(() => {
    if (camera && raceOver) camera.lock();
  }, [camera, raceOver, matchId]);

  return {
    state,
    phase: phaseNow,
    history,
    historyError,
    tally,
    setTally,
    serverNowMs,
    start,
    leaveQueue,
    leaveMatch,
    backToLobby,
    enterMatch,
    checkForMatch,
    submitNow,
    submitInFlight,
    submitNotice,
    countRecovered,
    refreshHistory,
    /** Informational only. Never used to decide a result, a forfeit or a submission. */
    realtimeStatus,
    opponentPresent,
  };
}
