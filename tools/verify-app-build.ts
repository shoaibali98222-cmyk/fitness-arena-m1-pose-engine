/**
 * Post-build sanity check for the M2 app (dist-app/). Fails loudly if the SPA entry, its assets,
 * the Netlify SPA fallback, or the M1 developer lab at /lab/ are missing, or if any generated file contains a
 * Supabase secret key or a legacy service_role key (see tools/secretScan.ts). Matched values are never printed.
 *   node tools/verify-app-build.ts [dir=dist-app]
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SECRET_REMEDIATION, describeFindings, scanDirectory } from "./secretScan.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.resolve(root, process.argv[2] ?? "dist-app");
const problems: string[] = [];
const need = (rel: string, why: string): string | null => {
  const f = path.join(dir, rel);
  if (!existsSync(f)) { problems.push(`missing ${rel} (${why})`); return null; }
  return f;
};

const index = need("index.html", "app entry");
if (index) {
  const html = readFileSync(index, "utf8");
  if (!html.includes('id="root"')) problems.push('index.html has no <div id="root">');
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  if (!assets.some((a) => a.endsWith(".js"))) problems.push("index.html does not reference a bundled .js asset");
  if (!assets.some((a) => a.endsWith(".css"))) problems.push("index.html does not reference a bundled .css asset");
  for (const a of assets) need(a.slice(1), "referenced by index.html");
}
const redirects = need("_redirects", "Netlify SPA fallback");
if (redirects && !/\/\*\s+\/index\.html\s+200/.test(readFileSync(redirects, "utf8"))) problems.push("_redirects lacks the SPA fallback rule");

const lab = need("lab/index.html", "M1 developer lab page");
if (lab && !readFileSync(lab, "utf8").includes("camera test")) problems.push("lab/index.html is not the M1 camera test page");
need("lab/web/src/main.js", "M1 lab controller");
need("lab/src/index.js", "M1 pose engine used by the lab");

// No privileged credential may be published. Only the file name and kind are reported, never the value.
const leaks = scanDirectory(dir);
for (const hit of leaks) problems.push(...describeFindings(hit.file, hit.findings));
if (leaks.length > 0) problems.push(SECRET_REMEDIATION);

if (problems.length) {
  console.error(`App build verification FAILED for ${path.relative(root, dir)}/:\n - ${problems.join("\n - ")}`);
  process.exit(1);
}
console.log(`App build verified: ${path.relative(root, dir)}/ has the SPA, its assets, _redirects and /lab/, and no secret keys.`);
