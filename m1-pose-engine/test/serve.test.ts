import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createStaticServer } from "../tools/serve.ts";

async function withServer<T>(fn: (base: string) => Promise<T>): Promise<T> {
  const root = mkdtempSync(path.join(tmpdir(), "fa-serve-"));
  mkdirSync(path.join(root, "dist"));
  writeFileSync(path.join(root, "secret.txt"), "secret");
  writeFileSync(path.join(root, "dist", "index.html"), "<h1>hi</h1>");
  writeFileSync(path.join(root, "dist", "a.js"), "export const a = 1;");
  const server = createStaticServer(path.join(root, "dist"));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  try { return await fn(`http://127.0.0.1:${port}`); } finally { await new Promise((r) => server.close(r)); }
}

test("serves index and JS with correct types, no caching", async () => {
  await withServer(async (b) => {
    const i = await fetch(b + "/");
    assert.equal(i.status, 200);
    assert.match(i.headers.get("content-type")!, /text\/html/);
    assert.equal(i.headers.get("cache-control"), "no-store");
    const js = await fetch(b + "/a.js");
    assert.match(js.headers.get("content-type")!, /text\/javascript/);
  });
});

test("404 for missing files; 405 for POST", async () => {
  await withServer(async (b) => {
    assert.equal((await fetch(b + "/nope.js")).status, 404);
    assert.equal((await fetch(b + "/", { method: "POST" })).status, 405);
  });
});

test("path traversal cannot escape the served directory", async () => {
  await withServer(async (b) => {
    for (const p of ["/../secret.txt", "/%2e%2e/secret.txt", "/..%2fsecret.txt", "/a.js/../../secret.txt"]) {
      const r = await fetch(b + p);
      assert.ok(r.status === 403 || r.status === 404, `${p} -> ${r.status}`);
      assert.doesNotMatch(await r.text(), /secret$/);
    }
  });
});
