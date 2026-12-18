import { useMemo, type ReactNode } from "react";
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

function SignedInMultiplayer({ service, friends: friendsService, profiles, realtime, userId }: SignedInProps) {
  const mp = useMultiplayer(service, realtime);
  const friends = useFriends({
    service: friendsService,
    profiles,
    userId,
    active: mp.state.screen.kind === "idle",
    onMatch: mp.enterMatch,
    onMatchMayExist: () => void mp.checkForMatch(),
  });
  const { state, phase, history, historyError, tally, setTally } = mp;
  const screen = state.screen;
  const serverNow = mp.serverNowMs();

  let body: ReactNode;
  if (screen.kind === "idle") {
    body = (
      <div className="space-y-6">
        <LobbyPanel onStart={() => void mp.start()} busy={state.busy} />
        <FriendsSection friends={friends} />
        <HistoryList items={history} error={historyError} />
      </div>
    );
  } else if (screen.kind === "searching") {
    const secondsLeft = Math.max(0, Math.ceil((Date.parse(screen.queueExpiresAt) - serverNow) / 1000));
    body = <SearchingPanel secondsLeft={secondsLeft} onCancel={() => void mp.leaveQueue()} busy={state.busy} />;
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
function FriendsSection({ friends }: { friends: ReturnType<typeof useFriends> }) {
  const busy = friends.busyKey !== null;
  return (
    <div className="space-y-4" aria-label="Friend challenges">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-[var(--mp-muted)]">Friends</p>
        <h2 className="mt-1 text-xl font-semibold">Friend challenges</h2>
        <p className="mt-1 max-w-prose text-sm text-[var(--mp-muted)]">
          Challenge a friend by username to a one-minute push-up race. Friend matches are casual and unrated, with no XP or rewards. Counts are self-reported.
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
        onAccept={(id) => void friends.respond(id, true)} onDecline={(id) => void friends.respond(id, false)} onCancel={(id) => void friends.cancel(id)}
      />
    </div>
  );
}
