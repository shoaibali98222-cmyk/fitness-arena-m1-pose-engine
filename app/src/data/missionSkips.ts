import { BEGINNER_MISSIONS, DAILY_TIER, WEEKLY_CHALLENGES, isDayKey, weekKey, type DayKey, type TieredMissionDef } from "../game.ts";
import type { KeyValueStorage } from "./workoutStorage.ts";

/**
 * Skipped optional missions, stored per period. A skip only changes what the screen shows ("Skipped").
 * It never changes which missions exist, never rerolls a mission, and never grants or removes anything.
 * Only optional missions (the weekly challenges) can be skipped. Daily and beginner missions are required.
 */
export const MISSION_SKIPS_KEY = "fitness-arena:missions:v1";
export const MISSION_SKIPS_VERSION = 1;
export const MAX_SKIPS = 500;

export const OPTIONAL_MISSION_IDS: ReadonlySet<string> = new Set(WEEKLY_CHALLENGES.map((m) => m.id));

export interface Skip { missionId: string; periodKey: string }

/** The period a mission belongs to: "onboarding" for the one-time beginner mission, else the calendar week. */
export function periodKeyFor(def: Pick<TieredMissionDef, "period">, today: DayKey): string {
  return def.period === "onboarding" ? "onboarding" : weekKey(today);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A period key is "onboarding" or a valid calendar date (the Monday of a week). Anything else is rejected. */
export function isValidPeriodKey(k: unknown): k is string {
  return k === "onboarding" || (typeof k === "string" && isDayKey(k));
}

export type SkipRead =
  | { status: "ok"; skips: Skip[]; raw: unknown[] }
  | { status: "unavailable" | "corrupt" | "unsupported" };

export function readSkips(storage: KeyValueStorage | null): SkipRead {
  if (!storage) return { status: "unavailable" };
  let text: string | null;
  try {
    text = storage.getItem(MISSION_SKIPS_KEY);
  } catch {
    return { status: "unavailable" };
  }
  if (text === null) return { status: "ok", skips: [], raw: [] };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { status: "corrupt" };
  }
  if (!isObject(data) || typeof data.version !== "number") return { status: "corrupt" };
  if (data.version !== MISSION_SKIPS_VERSION) return { status: "unsupported" };
  if (!Array.isArray(data.skips)) return { status: "corrupt" };
  const skips: Skip[] = [];
  const seen = new Set<string>();
  for (const item of data.skips) {
    if (!isObject(item) || typeof item.missionId !== "string" || !isValidPeriodKey(item.periodKey)) continue;
    const key = `${item.missionId}|${item.periodKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    skips.push({ missionId: item.missionId, periodKey: item.periodKey });
  }
  return { status: "ok", skips, raw: data.skips };
}

export function isSkipped(skips: readonly Skip[], missionId: string, periodKey: string): boolean {
  return skips.some((s) => s.missionId === missionId && s.periodKey === periodKey);
}

export type SkipOutcome =
  | { ok: true; added: boolean }
  | { ok: false; reason: "required" | "unknown_mission" | "invalid_period" | "full" | "unavailable" | "corrupt" | "unsupported" | "write_failed" };

/**
 * Records a skip for one optional mission in one period. Idempotent: skipping twice changes nothing.
 * On any failure nothing is written, and existing skips are preserved exactly.
 */
export function addSkip(storage: KeyValueStorage | null, missionId: string, periodKey: string): SkipOutcome {
  if (!isValidPeriodKey(periodKey)) return { ok: false, reason: "invalid_period" };
  if (!OPTIONAL_MISSION_IDS.has(missionId)) {
    const isRequired = missionId in DAILY_TIER || BEGINNER_MISSIONS.some((m) => m.id === missionId);
    return { ok: false, reason: isRequired ? "required" : "unknown_mission" };
  }
  const current = readSkips(storage);
  if (current.status !== "ok") return { ok: false, reason: current.status };
  if (isSkipped(current.skips, missionId, periodKey)) return { ok: true, added: false };
  if (current.raw.length >= MAX_SKIPS) return { ok: false, reason: "full" };
  const next = [...current.raw, { missionId, periodKey }];
  try {
    (storage as KeyValueStorage).setItem(MISSION_SKIPS_KEY, JSON.stringify({ version: MISSION_SKIPS_VERSION, skips: next }));
  } catch {
    return { ok: false, reason: "write_failed" };
  }
  return { ok: true, added: true };
}
