// Pure rules for which dashboard elements each data mode shows. Kept free of React so they can be tested directly.
export type DashboardMode = "local" | "demo" | "account";

/** Account mode shows only the four agreed stats: push-up total, personal best, weekly and recent activity. */
export const STAT_TILE_KEYS_BY_MODE: Record<DashboardMode, readonly string[]> = {
  local: ["workouts", "push-ups", "streak", "best-set"],
  demo: ["workouts", "push-ups", "streak", "best-set"],
  account: ["push-ups", "best-set"],
};

/** `rewardsEnabled` is true only when the server reports rewards on; an account then shows the full four tiles. */
export const statTileKeys = (mode: DashboardMode, rewardsEnabled = false): readonly string[] =>
  mode === "account" && rewardsEnabled ? STAT_TILE_KEYS_BY_MODE.local : STAT_TILE_KEYS_BY_MODE[mode];

/** Streak is hidden in account mode, along with its tile and its hero chip. */
export const showsStreak = (mode: DashboardMode, rewardsEnabled = false): boolean => mode !== "account" || rewardsEnabled;
