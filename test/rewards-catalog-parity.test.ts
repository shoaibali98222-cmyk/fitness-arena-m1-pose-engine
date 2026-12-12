// The server (SQL) and the TypeScript game rules must describe the same catalog. If someone changes one side,
// these tests fail until the other follows. They also pin the "ships switched off" decision.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ACHIEVEMENTS, BEGINNER_MISSIONS, REWARD_GATE, WEEKLY_CHALLENGES, XP_PER_REP, addDays, dailyMissions, isGateOpen } from "../game/index.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const migration = readFileSync(root + "supabase/migrations/20261211000100_standard_rewards.sql", "utf8");
const verifier = readFileSync(root + "supabase/verification/standard_rewards_verify.sql", "utf8");

function rows(table: string): string[][] {
  const m = migration.match(new RegExp(`INSERT INTO public\\.${table}[^;]*?VALUES\\s*([\\s\\S]*?);`));
  assert.ok(m, `seed for ${table} not found`);
  return [...m[1].matchAll(/\(([^)]*)\)/g)].map((r) => r[1].split(",").map((c) => c.trim().replace(/^'|'$/g, "")));
}

test("mission catalog: SQL seed equals game/ (ids, targets, XP)", () => {
  const daily = new Map<string, { target: number; xp: number }>();
  for (let i = 0; i < 120; i++) for (const t of dailyMissions(addDays("2026-01-01", i))) daily.set(t.id, { target: t.target, xp: t.xpReward });
  const ts = new Map<string, { target: number; xp: number }>(daily);
  for (const d of [...BEGINNER_MISSIONS, ...WEEKLY_CHALLENGES]) ts.set(d.id, { target: d.target, xp: d.xpReward });

  const sql = new Map(rows("reward_mission_defs").map(([id, , target, xp]) => [id, { target: Number(target), xp: Number(xp) }]));
  assert.deepEqual([...sql.keys()].sort(), [...ts.keys()].sort());
  for (const [id, v] of ts) assert.deepEqual(sql.get(id), v, id);
});

test("achievement catalog: SQL seed equals game/ (ids, metrics, targets)", () => {
  const sql = rows("reward_achievement_defs").map(([id, metric, target]) => ({ id, metric, target: Number(target) }));
  const ts = ACHIEVEMENTS.map((a) => ({ id: a.id, metric: a.metric, target: a.target }));
  assert.deepEqual(sql.sort((a, b) => a.id.localeCompare(b.id)), ts.sort((a, b) => a.id.localeCompare(b.id)));
});

test("XP per rep: the SQL constant equals game/levels.ts", () => {
  assert.equal(XP_PER_REP, 5);
  assert.match(migration, /xp_per_rep constant integer := 5;/);
});

test("daily rotation: the sample table inside the SQL verifier equals dailyMissions() (not stale)", () => {
  const block = verifier.match(/FROM \(VALUES\s*([\s\S]*?)\s*\) AS e\(d, vol, st\)/);
  assert.ok(block);
  const sample = [...block[1].matchAll(/\('([\d-]+)', '([^']+)', '([^']+)'\)/g)];
  assert.ok(sample.length >= 50);
  for (const [, day, vol, set] of sample) {
    const [v, s] = dailyMissions(day);
    assert.deepEqual([v.id, s.id], [vol, set], day);
  }
});

test("rewards ship switched OFF: no statement enables them, the local gate stays closed", () => {
  assert.match(migration, /rewards_enabled boolean\s+NOT NULL DEFAULT false/);
  assert.doesNotMatch(migration.replace(/--.*$/gm, ""), /rewards_enabled\s*=\s*true/i);
  assert.equal(isGateOpen(REWARD_GATE), false, "the client-side local gate must stay closed: local records are never validated");
});
