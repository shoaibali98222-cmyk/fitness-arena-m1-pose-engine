import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (p: string) => readFileSync(join(root, p), "utf8");
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const ACCOUNT_FILES = [
  "app/src/pages/Account.tsx",
  "app/src/components/account/AccountParts.tsx",
  "app/src/components/account/AuthForms.tsx",
  "app/src/components/account/SignedInPanel.tsx",
  "app/src/auth/accountView.ts",
  "app/src/auth/authRedirect.ts",
  "app/src/auth/useProfile.ts",
];

test("there is still exactly one Supabase client, created in supabaseClient.ts", () => {
  const users = walk(join(root, "app/src"))
    .filter((f) => /\.(ts|tsx)$/.test(f) && /\bcreateClient\s*\(/.test(readFileSync(f, "utf8")))
    .map((f) => relative(root, f).replaceAll("\\", "/"));
  assert.deepEqual(users, ["app/src/auth/supabaseClient.ts"]);
});

test("the account page is a route outside the main navigation", () => {
  const app = read("app/src/App.tsx");
  assert.match(app, /\{ path: ACCOUNT_PATH, element: <Account \/> \}/);
  assert.match(app, /NAV_ITEMS\.map/);
});

test("the shell keeps five bottom tabs and adds account links beside them", () => {
  const shell = read("app/src/components/AppShell.tsx");
  assert.match(shell, /grid-cols-5/);
  assert.doesNotMatch(shell, /grid-cols-6/);
  assert.match(shell, /SidebarAccountLink/);
  assert.match(shell, /MobileAccountLink/);
});

test("the sign-up confirmation link is sent back to /account", () => {
  const provider = code("app/src/auth/AuthProvider.tsx");
  assert.match(provider, /emailRedirectTo:\s*confirmationRedirectUrl\(window\.location\.origin\) \?\? undefined/);
});

test("account code never logs, never writes to browser storage, and never names privileged credentials", () => {
  for (const f of ACCOUNT_FILES) {
    const src = code(f);
    assert.doesNotMatch(src, /\bconsole\./, f);
    assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB/, f);
    assert.doesNotMatch(src, /service_role|SECRET|SERVICE_ROLE/i, f);
  }
});

test("account code does not touch workouts, missions, rankings data or progression", () => {
  for (const f of ACCOUNT_FILES) {
    const imports = [...read(f).matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
    for (const spec of imports) {
      assert.ok(!/\/(workout|missions|game|data)\//.test(spec), `${f} imports ${spec}`);
      if (/rankings/.test(spec)) assert.match(spec, /components\/rankings\/SegmentedControl\.tsx$/, `${f} imports ${spec}`);
    }
  }
});

test("the profile hook only reads: no insert, update, upsert or delete", () => {
  const src = code("app/src/auth/useProfile.ts");
  assert.match(src, /\.from\("profiles"\)\s*\.select\("display_name"\)/);
  assert.doesNotMatch(src, /\.(insert|update|upsert|delete)\(/);
});

test("the account route is registered for deep links and email redirects (SPA fallback)", () => {
  assert.match(read("app/public/_redirects"), /\/\*\s+\/index\.html\s+200/);
});
