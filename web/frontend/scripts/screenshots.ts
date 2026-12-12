// Screenshot della dashboard (Task 18): avvia il server di sviluppo di Vite, apre ogni scenario
// finto (`?mock=<scenario>`, MSW nel browser, `src/mocks/`) in Chromium con Playwright e salva i
// PNG. Orologio fermo sul `generated_at` della panoramica finta, fuso Europe/Rome, it-IT,
// animazioni ridotte: due esecuzioni danno le stesse immagini.
//
// Uso (Node ≥ 22.18 toglie i tipi da solo; Playwright e Chromium sono già nell'ambiente):
//   node scripts/screenshots.ts                         → ../../docs/ux/, deviceScaleFactor 1
//   node scripts/screenshots.ts --out /tmp/x --dpr 2    → altra cartella e densità
//   node scripts/screenshots.ts --only tutto-ok         → solo i nomi che contengono il testo
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createServer } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const root = join(import.meta.dirname, "..");
const args = process.argv.slice(2);
const arg = (name: string, fallback: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1]! : fallback;
};
const outDir = arg("--out", join(root, "..", "..", "docs", "ux"));
const dpr = Number(arg("--dpr", "1"));
const only = arg("--only", "");

const VIEWPORTS = { desktop: { width: 1440, height: 900 }, tablet: { width: 768, height: 1024 } } as const;
const THEMES = ["light", "dark"] as const;

/** Scenario × scheda: la panoramica per ogni scenario, più le schede dove lo scenario si vede. */
const SHOTS: { scenario: string; tab: string }[] = [
  { scenario: "tutto-ok", tab: "panoramica" },
  { scenario: "molte-segnalazioni", tab: "panoramica" },
  { scenario: "qbittorrent-giu", tab: "panoramica" },
  { scenario: "firewall-in-attesa", tab: "firewall" },
  { scenario: "molte-segnalazioni", tab: "sicurezza" },
  { scenario: "tutto-ok", tab: "storico" },
];

const overview = JSON.parse(readFileSync(join(root, "src", "test", "overview.json"), "utf8"));
const now = (overview.generated_at + 20) * 1000;

const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 0, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls!.local[0]!;
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();
try {
  for (const { scenario, tab } of SHOTS) {
    for (const [vpName, viewport] of Object.entries(VIEWPORTS)) {
      for (const theme of THEMES) {
        const name = `${scenario}--${tab}--${vpName}--${theme}`;
        if (only && !name.includes(only)) continue;
        const context = await browser.newContext({
          viewport,
          deviceScaleFactor: dpr,
          colorScheme: theme,
          reducedMotion: "reduce",
          locale: "it-IT",
          timezoneId: "Europe/Rome",
        });
        const page = await context.newPage();
        await page.clock.setFixedTime(now);
        await page.goto(`${base}?mock=${scenario}#${tab}`);
        await page.getByRole("heading", { level: 1, name: "BadServer" }).waitFor();
        // niente scheletri: ogni blocco ha i suoi dati (grafici compresi)
        await page.waitForFunction(() => document.querySelectorAll('[aria-busy="true"], .skeleton').length === 0);
        await page.waitForTimeout(400);
        await page.mouse.move(0, 0);
        await page.screenshot({ path: join(outDir, `${name}.png`), fullPage: true });
        console.log(`${name}.png`);
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
  await server.close();
}
