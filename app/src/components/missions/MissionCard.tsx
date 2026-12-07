import type { MissionRow } from "../../data/missionsView.ts";
import type { Tier } from "../../game.ts";
import { Chip } from "../ui/Chip.tsx";
import { ProgressBar } from "../ui/ProgressBar.tsx";
import { Icon } from "../Icon.tsx";

const TIER_LABEL: Record<Tier, string> = { beginner: "Beginner", intermediate: "Intermediate", advanced: "Advanced" };
const TIER_LEVEL: Record<Tier, number> = { beginner: 1, intermediate: 2, advanced: 3 };

/** Difficulty as one to three filled bars: a shape, not a coloured badge. */
export function TierBars({ tier }: { tier: Tier }) {
  const level = TIER_LEVEL[tier];
  return (
    <span className="inline-flex items-center gap-2 text-xs text-muted" aria-label={`${TIER_LABEL[tier]} difficulty`}>
      <span className="inline-flex items-end gap-0.5" aria-hidden="true">
        {[1, 2, 3].map((n) => (
          <span key={n} className={`w-1 rounded-sm ${n <= level ? "bg-accent" : "bg-raised"}`} style={{ height: `${6 + n * 3}px` }} />
        ))}
      </span>
      {TIER_LABEL[tier]}
    </span>
  );
}

/**
 * One mission. Reward progress (a bar, a done state, XP) appears only when rewards are open. While they are closed,
 * the card says so. Practice is always text plus the Practice chip, never a reward-coloured bar, so it cannot be
 * mistaken for progress that earns something.
 */
export function MissionCard({
  row, rewardsOpen, onSkip,
}: { row: MissionRow; rewardsOpen: boolean; onSkip?: (row: MissionRow) => void }) {
  const done = rewardsOpen && row.reward.done;
  const canSkip = !!onSkip && !row.required && !row.skipped && !done;
  return (
    <li
      className={`flex flex-col gap-3 rounded-xl border border-line bg-surface p-4 ${row.skipped ? "opacity-60" : ""}`}
      data-done={done ? "true" : "false"}
      data-skipped={row.skipped ? "true" : "false"}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <TierBars tier={row.tier} />
          <h3 className="mt-1.5 text-sm font-semibold">{row.title}</h3>
          <p className="mt-0.5 text-xs text-muted">{row.description}</p>
        </div>
        <span className={`grid size-9 shrink-0 place-items-center rounded-full ${done ? "bg-success/15 text-success" : "bg-raised text-muted"}`} aria-hidden="true">
          <Icon name={done ? "check" : "target"} className="size-4" />
        </span>
      </div>

      {rewardsOpen ? (
        <ProgressBar value={row.reward.fraction} label={`${row.title} progress`} size="sm" />
      ) : (
        <p className="text-xs text-muted">Rewards are locked until your workouts are validated.</p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {rewardsOpen && <Chip tone={done ? "success" : "neutral"}>{done ? "Complete" : `${row.reward.current} of ${row.reward.target}`}</Chip>}
        <Chip>{rewardsOpen ? `+${row.xpReward} XP` : "Reward locked"}</Chip>
        {row.practice.current > 0 && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-xs text-muted">
            Practice {Math.min(row.practice.current, row.practice.target)} of {row.practice.target}
          </span>
        )}
        {row.skipped && <Chip>Skipped this period</Chip>}
      </div>

      {canSkip && (
        <button
          type="button"
          onClick={() => onSkip!(row)}
          className="self-start rounded-xl border border-line px-3 py-2 text-xs font-medium hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <span className="inline-flex items-center gap-1.5"><Icon name="skip" className="size-3.5" />Skip this {row.periodKey === "onboarding" ? "mission" : "week"}</span>
        </button>
      )}
    </li>
  );
}

