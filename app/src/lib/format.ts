/** Pure presentation helpers (no DOM, no React) so they are unit-tested with node:test. */
import { daysBetween, weekdayIndex, type DashboardData, type DayKey } from "../game.ts";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function greetingForHour(hour: number): string {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 17) return "Good afternoon";
  return "Good evening";
}

export const firstName = (displayName: string): string => displayName.trim().split(/\s+/)[0] || "there";

export function initials(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

export const formatNumber = (n: number): string => Math.round(n).toLocaleString("en-US");
export const plural = (n: number, one: string, many = one + "s"): string => (n === 1 ? one : many);

/** 56 -> "0:56", 3725 -> "1:02:05" */
export function formatDuration(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
}

export const weekdayShort = (day: DayKey): string => WEEKDAYS[weekdayIndex(day)];

/** "Today", "Yesterday", otherwise "Mon 2 Dec". */
export function formatDayLabel(day: DayKey, today: DayKey): string {
  const ago = daysBetween(day, today);
  if (ago === 0) return "Today";
  if (ago === 1) return "Yesterday";
  const [, m, d] = day.split("-").map(Number);
  return `${weekdayShort(day)} ${d} ${MONTHS[m - 1]}`;
}

export function formatTime(iso: string): string {
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}

/** The one-line status under the primary action. */
export function heroSummary(d: DashboardData): string {
  const left = d.missions.length - d.missionsDone;
  if (d.stats.totalWorkouts === 0) return "Start your first workout to earn XP.";
  if (d.stats.trainedToday) {
    const missions = left === 0 ? "all missions complete" : `${left} ${plural(left, "mission")} left`;
    return `${formatNumber(d.stats.repsToday)} push-ups today · ${missions}`;
  }
  if (d.stats.streakAtRisk) return `Train today to keep your ${d.stats.currentStreak}-day streak.`;
  return `${d.missions.length} daily missions are waiting.`;
}

/** The status line for account mode. It never mentions XP, missions or streaks, which are locked for accounts. */
export function heroSummaryAccount(d: DashboardData): string {
  if (d.stats.totalWorkouts === 0) return "Start your first workout.";
  if (d.stats.trainedToday) return `${formatNumber(d.stats.repsToday)} push-ups today`;
  return `${formatNumber(d.stats.totalReps)} push-ups so far`;
}
