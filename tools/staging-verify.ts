/**
 * Prints the READ-ONLY Staging verification SQL so you can paste it into the Staging SQL Editor.
 *
 *   node tools/staging-verify.ts print --project=plecvvlwqvduzvwzigym
 *
 * This tool NEVER connects to anything. It does not use the Supabase CLI, the Management API, `--linked`, or any
 * credential. It only (1) refuses unless the target is exactly the Staging project reference, (2) refuses if any
 * common environment variable mentions the Production reference, (3) statically proves that the SQL file is a
 * single read-only SELECT, and (4) writes the SQL to stdout. Messages go to stderr so `| clip` copies only SQL.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

export const STAGING_REF = "plecvvlwqvduzvwzigym";
export const PRODUCTION_REF = "tdekxvvexuocbtjuxydz";
const SQL_PATH = fileURLToPath(new URL("../supabase/verification/standard_rewards_staging_readonly.sql", import.meta.url));
const LINK_FILE = fileURLToPath(new URL("../supabase/.temp/project-ref", import.meta.url));
const ENV_NAMES = ["SUPABASE_PROJECT_REF", "SUPABASE_PROJECT_ID", "SUPABASE_DB_URL", "DATABASE_URL", "VITE_SUPABASE_URL"];

export type Refusal = { ok: false; reason: string };
export type Ok = { ok: true };

/** The only accepted target is the Staging reference. Anything else, including Production or nothing, is refused. */
export function checkTarget(project: string | undefined, env: Record<string, string | undefined> = {}): Ok | Refusal {
  if (!project) return { ok: false, reason: `REFUSED: pass --project=${STAGING_REF}. Nothing was printed.` };
  if (project === PRODUCTION_REF) return { ok: false, reason: "REFUSED: that is the PRODUCTION project reference. This workflow only targets Staging." };
  if (project !== STAGING_REF) return { ok: false, reason: `REFUSED: unknown project reference. Only ${STAGING_REF} (Staging) is allowed.` };
  for (const name of ENV_NAMES) {
    if ((env[name] ?? "").includes(PRODUCTION_REF)) {
      return { ok: false, reason: `REFUSED: environment variable ${name} mentions the PRODUCTION project. Clear it in this window (for example: set ${name}=) and retry.` };
    }
  }
  return { ok: true };
}

/** Removes -- comments, then single-quoted and dollar-quoted literal bodies, leaving only executable SQL structure. */
function structure(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, "")
    .replace(/\$q\$[\s\S]*?\$q\$/g, "$q$ $q$")
    .replace(/'(?:[^']|'')*'/g, "''");
}

const FORBIDDEN = /\b(insert|update|delete|alter|create|drop|grant|revoke|truncate|set|reset|begin|start|commit|rollback|savepoint|call|do|copy|vacuum|reindex|cluster|lock|merge|execute|prepare|listen|notify|refresh|comment|import|declare|fetch|load|discard|security)\b/i;
const FORBIDDEN_FN = /\b(pg_advisory\w*|set_config|nextval|setval|lo_\w+|dblink\w*|pg_terminate_backend|pg_cancel_backend|pg_reload_conf)\b/i;

/** Throws unless the SQL is exactly one read-only SELECT (WITH ... SELECT) that cannot change anything. */
export function assertReadOnlySql(sql: string): void {
  const code = structure(sql).trim();
  if (!/^(with|select)\b/i.test(code)) throw new Error("must start with WITH or SELECT");
  if (!/;\s*$/.test(code) || code.slice(0, -1).includes(";")) throw new Error("must be exactly one statement");
  const bad = code.match(FORBIDDEN) ?? code.match(FORBIDDEN_FN);
  if (bad) throw new Error(`forbidden keyword outside a string literal: ${bad[0]}`);

  // query_to_xml() executes the text it is given, so every call must receive a direct SELECT literal, and that literal
  // must itself be read-only.
  const calls = sql.replace(/--[^\n]*/g, "").match(/query_to_xml\(/gi) ?? [];
  const literal = [...sql.replace(/--[^\n]*/g, "").matchAll(/query_to_xml\(\s*(\$q\$([\s\S]*?)\$q\$|'((?:[^']|'')*)')\s*,/gi)];
  if (literal.length !== calls.length) throw new Error("query_to_xml() must be called with a direct string literal");
  for (const m of literal) {
    const body = (m[2] ?? m[3] ?? "").replace(/'(?:[^']|'')*'/g, "''");
    if (!/^\s*select\b/i.test(body)) throw new Error("query_to_xml() literal must start with SELECT");
    if (FORBIDDEN.test(body) || FORBIDDEN_FN.test(body) || body.includes(";")) throw new Error("query_to_xml() literal is not read-only");
  }
}

export function loadSql(): string {
  const sql = readFileSync(SQL_PATH, "utf8");
  assertReadOnlySql(sql);
  return sql;
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  const project = rest.find((a) => a.startsWith("--project="))?.slice("--project=".length);
  if (command !== "print") {
    console.error(`usage: node tools/staging-verify.ts print --project=${STAGING_REF}`);
    return 2;
  }
  const target = checkTarget(project, process.env);
  if (!target.ok) { console.error(target.reason); return 2; }
  let sql: string;
  try { sql = loadSql(); } catch (e) { console.error(`REFUSED: the SQL file failed the read-only check: ${(e as Error).message}`); return 2; }

  if (existsSync(LINK_FILE) && readFileSync(LINK_FILE, "utf8").trim() === PRODUCTION_REF) {
    console.error("NOTE: supabase/.temp/project-ref links the Supabase CLI to PRODUCTION. This tool ignores that link and never runs the CLI.");
    console.error("      Do not run any `supabase ... --linked` command in this repository.");
  }
  console.error(`Read-only SQL for STAGING (${STAGING_REF}) written to stdout. Paste it into:`);
  console.error(`  https://supabase.com/dashboard/project/${STAGING_REF}/sql/new`);
  console.error("It is one SELECT statement. It changes nothing and never enables rewards.");
  process.stdout.write(sql);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
