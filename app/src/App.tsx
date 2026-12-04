import type { ReactNode } from "react";
import { Route, Routes } from "react-router-dom";
import { AppShell } from "./components/AppShell.tsx";
import { PlaceholderPage } from "./components/PlaceholderPage.tsx";
import { NAV_ITEMS, DEV_PATH } from "./nav.ts";
import { DevStatus } from "./pages/DevStatus.tsx";
import { NotFound } from "./pages/NotFound.tsx";

/**
 * Route table. Each stage replaces a placeholder here with the real page,
 * e.g. { "/": <Dashboard /> } in Stage 2.
 */
const PAGES: Record<string, ReactNode> = {};

export function App() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        {NAV_ITEMS.map((item) => (
          <Route key={item.path} path={item.path} element={PAGES[item.path] ?? <PlaceholderPage item={item} />} />
        ))}
        <Route path={DEV_PATH} element={<DevStatus />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
