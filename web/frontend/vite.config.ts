import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";

// Backend web locale (`python -m pokedex_web`, vedi CLAUDE.md). Solo per `npm run dev`.
const BACKEND = process.env.POKEDEX_DEV_BACKEND ?? "http://127.0.0.1:8088";

export default defineConfig(({ command }) => ({
  plugins: [react(), tailwindcss()],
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
  },
}));
