/**
 * App navigation model. Pure data, no React, so it is unit-tested with node:test.
 * `stage` is the M2 implementation stage in which the real screen replaces the placeholder.
 */
export type IconName = "dashboard" | "workout" | "missions" | "rankings" | "multiplayer";

export interface NavItem {
  path: string;
  label: string;
  icon: IconName;
  stage: number;
  summary: string;
  planned: readonly string[];
}

export const NAV_ITEMS: readonly NavItem[] = [
  {
    path: "/", label: "Dashboard", icon: "dashboard", stage: 2,
    summary: "Your profile, XP, level and workout overview.",
    planned: ["Profile and level", "XP progress to the next level", "Recent workouts and streak"],
  },
  {
    path: "/workout", label: "Workout", icon: "workout", stage: 3,
    summary: "Choose an exercise and train with live camera rep counting.",
    planned: ["Exercise selection", "Camera setup check", "Live rep counter and form status", "Workout summary with XP"],
  },
  {
    path: "/missions", label: "Missions", icon: "missions", stage: 2,
    summary: "Daily challenges, goals and achievements.",
    planned: ["Daily challenges", "Goals with progress", "Achievements"],
  },
  {
    path: "/rankings", label: "Rankings", icon: "rankings", stage: 2,
    summary: "See how you compare with other athletes.",
    planned: ["Leaderboard by period", "Your position", "Friends filter"],
  },
  {
    path: "/multiplayer", label: "Multiplayer", icon: "multiplayer", stage: 4,
    summary: "Head-to-head push-up matches.",
    planned: ["Find a match", "Countdown and live scoreboard", "Results and rating change"],
  },
];

/** Developer routes, deliberately outside the primary navigation. */
export const DEV_PATH = "/dev";
/** The account screen. Not a NAV_ITEM: it is reached from the sidebar footer and the mobile top bar. */
export const ACCOUNT_PATH = "/account";
/** The M1 developer lab: a separate static page, so it must be opened with a normal link, not the router. */
export const LAB_PATH = "/lab/";
