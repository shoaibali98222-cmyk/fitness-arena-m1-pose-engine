import type { ReactNode } from "react";
import { Route, Routes } from "react-router-dom";
import { AppShell } from "./components/AppShell.tsx";
import { PlaceholderPage } from "./components/PlaceholderPage.tsx";
import { NAV_ITEMS, DEV_PATH } from "./nav.ts";
import { Dashboard } from "./pages/Dashboard.tsx";
import { DevStatus } from "./pages/DevStatus.tsx";
import { NotFound } from "./pages/NotFound.tsx";
import { WorkoutLive } from "./pages/WorkoutLive.tsx";
import { WorkoutSetup } from "./pages/WorkoutSetup.tsx";
import { LIVE_PATH } from "./workout/setupContent.ts";

/**
 * Route table. A path listed here renders its real page; every other nav item still shows a placeholder.
 * Real so far: the Dashboard, the Workout setup and the live camera check.
 */
const PAGES: Record<string, ReactNode> = {
  "/": <Dashboard />,
  "/workout": <WorkoutSetup />,
};

export function App() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        {NAV_ITEMS.map((item) => (
          <Route key={item.path} path={item.path} element={PAGES[item.path] ?? <PlaceholderPage item={item} />} />
        ))}
        <Route path={LIVE_PATH} element={<WorkoutLive />} />
        <Route path={DEV_PATH} element={<DevStatus />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
