import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { DashboardSkeleton } from "../components/dashboard/DashboardSkeleton.tsx";
import { DashboardView } from "../components/dashboard/DashboardView.tsx";
import { Card } from "../components/ui/Card.tsx";
import { useAuth } from "../auth/useAuth.ts";
import { getSupabaseClient } from "../auth/supabaseClient.ts";
import { DEMO_SCOPE, LOCAL_SCOPE, accountScope } from "../data/dashboardScope.ts";
import { localRepository } from "../data/localRepository.ts";
import { MockProgressRepository } from "../data/mockRepository.ts";
import { SupabaseProgressRepository } from "../data/supabaseProgressRepository.ts";
import { useDashboard } from "../data/useDashboard.ts";
import { greetingForHour } from "../lib/format.ts";

/** DEMO ONLY: sample progress for design review. Exists only in development builds and only behind ?demo=1. */
const demoRepository = new MockProgressRepository();

export function Dashboard() {
  const [params] = useSearchParams();
  const demo = import.meta.env.DEV && params.get("demo") === "1";
  const auth = useAuth();
  const userId = auth.status === "signed-in" ? (auth.user?.id ?? null) : null;
  const createdAt = auth.user?.created_at ?? null;

  // Signed-in users get their own accepted submissions from Supabase. Signed-out users keep the local experience.
  const accountRepo = useMemo(() => {
    if (!userId) return null;
    const clientState = getSupabaseClient();
    return clientState.status === "ready" ? new SupabaseProgressRepository(clientState.client, userId, createdAt) : null;
  }, [userId, createdAt]);

  const awaitingSession = !demo && auth.status === "loading";
  const repo = demo ? demoRepository : accountRepo ?? localRepository;
  const scope = demo ? DEMO_SCOPE : userId && accountRepo ? accountScope(userId) : LOCAL_SCOPE;
  const { state, retry } = useDashboard(repo, scope);

  if (awaitingSession) return <DashboardSkeleton />;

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

  const mode = demo ? "demo" : accountRepo ? "account" : "local";
  return <DashboardView data={state.data} greeting={greetingForHour(new Date().getHours())} mode={mode} />;
}
