import { useEffect, useState } from "react";
import { profileStateFromResult, type ProfileState } from "./accountView.ts";
import { getSupabaseClient } from "./supabaseClient.ts";

/**
 * Reads the signed-in user's own row from public.profiles. Read-only. It reuses the app's single Supabase client
 * (no second client). Row-level security limits the result to the signed-in user's own row regardless of the id
 * filter, so the id here is a lookup key and never a claim of ownership.
 */
export function useProfile(userId: string | null): ProfileState {
  const [result, setResult] = useState<{ forId: string; state: ProfileState } | null>(null);

  useEffect(() => {
    if (!userId) return;
    const clientState = getSupabaseClient();
    if (clientState.status !== "ready") {
      setResult({ forId: userId, state: { status: "error" } });
      return;
    }
    let active = true;
    clientState.client
      .from("profiles")
      .select("display_name")
      .eq("id", userId)
      .maybeSingle()
      .then(
        ({ data, error }) => { if (active) setResult({ forId: userId, state: profileStateFromResult(data, error) }); },
        () => { if (active) setResult({ forId: userId, state: { status: "error" } }); },
      );
    return () => { active = false; };
  }, [userId]);

  // A result that belongs to a different user is never shown.
  return result && result.forId === userId ? result.state : { status: "loading" };
}
