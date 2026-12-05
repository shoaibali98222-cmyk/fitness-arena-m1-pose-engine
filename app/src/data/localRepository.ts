import { dayKeyOf, type ProgressSnapshot } from "../game.ts";
import type { ProgressRepository } from "./repository.ts";
import { LocalWorkoutStore } from "./workoutStorage.ts";

/**
 * REAL progress for this browser. Workouts come only from Local Storage, so a new user gets the genuine
 * first-day state (Level 1, 0 XP, no workouts). There are no accounts yet, so the profile is generic.
 * bonusXp and weeklyRank stay empty until missions, claims and rankings have real data behind them.
 */
export class LocalProgressRepository implements ProgressRepository {
  private readonly store: LocalWorkoutStore;
  private readonly clock: () => Date;

  constructor(store: LocalWorkoutStore = new LocalWorkoutStore(), clock: () => Date = () => new Date()) {
    this.store = store;
    this.clock = clock;
  }

  async load(): Promise<ProgressSnapshot> {
    return {
      profile: { id: "local-athlete", displayName: "Athlete", handle: "", memberSince: dayKeyOf(this.clock()) },
      workouts: this.store.list(),
      bonusXp: 0,
      weeklyRank: null,
    };
  }
}

export const localRepository: ProgressRepository = new LocalProgressRepository();
