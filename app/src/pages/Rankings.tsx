import { useSearchParams } from "react-router-dom";
import { Card } from "../components/ui/Card.tsx";
import { LeaderboardCard } from "../components/rankings/LeaderboardCard.tsx";
import { LeagueLadder } from "../components/rankings/LeagueLadder.tsx";
import { RatingOverviewCard } from "../components/rankings/RatingOverviewCard.tsx";
import { RatingProgressCard } from "../components/rankings/RatingProgressCard.tsx";
import { SegmentedControl } from "../components/rankings/SegmentedControl.tsx";
import { YourPositionCard } from "../components/rankings/YourPositionCard.tsx";
import { ladderOf, ratingHeadline, weekSubtitle, type Panel } from "../data/rankings/rankingsView.ts";
import { useRankings } from "../data/rankings/useRankings.ts";
import { useRankingsService } from "../data/rankings/useRankingsService.ts";
import { useUtcWeek } from "../data/rankings/useUtcWeek.ts";
import type { RankMetric, RankScope } from "../data/rankings/types.ts";

const METRIC_OPTIONS: { value: RankMetric; label: string }[] = [
  { value: "rating", label: "Rating" },
  { value: "weekly_reps", label: "Push-ups this week" },
];
const SCOPE_OPTIONS: { value: RankScope; label: string }[] = [
  { value: "friends", label: "Friends (unavailable)" },
  { value: "global", label: "Global" },
];

/**
 * Rankings. Two separate systems, chosen by the mode switch and kept in separate layouts:
 *  - Rating: competitive rating, league ladder and progression. Not active: Multiplayer matches are casual and unrated.
 *  - Push-ups this week: the weekly leaderboard, summed on the server from accepted Standard workouts in the
 *    current Monday-to-Monday UTC week. It works without the rating system.
 * Every value comes from the service boundary. Nothing on this page is sample data.
 */
export function Rankings() {
  const [params, setParams] = useSearchParams();
  const metric: RankMetric = params.get("metric") === "weekly_reps" ? "weekly_reps" : "rating";
  const scope: RankScope = params.get("scope") === "friends" ? "friends" : "global";
  // The device clock is used only to know WHEN to ask the server again after a week rolls over. It never labels a week.
  const refreshKey = useUtcWeek().startKey;
  const { service, checking } = useRankingsService();
  const model = useRankings({ metric, scope, weekStart: refreshKey }, service);
  // While the session is being restored the weekly board is loading, never a premature "sign in" message.
  const loading: Panel<never> = { kind: "loading" };
  const weeklyBoard = checking ? loading : model.board;
  const weeklyPosition = checking ? loading : model.position;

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
            <Card title="Rating is not active yet">
              <p className="text-sm text-muted">
                Multiplayer matches are casual and unrated, so no match changes a rating and no rating is calculated today.
                The weekly push-up leaderboard is separate and already works.
              </p>
              <button type="button" onClick={() => setMetric("weekly_reps")} className="mt-3 rounded-xl border border-line px-3 py-1.5 text-xs font-medium hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                Open the weekly push-up leaderboard
              </button>
            </Card>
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
              subtitle={weekSubtitle(model.window, checking)}
              board={weeklyBoard}
              unit="reps"
              emptyText="No accepted push-ups this week yet. Complete a Standard workout to take the first place."
              onRetry={model.retry}
              scopeSwitch={scopeSwitch}
            />
          </div>
          <div className="space-y-4">
            <YourPositionCard position={weeklyPosition} onRetry={model.retry} title="Your week" />
            <Card title="How weekly rankings count">
              <ul className="space-y-2 text-sm text-muted">
                <li>Only Standard workouts the server accepted count. Pending and rejected workouts never do.</li>
                <li>Beta practice and Multiplayer matches never count.</li>
                <li>A workout counts in the week it was completed. The week runs Monday 00:00 UTC to the next Monday 00:00 UTC.</li>
                <li>Ties go to whoever reached the total first.</li>
                <li>Friends rankings are unavailable: they need a real friend system, and a challenge does not make someone a friend.</li>
                <li>Visibility: your public handle and your weekly total are visible to other signed-in users. Athletes without a handle appear as Athlete.</li>
              </ul>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
