import { useContext, useMemo } from "react";
import { AuthContext } from "../../auth/AuthProvider.tsx";
import { getSupabaseClient } from "../../auth/supabaseClient.ts";
import type { RankingsService } from "./rankingsService.ts";
import { createRankingsService, type RpcCaller } from "./supabaseRankingsService.ts";

/**
 * The server call, looked up lazily so rendering never touches the network or the environment. When the app has
 * no server configured the call reports an error, but createRankingsService never calls it in that case.
 */
const callRpc: RpcCaller = async (fn, args) => {
  const state = getSupabaseClient();
  if (state.status !== "ready") return { data: null, error: { message: "not configured" } };
  const res = await state.client.rpc(fn, args);
  return { data: res.data, error: res.error ? { message: res.error.message, code: res.error.code } : null };
};

/**
 * Chooses the rankings service from the account state. Outside an AuthProvider (for example a bare render in a
 * test) the app counts as having no server. `checking` is true while the session is still being restored, so the
 * page can show a loading state instead of a wrong "sign in" message.
 */
export function useRankingsService(): { service: RankingsService; checking: boolean } {
  const auth = useContext(AuthContext);
  const status = auth?.status ?? "not-configured";
  const userId = auth?.user?.id ?? null;
  const service = useMemo(
    () => createRankingsService({
      rpc: status === "signed-in" || status === "signed-out" ? callRpc : null,
      signedIn: status === "signed-in",
    }),
    // A new account gets a new service, so one account's answer is never reused for another.
    [status, userId],
  );
  return { service, checking: status === "loading" };
}
