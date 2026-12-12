import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (p: string) => readFileSync(root + p, "utf8");
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const ACCOUNT_DATA_FILES = [
  "app/src/data/remoteProgress.ts",
  "app/src/data/supabaseProgressRepository.ts",
  "app/src/data/dashboardScope.ts",
  "app/src/data/useDashboard.ts",
];

test("account dashboard data code is read-only: no insert, update, upsert or delete", () => {
  for (const f of ACCOUNT_DATA_FILES) {
    assert.doesNotMatch(code(f), /\.(insert|update|upsert|delete)\(/, f);
  }
});

test("account dashboard data never reads or writes browser storage or creates a client", () => {
  for (const f of ACCOUNT_DATA_FILES) {
    const src = code(f);
    assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB/, f);
    assert.doesNotMatch(src, /createClient\s*\(/, f);
    assert.doesNotMatch(src, /service_role|SECRET/i, f);
  }
});

test("the remote repository filters by owner and by accepted status", () => {
  const src = code("app/src/data/supabaseProgressRepository.ts");
  assert.match(src, /\.from\("workout_submissions"\)/);
  assert.match(src, /\.eq\("user_id", this\.userId\)/);
  assert.match(src, /\.eq\("status", "accepted"\)/);
});

test("the Dashboard page keeps signed-out users on the local experience and scopes account data", () => {
  const page = code("app/src/pages/Dashboard.tsx");
  assert.match(page, /localRepository/);
  assert.match(page, /scope: source === "account" \? `u:\$\{userId\}` : source/);
  assert.match(page, /SupabaseProgressRepository/);
  assert.doesNotMatch(page, /localStorage|betaHistory|outbox/i);
});

test("the dashboard does not import Beta history, the outbox or the workout pipeline for account data", () => {
  for (const f of [...ACCOUNT_DATA_FILES, "app/src/pages/Dashboard.tsx"]) {
    const imports = [...code(f).matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
    for (const spec of imports) {
      assert.doesNotMatch(spec, /betaHistory|outbox|workout\//, `${f} imports ${spec}`);
    }
  }
});

test("reward gate stays closed: no accepted rulesets", () => {
  assert.match(read("game/eligibility.ts"), /REWARD_GATE:\s*RewardGate\s*=\s*\{\s*acceptedRulesets:\s*\[\]\s*\}/);
});

test("account mode locks XP, missions and achievements in the view and passes the lock to every affected card", () => {
  const view = code("app/src/components/dashboard/DashboardView.tsx");
  assert.match(view, /rewardsLocked = mode === "account"/);
  assert.match(view, /<MissionsCard[^>]*locked=\{rewardsLocked\}/);
  assert.match(view, /<AchievementsCard[^>]*locked=\{rewardsLocked\}/);
  assert.match(view, /<HeroCard[^>]*showXp=\{!rewardsLocked\}/);
  assert.match(view, /<RecentActivityCard[^>]*showXp=\{!rewardsLocked\}/);
  assert.match(view, /<QuickNav data=\{data\} rewardsLocked=\{rewardsLocked\}/);
});

test("the account repository hard-codes zero XP", () => {
  assert.match(code("app/src/data/remoteProgress.ts"), /xpEarned:\s*0/);
  assert.doesNotMatch(code("app/src/data/remoteProgress.ts"), /xpForWorkout/);
});

test("the signed-in panel no longer claims cloud sync is unavailable, and states what is and is not connected", () => {
  const panel = read("app/src/components/account/SignedInPanel.tsx");
  assert.doesNotMatch(panel, /Syncing them to your account is not available yet/);
  assert.match(panel, /Your accepted workouts load from your account/);
  assert.match(panel, /not connected to the workout screen yet/);
});

test("the account dashboard view gates the workout count and streak through the shared mode rules", () => {
  const view = code("app/src/components/dashboard/DashboardView.tsx");
  assert.match(view, /statTileKeys\(mode, data\.rewardsEnabled === true\)/);
  assert.match(view, /tiles\.has\("workouts"\) &&/);
  assert.match(view, /tiles\.has\("streak"\) &&/);
  assert.match(view, /showStreak=\{showsStreak\(mode, data\.rewardsEnabled === true\)\}/);
});

test("the missions page never renders local or Beta progress for signed-in accounts", () => {
  const page = code("app/src/pages/Missions.tsx");
  const lockIdx = page.indexOf('access === "account-locked"');
  const hookIdx = page.indexOf("useMissions()");
  assert.ok(lockIdx > -1 && hookIdx > -1);
  assert.match(page, /missionsAccess\(auth\.status\)/);
  // The account branch returns before the LOCAL mission state is read, and uses only the server-backed hook.
  const accountBlock = page.slice(lockIdx, page.indexOf("if (access === \"checking\")"));
  assert.match(accountBlock, /<AccountMissions /);
  assert.doesNotMatch(accountBlock, /useMissions|state\.|buildMissionsView/);
  assert.match(page, /if \(state\.status === "loading"\)/);
});
