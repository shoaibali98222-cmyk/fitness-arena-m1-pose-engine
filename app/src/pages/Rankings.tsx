import { useSearchParams } from "react-router-dom";
import { dayKeyOf, weekKey } from "../game.ts";
import { Card } from "../components/ui/Card.tsx";
import { LeaderboardCard } from "../components/rankings/LeaderboardCard.tsx";
import { LeagueLadder } from "../components/rankings/LeagueLadder.tsx";
import { RatingOverviewCard } from "../components/rankings/RatingOverviewCard.tsx";
import { RatingProgressCard } from "../components/rankings/RatingProgressCard.tsx";
import { SegmentedControl } from "../components/rankings/SegmentedControl.tsx";
import { YourPositionCard } from "../components/rankings/YourPositionCard.tsx";
import { localRankingsService } from "../data/rankings/localRankingsService.ts";
import { ladderOf, ratingHeadline } from "../data/rankings/rankingsView.ts";
import { useRankings } from "../data/rankings/useRankings.ts";
import type { RankMetric, RankScope } from "../data/rankings/types.ts";

const METRIC_OPTIONS: { value: RankMetric; label: string }[] = [
  { value: "rating", label: "Rating" },
  { value: "weekly_reps", label: "Push-ups this week" },
];
const SCOPE_OPTIONS: { value: RankScope; label: string }[] = [
  { value: "friends", label: "Friends" },
  { value: "global", label: "Global" },
];

/**
 * Rankings. Two separate systems, chosen by the mode switch and kept in separate layouts:
 *  - Rating: competitive rating, league ladder and progression, changed only by rated multiplayer results.
 *  - Push-ups this week: weekly leaderboard built only from validated Standard workouts.
 * Every value comes from the service boundary. Nothing on this page is sample data.
 */
export function Rankings() {
  const [params, setParams] = useSearchParams();
  const metric: RankMetric = params.get("metric") === "weekly_reps" ? "weekly_reps" : "rating";
  const scope: RankScope = params.get("scope") === "friends" ? "friends" : "global";
  const weekStart = weekKey(dayKeyOf(new Date()));
  const model = useRankings({ metric, scope, weekStart }, localRankingsService);

  // Rankings never reads progress data. Until accounts exist there is no real player name to show.
  const name = "You";

  const setMetric = (m: RankMetric) => setParams((p) => { p.set("metric", m); return p; }, { replace: true });
  const setScope = (s: RankScope) => setParams((p) => { p.set("scope", s); return p; }, { replace: true });

  const scopeSwitch = <SegmentedControl label="Who to compare with" options={SCOPE_OPTIONS} value={scope} onChange={setScope} />;

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-medium text-muted">Play</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">Rankings</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted">Compare your rating and your weekly push-ups with other athletes.</p>
        </div>
        <div className="md:w-auto">
          <SegmentedControl label="Ranking system" options={METRIC_OPTIONS} value={metric} onChange={setMetric} fullWidth />
        </div>
      </header>

      {metric === "rating" ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="space-y-4">
            <RatingOverviewCard name={name} rating={model.rating} headline={ratingHeadline(model.rating.kind === "ready" ? model.rating.data : null)} />
            <LeagueLadder ladder={ladderOf(model.rating.kind === "ready" ? model.rating.data : null)} rated={model.rating.kind === "ready" && model.rating.data.status === "rated"} />
            <RatingProgressCard history={model.history} />
          </div>
          <div className="space-y-4">
            <LeaderboardCard
              title="Rating leaderboard"
              subtitle="Rated athletes, by rating"
              board={model.board}
              unit="rating"
              emptyText="No rated athletes yet."
              onRetry={model.retry}
              scopeSwitch={scopeSwitch}
            />
            <YourPositionCard position={model.position} onRetry={model.retry} title="Your rating position" />
          </div>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="space-y-4">
            <LeaderboardCard
              title="Push-ups this week"
              subtitle="Monday to Sunday. Resets each Monday."
              board={model.board}
              unit="reps"
              emptyText="No weekly rankings yet."
              onRetry={model.retry}
              scopeSwitch={scopeSwitch}
            />
          </div>
          <div className="space-y-4">
            <YourPositionCard position={model.position} onRetry={model.retry} title="Your week" />
            <Card title="How weekly rankings count">
              <ul className="space-y-2 text-sm text-muted">
                <li>Only validated workouts count toward weekly rankings.</li>
                <li>Beta practice never counts, and it earns no rating or points.</li>
                <li>Friends rankings open once accounts and friend connections exist.</li>
              </ul>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
