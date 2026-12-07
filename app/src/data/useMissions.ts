import { useCallback, useEffect, useState } from "react";
import { dayKeyOf, type TieredMissionDef } from "../game.ts";
import { localRepository } from "./localRepository.ts";
import { betaToPractice } from "./betaPractice.ts";
import { addSkip, periodKeyFor, readSkips, type SkipOutcome } from "./missionSkips.ts";
import { browserLocalStorage } from "./workoutStorage.ts";
import { buildMissionsView, type MissionsView } from "./missionsView.ts";
import { browserBetaStorage, readBetaHistory } from "../workout/betaHistory.ts";

export type MissionsState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; view: MissionsView };

/**
 * Loads three independent sources and combines them through the pure view-model:
 *  - Standard records from the progress repository (reward input; the gate is applied inside the view-model);
 *  - Beta history, read-only, converted to typed practice entries (indicator input only);
 *  - stored skips (display only).
 * The outcome of the most recent skip is kept separately, so reloading the data never loses it.
 */
export function useMissions(): {
  state: MissionsState;
  lastSkip: SkipOutcome | null;
  skip: (def: TieredMissionDef) => void;
} {
  const [state, setState] = useState<MissionsState>({ status: "loading" });
  const [version, setVersion] = useState(0);
  const [lastSkip, setLastSkip] = useState<SkipOutcome | null>(null);

  useEffect(() => {
    let cancelled = false;
    localRepository
      .load()
      .then((snapshot) => {
        if (cancelled) return;
        const beta = readBetaHistory(browserBetaStorage());
        const practice = beta.status === "ok" ? betaToPractice(beta.records) : [];
        const skipRead = readSkips(browserLocalStorage());
        const skips = skipRead.status === "ok" ? skipRead.skips : [];
        const today = dayKeyOf(new Date());
        setState({ status: "ready", view: buildMissionsView({ standard: snapshot.workouts, practice, skips, today }) });
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ status: "error", message: err instanceof Error ? err.message : "Could not load missions." });
      });
    return () => { cancelled = true; };
  }, [version]);

  const skip = useCallback((def: TieredMissionDef) => {
    const outcome = addSkip(browserLocalStorage(), def.id, periodKeyFor(def, dayKeyOf(new Date())));
    setLastSkip(outcome);
    setVersion((n) => n + 1);
  }, []);

  return { state, lastSkip, skip };
}
