import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/useAuth.ts";
import { getSupabaseClient } from "../auth/supabaseClient.ts";
import { StatusBanner, LobbyPanel, SearchingPanel, NoOpponentPanel, HistoryList } from "../components/multiplayer/LobbyPanels.tsx";
import { ChallengeLists, HandleCard, NoticeLine, PlayerSearchCard } from "../components/multiplayer/FriendPanels.tsx";
import { MatchPanel } from "../components/multiplayer/MatchPanel.tsx";
import { ResultPanel } from "../components/multiplayer/ResultPanel.tsx";
import { ACCOUNT_PATH } from "../nav.ts";
import { createFriendsService, type FriendsService, type ProfilesReader } from "../multiplayer/friends-service.ts";
import { createMultiplayerService, type MultiplayerService } from "../multiplayer/service.ts";
import { useFriends } from "../multiplayer/useFriends.ts";
import { createSupabaseRealtimeAdapter } from "../multiplayer/realtime-supabase.ts";
import type { RealtimeAdapter } from "../multiplayer/realtime-core.ts";
import { useMultiplayer } from "../multiplayer/useMultiplayer.ts";
import { createBrowserMatchCamera, type BrowserMatchCamera } from "../multiplayer/match-camera-runtime.ts";
import type { MatchCameraPort } from "../multiplayer/match-camera.ts";
import { UNSUPPORTED_VIEW } from "../multiplayer/camera-status.ts";
import { useCameraView } from "../multiplayer/useMatchCamera.ts";
import { CameraSearchNote } from "../components/multiplayer/MatchCameraView.tsx";

/**
 * Multiplayer: Quick Play (M1) and friend challenges (M2). Every state shown comes from the existing M1 RPCs through the service. Casual and
 * unrated: nothing here changes XP, rewards, achievements, missions, streaks or the Standard dashboard.
 */
export function Multiplayer() {
  const auth = useAuth();
  const services: { service: MultiplayerService; friends: FriendsService; profiles: ProfilesReader; realtime: RealtimeAdapter } | null = useMemo(() => {
    if (auth.status !== "signed-in") return null;
    const client = getSupabaseClient();
    if (client.status !== "ready") return null;
    return {
      service: createMultiplayerService(client.client),
      friends: createFriendsService(client.client),
      profiles: client.client as unknown as ProfilesReader,
      realtime: createSupabaseRealtimeAdapter(client.client),
    };
  }, [auth.status]);
  const service = services?.service ?? null;
  const userId = auth.user?.id ?? null;

  return (
    <div className="mp-theme">
      <header className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-[var(--mp-muted)]">Play</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Multiplayer</h1>
      </header>
      {auth.status === "loading" && <p aria-busy="true" className="text-sm text-[var(--mp-muted)]">Checking your session…</p>}
      {auth.status === "not-configured" && (
        <p role="status" className="text-sm text-[var(--mp-muted)]">Multiplayer needs the Fitness Arena server, which is not configured in this build.</p>
      )}
      {auth.status === "signed-out" && <SignedOutNotice />}
      {auth.status === "signed-in" && services && userId && (
        <SignedInMultiplayer service={services.service} friends={services.friends} profiles={services.profiles} realtime={services.realtime} userId={userId} />
      )}
      {auth.status === "signed-in" && !(services && userId) && (
        <p role="status" className="text-sm text-[var(--mp-muted)]">Multiplayer is unavailable until the server connection is ready.</p>
      )}
    </div>
  );
}

function SignedOutNotice() {
  return (
    <section className="rounded-xl border border-[var(--mp-line)] bg-[var(--mp-surface)] p-6 text-[var(--mp-ink)]">
      <h2 className="text-lg font-semibold">Sign in to play</h2>
      <p className="mt-2 text-sm text-[var(--mp-muted)]">Multiplayer matches are linked to your account, so you need to be signed in.</p>
      <Link to={ACCOUNT_PATH} className="mt-4 inline-block rounded-xl bg-[var(--mp-accent)] px-5 py-3 text-sm font-semibold text-[var(--mp-accent-ink)]">
        Go to account
      </Link>
    </section>
  );
}

interface SignedInProps {
  service: MultiplayerService;
  friends: FriendsService;
  profiles: ProfilesReader;
  realtime: RealtimeAdapter;
  userId: string;
}

/** Where no camera can exist (no document): nothing is counted and nothing can be submitted. The page is still camera-only. */
const NO_CAMERA: MatchCameraPort = {
  prepare() {}, expectMatch() {}, releaseIfUnbound() {}, bind() {}, lock() {}, release() {}, submissionCount: () => null,
};

function SignedInMultiplayer({ service, friends: friendsService, profiles, realtime, userId }: SignedInProps) {
  // One camera for this page. Its server clock is the same one the match uses (assigned right after the hook below).
  const serverNowRef = useRef<() => number>(() => Date.now());
  const [cam] = useState<BrowserMatchCamera | null>(() =>
    typeof document === "undefined" ? null : createBrowserMatchCamera({ serverNow: () => serverNowRef.current() }));
  useEffect(() => (cam ? cam.attach() : undefined), [cam]); // leaving the page releases the camera and the model
  const cameraView = useCameraView(cam ? cam.camera : null, UNSUPPORTED_VIEW);
  const port: MatchCameraPort = cam ? cam.camera : NO_CAMERA;
  const mp = useMultiplayer(service, realtime, port);
  serverNowRef.current = mp.serverNowMs;
  const friends = useFriends({
    service: friendsService,
    profiles,
    userId,
    active: mp.state.screen.kind === "idle",
    onMatch: mp.enterMatch,
    onMatchMayExist: () => void mp.checkForMatch(),
  });
  // Accept is a click: camera setup starts now, before the match exists. If it does not lead to a match, the camera is released.
  const accept = (id: string) => {
    port.prepare();
    void Promise.resolve(friends.respond(id, true)).finally(() => port.releaseIfUnbound());
  };
  const { state, phase, history, historyError, tally, setTally } = mp;
  const screen = state.screen;
  const serverNow = mp.serverNowMs();

  let body: ReactNode;
  if (screen.kind === "idle") {
    body = (
      <div className="space-y-6">
        <LobbyPanel onStart={() => void mp.start()} busy={state.busy} />
        <FriendsSection friends={friends} onAccept={accept} />
        <HistoryList items={history} error={historyError} />
      </div>
    );
  } else if (screen.kind === "searching") {
    const secondsLeft = Math.max(0, Math.ceil((Date.parse(screen.queueExpiresAt) - serverNow) / 1000));
    body = (
      <div className="space-y-4">
        <SearchingPanel secondsLeft={secondsLeft} onCancel={() => void mp.leaveQueue()} busy={state.busy} />
        <CameraSearchNote host={cam ? cam.host : null} view={cameraView} />
      </div>
    );
  } else if (screen.kind === "no_opponent") {
    body = <NoOpponentPanel onRetry={() => void mp.start()} busy={state.busy} />;
  } else if (phase && (phase.kind === "decided" || phase.kind === "void" || phase.kind === "cancelled")) {
    body = <ResultPanel match={screen.match} busy={state.busy} onPlayAgain={() => void mp.start()} onBack={mp.backToLobby} />;
  } else if (phase) {
    body = (
      <MatchPanel
        match={screen.match}
        phase={phase}
        tally={tally}
        onTally={setTally}
        onSubmit={() => void mp.submitNow()}
        onLeave={() => void mp.leaveMatch()}
        inFlight={mp.submitInFlight}
        notice={mp.submitNotice}
        recovered={mp.countRecovered}
        opponentPresent={mp.opponentPresent}
        camera={{ host: cam ? cam.host : null, view: cameraView, onRestart: () => cam?.camera.restart(), readDepth: cam?.camera.readDepth }}
      />
    );
  } else {
    body = null;
  }

  return (
    <div className="space-y-4">
      <StatusBanner banner={state.banner} />
      {body}
    </div>
  );
}

/** Username, player search and incoming/outgoing challenges. Everything shown is what the M2 RPCs returned. */
function FriendsSection({ friends, onAccept }: { friends: ReturnType<typeof useFriends>; onAccept: (id: string) => void }) {
  const busy = friends.busyKey !== null;
  return (
    <div className="space-y-4" aria-label="Friend challenges">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-[var(--mp-muted)]">Friends</p>
        <h2 className="mt-1 text-xl font-semibold">Friend challenges</h2>
        <p className="mt-1 max-w-prose text-sm text-[var(--mp-muted)]">
          Challenge a friend by username to a one-minute push-up race. Friend matches are casual and unrated, with no XP or rewards. Your camera counts your push-ups on your device; counts are self-reported and not verified by the server.
        </p>
      </div>
      <NoticeLine notice={friends.notice} testId="friends-notice" />
      <HandleCard state={friends.handle} notice={friends.handleNotice} busy={busy} onSave={(v) => void friends.saveHandle(v)} />
      <PlayerSearchCard
        state={friends.search} notice={friends.searchNotice} busy={busy} busyKey={friends.busyKey}
        onSearch={(v) => void friends.runSearch(v)} onChallenge={(id) => void friends.challenge(id)}
      />
      <ChallengeLists
        groups={friends.groups} serverNow={friends.serverNow} loaded={friends.loaded} listNotice={friends.listNotice}
        stale={friends.listStale} busy={busy} busyKey={friends.busyKey}
        onAccept={onAccept} onDecline={(id) => void friends.respond(id, false)} onCancel={(id) => void friends.cancel(id)}
      />
    </div>
  );
}
