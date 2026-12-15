import type { ReactNode } from "react";
import type { RouteObject } from "react-router-dom";
import { AppShell } from "./components/AppShell.tsx";
import { PlaceholderPage } from "./components/PlaceholderPage.tsx";
import { ACCOUNT_PATH, NAV_ITEMS, DEV_PATH } from "./nav.ts";
import { Account } from "./pages/Account.tsx";
import { Dashboard } from "./pages/Dashboard.tsx";
import { DevStatus } from "./pages/DevStatus.tsx";
import { NotFound } from "./pages/NotFound.tsx";
import { WorkoutHistory } from "./pages/WorkoutHistory.tsx";
import { Missions } from "./pages/Missions.tsx";
import { Multiplayer } from "./pages/Multiplayer.tsx";
import { Rankings } from "./pages/Rankings.tsx";
import { WorkoutLive } from "./pages/WorkoutLive.tsx";
import { WorkoutSetup } from "./pages/WorkoutSetup.tsx";
import { HISTORY_PATH } from "./workout/betaHistory.ts";
import { LIVE_PATH } from "./workout/setupContent.ts";

/**
 * Route table, used by the data router in main.tsx. Same paths and layout as before the router migration.
 * A path listed in PAGES renders its real page; every other nav item still shows a placeholder.
 * Real so far: the Dashboard, the Workout setup and the live workout.
 */
const PAGES: Record<string, ReactNode> = {
  "/": <Dashboard />,
  "/workout": <WorkoutSetup />,
  "/missions": <Missions />,
  "/rankings": <Rankings />,
  "/multiplayer": <Multiplayer />,
};

export const appRoutes: RouteObject[] = [
  {
    element: <AppShell />,
    children: [
      ...NAV_ITEMS.map((item) => ({ path: item.path, element: PAGES[item.path] ?? <PlaceholderPage item={item} /> })),
      { path: LIVE_PATH, element: <WorkoutLive /> },
      { path: HISTORY_PATH, element: <WorkoutHistory /> },
      { path: ACCOUNT_PATH, element: <Account /> },
      { path: DEV_PATH, element: <DevStatus /> },
      { path: "*", element: <NotFound /> },
    ],
  },
];
