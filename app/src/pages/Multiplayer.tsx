import { useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/useAuth.ts";
import { getSupabaseClient } from "../auth/supabaseClient.ts";
import { StatusBanner, LobbyPanel, SearchingPanel, NoOpponentPanel, HistoryList } from "../components/multiplayer/LobbyPanels.tsx";
import { MatchPanel } from "../components/multiplayer/MatchPanel.tsx";
import { ResultPanel } from "../components/multiplayer/ResultPanel.tsx";
import { ACCOUNT_PATH } from "../nav.ts";
import { createMultiplayerService, type MultiplayerService } from "../multiplayer/service.ts";
import { useMultiplayer } from "../multiplayer/useMultiplayer.ts";

/**
 * Multiplayer Quick Play (M1). Every state shown comes from the existing M1 RPCs through the service. Casual and
 * unrated: nothing here changes XP, rewards, achievements, missions, streaks or the Standard dashboard.
 */
export function Multiplayer() {
  const auth = useAuth();
  const service: MultiplayerService | null = useMemo(() => {
    if (auth.status !== "signed-in") return null;
    const client = getSupabaseClient();
    return client.status === "ready" ? createMultiplayerService(client.client) : null;
  }, [auth.status]);

  return (
    <div className="mp-theme -mx-4 rounded-2xl px-4 py-6 sm:-mx-0 sm:px-6">
      <header className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-[var(--mp-muted)]">Play</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Multiplayer</h1>
      </header>
      {auth.status === "loading" && <p aria-busy="true" className="text-sm text-[var(--mp-muted)]">Checking your session…</p>}
      {auth.status === "not-configured" && (
        <p role="status" className="text-sm text-[var(--mp-muted)]">Multiplayer needs the Fitness Arena server, which is not configured in this build.</p>
      )}
      {auth.status === "signed-out" && <SignedOutNotice />}
      {auth.status === "signed-in" && service && <SignedInMultiplayer service={service} />}
      {auth.status === "signed-in" && !service && (
        <p role="status" className="text-sm text-[var(--mp-muted)]">Multiplayer is unavailable until the server connection is ready.</p>
      )}
    </div>
  );
}

function SignedOutNotice() {
  return (
    <section className="rounded-2xl border border-[var(--mp-line)] bg-[var(--mp-surface)] p-6 text-[var(--mp-ink)]">
      <h2 className="text-lg font-semibold">Sign in to play</h2>
      <p className="mt-2 text-sm text-[var(--mp-muted)]">Multiplayer matches are linked to your account, so you need to be signed in.</p>
      <Link to={ACCOUNT_PATH} className="mt-4 inline-block rounded-lg bg-[var(--mp-accent)] px-5 py-3 text-sm font-semibold text-[var(--mp-accent-ink)]">
        Go to account
      </Link>
    </section>
  );
}

function SignedInMultiplayer({ service }: { service: MultiplayerService }) {
  const mp = useMultiplayer(service);
  const { state, phase, history, historyError, tally, setTally } = mp;
  const screen = state.screen;
  const serverNow = mp.serverNowMs();

  let body: ReactNode;
  if (screen.kind === "idle") {
    body = (
      <div className="space-y-6">
        <LobbyPanel onStart={() => void mp.start()} busy={state.busy} />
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
