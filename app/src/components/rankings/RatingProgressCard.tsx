import type { Panel } from "../../data/rankings/rankingsView.ts";
import { progressionState } from "../../data/rankings/rankingsView.ts";
import type { RatingPoint } from "../../data/rankings/types.ts";
import { Card } from "../ui/Card.tsx";
import { RankingStatus } from "./RankingStatus.tsx";

/**
 * Rating over time. Shown only from real rated results: no line is drawn for fewer than two points, and no
 * placeholder curve is ever drawn.
 */
export function RatingProgressCard({ history }: { history: Panel<RatingPoint[]> }) {
  const state = progressionState(history);
  return (
    <Card title="Rating progression" subtitle="Your rating over recent rated matches">
      {history.kind === "ready" && history.data.length >= 2 ? (
        <ol className="space-y-1.5 text-sm" aria-label="Rating history">
          {history.data.map((p) => (
            <li key={p.at} className="flex justify-between rounded-lg bg-raised px-3 py-2">
              <span className="text-muted">{p.at}</span>
              <span className="font-semibold tabular-nums">{p.rating}</span>
            </li>
          ))}
        </ol>
      ) : state === "single" ? (
        <p className="rounded-xl bg-raised px-4 py-3 text-sm text-muted">One rated result so far. The progression appears after a second.</p>
      ) : (
        history.kind === "unavailable" ? (
          <p className="rounded-xl bg-raised px-4 py-3 text-sm text-muted">Your rating history appears after your first rated match.</p>
        ) : (
          <RankingStatus panel={history.kind === "ready" ? { kind: "empty" } : history} emptyText="Your rating history appears after your first rated match." />
        )
      )}
    </Card>
  );
}
