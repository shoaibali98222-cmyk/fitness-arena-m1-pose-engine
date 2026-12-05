import { useEffect, useState } from "react";
import { buildDashboard, type DashboardData } from "../game.ts";
import { defaultRepository } from "./mockRepository.ts";
import type { ProgressRepository } from "./repository.ts";

export type DashboardState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: DashboardData };

/** Loads progress from the repository and derives the dashboard view-model. */
export function useDashboard(repo: ProgressRepository = defaultRepository): { state: DashboardState; retry: () => void } {
  const [state, setState] = useState<DashboardState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    repo
      .load()
      .then((snapshot) => { if (!cancelled) setState({ status: "ready", data: buildDashboard(snapshot, new Date()) }); })
      .catch((err: unknown) => {
        if (!cancelled) setState({ status: "error", message: err instanceof Error ? err.message : "Could not load your data." });
      });
    return () => { cancelled = true; };
  }, [repo, attempt]);

  return { state, retry: () => setAttempt((n) => n + 1) };
}
