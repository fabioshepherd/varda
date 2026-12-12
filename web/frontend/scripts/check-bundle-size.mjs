// Budget del piano (Global Constraints): JS del frontend compresso < 300 KB in tutto.
// Somma la dimensione gzip di ogni .js in dist/assets (come la stampa `vite build`, kB = 1000 byte)
// ed esce con 1 se supera il limite. Uso: node scripts/check-bundle-size.mjs [--max-kb 300]
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const args = process.argv.slice(2);
const i = args.indexOf("--max-kb");
const maxKb = i >= 0 ? Number(args[i + 1]) : 300;
const dir = join(import.meta.dirname, "..", "dist", "assets");

let files;
try {
  files = readdirSync(dir).filter((f) => f.endsWith(".js"));
} catch {
  console.error(`${dir} mancante: eseguire prima npm run build`);
  process.exit(1);
}
if (files.length === 0) {
  console.error(`nessun .js in ${dir}`);
  process.exit(1);
}

let total = 0;
for (const f of files) {
  const size = gzipSync(readFileSync(join(dir, f))).length;
  total += size;
  console.log(`${f}: ${(size / 1000).toFixed(1)} kB gzip`);
}
const totalKb = total / 1000;
console.log(`totale JS: ${totalKb.toFixed(1)} kB gzip (limite ${maxKb} kB)`);
if (totalKb > maxKb) {
  console.error(`JS compresso oltre il budget: ${totalKb.toFixed(1)} kB > ${maxKb} kB`);
  process.exit(1);
}
