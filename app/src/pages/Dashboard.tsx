import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../auth/useAuth.ts";
import { getSupabaseClient } from "../auth/supabaseClient.ts";
import { DashboardSkeleton } from "../components/dashboard/DashboardSkeleton.tsx";
import { DashboardView } from "../components/dashboard/DashboardView.tsx";
import { SyncNotice } from "../components/dashboard/SyncNotice.tsx";
import { Card } from "../components/ui/Card.tsx";
import { localRepository } from "../data/localRepository.ts";
import { MockProgressRepository } from "../data/mockRepository.ts";
import { SupabaseProgressRepository } from "../data/supabaseProgressRepository.ts";
import { useDashboard } from "../data/useDashboard.ts";
import { buildAccountDashboard, buildDashboard } from "../game.ts";
import { greetingForHour } from "../lib/format.ts";

/** DEMO ONLY: sample progress for design review. Exists only in development builds and only behind ?demo=1. */
const demoRepository = new MockProgressRepository();

/**
 * The Dashboard has three data sources and never mixes them:
 *  - signed in: the account's SERVER-ACCEPTED Standard workouts (Supabase), read-only, through the reward gate;
 *  - signed out: this device's local Standard records, through the same gate;
 *  - ?demo=1 in development: labelled sample data.
 * Beta history is a separate store that no Dashboard path reads.
 */
export function Dashboard() {
  const [params] = useSearchParams();
  const auth = useAuth();
  const demo = import.meta.env.DEV && params.get("demo") === "1";
  const userId = auth.status === "signed-in" ? auth.user?.id ?? null : null;
  const [refreshKey, setRefreshKey] = useState(0);

  const accountRepo = useMemo(() => {
    const client = getSupabaseClient();
    if (!userId || client.status !== "ready") return null;
    return new SupabaseProgressRepository(client.client, userId, auth.user?.created_at ?? null);
    // Keyed by user id only: a token refresh must not rebuild the repository or reload the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const source = demo ? "demo" : accountRepo && userId ? "account" : "local";
  const repo = source === "demo" ? demoRepository : source === "account" && accountRepo ? accountRepo : localRepository;
  const { state, retry } = useDashboard(repo, {
    build: source === "demo" ? buildDashboard : buildAccountDashboard,
    scope: source === "account" ? `u:${userId}` : source,
    refreshKey,
  });

  // While the session is being restored the account is unknown: show the skeleton rather than flashing local data.
  if (!demo && auth.status === "loading") return <DashboardSkeleton />;
  if (state.status === "loading") return <DashboardSkeleton />;

  if (state.status === "error") {
    return (
      <div className="space-y-4">
        <h1 className="sr-only">Dashboard</h1>
        <Card title="We could not load your dashboard">
          <p className="text-sm text-muted">{state.message}</p>
          <button
            type="button"
            onClick={retry}
            className="mt-4 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:opacity-90"
          >
            Try again
          </button>
        </Card>
      </div>
    );
  }

  return (
    <>
      {source === "account" && userId && <SyncNotice userId={userId} onConfirmed={setRefreshKey} />}
      <DashboardView data={state.data} greeting={greetingForHour(new Date().getHours())} mode={source} />
    </>
  );
}
