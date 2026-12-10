// Missions show local/Beta progress only. Signed-in accounts get a locked state until account-aware
// mission progress exists; signed-out users keep the existing experience.
export type MissionsAccess = "local" | "account-locked" | "checking";

export function missionsAccess(authStatus: string): MissionsAccess {
  if (authStatus === "loading") return "checking";
  if (authStatus === "signed-in") return "account-locked";
  return "local";
}
