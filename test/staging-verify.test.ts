// Safety tests for the Staging verification workflow. They run everywhere (including Windows) and prove, without
// touching any database, that the workflow can only target Staging, only reads, and cannot enable rewards.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ACHIEVEMENTS, BEGINNER_MISSIONS, WEEKLY_CHALLENGES, addDays, dailyMissions } from "../game/index.ts";
import { PRODUCTION_REF, STAGING_REF, assertReadOnlySql, checkTarget, loadSql } from "../tools/staging-verify.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (p: string) => readFileSync(root + p, "utf8");
const readonlySql = read("supabase/verification/standard_rewards_staging_readonly.sql");
const cli = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, ["tools/staging-verify.ts", ...args], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...env } });

test("project references are the agreed ones and distinct", () => {
  assert.equal(STAGING_REF, "plecvvlwqvduzvwzigym");
  assert.equal(PRODUCTION_REF, "tdekxvvexuocbtjuxydz");
});

test("target guard: only the Staging reference is accepted", () => {
  assert.deepEqual(checkTarget(STAGING_REF, {}), { ok: true });
  for (const bad of [undefined, "", PRODUCTION_REF, "someotherprojectref", STAGING_REF + "x"]) {
    assert.equal(checkTarget(bad, {}).ok, false, String(bad));
  }
  for (const name of ["DATABASE_URL", "SUPABASE_PROJECT_REF", "SUPABASE_DB_URL", "VITE_SUPABASE_URL", "SUPABASE_PROJECT_ID"]) {
    const r = checkTarget(STAGING_REF, { [name]: `postgresql://x@db.${PRODUCTION_REF}.supabase.co/postgres` });
    assert.equal(r.ok, false, `${name} naming Production must refuse`);
  }
});

test("CLI: refuses Production, unknown and missing targets, printing no SQL", () => {
  for (const args of [["print", `--project=${PRODUCTION_REF}`], ["print", "--project=abc"], ["print"], []]) {
    const r = cli(args);
    assert.equal(r.status, 2, args.join(" "));
    assert.equal(r.stdout, "", "nothing may be printed on refusal");
  }
  const env = cli(["print", `--project=${STAGING_REF}`], { DATABASE_URL: `postgresql://x@db.${PRODUCTION_REF}.supabase.co/postgres` });
  assert.equal(env.status, 2);
  assert.equal(env.stdout, "");
});

test("CLI: for Staging it prints exactly the read-only SQL file and nothing else on stdout", () => {
  const r = cli(["print", `--project=${STAGING_REF}`]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, readonlySql);
  assert.match(r.stderr, new RegExp(STAGING_REF));
});

test("read-only proof: the real SQL file is one SELECT with no writes, and the checker rejects anything else", () => {
  assert.doesNotThrow(() => loadSql());
  const bad: Array<[string, string]> = [
    ["insert", "WITH a AS (SELECT 1) INSERT INTO t SELECT * FROM a;"],
    ["update", "SELECT 1; UPDATE public.reward_settings SET rewards_enabled = true;"],
    ["enable via cte", "WITH u AS (UPDATE public.reward_settings SET rewards_enabled = true RETURNING 1) SELECT * FROM u;"],
    ["begin", "BEGIN; SELECT 1;"],
    ["two statements", "SELECT 1; SELECT 2;"],
    ["set", "SELECT 1 FROM x WHERE set_config('a','b',false) IS NOT NULL;"],
    ["advisory lock", "SELECT pg_advisory_lock(1);"],
    ["no semicolon", "SELECT 1"],
    ["dynamic query_to_xml", "SELECT query_to_xml('SELECT 1' || 'x', false, true, '');"],
    ["write inside query_to_xml", "SELECT query_to_xml($q$DELETE FROM public.workout_rewards$q$, false, true, '');"],
    ["write hidden in query_to_xml select", "SELECT query_to_xml($q$SELECT 1; UPDATE a SET b = 1$q$, false, true, '');"],
    ["function call as target", "SELECT public.backfill_standard_rewards();".replace("public.backfill_standard_rewards()", "pg_terminate_backend(1)")],
  ];
  for (const [name, sql] of bad) assert.throws(() => assertReadOnlySql(sql), Error, name);
  assert.doesNotThrow(() => assertReadOnlySql("SELECT 1;"));
});

test("the read-only SQL never mentions enabling, and its header names Staging and forbids Production", () => {
  const code = readonlySql.replace(/--[^\n]*/g, "");
  assert.doesNotMatch(code, /rewards_enabled\s*=\s*true/i);
  assert.match(readonlySql, /TARGET PROJECT : plecvvlwqvduzvwzigym/);
  assert.match(readonlySql, /NEVER RUN ON\s+: tdekxvvexuocbtjuxydz/);
  assert.match(readonlySql, /S7\.2', \(SELECT switch FROM q\) = 'false'/, "the check that the gate is closed must be present");
});

test("the read-only SQL's catalog, XP and rotation expectations equal the app's game rules", () => {
  const missionLit = readonlySql.match(/\(SELECT missions FROM q\) = '([^']+)'/)![1];
  const achLit = readonlySql.match(/\(SELECT achievements FROM q\) = '([^']+)'/)![1];
  const family: Record<string, string> = { "daily-sessions-2": "daily_sessions", "beginner-first-workout": "onboarding", "beginner-two-days": "week_active_days", "weekly-active-3": "week_active_days", "weekly-active-5": "week_active_days", "weekly-streak-7": "run_streak" };
  const sortOf: Record<string, number> = { "weekly-active-3": 1, "weekly-active-5": 2 };
  const defs = new Map<string, string>();
  for (let i = 0; i < 120; i++) dailyMissions(addDays("2026-01-01", i)).forEach((m) => defs.set(m.id, `${m.id}:${m.id.startsWith("daily-reps") ? "daily_volume" : m.id.startsWith("daily-set") ? "daily_set" : "daily_sessions"}:${m.target}:${m.xpReward}:${m.id.startsWith("daily-sessions") ? 0 : [20, 25, 30].includes(m.target) && m.id.startsWith("daily-reps") ? [20, 25, 30].indexOf(m.target) : [10, 12, 15].indexOf(m.target)}`));
  for (const d of [...BEGINNER_MISSIONS, ...WEEKLY_CHALLENGES]) defs.set(d.id, `${d.id}:${family[d.id]}:${d.target}:${d.xpReward}:${sortOf[d.id] ?? 0}`);
  assert.equal(missionLit, [...defs.values()].sort((a, b) => (a.split(":")[0] < b.split(":")[0] ? -1 : 1)).join(","));
  assert.equal(achLit, ACHIEVEMENTS.map((a) => `${a.id}:${a.metric}:${a.target}`).sort((a, b) => (a.split(":")[0] < b.split(":")[0] ? -1 : 1)).join(","));
  const rows = [...readonlySql.matchAll(/\('([\d-]+)', '([^']+)', '([^']+)'\)/g)];
  assert.ok(rows.length >= 50);
  for (const [, day, vol, set] of rows) assert.deepEqual(dailyMissions(day).slice(0, 2).map((m) => m.id), [vol, set], day);
});

test("the committed-data race script is hard-wired to refuse anything but a local throwaway database", () => {
  // The parsing guard lives in local_db_guard.sh (fully covered by test/race-guard.test.ts); here we keep the original
  // structural checks: guard before the first database call, Supabase refs refused, no override.
  const sh = read("supabase/verification/concurrency/rewards_race_verify.sh");
  const guardSh = read("supabase/verification/concurrency/local_db_guard.sh");
  const guard = sh.indexOf("SAFETY GUARD");
  const firstPsql = sh.indexOf("psql \"$DATABASE_URL\"");
  assert.ok(guard > 0 && firstPsql > guard, "the guard must come before the first psql use");
  assert.ok(sh.indexOf("assert_local_database_url") < firstPsql, "the guard must be called before the first psql use");
  for (const marker of [PRODUCTION_REF, STAGING_REF, "supabase.co", "pooler", "REFUSED"]) assert.ok(guardSh.includes(marker), marker);
  assert.ok(sh.includes("REFUSED"));
  const allCode = (sh + guardSh).replace(/^\s*#.*$/gm, "");
  assert.doesNotMatch(allCode, /ALLOW|OVERRIDE|FORCE/i, "there must be no override in the code");
  const bash = spawnSync("bash", ["--version"], { encoding: "utf8" });
  if (bash.status === 0) {
    for (const url of [`postgresql://u@db.${STAGING_REF}.supabase.co/postgres`, `postgresql://u@db.${PRODUCTION_REF}.supabase.co/postgres`, "postgresql://u@example.com/db", "postgresql://u@localhost.example.com/db", "postgresql://u@127.0.0.1.example.com/db"]) {
      const r = spawnSync("bash", ["supabase/verification/concurrency/rewards_race_verify.sh", "committed"], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH ?? "", DATABASE_URL: url } });
      assert.equal(r.status, 2, url);
      assert.match(r.stderr, /REFUSED/);
    }
  }
});

test("GitHub workflow: throwaway PostgreSQL only, no secrets, no Supabase CLI, SQL tests must not skip", () => {
  const wf = read(".github/workflows/rewards-sql.yml");
  assert.match(wf, /run_local\.sh/);
  assert.match(wf, /# skipped 0\$/);
  assert.match(wf, /# fail 0\$/);
  assert.match(wf, /permissions:\s*\n\s*contents: read/);
  const code = wf.replace(/#[^\n]*/g, "");
  assert.doesNotMatch(code, /secrets\.|SUPABASE_|DATABASE_URL|--linked|supabase (link|db|login|projects)|db push|npx supabase/i);
  assert.doesNotMatch(code, new RegExp(`${PRODUCTION_REF}|${STAGING_REF}`), "the workflow needs no project reference at all");
});

test("no npm script or tool can run linked Supabase CLI commands or push migrations", () => {
  const scripts = JSON.parse(read("package.json")).scripts as Record<string, string>;
  for (const [name, cmd] of Object.entries(scripts)) assert.doesNotMatch(cmd, /--linked|supabase (link|db|login|projects)|db push|migration up/i, name);
  assert.equal(scripts["verify:staging"], `node tools/staging-verify.ts print --project=${STAGING_REF}`);
  assert.equal(scripts["verify:sql"], "bash supabase/verification/local/run_local.sh");
});
