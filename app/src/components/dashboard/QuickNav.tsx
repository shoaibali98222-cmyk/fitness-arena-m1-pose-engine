import { Link } from "react-router-dom";
import type { DashboardData } from "../../game.ts";
import { Icon, type UiIconName } from "../Icon.tsx";

interface QuickLink { to: string; icon: UiIconName; label: string; hint: string }

function quickLinks(d: DashboardData, rewardsLocked: boolean): QuickLink[] {
  return [
    { to: "/workout", icon: "workout", label: "Workout", hint: "Start a push-up session" },
    { to: "/missions", icon: "missions", label: "Missions", hint: rewardsLocked ? "Not available for accounts yet" : `${d.missionsDone} of ${d.missions.length} done today` },
    { to: "/rankings", icon: "rankings", label: "Rankings", hint: d.weeklyRank ? `#${d.weeklyRank.position} this week` : "See the leaderboard" },
    { to: "/multiplayer", icon: "multiplayer", label: "Multiplayer", hint: "Challenge someone 1v1" },
  ];
}

export function QuickNav({ data, rewardsLocked = false }: { data: DashboardData; rewardsLocked?: boolean }) {
  return (
    <nav aria-label="Quick navigation">
      <h2 className="sr-only">Quick navigation</h2>
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {quickLinks(data, rewardsLocked).map((q) => (
          <li key={q.to}>
            <Link to={q.to} className="group flex h-full flex-col rounded-xl border border-line bg-surface p-4 transition-colors hover:bg-raised">
              <span className="flex items-center justify-between">
                <span className="grid size-9 place-items-center rounded-lg bg-accent-soft text-accent">
                  <Icon name={q.icon} className="size-5" />
                </span>
                <Icon name="arrow" className="size-4 text-muted transition-transform group-hover:translate-x-0.5" />
              </span>
              <span className="mt-3 text-sm font-semibold">{q.label}</span>
              <span className="text-xs text-muted">{q.hint}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
