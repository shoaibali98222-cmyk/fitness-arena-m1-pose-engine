
import { useEffect, useSyncExternalStore } from "react";
import {
  buildDashboard,
  type DashboardData,
  type ProgressSnapshot,
} from "../game.ts";
import { ScopedResource } from "./scopedResource.ts";
import type { DashboardState } from "./dashboardScope.ts";
import { LOCAL_SCOPE } from "./dashboardScope.ts";
import { localRepository } from "./localRepository.ts";
import type { ProgressRepository } from "./repository.ts";
import { WorkoutLoadError } from "./supabaseProgressRepository.ts";

export type { DashboardState } from "./dashboardScope.ts";

export interface DashboardOptions {
  build?: (snapshot: ProgressSnapshot, now: Date) => DashboardData;
  scope?: string;
  refreshKey?: number;
}

const GENERIC_ERROR = "We could not load your dashboard.";
const LOADING_STATE: DashboardState = { status: "loading" };

// The Dashboard has one active resource. Its scope prevents one account's
// data from appearing while another account is active.
const resource = new ScopedResource<DashboardData>();

async function loadDashboard(
  repo: ProgressRepository,
  build: (snapshot: ProgressSnapshot, now: Date) => DashboardData,
): Promise<DashboardData> {
  try {
    const snapshot = await repo.load();
    return build(snapshot, new Date());
  } catch (err) {
    if (err instanceof WorkoutLoadError) throw err;
    throw new Error(GENERIC_ERROR);
  }
}

export function useDashboard(
  repo: ProgressRepository = localRepository,
  opts: DashboardOptions = {},
): { state: DashboardState; retry: () => void } {
  const {
    build = buildDashboard,
    scope = LOCAL_SCOPE,
    refreshKey = 0,
  } = opts;

  const state = useSyncExternalStore(resource.subscribe,
    () => resource.read(scope),
    () => LOADING_STATE,
  );

  useEffect(() => {
    void resource.load(
      scope,
      () => loadDashboard(repo, build),
      { quiet: true },
    );

    return () => resource.cancel();
  }, [repo, build, scope, refreshKey]);

  return {
    state,
    retry: () => {
      void resource.load(
        scope,
        () => loadDashboard(repo, build),
        { quiet: false },
      );
    },
  };
}
