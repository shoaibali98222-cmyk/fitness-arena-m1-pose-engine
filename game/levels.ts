/**
 * XP and levels. All numbers here are PROVISIONAL game-balance defaults (tune with real usage).
 * Curve: reaching level L+1 from level L costs 100 + 50*(L-1) XP, so early levels come quickly
 * and later ones need steady training. At 5 XP/rep, ~20 push-ups a day reaches level 10 in about a month.
 */
export const XP_PER_REP = 5;

export function xpForWorkout(reps: number): number {
  return Math.max(0, Math.floor(reps)) * XP_PER_REP;
}

/** XP needed to go from `level` to `level + 1`. */
export function xpToNextLevel(level: number): number {
  return 100 + 50 * (Math.max(1, Math.floor(level)) - 1);
}

/** Cumulative XP at which `level` is reached (level 1 = 0 XP). */
export function totalXpForLevel(level: number): number {
  const l = Math.max(1, Math.floor(level));
  return 100 * (l - 1) + 25 * (l - 1) * (l - 2);
}

const TITLES: Array<[minLevel: number, title: string]> = [
  [1, "Rookie"],
  [5, "Regular"],
  [10, "Athlete"],
  [20, "Veteran"],
  [35, "Elite"],
];

export function levelTitle(level: number): string {
  let title = TITLES[0][1];
  for (const [min, t] of TITLES) if (level >= min) title = t;
  return title;
}

export interface LevelProgress {
  level: number;
  title: string;
  totalXp: number;
  xpIntoLevel: number;
  xpForNextLevel: number;
  xpRemaining: number;
  /** 0..1 progress through the current level. */
  fraction: number;
}

export function levelProgress(totalXp: number): LevelProgress {
  const xp = Number.isFinite(totalXp) ? Math.max(0, Math.floor(totalXp)) : 0;
  let level = 1;
  while (level < 10_000 && totalXpForLevel(level + 1) <= xp) level++;
  const need = xpToNextLevel(level);
  const into = xp - totalXpForLevel(level);
  return { level, title: levelTitle(level), totalXp: xp, xpIntoLevel: into, xpForNextLevel: need, xpRemaining: need - into, fraction: into / need };
}
