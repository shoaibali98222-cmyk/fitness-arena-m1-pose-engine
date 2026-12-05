export type Tone = "accent" | "success" | "energy";

// Full class names (not built dynamically) so Tailwind's scanner can see them.
const FILL: Record<Tone, string> = { accent: "bg-accent", success: "bg-success", energy: "bg-energy" };

export function ProgressBar({
  value, label, tone = "accent", size = "md",
}: { value: number; label: string; tone?: Tone; size?: "sm" | "md" }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      className={`overflow-hidden rounded-full bg-raised ${size === "sm" ? "h-1.5" : "h-2.5"}`}
    >
      <div className={`h-full rounded-full ${FILL[tone]}`} style={{ width: `${pct}%` }} />
    </div>
  );
}
