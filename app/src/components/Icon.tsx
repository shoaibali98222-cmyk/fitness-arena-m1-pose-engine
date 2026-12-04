import type { ReactNode } from "react";
import type { IconName } from "../nav.ts";

const PATHS: Record<IconName, ReactNode> = {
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
};

export function Icon({ name, className = "size-5" }: { name: IconName; className?: string }) {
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
