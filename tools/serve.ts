/**
 * Minimal static file server for dist/ (no dependencies).
 *   node tools/serve.ts [dir=dist]      env: PORT (default 8080), HOST (default 127.0.0.1)
 * Binds to localhost by default. localhost counts as a secure context, so the camera works on a computer.
 * A phone needs an https address (tunnel or hosted copy); see the README.
 */
import http from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".css": "text/css; charset=utf-8", ".map": "application/json",
  ".svg": "image/svg+xml", ".ico": "image/x-icon", ".wasm": "application/wasm",
};

export function createStaticServer(rootDir: string): http.Server {
  const base = path.resolve(rootDir);
  return http.createServer(async (req, res) => {
    const send = (code: number, body: string) => {
      res.writeHead(code, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
      res.end(body);
    };
    if (req.method !== "GET" && req.method !== "HEAD") return send(405, "Method not allowed");
    let rel: string;
    try { rel = decodeURIComponent((req.url ?? "/").split("?")[0].split("#")[0]); } catch { return send(400, "Bad request"); }
    if (rel.includes("\0")) return send(400, "Bad request");
    if (rel.endsWith("/")) rel += "index.html";
    const file = path.join(base, rel);
    if (file !== base && !file.startsWith(base + path.sep)) return send(403, "Forbidden");
    try {
      const st = await stat(file);
      if (!st.isFile()) return send(404, "Not found");
      res.writeHead(200, {
        "content-type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
        "content-length": st.size, "cache-control": "no-store", "x-content-type-options": "nosniff",
      });
      if (req.method === "HEAD") return res.end();
      createReadStream(file).pipe(res);
    } catch { send(404, "Not found"); }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] ?? "dist";
  const port = Number(process.env.PORT ?? 8080);
  const host = process.env.HOST ?? "127.0.0.1";
  createStaticServer(dir).listen(port, host, () => {
    console.log(`Serving ${path.resolve(dir)} at http://${host === "0.0.0.0" ? "localhost" : host}:${port}`);
    console.log("Camera works on localhost. For a phone you need an https address (see README).");
  });
}
