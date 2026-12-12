import { useEffect, useState } from "react";
import { accountToday, dayKeyOf } from "../game.ts";
import { getSupabaseClient } from "../auth/supabaseClient.ts";
import { buildAccountMissionsView } from "./accountMissions.ts";
import { fetchServerRewards } from "./rewardsData.ts";
import type { MissionsView } from "./missionsView.ts";

export type AccountMissionsState =
  | { status: "loading" }
  | { status: "locked" }   // server has rewards off or unavailable: the existing locked card
  | { status: "ready"; view: MissionsView };

/** Loads the signed-in account's persisted reward state. Read-only; never throws. */
export function useAccountMissions(userId: string | null): AccountMissionsState {
  const [state, setState] = useState<AccountMissionsState>({ status: "loading" });
  useEffect(() => {
    let cancelled = false;
    const client = getSupabaseClient();
    if (!userId || client.status !== "ready") { setState({ status: "locked" }); return; }
    setState({ status: "loading" });
    const now = new Date();
    fetchServerRewards(client.client, userId, now).then((r) => {
      if (cancelled) return;
      setState(r ? { status: "ready", view: buildAccountMissionsView(r, accountToday(r, now, dayKeyOf(now))) } : { status: "locked" });
    });
    return () => { cancelled = true; };
  }, [userId]);
  return state;
}
