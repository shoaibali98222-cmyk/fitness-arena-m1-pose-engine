// Production wiring only: Supabase auth and transport, localStorage, Web Locks. Not used by any UI yet.
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseClient } from "../auth/supabaseClient.ts";
import { Outbox } from "./outbox.ts";
import type {
  AuthProvider, InsertResult, LockManager, ReadBackResult, StorageAdapter, SubmissionTransport,
} from "./outboxTypes.ts";

async function sessionUserId(client: SupabaseClient): Promise<string | null> {
  try {
    const { data, error } = await client.auth.getSession();
    if (error || !data.session) return null;
    return data.session.user?.id ?? null;
  } catch {
    return null;
  }
}

export function createSupabaseAuth(client: SupabaseClient): AuthProvider {
  return { currentUserId: () => sessionUserId(client) };
}

export function createSupabaseTransport(client: SupabaseClient): SubmissionTransport {
  return {
    async insert({ expectedOwnerId, row }): Promise<InsertResult> {
      // Verify the live session immediately before sending. RLS (user_id = auth.uid()) is the final guard.
      const current = await sessionUserId(client);
      if (!current) return { kind: "auth-missing" };
      if (current !== expectedOwnerId) return { kind: "owner-mismatch" };
      try {
        const { data, error, status } = await client
          .from("workout_submissions")
          .insert({
            user_id: expectedOwnerId,
            client_session_id: row.clientSessionId,
            exercise: row.exercise,
            reps: row.reps,
            duration_seconds: row.durationSeconds,
            started_at: row.startedAt,
            completed_at: row.completedAt,
          })
          .select("id, status, rejection_reason")
          .single();
        if (!error && data) {
          const s = data.status;
          const serverStatus = s === "pending" || s === "accepted" || s === "rejected" ? s : null;
          return { kind: "stored", serverId: String(data.id), serverStatus, rejectionReason: data.rejection_reason ?? null };
        }
        if (error?.code === "23505") return { kind: "duplicate" };
        if (error?.code === "P0001") return { kind: "rate-limited" };
        if (error?.code === "40001") return { kind: "serialization" };
        if (!status) return { kind: "network" };
        return { kind: "http-temp" };
      } catch {
        return { kind: "network" };
      }
    },
    async readBack({ expectedOwnerId, clientSessionId }): Promise<ReadBackResult> {
      const current = await sessionUserId(client);
      if (!current || current !== expectedOwnerId) return { kind: "failed" };
      try {
        const { data, error } = await client
          .from("workout_submissions")
          .select("id, status, rejection_reason")
          .eq("user_id", expectedOwnerId)
          .eq("client_session_id", clientSessionId)
          .maybeSingle();
        if (error) return { kind: "failed" };
        if (!data) return { kind: "not-found" };
        const s = data.status;
        const serverStatus = s === "pending" || s === "accepted" || s === "rejected" ? s : null;
        return { kind: "found", serverId: String(data.id), serverStatus, rejectionReason: data.rejection_reason ?? null };
      } catch {
        return { kind: "failed" };
      }
    },
  };
}

export function createLocalStorageAdapter(): StorageAdapter {
  return {
    get: (key) => localStorage.getItem(key),
    set: (key, value) => localStorage.setItem(key, value),
    remove: (key) => localStorage.removeItem(key),
  };
}

export function createWebLocks(): LockManager {
  return {
    available: () => typeof navigator !== "undefined" && typeof navigator.locks?.request === "function",
    async withLock(name, timeoutMs, fn) {
      const ctl = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const value = await navigator.locks.request(name, { signal: ctl.signal }, async () => {
          clearTimeout(timer);
          timer = undefined;
          return fn();
        });
        return { acquired: true as const, value };
      } catch (err) {
        if (ctl.signal.aborted) return { acquired: false as const };
        throw err;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Returns null when Supabase is not configured. The outbox is then simply not created. */
export function createBrowserOutbox(): Outbox | null {
  const state = getSupabaseClient();
  if (state.status !== "ready") return null;
  return new Outbox({
    auth: createSupabaseAuth(state.client),
    transport: createSupabaseTransport(state.client),
    storage: createLocalStorageAdapter(),
    locks: createWebLocks(),
  });
}
