/**
 * Builds the camera test page ("M1 lab") with the project's own TypeScript compiler:
 * no bundler, no extra dependencies. The output is a plain static site (deployable as-is).
 *   node tools/build-web.ts [outDir]      default outDir: dist  (the M1 build, unchanged)
 * The M2 app build passes app/public/lab so the lab is served at /lab/.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Locate the compiler through TypeScript's own declared `bin` entry, read from disk. Do not use
// require.resolve("typescript/bin/tsc"): newer TypeScript releases define an "exports" map that
// does not expose that subpath (ERR_PACKAGE_PATH_NOT_EXPORTED). Running it with `node` also avoids
// Windows .cmd shims and quoting problems with spaces in the folder path.
function findTsc(): string {
  const pkgDir = path.join(root, "node_modules", "typescript");
  const pkgJson = path.join(pkgDir, "package.json");
  if (!existsSync(pkgJson)) throw new Error("TypeScript is not installed. Run `npm install` first.");
  const bin = (JSON.parse(readFileSync(pkgJson, "utf8")) as { bin?: string | Record<string, string> }).bin;
  const rel = typeof bin === "string" ? bin : bin?.tsc;
  if (!rel) throw new Error("Could not find the tsc entry in node_modules/typescript/package.json");
  const file = path.join(pkgDir, rel);
  if (!existsSync(file)) throw new Error(`TypeScript compiler not found at ${file}. Try reinstalling: npm install`);
  return file;
}
const tscBin = findTsc();

const outArg = process.argv[2] ?? "dist";
const outDir = path.resolve(root, outArg);
if (outDir === root || !outDir.startsWith(root + path.sep)) {
  throw new Error(`Output directory must be a sub-folder of the project: ${outArg}`);
}

rmSync(outDir, { recursive: true, force: true });
execFileSync(process.execPath, [tscBin, "-p", "tsconfig.web.json", "--outDir", outDir], { cwd: root, stdio: "inherit" });
copyFileSync(path.join(root, "web", "index.html"), path.join(outDir, "index.html"));
console.log(`Built ${path.relative(root, outDir).split(path.sep).join("/")}/` +
  (outArg === "dist" ? " (open it through a server: npm run web)" : ""));
