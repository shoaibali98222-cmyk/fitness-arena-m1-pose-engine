/**
 * Runs the .tsx render tests (weekly-leaderboard-render.entry.tsx). Node cannot load .tsx directly. The entry is bundled
 * with esbuild, which Vite already installs (no new dependency). React stays external so it resolves from this
 * project's node_modules, and the temporary bundle is written inside test/ and removed afterwards.
 */
import { build } from "esbuild";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const tmp = fileURLToPath(new URL("./.tmp-weekly-render/", import.meta.url));
mkdirSync(tmp, { recursive: true });
try {
  const out = await build({
    entryPoints: [fileURLToPath(new URL("./weekly-leaderboard-render.entry.tsx", import.meta.url))],
    bundle: true,
    platform: "node",
    format: "esm",
    jsx: "automatic",
    packages: "external",
    write: false,
    logLevel: "silent",
  });
  const file = fileURLToPath(new URL("./.tmp-weekly-render/render.mjs", import.meta.url));
  writeFileSync(file, out.outputFiles[0].text);
  // ESM import needs a file URL. A raw Windows path such as C:\... is read as a URL with protocol "c:".
  await import(pathToFileURL(file).href);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
