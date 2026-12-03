import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const CORE = ["engine", "calibration", "quality", "repCounter", "config", "geometry", "landmarks", "types"];
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

for (const name of CORE) {
  test(`engine core src/${name}.ts: no DOM/camera/framework APIs, no clocks or randomness, no adapter imports`, () => {
    const code = strip(readFileSync(new URL(`../src/${name}.ts`, import.meta.url), "utf8"));
    assert.doesNotMatch(code, /(?<![.\w])(document|window|navigator|globalThis|localStorage)\s*\.|\b(getUserMedia|HTMLVideoElement|HTMLCanvasElement|requestAnimationFrame|fetch)\b/);
    assert.doesNotMatch(code, /\b(Date\.now|performance\.now|Math\.random|new Date)\b/);
    const imports = [...code.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
    for (const i of imports) {
      assert.ok(i.startsWith("./"), `unexpected external import "${i}" in ${name}.ts`);
      assert.doesNotMatch(i, /adapters|trace|session/);
    }
  });
}
