// Pure scope rules for the Dashboard data. Every loaded result is tagged with the scope (signed-out local,
// a specific account, or demo) it was loaded for. A result is shown only for the scope that is active now,
// so one account's numbers can never be displayed for another account or after sign-out.
import type { DashboardData } from "../game.ts";

export type DashboardState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: DashboardData };

export interface ScopedEntry {
  scope: string;
  state: DashboardState;
}

export const LOCAL_SCOPE = "local";
export const DEMO_SCOPE = "demo";
export const accountScope = (userId: string): string => `account:${userId}`;

/** What to show for the active scope. Anything stored for another scope reads as loading. */
export function stateForScope(entry: ScopedEntry | null, scope: string): DashboardState {
  return entry !== null && entry.scope === scope ? entry.state : { status: "loading" };
}

/** Drops every entry that does not belong to the active scope, so stale data is released on a scope change. */
export function reconcileEntry(entry: ScopedEntry | null, scope: string): ScopedEntry | null {
  return entry !== null && entry.scope === scope ? entry : null;
}
