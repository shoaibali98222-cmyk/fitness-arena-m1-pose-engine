import type { SupabaseClient } from "@supabase/supabase-js";
import type { ServerSubmission, SubmissionApi, SubmissionRow } from "./outboxFlush.ts";
import type { SubmissionError } from "./submissionErrors.ts";
import { ensureAccountTimeZone } from "../rewardsData.ts";

// Once per page session: detect the account zone before the first submission so the very first rewarded day is right.
// Best-effort and ignored by the server when a zone is already set (or when rewards are not installed).
let zoneChecked = false;

const asError = (e: { code?: string; message?: string } | null, status?: number): SubmissionError | null =>
  e ? { code: e.code ?? null, message: e.message ?? null, status: typeof status === "number" ? status : null } : null;

/**
 * The real submission API, over the app's single Supabase client (passed in; no second client is created).
 * Writes use only the seven columns F5 grants to `authenticated`. Reads select the user's own rows (RLS).
 * Identity comes from the session in the client, which is also what the database checks (auth.uid()).
 */
export function createSupabaseSubmissionApi(client: SupabaseClient): SubmissionApi {
  return {
    async currentUserId() {
      try {
        const { data, error } = await client.auth.getSession();
        return error ? null : data.session?.user.id ?? null;
      } catch {
        return null;
      }
    },

    async insert(row: SubmissionRow) {
      if (!zoneChecked) { zoneChecked = true; await ensureAccountTimeZone(client); }
      try {
        const res = await client.from("workout_submissions").insert(row);
        return { error: asError(res.error, res.status) };
      } catch (e) {
        return { error: { message: e instanceof Error ? e.message : "network" } };
      }
    },

    async readStatus(userId: string, clientSessionId: string) {
      try {
        const res = await client
          .from("workout_submissions")
          .select("status, rejection_reason")
          .eq("user_id", userId)
          .eq("client_session_id", clientSessionId)
          .maybeSingle();
        if (res.error) return { row: null, error: asError(res.error, res.status) };
        const d = res.data as { status?: unknown; rejection_reason?: unknown } | null;
        if (!d) return { row: null, error: null };
        if (d.status !== "pending" && d.status !== "accepted" && d.status !== "rejected") return { row: null, error: { message: "unexpected status" } };
        const row: ServerSubmission = { status: d.status, rejection_reason: typeof d.rejection_reason === "string" ? d.rejection_reason : null };
        return { row, error: null };
      } catch (e) {
        return { row: null, error: { message: e instanceof Error ? e.message : "network" } };
      }
    },
  };
}
