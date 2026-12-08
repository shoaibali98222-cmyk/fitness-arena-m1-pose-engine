import type { ReactNode } from "react";
import type { IconName } from "../nav.ts";

/** Navigation icons plus the small set used inside screens. */
export type UiIconName = IconName | "check" | "flame" | "trophy" | "bolt" | "clock" | "arrow" | "play" | "target" | "calendar" | "skip" | "user";

const PATHS: Record<UiIconName, ReactNode> = {
  dashboard: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
    </>
  ),
  workout: (
    <>
      <path d="M6.5 8v8M17.5 8v8M3.5 10v4M20.5 10v4M6.5 12h11" />
    </>
  ),
  missions: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.5" />
      <circle cx="12" cy="12" r="0.8" />
    </>
  ),
  rankings: (
    <>
      <path d="M4 20V13h4.5v7M9.75 20V5h4.5v15M15.5 20v-9H20v9M3 20h18" />
    </>
  ),
  multiplayer: (
    <>
      <circle cx="8.5" cy="8" r="3" />
      <circle cx="16.5" cy="8" r="3" />
      <path d="M3 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5M13.5 14.2c.9-.4 1.9-.6 3-.2 2.2.6 4 2.3 4 5" />
    </>
  ),
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  target: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="12" cy="12" r="0.8" />
    </>
  ),
  calendar: (
    <>
      <rect x="4" y="5.5" width="16" height="14.5" rx="2" />
      <path d="M4 10h16M9 3.5v4M15 3.5v4" />
    </>
  ),
  skip: <path d="M6 6l6 6-6 6M13 6l6 6-6 6" />,
  user: (
    <>
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6" />
    </>
  ),
  flame: (
    <path d="M12 3c.6 3.2 4.8 5.3 4.8 9.8a4.8 4.8 0 0 1-9.6 0c0-2 1-3.4 2.2-4.6.2 1.5.9 2.3 1.7 2.7C11 8.3 11.1 5.3 12 3z" />
  ),
  trophy: (
    <path d="M8 4h8v5a4 4 0 0 1-8 0V4zM8 6H5v1.5A3 3 0 0 0 8 10.5M16 6h3v1.5a3 3 0 0 1-3 3M12 13v4M9 20h6M10 17h4" />
  ),
  bolt: <path d="M13 3L5 13.5h6L10 21l8-10.5h-6L13 3z" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  play: <path d="M8 5.5v13l11-6.5-11-6.5z" />,
};

export function Icon({ name, className = "size-5" }: { name: UiIconName; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {PATHS[name]}
    </svg>
  );
}
