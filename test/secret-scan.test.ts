import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describeFindings, scanDirectory, scanText, SECRET_REMEDIATION } from "../tools/secretScan.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

// ---- Fixtures. Every credential here is FAKE and built at run time, so no real-looking key sits in the repo. ----
const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const fakeJwt = (payload: Record<string, unknown>) =>
  `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({ iss: "supabase", ref: "fakeprojectref", ...payload })}.${"S".repeat(43)}`;

const SECRET_KEY = `sb_secret_${"Ab1_-".repeat(6)}`;
const PUBLISHABLE_KEY = `sb_publishable_${"Xy9_-".repeat(6)}`;
const SERVICE_ROLE_JWT = fakeJwt({ role: "service_role", iat: 1700000000, exp: 2000000000 });
const ANON_JWT = fakeJwt({ role: "anon", iat: 1700000000, exp: 2000000000 });

// ---- scanText: positives ----

test("a Supabase secret key is detected", () => {
  assert.deepEqual(scanText(`const k="${SECRET_KEY}";`), [{ kind: "secret_key", count: 1 }]);
});

test("every occurrence is counted, in minified or spaced code", () => {
  const out = scanText(`a("${SECRET_KEY}"),b='${SECRET_KEY}'\n  key: ${SECRET_KEY} `);
  assert.deepEqual(out, [{ kind: "secret_key", count: 3 }]);
});

test("a legacy service_role JWT is detected", () => {
  assert.deepEqual(scanText(`const k="${SERVICE_ROLE_JWT}";`), [{ kind: "service_role_jwt", count: 1 }]);
});

test("the service_role claim is found whatever the payload's key order or extra claims", () => {
  const token = fakeJwt({ aud: "authenticated", exp: 2000000000, role: "service_role", extra: { nested: true } });
  assert.deepEqual(scanText(token), [{ kind: "service_role_jwt", count: 1 }]);
});

test("both kinds in one file are reported separately", () => {
  const out = scanText(`${SECRET_KEY} ${SERVICE_ROLE_JWT} ${ANON_JWT}`);
  assert.deepEqual(out.map((f) => f.kind).sort(), ["secret_key", "service_role_jwt"]);
});

// ---- scanText: negatives (must stay allowed) ----

test("the publishable key remains allowed", () => {
  assert.deepEqual(scanText(`const k="${PUBLISHABLE_KEY}";`), []);
});

test("a legacy anon JWT remains allowed", () => {
  assert.deepEqual(scanText(`const k="${ANON_JWT}";`), []);
});

test("other JWT roles are allowed", () => {
  assert.deepEqual(scanText(fakeJwt({ role: "authenticated" })), []);
  assert.deepEqual(scanText(fakeJwt({ sub: "no role claim at all" })), []);
});

test("the app's own guard text (the bare prefix) does not trip the scanner", () => {
  // This literal is in every build: authConfig.ts refuses keys that start with it.
  assert.deepEqual(scanText(`if(t.startsWith("sb_secret_")||x==="service_role")return 1`), []);
  assert.deepEqual(scanText("sb_secret_ sb_secret_abc"), [], "a prefix or a short placeholder is not a key");
});

test("the real authConfig.ts source and a project URL are clean", () => {
  assert.deepEqual(scanText(readFileSync(path.join(root, "app/src/auth/authConfig.ts"), "utf8")), []);
  assert.deepEqual(scanText('const u="https://abcdefghijklmnop.supabase.co";'), []);
});

test("JWT-shaped text that is not a real token is ignored without throwing", () => {
  assert.deepEqual(scanText("eyJhbGciOi.eyJ!!!notbase64!!!.signature"), []);
  assert.deepEqual(scanText(`eyJ${"a".repeat(20)}.eyJ${"b".repeat(20)}.${"c".repeat(20)}`), []);
  assert.deepEqual(scanText(`${"A".repeat(20)}.${b64url({ role: "service_role" })}.sig12345`), [], "a first part that is not a JSON header is not a token");
});

// ---- scanDirectory ----

function withTempDir(run: (dir: string) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), "secret-scan-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a clean directory (publishable key, anon JWT, binary data) gives no findings", () => {
  withTempDir((dir) => {
    mkdirSync(path.join(dir, "assets"));
    writeFileSync(path.join(dir, "assets/app.js"), `k("${PUBLISHABLE_KEY}");j("${ANON_JWT}");startsWith("sb_secret_")`);
    writeFileSync(path.join(dir, "blob.wasm"), Buffer.from([0, 97, 115, 109, 1, 0, 0, 0, 255, 254, 128, 0]));
    assert.deepEqual(scanDirectory(dir), []);
  });
});

test("secrets are found in nested files of any type, with relative paths", () => {
  withTempDir((dir) => {
    mkdirSync(path.join(dir, "assets"));
    mkdirSync(path.join(dir, "lab/web"), { recursive: true });
    writeFileSync(path.join(dir, "assets/index.js"), `x("${SECRET_KEY}")`);
    writeFileSync(path.join(dir, "assets/index.js.map"), `{"sourcesContent":["${SERVICE_ROLE_JWT}"]}`);
    writeFileSync(path.join(dir, "lab/web/config.json"), `{"k":"${SECRET_KEY}"}`);
    writeFileSync(path.join(dir, "index.html"), "<div id=root></div>");
    const hits = scanDirectory(dir);
    assert.deepEqual(hits.map((h) => h.file), ["assets/index.js", "assets/index.js.map", "lab/web/config.json"]);
    assert.deepEqual(hits[1].findings, [{ kind: "service_role_jwt", count: 1 }]);
  });
});

test("a missing directory is not a crash", () => {
  assert.deepEqual(scanDirectory(path.join(tmpdir(), "definitely-not-here-1234567")), []);
});

// ---- Output never contains the secret ----

test("findings and messages carry only a kind and a count, never any part of the value", () => {
  const text = `${SECRET_KEY} ${SERVICE_ROLE_JWT}`;
  const findings = scanText(text);
  const lines = describeFindings("assets/index.js", findings);
  const everything = JSON.stringify(findings) + lines.join("\n") + SECRET_REMEDIATION;
  const [header, payload, signature] = SERVICE_ROLE_JWT.split(".");
  for (const piece of [SECRET_KEY, SECRET_KEY.slice(0, 20), SECRET_KEY.slice(-12), SERVICE_ROLE_JWT, header, payload, signature]) {
    assert.ok(!everything.includes(piece), "a fragment of the secret leaked into the report");
  }
  assert.match(lines.join("\n"), /assets\/index\.js contains a Supabase secret key .*value not shown/);
  assert.match(lines.join("\n"), /legacy Supabase service_role key/);
});

// ---- The real verifier script, run as the build runs it ----

function fakeBuild(dir: string, extra: Record<string, string> = {}) {
  const files: Record<string, string> = {
    "index.html": '<!doctype html><div id="root"></div><script type="module" src="/assets/app.js"></script><link rel="stylesheet" href="/assets/app.css">',
    "assets/app.js": `console.log("app");const guard=t=>t.startsWith("sb_secret_");const k="${PUBLISHABLE_KEY}";`,
    "assets/app.css": "body{margin:0}",
    "_redirects": "/*    /index.html   200\n",
    "lab/index.html": "<title>camera test</title>",
    "lab/web/src/main.js": "export {}",
    "lab/src/index.js": "export {}",
    ...extra,
  };
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), content);
  }
}

const runVerifier = (dir: string) =>
  spawnSync(process.execPath, [path.join(root, "tools/verify-app-build.ts"), dir], { encoding: "utf8" });

test("verifier: a clean build with a publishable key and the guard text passes", () => {
  withTempDir((dir) => {
    fakeBuild(dir);
    const r = runVerifier(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /App build verified/);
    assert.match(r.stdout, /no secret keys/);
  });
});

test("verifier: a build containing a secret key fails and does not print it", () => {
  withTempDir((dir) => {
    fakeBuild(dir, { "assets/leak.js": `export const k="${SECRET_KEY}";` });
    const r = runVerifier(dir);
    assert.equal(r.status, 1);
    const output = r.stdout + r.stderr;
    assert.match(output, /App build verification FAILED/);
    assert.match(output, /assets\/leak\.js contains a Supabase secret key/);
    assert.match(output, /rotate it in Supabase/);
    assert.ok(!output.includes(SECRET_KEY) && !output.includes(SECRET_KEY.slice(10)), "the secret was printed");
  });
});

test("verifier: a build containing a service_role JWT fails and does not print it", () => {
  withTempDir((dir) => {
    fakeBuild(dir, { "assets/app.js": `const k="${SERVICE_ROLE_JWT}";` });
    const r = runVerifier(dir);
    assert.equal(r.status, 1);
    const output = r.stdout + r.stderr;
    assert.match(output, /assets\/app\.js contains a legacy Supabase service_role key/);
    for (const part of SERVICE_ROLE_JWT.split(".")) assert.ok(!output.includes(part), "part of the JWT was printed");
  });
});

test("verifier: the existing structural checks still fail on their own", () => {
  withTempDir((dir) => {
    fakeBuild(dir);
    rmSync(path.join(dir, "_redirects"));
    const r = runVerifier(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /missing _redirects/);
    assert.doesNotMatch(r.stderr, /contains a|rotate it in Supabase/, "no secret finding when none exists");
  });
});

// ---- .gitignore ----

test(".gitignore protects every .env variant and still allows .env.example, in that order", () => {
  const lines = readFileSync(path.join(root, ".gitignore"), "utf8").split(/\r?\n/).map((l) => l.trim());
  for (const rule of [".env", ".env.*", ".env.*.local", ".env.local"]) assert.ok(lines.includes(rule), `missing ${rule}`);
  const allow = lines.indexOf("!.env.example");
  assert.ok(allow > lines.indexOf(".env.*"), "the .env.example exception must come after .env.*");
  assert.ok(allow > lines.indexOf(".env.*.local"));
});
