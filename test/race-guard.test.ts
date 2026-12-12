// Tests for the safety guard of supabase/verification/concurrency/rewards_race_verify.sh.
//
// That script COMMITS rows and switches rewards on, so it must only ever run on a throwaway LOCAL PostgreSQL.
// These tests prove, WITHOUT any database or network, that:
//   * only exactly localhost / 127.0.0.1 / ::1 / a validated local Unix socket directory are accepted;
//   * deceptive hostnames (localhost.example.com, 127.0.0.1.example.com, localhost@evil.com ...), Supabase URLs and
//     poolers, malformed strings and ambiguous formats are refused;
//   * the guard runs before EVERY psql call (a fake psql on PATH is never reached on refusal);
//   * there is no override.
// Requires bash (always present on CI). Unix-socket and fake-psql cases are skipped on Windows with a visible reason.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
// Repo-relative paths (cwd = repo root) so Git Bash / WSL on Windows never has to translate a C:\\ path.
const GUARD_REL = "supabase/verification/concurrency/local_db_guard.sh";
const RACE_REL = "supabase/verification/concurrency/rewards_race_verify.sh";
const GUARD = join(root, GUARD_REL);
const RACE = join(root, RACE_REL);
const STAGING = "plecvvlwqvduzvwzigym";
const PRODUCTION = "tdekxvvexuocbtjuxydz";

const hasBash = spawnSync("bash", ["--version"], { encoding: "utf8" }).status === 0;
const win = process.platform === "win32";
const onCi = process.env.GITHUB_ACTIONS === "true" || process.env.CI === "true";
// On CI a missing bash must FAIL, never silently skip.
const skipBash = hasBash || onCi ? false : "bash not found: the guard tests need bash (they always run in GitHub Actions)";
const skipUnix = skipBash || (win ? "Unix sockets / fake psql are not testable on Windows (they run in GitHub Actions)" : false);

type R = { status: number | null; stdout: string; stderr: string };

/** Calls assert_local_database_url directly (no psql, no database). */
function guard(url: string, env: Record<string, string> = {}): R {
  return spawnSync("bash", ["-c", 'source "$1"; assert_local_database_url "$2"', "_", GUARD_REL, url], {
    cwd: root,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", ...env },
  });
}
const accepts = (url: string, env?: Record<string, string>) => {
  const r = guard(url, env);
  assert.equal(r.status, 0, `should ACCEPT ${url}\n${r.stderr}`);
};
const refuses = (url: string, env?: Record<string, string>, why?: RegExp) => {
  const r = guard(url, env);
  assert.equal(r.status, 2, `should REFUSE ${JSON.stringify(url)} (got ${r.status})`);
  assert.match(r.stderr, /^REFUSED: /m, url);
  assert.equal(r.stdout, "");
  if (why) assert.match(r.stderr, why, url);
};

// ---------------------------------------------------------------------------------------------------------------
test("guard: accepts exactly localhost, 127.0.0.1 and ::1", { skip: skipBash }, () => {
  accepts("postgresql://u@localhost/db");
  accepts("postgres://localhost:5432/db");
  accepts("postgresql://postgres:pw@127.0.0.1:54322/postgres");
  accepts("postgresql://u@[::1]/db");
  accepts("postgresql://u@[::1]:5433/db");
  accepts("postgresql://localhost/db?sslmode=disable&connect_timeout=5");
});

test("guard: deceptive hostnames are refused (suffixes, userinfo tricks, case, trailing dot, lookalike IPs)", { skip: skipBash }, () => {
  for (const url of [
    "postgresql://u@localhost.example.com/db",
    "postgresql://u@127.0.0.1.example.com/db",
    "postgresql://localhost.evil.net/db",
    "postgresql://127.0.0.1.nip.io/db",
    "postgresql://u@notlocalhost/db",
    "postgresql://u@localhost-evil.com/db",
    "postgresql://localhost@evil.com/db", // the host is evil.com; "localhost" is only the user name
    "postgresql://127.0.0.1@evil.com/db",
    "postgresql://u@localhost@evil.com/db", // two @
    "postgresql://u@127.0.0.1@db.example.com/db",
    "postgresql://u@LOCALHOST/db",
    "postgresql://u@localhost./db",
    "postgresql://u@127.0.0.1./db",
    "postgresql://u@127.0.0.2/db",
    "postgresql://u@0.0.0.0/db",
    "postgresql://u@[::ffff:127.0.0.1]/db",
    "postgresql://u@[::2]/db",
    "postgresql://u@[::1]x/db",
    "postgresql://u@[::1/db",
    "postgresql://u@::1/db", // unbracketed IPv6 is ambiguous with host:port
  ]) refuses(url);
  refuses("postgresql://u@localhost.example.com/db", {}, /not local/);
  refuses("postgresql://localhost@evil.com/db", {}, /not local/);
});

test("guard: Supabase projects, hosts and poolers are refused outright", { skip: skipBash }, () => {
  for (const url of [
    `postgresql://postgres@db.${STAGING}.supabase.co:5432/postgres`,
    `postgresql://postgres@db.${PRODUCTION}.supabase.co:5432/postgres`,
    `postgresql://postgres.${STAGING}@aws-0-ap-south-1.pooler.supabase.com:6543/postgres`,
    `postgresql://postgres.${PRODUCTION}@aws-0-ap-south-1.pooler.supabase.com:5432/postgres`,
    "postgresql://u@aws-0-eu.pooler.example.com/db",
    `postgresql://localhost/db?application_name=${STAGING}`, // even a "local" URL that merely names a project
    `postgresql://localhost/db?application_name=${PRODUCTION}`,
  ]) refuses(url, {}, /Supabase/);
});

test("guard: malformed and ambiguous connection strings are refused", { skip: skipBash }, () => {
  for (const url of [
    "",
    "localhost",
    "https://localhost/db",
    "postgresql:/localhost/db",
    "postgresql:localhost/db",
    "POSTGRESQL://localhost/db",
    "host=localhost dbname=db", // keyword/value form
    "host=localhost",
    "dbname=db host=127.0.0.1",
    "host=/tmp dbname=db",
    "postgresql://localhost", // no database name
    "postgresql://localhost/",
    "postgresql://localhost/db/extra",
    "postgresql://localhost:/db",
    "postgresql://localhost:99999x/db",
    "postgresql://:5432/db", // no host at all
    "postgresql:///db", // no host: would fall back to ambient PGHOST / default socket
    "postgresql:///db?user=postgres",
    "postgresql://localhost,evil.com/db", // multi-host
    "postgresql://localhost%2eexample.com/db", // percent-encoding hides the real host
    "postgresql://%6cocalhost/db",
    "postgresql://localhost/db#frag",
    "postgresql://localhost/db with space",
    "postgresql://localhost\\@evil.com/db",
    "postgresql://localhost/db'",
    "postgresql://localhost/db\nhost=evil.com",
    "postgresql://localhost/db??a=b",
  ]) refuses(url);
});

test("guard: query parameters that can redirect the connection, and duplicates, are refused", { skip: skipBash }, () => {
  for (const url of [
    "postgresql://localhost/db?hostaddr=8.8.8.8", // connects to that address regardless of the host name
    "postgresql://localhost/db?host=evil.com", // host given twice
    "postgresql://localhost/db?host=127.0.0.1",
    "postgresql://localhost/db?service=x",
    "postgresql://localhost/db?options=-c",
    "postgresql://localhost/db?dbname=other",
    "postgresql://localhost/db?user=a&user=b",
    "postgresql://localhost/db?port=1&port=2",
    "postgresql://localhost:5432/db?port=5432",
    "postgresql://localhost/db?x",
  ]) refuses(url);
});

test("guard: ambient libpq variables that could redirect the connection are refused", { skip: skipBash }, () => {
  accepts("postgresql://u@localhost/db");
  for (const v of ["PGHOST", "PGHOSTADDR", "PGSERVICE", "PGSERVICEFILE"]) {
    refuses("postgresql://u@localhost/db", { [v]: "evil.example.com" }, new RegExp(v));
  }
});

// ---- Unix sockets ---------------------------------------------------------------------------------------------
const cleanups: Array<() => void> = [];
after(() => cleanups.forEach((f) => f()));

function socketDir(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "fa-sock-"));
  const server: Server = createServer();
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(join(dir, ".s.PGSQL.5432"), () => {
      cleanups.push(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
      resolve(dir);
    });
  });
}

test("guard: a Unix socket directory is accepted only when it is a plain local path that really holds a socket", { skip: skipUnix }, async () => {
  const dir = await socketDir();
  accepts(`postgresql:///fa?host=${dir}&user=postgres`);
  accepts(`postgresql:///fa?host=${dir}&port=5432`);

  // refused: wrong port, nothing there, relative, traversal, double slash, abstract, a plain dir, a regular file
  refuses(`postgresql:///fa?host=${dir}&port=6000`);
  refuses("postgresql:///fa?host=/nonexistent/dir/for/sure");
  refuses("postgresql:///fa?host=relative/dir");
  refuses(`postgresql:///fa?host=${dir}/../${dir.split("/").pop()}`);
  refuses(`postgresql:///fa?host=${dir}//`);
  refuses("postgresql:///fa?host=@abstract");
  refuses("postgresql:///fa?host=/tmp"); // exists, but holds no PostgreSQL socket

  const fake = mkdtempSync(join(tmpdir(), "fa-notsock-"));
  cleanups.push(() => rmSync(fake, { recursive: true, force: true }));
  writeFileSync(join(fake, ".s.PGSQL.5432"), "not a socket"); // a regular file with the right name
  refuses(`postgresql:///fa?host=${fake}`);

  // ambiguous: a socket dir together with a TCP host
  refuses(`postgresql://localhost/fa?host=${dir}`);
});

// ---- The guard really runs before every connection --------------------------------------------------------------
/** A fake psql that only records that it was reached. */
function fakePsql(): { bin: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), "fa-fakepsql-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "calls.log");
  mkdirSync(join(dir, "bin"));
  const bin = join(dir, "bin");
  writeFileSync(join(bin, "psql"), `#!/bin/sh\necho "$1" >> "${log}"\nexit 0\n`);
  chmodSync(join(bin, "psql"), 0o755);
  return { bin, log };
}
const runRace = (url: string | undefined, bin: string, extra: Record<string, string> = {}, mode = "committed"): R =>
  spawnSync("bash", [RACE_REL, mode], {
    cwd: root,
    encoding: "utf8",
    env: { PATH: `${bin}:${process.env.PATH ?? ""}`, ...(url === undefined ? {} : { DATABASE_URL: url }), ...extra },
  });

test("race script: every refused target exits 2 and psql is NEVER reached", { skip: skipUnix }, () => {
  const { bin, log } = fakePsql();
  const bad: Array<[string | undefined, Record<string, string>?]> = [
    [undefined],
    [""],
    ["postgresql://u@localhost.example.com/db"],
    ["postgresql://u@127.0.0.1.example.com/db"],
    ["postgresql://localhost@evil.com/db"],
    [`postgresql://postgres@db.${STAGING}.supabase.co:5432/postgres`],
    [`postgresql://postgres@db.${PRODUCTION}.supabase.co:5432/postgres`],
    [`postgresql://postgres.${STAGING}@aws-0-ap-south-1.pooler.supabase.com:6543/postgres`],
    ["host=localhost dbname=db"],
    ["postgresql://localhost/db?hostaddr=8.8.8.8"],
    ["postgresql:///db"],
    ["postgresql://u@localhost/db", { PGHOST: "evil.example.com" }],
  ];
  for (const [url, extra] of bad) {
    const r = runRace(url, bin, extra);
    assert.equal(r.status, 2, `${url}: ${r.stderr}`);
    assert.match(r.stderr, /REFUSED/, String(url));
  }
  // a bad mode is also rejected before any connection
  assert.equal(runRace("postgresql://u@localhost/db", bin, {}, "bogus").status, 2);
  assert.equal(existsSync(log), false, "psql must never have been invoked for any refused target");
});

test("race script: a valid local target passes the guard and only then reaches psql", { skip: skipUnix }, () => {
  const { bin, log } = fakePsql();
  const url = "postgresql://u@localhost/db";
  const r = runRace(url, bin);
  // the fake psql returns no row for the reward switch, so the script stops right after its first read (exit 1, not 2)
  assert.equal(r.status, 1, r.stderr);
  assert.doesNotMatch(r.stderr, /REFUSED/);
  assert.match(r.stderr, /reward_settings must hold exactly one boolean row/);
  const calls = readFileSync(log, "utf8").trim().split("\n");
  assert.deepEqual(calls, [url], "exactly one connection, to exactly the validated URL, and nothing after the failed read");
});

test("race script: the guard file is mandatory (missing guard = refuse, no psql)", { skip: skipUnix }, () => {
  const { bin, log } = fakePsql();
  const dir = mkdtempSync(join(tmpdir(), "fa-noguard-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "rewards_race_verify.sh"), readFileSync(RACE, "utf8")); // copy WITHOUT local_db_guard.sh
  const r = spawnSync("bash", [join(dir, "rewards_race_verify.sh")], {
    encoding: "utf8",
    env: { PATH: `${bin}:${process.env.PATH ?? ""}`, DATABASE_URL: "postgresql://u@localhost/db" },
  });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /REFUSED/);
  assert.equal(existsSync(log), false);
});

// ---- Static structure ----------------------------------------------------------------------------------------
const code = (s: string) => s.replace(/^\s*#.*$/gm, "");

test("race script: psql appears exactly once (inside the guarded db() wrapper), after the guard", () => {
  const sh = readFileSync(RACE, "utf8");
  const body = code(sh);
  const psqlUses = body.match(/\bpsql\b/g) ?? [];
  assert.equal(psqlUses.length, 1, "psql may only be invoked from the db() wrapper");

  const wrapper = body.match(/db\(\) \{([\s\S]*?)\n\}/);
  assert.ok(wrapper, "db() wrapper must exist");
  const [guardCall, psqlCall] = [wrapper[1].indexOf("assert_local_database_url"), wrapper[1].indexOf("psql")];
  assert.ok(guardCall >= 0 && psqlCall > guardCall, "db() must call the guard before psql, every time");

  const wrapperAt = body.indexOf("db() {");
  const firstGuard = body.indexOf("assert_local_database_url");
  const firstDbCall = body.search(/\bdb -/);
  assert.ok(sh.includes("SAFETY GUARD"));
  assert.ok(firstGuard > 0 && firstGuard < wrapperAt, "the guard must run before the wrapper is even defined");
  assert.ok(firstDbCall > wrapperAt, "no database call may precede the wrapper");
  assert.match(body, /readonly DATABASE_URL/, "DATABASE_URL must be frozen after validation");
  assert.doesNotMatch(body, /PSQL=\(|"\$\{PSQL\[@\]\}"/, "no unguarded psql command array may exist");
});

test("guard and race script: Supabase refs and an explicit refusal exist, and there is no override or bypass", () => {
  const both = readFileSync(GUARD, "utf8") + readFileSync(RACE, "utf8");
  for (const marker of [PRODUCTION, STAGING, "supabase.co", "pooler", "REFUSED"]) assert.ok(both.includes(marker), marker);
  const c = code(both);
  assert.doesNotMatch(c, /ALLOW|OVERRIDE|FORCE|BYPASS|SKIP_GUARD|UNSAFE|I_KNOW/i, "no override words in code");
  // the old loose patterns must be gone
  for (const loose of ["*@localhost*", "*@127.0.0.1*", "*//localhost*", "*//127.0.0.1*", "*host=/*"]) {
    assert.ok(!c.includes(loose), `loose pattern ${loose} must not return`);
  }
});

test("race script: the rewards switch is restored with valid SQL (psql prints t/f, not true/false)", () => {
  const body = code(readFileSync(RACE, "utf8"));
  assert.match(body, /t\) PREV=true/);
  assert.match(body, /f\) PREV=false/);
  assert.doesNotMatch(body, /PREV="\$\(db -tA/, "the raw t/f value must never be spliced into SQL");
});

test("run_local.sh: verifier failures cannot be masked by `|| true` after a pipeline", () => {
  const sh = code(readFileSync(join(root, "supabase/verification/local/run_local.sh"), "utf8"));
  assert.doesNotMatch(sh, /PIPESTATUS/, "PIPESTATUS after `|| true` always reads 0 under pipefail");
  assert.match(sh, /rc=\$\?/, "exit codes are captured directly");
  assert.match(sh, /rewards_race_verify\.sh/);
  assert.match(sh, /unset PGHOST PGHOSTADDR PGSERVICE PGSERVICEFILE/, "ambient libpq redirection variables are cleared");
  assert.doesNotMatch(sh, /DATABASE_URL="[^"]*(supabase|pooler)/i);
});
