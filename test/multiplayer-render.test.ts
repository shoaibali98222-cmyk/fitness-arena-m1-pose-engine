/** Runs multiplayer-render.entry.tsx (same esbuild approach as dashboard-render.test.ts; no new dependency). */
import { build } from "esbuild";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const tmp = fileURLToPath(new URL("./.tmp-multiplayer-render/", import.meta.url));
mkdirSync(tmp, { recursive: true });
try {
  const out = await build({
    entryPoints: [fileURLToPath(new URL("./multiplayer-render.entry.tsx", import.meta.url))],
    bundle: true, platform: "node", format: "esm", jsx: "automatic", packages: "external", write: false, logLevel: "silent",
  });
  const file = fileURLToPath(new URL("./.tmp-multiplayer-render/render.mjs", import.meta.url));
  writeFileSync(file, out.outputFiles[0].text);
  await import(pathToFileURL(file).href);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
