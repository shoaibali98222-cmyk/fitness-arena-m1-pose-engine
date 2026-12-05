import type { DayKey } from "./dates.ts";
import type { WorkoutRecord } from "./types.ts";

export type MissionMetric = "reps_today" | "best_set_today" | "workouts_today";

export interface MissionTemplate {
  id: string;
  title: string;
  description: string;
  metric: MissionMetric;
  target: number;
  xpReward: number;
}

// Provisional balance. Every day gets one mission from each family, chosen deterministically by date,
// so the same day always shows the same missions (on every device, and later on the server).
const VOLUME: MissionTemplate[] = [20, 25, 30].map((n, i) => ({
  id: `daily-reps-${n}`, title: "Daily volume", description: `Complete ${n} push-ups today`,
  metric: "reps_today" as const, target: n, xpReward: [60, 80, 100][i],
}));
const SET: MissionTemplate[] = [10, 12, 15].map((n, i) => ({
  id: `daily-set-${n}`, title: "Strong set", description: `Do ${n} push-ups in one workout`,
  metric: "best_set_today" as const, target: n, xpReward: [60, 80, 100][i],
}));
const SESSIONS: MissionTemplate = {
  id: "daily-sessions-2", title: "Double session", description: "Complete 2 workouts today",
  metric: "workouts_today", target: 2, xpReward: 70,
};

/** FNV-1a: small, stable, dependency-free string hash. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

export function dailyMissions(day: DayKey): MissionTemplate[] {
  return [VOLUME[hash(day + "v") % VOLUME.length], SET[hash(day + "s") % SET.length], SESSIONS];
}

export interface MissionProgress {
  mission: MissionTemplate;
  current: number;
  target: number;
  /** 0..1, capped. */
  fraction: number;
  done: boolean;
}

export function evaluateMission(m: MissionTemplate, workoutsOfDay: readonly WorkoutRecord[]): MissionProgress {
  const reps = workoutsOfDay.map((w) => w.reps);
  const current =
    m.metric === "reps_today" ? reps.reduce((a, b) => a + b, 0)
    : m.metric === "best_set_today" ? Math.max(0, ...reps)
    : workoutsOfDay.length;
  return { mission: m, current, target: m.target, fraction: Math.min(1, current / m.target), done: current >= m.target };
}
