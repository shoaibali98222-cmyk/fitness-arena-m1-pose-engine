import { Link, NavLink, Outlet } from "react-router-dom";
import { Icon } from "./Icon.tsx";
import { accountEntry, metadataDisplayName } from "../auth/accountView.ts";
import { useAuth } from "../auth/useAuth.ts";
import { useOutboxSyncRunner } from "../data/outbox/useOutboxSync.ts";
import { ACCOUNT_PATH, DEV_PATH, LAB_PATH, NAV_ITEMS } from "../nav.ts";
import { initials } from "../lib/format.ts";

function Brand() {
  return (
    <div className="flex items-center gap-2.5">
      <span className="grid size-8 place-items-center rounded-lg bg-accent text-sm font-bold text-accent-ink" aria-hidden="true">
        F
      </span>
      <span className="text-base font-semibold tracking-tight">Fitness Arena</span>
    </div>
  );
}

const sideLink = ({ isActive }: { isActive: boolean }) =>
  [
    "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
    isActive ? "bg-accent-soft text-accent" : "text-muted hover:bg-canvas hover:text-ink",
  ].join(" ");

const tabLink = ({ isActive }: { isActive: boolean }) =>
  [
    "flex flex-col items-center gap-1 py-2 text-[11px] font-medium transition-colors",
    isActive ? "text-accent" : "text-muted",
  ].join(" ");

/** Account entry state shared by the sidebar and the mobile top bar. Reads only the session, no extra request. */
function useAccountEntry() {
  const auth = useAuth();
  return accountEntry(auth.status, metadataDisplayName(auth.user?.user_metadata));
}

function AccountBadge({ initialsFrom, className }: { initialsFrom: string | null; className: string }) {
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-full bg-accent-soft font-semibold text-accent ${className}`}>
      {initialsFrom ? initials(initialsFrom) : <Icon name="user" className="size-4" />}
    </span>
  );
}

/** Desktop: the account entry above the stage note in the sidebar footer. */
function SidebarAccountLink() {
  const entry = useAccountEntry();
  return (
    <NavLink to={ACCOUNT_PATH} className={sideLink}>
      <AccountBadge initialsFrom={entry.initialsFrom} className="size-7 text-xs" />
      <span className="min-w-0">
        <span className="block truncate">{entry.title}</span>
        {entry.hint && <span className="block truncate text-xs font-normal text-muted">{entry.hint}</span>}
      </span>
    </NavLink>
  );
}

/** Mobile: one icon in the top bar, so the bottom bar keeps its five tabs. */
function MobileAccountLink() {
  const entry = useAccountEntry();
  return (
    <NavLink
      to={ACCOUNT_PATH}
      aria-label={entry.ariaLabel}
      className={({ isActive }) =>
        `-my-1 grid size-11 place-items-center rounded-full transition-colors ${isActive ? "text-accent" : "text-muted hover:text-ink"}`
      }
    >
      <AccountBadge initialsFrom={entry.initialsFrom} className="size-8 text-xs" />
    </NavLink>
  );
}

export function AppShell() {
  // Delivers the signed-in user's queued Standard workouts. Idle when signed out; follows account changes.
  const auth = useAuth();
  useOutboxSyncRunner(auth.status === "signed-in" ? auth.user?.id ?? null : null);
  return (
    <div className="min-h-dvh bg-canvas text-ink md:grid md:grid-cols-[15rem_minmax(0,1fr)]">
      {/* Desktop sidebar */}
      <aside className="hidden border-r border-line bg-surface md:sticky md:top-0 md:flex md:h-dvh md:flex-col">
        <div className="px-5 py-5">
          <Brand />
        </div>
        <nav aria-label="Primary" className="flex flex-col gap-1 px-3">
          {NAV_ITEMS.map((item) => (
            <NavLink key={item.path} to={item.path} end={item.path === "/"} className={sideLink}>
              <Icon name={item.icon} />
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto">
          <div className="px-3 pb-2">
            <SidebarAccountLink />
          </div>
          <p className="px-5 py-4 text-xs text-muted">M2 · Stage 0 skeleton</p>
        </div>
      </aside>

      <div className="flex min-h-dvh min-w-0 flex-col">
        {/* Mobile top bar */}
        <header className="sticky top-0 z-10 border-b border-line bg-surface px-4 pb-3 pt-[calc(0.75rem+env(safe-area-inset-top))] md:hidden">
          <div className="flex items-center justify-between gap-3">
            <Brand />
            <MobileAccountLink />
          </div>
        </header>

        <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 pb-28 md:px-8 md:py-10 md:pb-10">
          <Outlet />
          <footer className="mt-12 border-t border-line pt-4 text-xs text-muted">
            Developer tools:{" "}
            <Link to={DEV_PATH} className="underline underline-offset-2 hover:text-ink">System status</Link>
            {" · "}
            {/* Plain link on purpose: the lab is a separate static page, not a router route. */}
            <a href={LAB_PATH} className="underline underline-offset-2 hover:text-ink">Camera lab (M1)</a>
          </footer>
        </main>
      </div>

      {/* Mobile bottom tabs */}
      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-10 grid grid-cols-5 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        {NAV_ITEMS.map((item) => (
          <NavLink key={item.path} to={item.path} end={item.path === "/"} className={tabLink}>
            <Icon name={item.icon} />
            {item.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
