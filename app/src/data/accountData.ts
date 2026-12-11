/**
 * Account data access for the Dashboard: the signed-in user's profile and their SERVER-ACCEPTED Standard workouts.
 *
 * What counts: only rows whose `status` is "accepted" in the database. Pending and rejected rows are never fetched
 * into statistics, queued (outbox) entries are not read at all, and Beta history is a different store that this
 * module cannot reach. Every row is also checked to belong to the user it was requested for, so a mix-up in the
 * data source can never put another account's workouts into this account's numbers.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { dayKeyOf, type ProgressSnapshot, type WorkoutRecord } from "../game.ts";
import type { ProgressRepository } from "./repository.ts";

export interface AcceptedRow {
  user_id: string;
  client_session_id: string;
  started_at: string;
  reps: number;
  duration_seconds: number;
  status: string;
}

export interface ProfileRow { displayName: string | null; createdAt: string | null }

/** The two reads the Dashboard needs. Both throw on any failure, so a failure is never mistaken for "no data". */
export interface AccountDataSource {
  fetchProfile(userId: string): Promise<ProfileRow | null>;
  /** One page of this user's accepted workouts, newest first, in a stable order. */
  fetchAcceptedPage(userId: string, from: number, to: number): Promise<AcceptedRow[]>;
}

export const PAGE_SIZE = 1000; // PostgREST returns at most 1000 rows per request by default
export const MAX_PAGES = 100;

export function createSupabaseAccountSource(client: SupabaseClient): AccountDataSource {
  return {
    async fetchProfile(userId) {
      const { data, error } = await client.from("profiles").select("display_name, created_at").eq("id", userId).maybeSingle();
      if (error) throw new Error("Could not load your profile.");
      if (!data) return null;
      const d = data as { display_name?: unknown; created_at?: unknown };
      return {
        displayName: typeof d.display_name === "string" && d.display_name.trim() !== "" ? d.display_name.trim() : null,
        createdAt: typeof d.created_at === "string" ? d.created_at : null,
      };
    },
    async fetchAcceptedPage(userId, from, to) {
      const { data, error } = await client
        .from("workout_submissions")
        .select("user_id, client_session_id, started_at, reps, duration_seconds, status")
        .eq("user_id", userId)
        .eq("status", "accepted")
        .order("started_at", { ascending: false })
        .order("client_session_id", { ascending: true })
        .range(from, to);
      if (error) throw new Error("Could not load your workout history.");
      return (data ?? []) as AcceptedRow[];
    },
  };
}

/** Converts a server row to the record shape the game rules use. Null for anything that must not count. */
export function acceptedRowToRecord(row: AcceptedRow, expectedUserId: string): WorkoutRecord | null {
  if (row.user_id !== expectedUserId || row.status !== "accepted") return null;
  const at = new Date(row.started_at);
  if (Number.isNaN(at.getTime())) return null;
  if (typeof row.client_session_id !== "string" || row.client_session_id === "") return null;
  if (!Number.isInteger(row.reps) || row.reps < 1 || !Number.isFinite(row.duration_seconds) || row.duration_seconds < 0) return null;
  return {
    id: row.client_session_id,
    dayKey: dayKeyOf(at),
    startedAt: at.toISOString(),
    exercise: "pushups",
    reps: row.reps,
    durationSec: row.duration_seconds,
    // The server grants no XP and the reward gate is closed. XP is never computed from client data here.
    xpEarned: 0,
  };
}

export interface AccountIdentity {
  userId: string;
  /** Sign-up metadata and email, used only for display fallbacks. */
  metadataName: string | null;
  email: string | null;
  /** The auth user's creation time, used for "member since" only if the profile row has none. */
  createdAt: string | null;
}

function displayNameFor(profile: ProfileRow | null, id: AccountIdentity): string {
  if (profile?.displayName) return profile.displayName;
  if (id.metadataName) return id.metadataName;
  const local = (id.email ?? "").split("@")[0]?.trim();
  return local || "Athlete";
}

export class SupabaseProgressRepository implements ProgressRepository {
  private readonly source: AccountDataSource;
  private readonly identity: AccountIdentity;

  constructor(source: AccountDataSource, identity: AccountIdentity) {
    this.source = source;
    this.identity = identity;
  }

  async load(): Promise<ProgressSnapshot> {
    const userId = this.identity.userId;
    const [profile, workouts] = await Promise.all([this.source.fetchProfile(userId), this.loadAccepted(userId)]);
    const since = new Date(profile?.createdAt ?? this.identity.createdAt ?? "");
    if (Number.isNaN(since.getTime())) throw new Error("Could not determine when your account was created.");
    return {
      profile: { id: userId, displayName: displayNameFor(profile, this.identity), handle: "", memberSince: dayKeyOf(since) },
      workouts,
      bonusXp: 0,
      weeklyRank: null,
    };
  }

  private async loadAccepted(userId: string): Promise<WorkoutRecord[]> {
    const out = new Map<string, WorkoutRecord>();
    for (let page = 0; page < MAX_PAGES; page++) {
      const rows = await this.source.fetchAcceptedPage(userId, page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
      for (const row of rows) {
        const rec = acceptedRowToRecord(row, userId);
        if (rec && !out.has(rec.id)) out.set(rec.id, rec);
      }
      if (rows.length < PAGE_SIZE) return [...out.values()];
    }
    // Never silently truncate: a partial total would be wrong without looking wrong.
    throw new Error("Your workout history is too large to load completely.");
  }
}
