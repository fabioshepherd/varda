/** Dati di un grafico come li vuole uPlot: tempi in secondi, poi una colonna per serie. */
export type ChartData = [number[], ...(number | null)[][]];

/** Un buco più lungo di tante volte il passo abituale interrompe la linea. */
export const GAP_FACTOR = 3;

/**
 * Inserisce un punto vuoto (`null`) dove mancano campioni per molto più del passo abituale
 * (mediana degli intervalli): niente linee dritte attraverso ore senza dati. Il passo si
 * ricava dai dati, così vale per ogni intervallo dell'agente (5 min, 30 min, 1 h).
 */
export function withGaps(data: ChartData): ChartData {
  const [ts, ...series] = data;
  if (ts.length < 3) return data;
  const steps = ts.slice(1).map((t, i) => t - ts[i]!).sort((a, b) => a - b);
  const step = steps[Math.floor((steps.length - 1) / 2)]!;
  const x: number[] = [];
  const ys: (number | null)[][] = series.map(() => []);
  ts.forEach((t, i) => {
    if (i > 0 && t - ts[i - 1]! > GAP_FACTOR * step) {
      x.push((t + ts[i - 1]!) / 2);
      ys.forEach((y) => y.push(null));
    }
    x.push(t);
    ys.forEach((y, k) => y.push(series[k]![i] ?? null));
  });
  return [x, ...ys];
}

/** Minimo, massimo e ultimo valore di una serie (i buchi non contano); null se vuota. */
export function seriesStats(values: readonly (number | null)[]): { min: number; max: number; last: number } | null {
  const present = values.filter((v): v is number => v !== null);
  if (present.length === 0) return null;
  return { min: Math.min(...present), max: Math.max(...present), last: present[present.length - 1]! };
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
