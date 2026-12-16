import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { HistoryItem, MatchView } from "./protocol.ts";
import { TALLY_MAX, countEditable, needsCountRecovery, phaseOf, pollDelayMs, serverOffsetMs, type Phase } from "./match-logic.ts";
import { INITIAL_STATE, multiplayerReducer } from "./reducer.ts";
import type { MultiplayerService, ServiceResult } from "./service.ts";
import { createSubmitController, submissionNotice, type SubmitNotice } from "./submit-controller.ts";

/** Search and match polling intervals. Realtime is not used: the database stays the only source of match state. */
const SEARCH_POLL_MS = 2_000;
const MATCH_POLL_MS = 1_500;
const HISTORY_LIMIT = 10;

export { TALLY_MAX };

function terminal(kind: Phase["kind"]): boolean {
  return kind === "decided" || kind === "void" || kind === "cancelled";
}

/**
 * The Quick Play controller. It talks only to the M1 RPCs through the service and keeps every visible state in the
 * reducer. It never decides a result: the server's status and the server's match view are the only sources.
 */
export function useMultiplayer(service: MultiplayerService | null) {
  const [state, dispatch] = useReducer(multiplayerReducer, INITIAL_STATE);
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
    const phase = latest.current.phase;
    if (!phase || !countEditable(phase, controller?.inFlight ?? false)) return;
    const v = Math.min(TALLY_MAX, Math.max(0, Math.floor(Number.isFinite(n) ? n : 0)));
    tallyRef.current = v;
    setTallyState(v);
    setCountRecovered(false);
  }, [controller]);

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
    (async () => {
      const r = await measured(() => service.getMyMatch(), (v) => ("serverNow" in v ? v.serverNow : v.match.serverNow));
      if (cancelled) return;
      if (r.ok) {
        dispatch({ type: "restored", value: r.value });
        dispatch({ type: "succeeded" });
        // A reload mid-match: the count restarts at 0 and was never entered by the player. Nothing is submitted.
        if (r.value.status === "in_match" && needsCountRecovery(r.value.match)) setCountRecovered(true);
      } else {
        dispatch({ type: "failed", error: r.error });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [service, measured]);

  const retryAfterSeconds = state.banner?.kind === "rate_limited" ? state.banner.seconds : 0;

  // Searching: poll get_my_match; backoff after failures, and never sooner than a rate limit's retry-after.
  useEffect(() => {
    if (!service || state.screen.kind !== "searching") return;
    const delay = pollDelayMs(SEARCH_POLL_MS, state.failures, retryAfterSeconds);
    const id = setTimeout(async () => {
      const r = await measured(() => service.getMyMatch(), (v) => ("serverNow" in v ? v.serverNow : v.match.serverNow));
      if (r.ok) {
        dispatch({ type: "restored", value: r.value });
        dispatch({ type: "succeeded" });
      } else {
        dispatch({ type: "failed", error: r.error });
      }
    }, delay);
    return () => clearTimeout(id);
  }, [service, state.screen, state.failures, retryAfterSeconds, measured]);

  // In a match: poll the authoritative view until the server reports a terminal state.
  const matchScreen = state.screen.kind === "match" ? state.screen.match : null;
  const phaseNow: Phase | null = matchScreen ? phaseOf(matchScreen, now + offsetRef.current) : null;
  const matchOpen = matchScreen !== null && phaseNow !== null && !terminal(phaseNow.kind);
  useEffect(() => {
    if (!service || !matchScreen || !matchOpen) return;
    const delay = pollDelayMs(MATCH_POLL_MS, state.failures, retryAfterSeconds);
    const matchId = matchScreen.matchId;
    const id = setTimeout(async () => {
      const r = await measured(() => service.getMatch(matchId), (v) => (v.status === "ok" ? v.match.serverNow : null));
      if (r.ok && r.value.status === "ok") {
        dispatch({ type: "match_updated", match: r.value.match });
        dispatch({ type: "succeeded" });
      } else if (r.ok) {
        dispatch({ type: "back_to_lobby" });
      } else {
        dispatch({ type: "failed", error: r.error });
      }
    }, delay);
    return () => clearTimeout(id);
  }, [service, matchScreen, matchOpen, state.failures, retryAfterSeconds, measured]);

  latest.current = { match: matchScreen, phase: phaseNow };
  screenKind.current = state.screen.kind;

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
    resetCount();
    dispatch({ type: "start" });
    const r = await measured(() => service.joinQuickPlay(), (v) => ("serverNow" in v ? v.serverNow : v.match.serverNow));
    if (r.ok) {
      dispatch({ type: "joined", value: r.value });
      dispatch({ type: "succeeded" });
    } else {
      dispatch({ type: "failed", error: r.error });
    }
  }, [service, measured, resetCount]);

  const leaveQueue = useCallback(async () => {
    if (!service) return;
    const r = await service.leaveQuickPlay();
    if (r.ok) dispatch({ type: "queue_left" });
    else dispatch({ type: "failed", error: r.error });
  }, [service]);

  const leaveMatch = useCallback(async () => {
    const match = latest.current.match;
    if (!service || !match || leaveBusy.current) return;
    leaveBusy.current = true;
    try {
      const r = await service.leaveMatch(match.matchId);
      if (r.ok && r.value.status !== "not_participant") {
        dispatch({ type: "match_updated", match: r.value.match });
        dispatch({ type: "succeeded" });
      } else if (r.ok) {
        dispatch({ type: "back_to_lobby" });
      } else {
        dispatch({ type: "failed", error: r.error });
      }
    } finally {
      leaveBusy.current = false;
    }
  }, [service]);

  const backToLobby = useCallback(() => {
    dispatch({ type: "back_to_lobby" });
  }, []);

  /**
   * A friend challenge was accepted and the server returned the real match. It opens on the same match screen as a Quick
   * Play match, so the countdown, race, submission window and result all come from the same server-driven path.
   */
  const enterMatch = useCallback((match: MatchView) => {
    const t = Date.now();
    offsetRef.current = serverOffsetMs(match.serverNow, t, t);
    resetCount();
    dispatch({ type: "joined", value: { status: "matched", match } });
  }, [resetCount]);

  /**
   * The other player accepted this player's challenge. Ask the server for the match it created. Only the lobby may be
   * replaced, so a late answer never pulls the player out of a Quick Play search or an open match.
   */
  const checkForMatch = useCallback(async () => {
    if (!service || screenKind.current !== "idle") return;
    const r = await measured(() => service.getMyMatch(), (v) => ("serverNow" in v ? v.serverNow : v.match.serverNow));
    if (!r.ok || screenKind.current !== "idle" || r.value.status !== "in_match") return;
    resetCount();
    dispatch({ type: "restored", value: r.value });
    if (needsCountRecovery(r.value.match)) setCountRecovered(true);
  }, [service, measured, resetCount]);

  /** Submit the count on screen. Only ever called by the player pressing Submit. */
  const submitNow = useCallback(async () => {
    const { match, phase } = latest.current;
    if (!controller || !match || !phase) return;
    const outcome = await controller.confirm({
      matchId: match.matchId,
      reps: tallyRef.current,
      allowed: phase.kind === "submitting" && !phase.submitted,
    });
    if (outcome.kind === "in_flight" || outcome.kind === "not_allowed") return;
    if (outcome.kind === "recorded") {
      dispatch({ type: "match_updated", match: outcome.match });
      dispatch({ type: "succeeded" });
      setSubmitNotice(null);
      return;
    }
    if (outcome.kind === "refused" && outcome.match) dispatch({ type: "match_updated", match: outcome.match });
    setSubmitNotice(submissionNotice(outcome));
  }, [controller]);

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
  };
}
