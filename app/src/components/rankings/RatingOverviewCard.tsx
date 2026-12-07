import type { Panel, RatingHeadline } from "../../data/rankings/rankingsView.ts";
import type { RatingState } from "../../data/rankings/types.ts";
import { Avatar } from "../ui/Avatar.tsx";
import { Card } from "../ui/Card.tsx";
import { Chip } from "../ui/Chip.tsx";
import { RankingStatus } from "./RankingStatus.tsx";

/**
 * The player's rating. While loading it shows only a skeleton, so "Unranked" is never shown before the answer
 * is known. A rating number appears only from a ready, rated result.
 */
export function RatingOverviewCard({ name, rating, headline }: { name: string; rating: Panel<RatingState>; headline: RatingHeadline }) {
  const isRated = rating.kind === "ready" && headline.tone === "accent";
  return (
    <Card title="Competitive rating" subtitle="Changed only by rated multiplayer matches">
      <div className="flex items-center gap-4">
        <Avatar name={name} />
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{name}</p>
          {rating.kind !== "loading" && (
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <Chip tone={isRated ? "accent" : "neutral"}>{isRated ? "Rated" : "Unranked"}</Chip>
            </div>
          )}
        </div>
      </div>

      <div className="mt-5 rounded-xl bg-raised px-5 py-4">
        {rating.kind === "loading" ? (
          <RankingStatus panel={rating} emptyText="" />
        ) : rating.kind === "ready" ? (
          <>
            <p className="text-3xl font-semibold tabular-nums" aria-live="polite">{headline.title}</p>
            <p className="mt-1 text-sm text-muted">{headline.body}</p>
          </>
        ) : (
          <>
            <p className="text-3xl font-semibold text-muted">{headline.title}</p>
            <p className="mt-1 text-sm text-muted">{headline.body}</p>
            {rating.kind === "error" && (
              <div className="mt-3">
                <RankingStatus panel={rating} emptyText="" />
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
