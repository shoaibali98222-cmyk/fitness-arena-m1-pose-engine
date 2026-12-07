import type { Panel } from "../../data/rankings/rankingsView.ts";
import type { PositionInfo } from "../../data/rankings/types.ts";
import { Card } from "../ui/Card.tsx";
import { RankingStatus } from "./RankingStatus.tsx";

export function YourPositionCard({ position, onRetry, title = "Your position" }: { position: Panel<PositionInfo>; onRetry: () => void; title?: string }) {
  return (
    <Card title={title}>
      {position.kind === "ready" ? (
        <div className="flex items-baseline gap-3">
          <p className="text-3xl font-semibold tabular-nums">#{position.data.rank}</p>
          <p className="text-sm text-muted">of {position.data.of}</p>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-lg font-semibold text-muted">Not ranked yet</p>
          {position.kind === "loading" || position.kind === "error" ? (
            <RankingStatus panel={position} emptyText="" onRetry={onRetry} />
          ) : (
            <p className="text-sm text-muted">Your position appears once you have a place on this board.</p>
          )}
        </div>
      )}
    </Card>
  );
}
