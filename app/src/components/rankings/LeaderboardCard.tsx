import type { ReactNode } from "react";
import type { BoardRow, Panel } from "../../data/rankings/rankingsView.ts";
import { boardRows } from "../../data/rankings/rankingsView.ts";
import type { LeaderboardEntry } from "../../data/rankings/types.ts";
import { Card } from "../ui/Card.tsx";
import { Chip } from "../ui/Chip.tsx";
import { RankingStatus } from "./RankingStatus.tsx";

function Row({ row, unit }: { row: BoardRow; unit: string }) {
  return (
    <li className={`flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 ${row.isSelf ? "bg-accent-soft ring-1 ring-accent/40" : "bg-surface"}`} aria-current={row.isSelf ? "true" : undefined}>
      <span className="flex min-w-0 items-center gap-3">
        <span className="w-7 text-right text-sm font-semibold tabular-nums text-muted">{row.rank}</span>
        <span className="truncate text-sm font-medium">{row.displayName}</span>
        {row.isSelf && <Chip tone="accent">You</Chip>}
      </span>
      <span className="flex shrink-0 items-baseline gap-2">
        <span className="text-sm font-semibold tabular-nums">{row.score}</span>
        <span className="text-xs text-muted">{unit}</span>
      </span>
    </li>
  );
}

/**
 * A leaderboard for one ranking system and one scope. Entries come only from a ready panel. The scope switch is
 * passed in, so the card stays independent of how the page chooses scope.
 */
export function LeaderboardCard({
  title, subtitle, board, unit, emptyText, onRetry, scopeSwitch,
}: {
  title: string;
  subtitle: string;
  board: Panel<LeaderboardEntry[]>;
  unit: string;
  emptyText: string;
  onRetry: () => void;
  scopeSwitch: ReactNode;
}) {
  return (
    <Card title={title} subtitle={subtitle} action={scopeSwitch}>
      {board.kind === "ready" ? (
        <ol className="space-y-1.5" aria-label={title}>
          {boardRows(board.data).map((row) => <Row key={row.key} row={row} unit={unit} />)}
        </ol>
      ) : (
        <RankingStatus panel={board} emptyText={emptyText} onRetry={onRetry} />
      )}
    </Card>
  );
}
