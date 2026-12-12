/**
 * Dati di un grafico come li vuole uPlot: tempi in secondi, poi una colonna per serie.
 * `null` interrompe la linea; `undefined` è un punto che quella serie non ha (uPlot lo salta
 * e unisce i vicini).
 */
export type ChartData = [number[], ...(number | null | undefined)[][]];

/** Un buco più lungo di tante volte il passo abituale interrompe la linea. */
export const GAP_FACTOR = 3;

type Present = { ts: number[]; idx: number[] };

function present(ts: readonly number[], ys: readonly (number | null | undefined)[]): Present {
  const out: Present = { ts: [], idx: [] };
  ys.forEach((y, i) => {
    if (y !== null && y !== undefined) {
      out.ts.push(ts[i]!);
      out.idx.push(i);
    }
  });
  return out;
}

/** Passo abituale di una serie: mediana degli intervalli fra i suoi campioni (null con meno di 2). */
function medianStep(ts: readonly number[]): number | null {
  if (ts.length < 2) return null;
  const steps = ts.slice(1).map((t, i) => t - ts[i]!).sort((a, b) => a - b);
  return steps[Math.floor((steps.length - 1) / 2)]!;
}

/**
 * Buchi visibili, serie per serie: dove una serie non ha campioni per più di `GAP_FACTOR`
 * volte il **suo** passo si mette un `null` a metà del buco; con `window` (`[inizio, fine]`
 * in secondi) anche prima del primo e dopo l'ultimo campione, se mancano da tanto. Un secchio
 * mancante nel passo di una serie resta `undefined`: la linea continua, nessun punto isolato.
 */
export function withGaps(data: ChartData, window?: readonly [number, number]): ChartData {
  const [ts, ...series] = data;
  const breaks = series.map((ys) => {
    const p = present(ts, ys);
    const step = medianStep(p.ts);
    const out: number[] = [];
    if (step === null) return out;
    const limit = GAP_FACTOR * step;
    if (window && p.ts[0]! - window[0] > limit) out.push((window[0] + p.ts[0]!) / 2);
    p.ts.forEach((t, i) => {
      if (i > 0 && t - p.ts[i - 1]! > limit) out.push((t + p.ts[i - 1]!) / 2);
    });
    const last = p.ts[p.ts.length - 1]!;
    if (window && window[1] - last > limit) out.push((last + window[1]) / 2);
    return out;
  });
  if (breaks.every((b) => b.length === 0) && series.every((ys) => !ys.includes(null))) return data;
  const x = [...new Set([...ts, ...breaks.flat()])].sort((a, b) => a - b);
  const at = new Map(ts.map((t, i) => [t, i]));
  const columns = series.map((ys, k) => {
    const own = new Set(breaks[k]);
    return x.map((t) => {
      if (own.has(t)) return null;
      const i = at.get(t);
      const v = i === undefined ? undefined : ys[i];
      return v === null ? undefined : v;
    });
  });
  return [x, ...columns];
}

/**
 * Da quanti secondi manca un campione, se l'ultimo (della serie più fresca) è più vecchio di
 * `GAP_FACTOR` passi rispetto a `now`; altrimenti null (dati al passo).
 */
export function staleFor(data: ChartData, now: number): number | null {
  const [ts, ...series] = data;
  let best: { last: number; step: number } | null = null;
  for (const ys of series) {
    const p = present(ts, ys);
    const step = medianStep(p.ts);
    if (step === null) continue;
    const last = p.ts[p.ts.length - 1]!;
    if (!best || last > best.last) best = { last, step };
  }
  if (!best) return null;
  const age = now - best.last;
  return age > GAP_FACTOR * best.step ? age : null;
}

/** Minimo, massimo e ultimo valore di una serie (i buchi non contano); null se vuota. */
export function seriesStats(values: readonly (number | null | undefined)[]): { min: number; max: number; last: number } | null {
  const nums = values.filter((v): v is number => v !== null && v !== undefined);
  if (nums.length === 0) return null;
  return { min: Math.min(...nums), max: Math.max(...nums), last: nums[nums.length - 1]! };
}

const HOUR_S = 3600;
const DAY_S = 86_400;
const HOUR_STEPS = [1, 2, 3, 6, 12];
const DAY_STEPS = [1, 2, 3, 5, 7, 14];

/**
 * Tacche dell'asse dei tempi (secondi) su ore e mezzanotti locali, distanti almeno `minGapPx`:
 * fino a due giorni ore tonde (ogni 1, 2, 3… ore), oltre solo mezzanotti, così la stessa
 * etichetta del giorno non si ripete. `widthPx` è la larghezza dell'area del grafico.
 */
export function timeSplits(min: number, max: number, widthPx: number, minGapPx = 64): number[] {
  const span = max - min;
  if (span <= 0 || widthPx <= 0) return [];
  const pxPerS = widthPx / span;
  const ticks: number[] = [];
  const d = new Date(min * 1000);
  d.setMinutes(0, 0, 0);
  if (span <= 2 * DAY_S) {
    const step = HOUR_STEPS.find((h) => h * HOUR_S * pxPerS >= minGapPx) ?? 24;
    d.setHours(Math.ceil(d.getHours() / step) * step);
    if (d.getTime() < min * 1000) d.setHours(d.getHours() + step);
    for (; d.getTime() <= max * 1000; d.setHours(d.getHours() + step)) ticks.push(d.getTime() / 1000);
    return ticks;
  }
  const step = DAY_STEPS.find((n) => n * DAY_S * pxPerS >= minGapPx) ?? 30;
  d.setHours(0);
  if (d.getTime() < min * 1000) d.setDate(d.getDate() + 1);
  for (; d.getTime() <= max * 1000; d.setDate(d.getDate() + step)) ticks.push(d.getTime() / 1000);
  return ticks;
}
