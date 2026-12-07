/**
 * Captures the golden fixtures from the CURRENT game code. Run once BEFORE any application change:
 *   node test/golden/capture.ts
 * The regression test then proves that later changes leave these outputs identical.
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildDashboard, dailyMissions } from "../../game/index.ts";
import { GOLDEN_NOW, goldenDays, goldenSnapshot } from "./input.ts";

const dir = fileURLToPath(new URL("./fixtures/", import.meta.url));
mkdirSync(dir, { recursive: true });

const daily = goldenDays().map((day) => ({ day, missions: dailyMissions(day) }));
writeFileSync(dir + "daily-missions.json", JSON.stringify(daily, null, 2) + "\n");

const dashboard = buildDashboard(goldenSnapshot(), GOLDEN_NOW);
writeFileSync(dir + "dashboard.json", JSON.stringify(dashboard, null, 2) + "\n");

console.log(`captured ${daily.length} daily-mission days and one dashboard view`);
