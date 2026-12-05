import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appDir = fileURLToPath(new URL(".", import.meta.url));
const repoDir = path.resolve(appDir, "..");

/**
 * The M1 developer lab is built into app/public/lab (npm run build:lab) and served as static files.
 * This makes /lab and /lab/ resolve to its index.html in `vite` and `vite preview`; in production
 * the static host serves lab/index.html directly.
 */
function labRoute(): Plugin {
  const middleware = (req: { url?: string }, res: { statusCode: number; setHeader(k: string, v: string): void; end(): void }, next: () => void) => {
    const url = (req.url ?? "").split("?")[0];
    if (url === "/lab") {
      res.statusCode = 302;
      res.setHeader("Location", "/lab/");
      res.end();
      return;
    }
    if (url === "/lab/") req.url = "/lab/index.html";
    next();
  };
  return {
    name: "fitness-arena-lab-route",
    configureServer(server) { server.middlewares.use(middleware); },
    configurePreviewServer(server) { server.middlewares.use(middleware); },
  };
}

export default defineConfig({
  root: appDir,
  base: "/",
  publicDir: "public",
  plugins: [react(), tailwindcss(), labRoute()],
  resolve: {
    alias: { "@engine": path.resolve(repoDir, "src/index.ts") }, // the M1 pose engine, imported unchanged
  },
  server: { fs: { allow: [repoDir] } }, // the engine lives outside app/
  build: {
    outDir: path.resolve(repoDir, "dist-app"), // dist/ stays the M1 build output
    emptyOutDir: true,
    target: "es2022",
  },
});
