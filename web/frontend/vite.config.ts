import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

/**
 * Service worker di MSW per `?mock=<scenario>` (`src/mocks/browser.ts`), servito solo da
 * `npm run dev` (`apply: "serve"`): non sta in `public/`, quindi non finisce in `dist/`.
 */
function mswWorker(): Plugin {
  const file = createRequire(import.meta.url).resolve("msw/mockServiceWorker.js");
  return {
    name: "pokedex-msw-worker",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/mockServiceWorker.js", (_req, res) => {
        res.setHeader("Content-Type", "text/javascript");
        res.end(readFileSync(file));
      });
    },
  };
}

// Backend web locale (`python -m pokedex_web`, vedi CLAUDE.md). Solo per `npm run dev`.
const BACKEND = process.env.POKEDEX_DEV_BACKEND ?? "http://127.0.0.1:8088";

export default defineConfig(({ command }) => ({
  plugins: [react(), tailwindcss(), mswWorker()],
  server: {
    // Solo in sviluppo: simula le intestazioni che in produzione aggiunge Tailscale Serve.
    // Il bundle compilato non contiene niente di tutto questo.
    proxy:
      command === "serve"
        ? {
            "/api": {
              target: BACKEND,
              changeOrigin: false,
              headers: {
                "Tailscale-User-Login": "fabio@example.com",
                "Tailscale-User-Name": "Fabio",
              },
            },
          }
        : undefined,
  },
  build: {
    target: "es2023",
    reportCompressedSize: true,
    // Il limite vero è il budget di 300 KB compressi (piano, Global Constraints), controllato in CI
    // da `npm run check:size` (scripts/check-bundle-size.mjs). Questo è solo l'avviso di Vite sul
    // file non compresso: React Aria e uPlot (Task 16) lo portano a ~850 KB, quindi 900.
    chunkSizeWarningLimit: 900,
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    css: false,
    // Scelta esplicita: `vmThreads` (suggerito da Vitest per jsdom) non ha WritableStream e MSW non parte.
    pool: "forks",
    isolate: true,
    // i test interattivi più lunghi durano ~0,6 s; sotto carico (CI, più suite in parallelo)
    // superavano i 5 s di default. Le attese dentro i test (waitFor, find*) restano quelle di default.
    testTimeout: 15_000,
  },
}));
