import { DashboardSkeleton } from "../components/dashboard/DashboardSkeleton.tsx";
import { DashboardView } from "../components/dashboard/DashboardView.tsx";
import { Card } from "../components/ui/Card.tsx";
import { useDashboard } from "../data/useDashboard.ts";
import { greetingForHour } from "../lib/format.ts";

export function Dashboard() {
  const { state, retry } = useDashboard();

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

  return <DashboardView data={state.data} greeting={greetingForHour(new Date().getHours())} />;
}
