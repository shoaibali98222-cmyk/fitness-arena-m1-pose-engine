/**
 * COMPILE-TIME check, run with tsc (not by node --test). Each @ts-expect-error line must be an error. If one stops
 * being an error, the practice/reward separation has been weakened and this file fails to compile.
 */
import { rewardProgress, practiceProgress, dailyRewardProgress, eligibleWorkouts, BEGINNER_MISSIONS, type PracticeEntry, type WorkoutRecord, type MissionTemplate } from "../../game/index.ts";

declare const practice: PracticeEntry;
declare const standard: WorkoutRecord;
declare const template: MissionTemplate;

// A practice entry is NOT a workout record, so it cannot be used as one.
// @ts-expect-error practice entries cannot feed reward functions
rewardProgress(BEGINNER_MISSIONS[0], [practice], "2026-06-15");
// @ts-expect-error practice entries cannot be made eligible
eligibleWorkouts([practice]);
// @ts-expect-error practice entries cannot feed the daily reward path
dailyRewardProgress(template, [practice], "2026-06-15");

// Standard records and practice progress keep their own shapes.
// @ts-expect-error a reward result has no place for practice-only fields
const r: { label: "practice" } = rewardProgress(BEGINNER_MISSIONS[0], [standard], "2026-06-15");
// Practice progress is labelled and has no completion flag.
// @ts-expect-error practice progress has no done flag
practiceProgress(BEGINNER_MISSIONS[0], [practice], "2026-06-15").done;

export { r };
