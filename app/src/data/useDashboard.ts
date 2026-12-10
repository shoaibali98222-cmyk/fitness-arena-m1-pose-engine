import { useEffect, useState } from "react";
import { buildDashboard } from "../game.ts";
import { localRepository } from "./localRepository.ts";
import { LOCAL_SCOPE, reconcileEntry, stateForScope, type DashboardState, type ScopedEntry } from "./dashboardScope.ts";
import type { ProgressRepository } from "./repository.ts";

export type { DashboardState } from "./dashboardScope.ts";

/**
 * Loads progress from the repository for one scope and derives the dashboard view-model. A scope change
 * (account switch or sign-out) shows loading at once and releases the previous scope's data; a late result
 * from an earlier scope is discarded.
 */
export function useDashboard(
  repo: ProgressRepository = localRepository,
  scope: string = LOCAL_SCOPE,
): { state: DashboardState; retry: () => void } {
  const [entry, setEntry] = useState<ScopedEntry | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setEntry((prev) => reconcileEntry(prev, scope));
    repo
      .load()
      .then((snapshot) => {
        if (!cancelled) setEntry({ scope, state: { status: "ready", data: buildDashboard(snapshot, new Date()) } });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setEntry({ scope, state: { status: "error", message: err instanceof Error ? err.message : "Could not load your data." } });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [repo, scope, attempt]);

  return { state: stateForScope(entry, scope), retry: () => setAttempt((n) => n + 1) };
}
