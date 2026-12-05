/**
 * Calendar helpers. A DayKey is a calendar day "YYYY-MM-DD" in the USER's local time.
 * Arithmetic goes through UTC midnight, so daylight-saving changes never shift a day.
 */
export type DayKey = string;

const pad = (n: number): string => String(n).padStart(2, "0");
const keyFromUtc = (t: number): DayKey => {
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
const utcOf = (k: DayKey): number => {
  const [y, m, d] = k.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};

export function isDayKey(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  return keyFromUtc(utcOf(s)) === s; // rejects 2026-02-31 and friends
}

/** The local calendar day of a Date (uses the runtime's time zone, which is the user's). */
export function dayKeyOf(d: Date): DayKey {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(k: DayKey, n: number): DayKey {
  return keyFromUtc(utcOf(k) + n * 86_400_000);
}

/** Whole days from a to b (b - a). */
export function daysBetween(a: DayKey, b: DayKey): number {
  return Math.round((utcOf(b) - utcOf(a)) / 86_400_000);
}

/** The n days ending at `today`, oldest first. */
export function lastNDays(today: DayKey, n: number): DayKey[] {
  return Array.from({ length: n }, (_, i) => addDays(today, i - (n - 1)));
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekdayIndex(k: DayKey): number {
  return new Date(utcOf(k)).getUTCDay();
}

/** The 7 days of the calendar week (Monday to Sunday) that contains `day`, Monday first. */
export function calendarWeekOf(day: DayKey): DayKey[] {
  const mondayOffset = (weekdayIndex(day) + 6) % 7; // Monday = 0 ... Sunday = 6
  const monday = addDays(day, -mondayOffset);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}
