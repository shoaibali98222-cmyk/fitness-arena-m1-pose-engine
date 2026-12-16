import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChallengeItem, FoundPlayer } from "./friends-protocol.ts";
import { createFriendsActions } from "./friends-actions.ts";
import { errorNotice, groupChallenges, listPollDelayMs, newlyAcceptedOutgoing, type ChallengeGroups, type Notice } from "./friends-logic.ts";
import { readMyHandle, type FriendsService, type ProfilesReader } from "./friends-service.ts";
import { serverOffsetMs } from "./match-logic.ts";
import type { MatchView } from "./protocol.ts";

export type HandleState = { kind: "loading" } | { kind: "error" } | { kind: "unset" } | { kind: "set"; handle: string };
export type SearchState =
  | { kind: "idle" }
  | { kind: "searching" }
  | { kind: "found"; player: FoundPlayer; query: string }
  | { kind: "empty"; query: string | null };

interface Options {
  service: FriendsService;
  profiles: ProfilesReader;
  userId: string;
  /** True while the Multiplayer lobby is on screen. Polling runs only then. */
  active: boolean;
  /** The server created a match from an accepted challenge and returned it. */
  onMatch: (match: MatchView) => void;
  /** An outgoing challenge was accepted by the other player, so the server may now hold a match for this player. */
  onMatchMayExist: () => void;
}

const EMPTY_GROUPS: ChallengeGroups = { incoming: [], outgoing: [], recent: [] };

/**
 * The friend-challenge controller. It talks only to the M2 RPCs through the service and keeps every visible state
 * from the server's answers. It never creates a match or an opponent itself.
 */
export function useFriends({ service, profiles, userId, active, onMatch, onMatchMayExist }: Options) {
  const actions = useMemo(() => createFriendsActions(service), [service]);
  const [handle, setHandle] = useState<HandleState>({ kind: "loading" });
  const [items, setItems] = useState<ChallengeItem[] | null>(null);
  const [listFailed, setListFailed] = useState(false);
  const [failures, setFailures] = useState(0);
  const [retryAfter, setRetryAfter] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [handleNotice, setHandleNotice] = useState<Notice | null>(null);
  const [searchNotice, setSearchNotice] = useState<Notice | null>(null);
  const [search, setSearch] = useState<SearchState>({ kind: "idle" });
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const offsetRef = useRef(0);
  const previous = useRef<ChallengeItem[] | null>(null);
  const requestSeq = useRef(0);
  const busyRef = useRef(false);
  const callbacks = useRef({ onMatch, onMatchMayExist });
  callbacks.current = { onMatch, onMatchMayExist };

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, []);

  // The caller's own handle, read once per user. Read-only.
  useEffect(() => {
    let live = true;
    setHandle({ kind: "loading" });
    void readMyHandle(profiles, userId).then((r) => {
      if (!live) return;
      if (r.status === "error") setHandle({ kind: "error" });
      else setHandle(r.handle ? { kind: "set", handle: r.handle } : { kind: "unset" });
    });
    return () => { live = false; };
  }, [profiles, userId]);

  /** Reads the list. A response that is older than a newer request is dropped, so a slow answer never overwrites a fresh one. */
  const refresh = useCallback(async () => {
    const seq = ++requestSeq.current;
    const t0 = Date.now();
    const r = await service.listMyChallenges();
    const t1 = Date.now();
    if (seq !== requestSeq.current) return;
    if (!r.ok) {
      setFailures((n) => n + 1);
      setListFailed(true);
      setRetryAfter(r.error.kind === "rate_limited" ? r.error.retryAfterSeconds : 0);
      return;
    }
    offsetRef.current = serverOffsetMs(r.value.serverNow, t0, t1);
    const accepted = newlyAcceptedOutgoing(previous.current, r.value.items);
    previous.current = r.value.items;
    setItems(r.value.items);
    setListFailed(false);
    setFailures(0);
    setRetryAfter(0);
    if (accepted.length > 0) callbacks.current.onMatchMayExist();
  }, [service]);

  const serverNow = now + offsetRef.current;
  const groups = items ? groupChallenges(items, serverNow) : EMPTY_GROUPS;
  const hasOutgoingPending = groups.outgoing.length > 0;

  // Load when the lobby opens, then poll. Pending outgoing challenges are polled faster so an acceptance shows up quickly.
  useEffect(() => {
    if (!active) return;
    if (items === null && failures === 0) {
      void refresh();
      return;
    }
    const id = setTimeout(() => void refresh(), listPollDelayMs(hasOutgoingPending, failures, retryAfter));
    return () => clearTimeout(id);
  }, [active, items, failures, retryAfter, hasOutgoingPending, refresh]);

  /** Runs one player action at a time, so a double click can never send two requests. */
  const exclusive = useCallback(async (key: string, run: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyKey(key);
    try {
      await run();
    } finally {
      busyRef.current = false;
      setBusyKey(null);
    }
  }, []);

  const saveHandle = useCallback((input: string) => exclusive("handle", async () => {
    const o = await actions.saveHandle(input);
    setHandleNotice(o.notice);
    if (o.handle) setHandle({ kind: "set", handle: o.handle });
  }), [actions, exclusive]);

  const runSearch = useCallback((input: string) => exclusive("search", async () => {
    setSearch({ kind: "searching" });
    setSearchNotice(null);
    const o = await actions.search(input);
    setSearchNotice(o.notice);
    if (o.player) setSearch({ kind: "found", player: o.player, query: o.query ?? "" });
    else setSearch(o.notice && o.query === null ? { kind: "idle" } : { kind: "empty", query: o.query });
  }), [actions, exclusive]);

  const challenge = useCallback((userIdToChallenge: string) => exclusive(`send:${userIdToChallenge}`, async () => {
    const o = await actions.challenge(userIdToChallenge);
    setNotice(o.notice);
    if (o.refresh) await refresh();
  }), [actions, exclusive, refresh]);

  const respond = useCallback((challengeId: string, accept: boolean) => exclusive(`respond:${challengeId}`, async () => {
    const o = await actions.respond(challengeId, accept);
    setNotice(o.notice);
    if (o.match) {
      previous.current = null;
      callbacks.current.onMatch(o.match);
      return;
    }
    if (o.refresh) await refresh();
  }), [actions, exclusive, refresh]);

  const cancel = useCallback((challengeId: string) => exclusive(`cancel:${challengeId}`, async () => {
    const o = await actions.cancel(challengeId);
    setNotice(o.notice);
    if (o.refresh) await refresh();
  }), [actions, exclusive, refresh]);

  const listNotice: Notice | null = listFailed && items === null ? errorNotice({ kind: "network", message: "" }) : null;

  return {
    handle, handleNotice, saveHandle,
    search, searchNotice, runSearch,
    groups, loaded: items !== null, listNotice, listStale: listFailed && items !== null,
    notice, dismissNotice: () => setNotice(null),
    serverNow, busyKey,
    challenge, respond, cancel, refresh,
  };
}
