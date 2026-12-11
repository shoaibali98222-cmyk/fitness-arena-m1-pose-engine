/**
 * The app's outbox runtime: one store, one flusher and one submitter, built lazily over the app's single Supabase
 * client. Nothing is created (and nothing touches the network) when the app is not configured for accounts.
 * No authentication token is read, kept or stored here; identity is asked of the session each time.
 */
import { getSupabaseClient } from "../../auth/supabaseClient.ts";
import { MemoryOutboxStorage, OutboxStore, browserOutboxStorage } from "./outboxStore.ts";
import { OutboxFlusher, webLockRunner } from "./outboxFlush.ts";
import { StandardSubmitter, type StandardOutcome, type StandardWorkoutInput } from "./standardSubmit.ts";
import { createSupabaseSubmissionApi } from "./supabaseSubmissionApi.ts";

export interface OutboxRuntime {
  store: OutboxStore;
  flusher: OutboxFlusher;
  submitter: StandardSubmitter;
  /** False when the browser's storage is unusable and entries live only until a refresh. */
  durable: boolean;
}

let runtime: OutboxRuntime | null | undefined;

export function getOutboxRuntime(): OutboxRuntime | null {
  if (runtime !== undefined) return runtime;
  const client = getSupabaseClient();
  if (client.status !== "ready") return (runtime = null);
  const persistent = browserOutboxStorage();
  const store = new OutboxStore(persistent ?? new MemoryOutboxStorage());
  const api = createSupabaseSubmissionApi(client.client);
  const flusher = new OutboxFlusher({ store, api, lock: webLockRunner() });
  return (runtime = { store, flusher, submitter: new StandardSubmitter({ store, flusher, api }), durable: persistent !== null });
}

export async function submitStandardWorkout(input: StandardWorkoutInput): Promise<StandardOutcome> {
  const rt = getOutboxRuntime();
  if (!rt) return { kind: "not_saved", reason: "not_configured" };
  try {
    return await rt.submitter.submit(input);
  } catch {
    return { kind: "not_saved", reason: "write_failed" };
  }
}
