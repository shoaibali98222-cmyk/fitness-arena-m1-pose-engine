import type { ReactNode } from "react";

export type ChipTone = "neutral" | "accent" | "energy" | "success";

const TONES: Record<ChipTone, string> = {
  neutral: "bg-raised text-ink",
  accent: "bg-accent-soft text-accent",
  energy: "bg-energy/15 text-energy",
  success: "bg-success/15 text-success",
};

export function Chip({ children, tone = "neutral" }: { children: ReactNode; tone?: ChipTone }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${TONES[tone]}`}>
      {children}
    </span>
  );
}
