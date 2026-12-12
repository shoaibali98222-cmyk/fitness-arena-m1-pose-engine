import type { SupabaseClient } from "@supabase/supabase-js";
import { dayKeyOf, type ProgressSnapshot } from "../game.ts";
import { acceptedWorkoutRecords, profileDisplayName } from "./remoteProgress.ts";
import { fetchServerRewards } from "./rewardsData.ts";
import type { ProgressRepository } from "./repository.ts";

export const SUBMISSION_PAGE_SIZE = 1000;
/** Must match the columns that exist on public.workout_submissions (see the initial foundation migration). */
export const SUBMISSION_COLUMNS = "id, user_id, reps, duration_seconds, started_at, status";

/** Carries the PostgREST error code and HTTP status so the real failure is visible, not hidden behind a generic message. */
export class WorkoutLoadError extends Error {
  code: string;
  status: number | null;
  constructor(code: string, status: number | null) {
    super(`Could not load your workouts (code ${code}, HTTP ${status ?? "unknown"}).`);
    this.name = "WorkoutLoadError";
    this.code = code;
    this.status = status;
  }
}
const MAX_PAGES = 200;

/**
 * Account progress from Supabase. Read-only: it never inserts, updates or deletes. It asks only for the
 * signed-in user's own accepted submissions; RLS and the owner filter both apply, and the mapping drops any row
 * that is not accepted or not owned.
 */
export class SupabaseProgressRepository implements ProgressRepository {
  private readonly client: SupabaseClient;
  private readonly userId: string;
  private readonly createdAt: string | null;

  constructor(client: SupabaseClient, userId: string, createdAt: string | null) {
    this.client = client;
    this.userId = userId;
    this.createdAt = createdAt;
  }

  async load(): Promise<ProgressSnapshot> {
    // Reward state is best-effort and never throws: undefined means rewards stay locked and nothing else changes.
    const [displayName, rewards] = await Promise.all([this.loadDisplayName(), fetchServerRewards(this.client, this.userId)]);
    // With server rewards on, workout days follow the ACCOUNT time zone so statistics and rewards agree on "a day".
    const workouts = await this.loadAcceptedWorkouts(rewards?.timezone ?? null);
    const created = this.createdAt ? new Date(this.createdAt) : null;
    return {
      profile: {
        id: this.userId,
        displayName,
        handle: "",
        memberSince: dayKeyOf(created && !Number.isNaN(created.getTime()) ? created : new Date()),
      },
      workouts,
      bonusXp: 0,
      weeklyRank: null,
      ...(rewards ? { rewards } : {}),
    };
  }

  private async loadDisplayName(): Promise<string> {
    try {
      const { data, error } = await this.client
        .from("profiles")
        .select("display_name")
        .eq("id", this.userId)
        .maybeSingle();
      return error ? "Athlete" : profileDisplayName(data);
    } catch {
      return "Athlete";
    }
  }

  private async loadAcceptedWorkouts(timeZone: string | null) {
    const rows: unknown[] = [];
    try {
      for (let page = 0; page < MAX_PAGES; page++) {
        const from = page * SUBMISSION_PAGE_SIZE;
        const { data, error, status } = await this.client
          .from("workout_submissions")
          .select(SUBMISSION_COLUMNS)
          .eq("user_id", this.userId)
          .eq("status", "accepted")
          .order("started_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + SUBMISSION_PAGE_SIZE - 1);
        if (error) {
          console.error("workout_submissions read failed", error.code ?? "unknown", status ?? "unknown", error.message ?? "");
          throw new WorkoutLoadError(error.code ?? "unknown", status ?? null);
        }
        const batch = Array.isArray(data) ? data : [];
        rows.push(...batch);
        if (batch.length < SUBMISSION_PAGE_SIZE) return acceptedWorkoutRecords(rows, this.userId, timeZone);
      }
    } catch (err) {
      if (err instanceof WorkoutLoadError) throw err;
      console.error("workout_submissions read threw", err);
      throw new WorkoutLoadError("network", null);
    }
    throw new Error("Your workout history is too large to load here.");
  }
}
