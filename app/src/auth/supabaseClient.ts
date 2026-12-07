import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { parseSupabaseConfig, type ConfigResult } from "./authConfig.ts";

/**
 * The single browser Supabase client. Reads ONLY the project URL and the publishable key. It is created lazily,
 * once, and is never created when the configuration is missing or invalid, so the app keeps working without it.
 * No secret or service-role key is read here or anywhere else in the browser code.
 */
export type ClientState =
  | { status: "ready"; client: SupabaseClient }
  | { status: "not-configured"; reason: Exclude<ConfigResult, { ok: true }>["reason"] };

let cached: ClientState | null = null;

export function getSupabaseClient(): ClientState {
  if (cached) return cached;
  const env = import.meta.env;
  const parsed = parseSupabaseConfig(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY);
  cached = parsed.ok
    ? {
        status: "ready",
        client: createClient(parsed.config.url, parsed.config.publishableKey, {
          auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
        }),
      }
    : { status: "not-configured", reason: parsed.reason };
  return cached;
}
