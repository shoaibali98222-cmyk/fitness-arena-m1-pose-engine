/**
 * Reads this account's reward state from Supabase (read-only, RLS-scoped). It NEVER throws: any failure, a missing
 * table (an environment that has not applied the rewards migration), a malformed row or a switched-off server all
 * mean "rewards unavailable", and the Dashboard then behaves exactly as before (rewards locked, statistics intact).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  accountToday, dayKeyOf, isValidTimeZone, neededMissionPeriods, parseServerRewards, type ServerRewards,
} from "../game.ts";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The browser's IANA zone, only if it is a valid name. */
export function browserTimeZone(): string | null {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === "string" && isValidTimeZone(tz) ? tz : null;
  } catch {
    return null;
  }
}

/**
 * Detect the account time zone ONCE. The server ignores the call when a zone was already chosen
 * (p_only_if_unset), so this can never move an existing zone. Returns the zone now stored, or null.
 */
export async function ensureAccountTimeZone(client: SupabaseClient, zone: string | null = browserTimeZone()): Promise<string | null> {
  if (!zone) return null;
  try {
    const { data, error } = await client.rpc("set_my_timezone", { p_timezone: zone, p_only_if_unset: true });
    return !error && typeof data === "string" ? data : null;
  } catch {
    return null;
  }
}

export async function fetchServerRewards(client: SupabaseClient, userId: string, now: Date = new Date()): Promise<ServerRewards | undefined> {
  try {
    const settings = await client.from("reward_settings").select("rewards_enabled").maybeSingle();
    if (settings.error || !isObj(settings.data) || settings.data.rewards_enabled !== true) return undefined;

    const progressCols = "user_id, timezone, timezone_set_at, total_xp, total_workouts, total_reps, best_set, current_streak, longest_streak, last_active_day";
    let progress = await client.from("user_progress").select(progressCols).eq("user_id", userId).maybeSingle();
    if (progress.error) return undefined;
    let row = isObj(progress.data) ? progress.data : null;

    // First time on this account with rewards on: detect the zone before any day is computed.
    if (!row || row.timezone_set_at == null) {
      await ensureAccountTimeZone(client);
      progress = await client.from("user_progress").select(progressCols).eq("user_id", userId).maybeSingle();
      if (progress.error) return undefined;
      row = isObj(progress.data) ? progress.data : null;
    }

    const tz = row && typeof row.timezone === "string" ? row.timezone : null;
    const today = accountToday(tz ? ({ timezone: tz } as ServerRewards) : undefined, now, dayKeyOf(now));
    const periods = neededMissionPeriods(
      row && typeof row.current_streak === "number" && typeof row.last_active_day === "string"
        ? { currentStreak: row.current_streak, lastActiveDay: row.last_active_day } : null,
      today,
    );

    const [missions, achievements, rewards] = await Promise.all([
      client.from("mission_progress").select("user_id, mission_id, period_key, current_value, target, xp_reward, completed_at").eq("user_id", userId).in("period_key", periods),
      client.from("user_achievements").select("user_id, achievement_id, unlocked_on").eq("user_id", userId),
      client.from("workout_rewards").select("user_id, submission_id, xp_awarded").eq("user_id", userId).order("activity_day", { ascending: false }).limit(50),
    ]);
    if (missions.error || achievements.error || rewards.error) return undefined;

    return parseServerRewards({
      settings: settings.data,
      progress: row,
      missions: Array.isArray(missions.data) ? missions.data : [],
      achievements: Array.isArray(achievements.data) ? achievements.data : [],
      workoutRewards: Array.isArray(rewards.data) ? rewards.data : [],
    }, userId);
  } catch {
    return undefined;
  }
}
