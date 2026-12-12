import { EmptyState, cn } from "@heroui/react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { formatAxisTime, formatDuration, formatNumber, formatPointTime } from "../format";
import { type ChartData, seriesStats, staleFor, timeSplits, withGaps } from "./chartData";

/** Linea di riferimento tratteggiata (soglie dalle impostazioni della Pi). */
export interface Threshold {
  value: number;
  /** "attenzione", "massimo"… seguito dal valore. */
  label: string;
}

interface ChartProps {
  /** Tempi in secondi, poi una colonna per serie (`null` = nessun dato). */
  data: ChartData;
  unit: string;
  /** Nome del grafico per i lettori di schermo ("Temperatura SoC"). */
  label: string;
  height?: number;
  /** Nomi delle serie: con due o più compare la legenda. */
  seriesLabels?: string[];
  thresholds?: Threshold[];
  /** Cifre decimali nella lettura sotto il puntatore (gli assi restano interi). */
  decimals?: number;
  emptyText?: string;
  /**
   * Finestra mostrata `[inizio, fine]` in secondi, con la fine all'ora della Pi
   * (`generated_at`): ore senza campioni ai bordi restano vuote, e un ultimo valore vecchio
   * si dice tale. Senza, la scala segue i dati.
   */
  xRange?: readonly [number, number];
  /** Occupa l'altezza della card (la riga della griglia), almeno `height`. */
  fill?: boolean;
}

/** Colori categoriali validati (skill dataviz: blu, arancio, acqua; tutte le coppie). */
export const MAX_SERIES = 3;
const SERIES_VARS = ["--chart-1", "--chart-2", "--chart-3"] as const;

interface ChartTheme {
  series: string[];
  muted: string;
  grid: string;
  font: string;
}

/** Il tema cambia classe e `data-theme` su `<html>` (public/color-scheme.js): li si osserva. */
function subscribeTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  // solo classe e data-theme: React Aria scrive `style` su <html> (blocco dello scorrimento dei modal)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
  return () => observer.disconnect();
}

function themeKey(): string {
  const html = document.documentElement;
  return `${html.className}|${html.dataset.theme ?? ""}`;
}

/** Colori letti dalle variabili CSS del tema HeroUI, ricalcolati a ogni cambio di tema. */
function readTheme(): ChartTheme {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return {
    series: SERIES_VARS.map(v),
    muted: v("--muted"),
    grid: v("--separator"),
    font: getComputedStyle(document.body).fontFamily || "system-ui, sans-serif",
  };
}

function useChartTheme(): ChartTheme {
  const key = useSyncExternalStore(subscribeTheme, themeKey);
  // `key` cambia quando cambia il tema: solo allora si rileggono le variabili
  return useMemo(() => {
    void key;
    return readTheme();
  }, [key]);
}

const AXIS_FONT_PX = 12;
const LABEL_FONT_PX = 11;

function thresholdPlugin(thresholds: Threshold[], theme: ChartTheme, fmt: (v: number) => string): uPlot.Plugin {
  return {
    hooks: {
      // sotto le linee dei dati, sopra la griglia (skill dataviz: linea di riferimento)
      drawAxes: [
        (u) => {
          const ctx = u.ctx;
          const dpr = window.devicePixelRatio || 1;
          const { left, width } = u.bbox;
          ctx.save();
          ctx.strokeStyle = theme.muted;
          ctx.fillStyle = theme.muted;
          ctx.lineWidth = 1.5 * dpr;
          ctx.font = `${LABEL_FONT_PX * dpr}px ${theme.font}`;
          ctx.textAlign = "right";
          ctx.textBaseline = "bottom";
          for (const t of thresholds) {
            const y = Math.round(u.valToPos(t.value, "y", true));
            ctx.setLineDash([6 * dpr, 4 * dpr]);
            ctx.beginPath();
            ctx.moveTo(left, y);
            ctx.lineTo(left + width, y);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.fillText(`${t.label}: ${fmt(t.value)}`, left + width - 4 * dpr, y - 3 * dpr);
          }
          ctx.restore();
        },
      ],
    },
  };
}

/**
 * Grafico a linee con uPlot (HeroUI non ha grafici). Ridimensionato con `ResizeObserver`,
 * distrutto all'unmount, colori dalle variabili del tema (anche dopo un cambio di tema),
 * assi in italiano, buchi dove mancano campioni, lettura esatta sotto il puntatore.
 */
export function Chart({ data, unit, label, height = 180, seriesLabels, thresholds = [], decimals = 1, emptyText, xRange, fill }: ChartProps) {
  const theme = useChartTheme();
  const box = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const rangeKey = xRange ? `${xRange[0]}:${xRange[1]}` : "";
  // `rangeKey` riassume `xRange`, che spesso è un array nuovo a ogni render
  const range = useMemo(() => (rangeKey ? (rangeKey.split(":").map(Number) as [number, number]) : undefined), [rangeKey]);
  // La finestra avanza a ogni aggiornamento della panoramica (`generated_at`, ogni 30 s): il
  // grafico la legge da qui invece di essere ricreato (perderebbe il puntatore e lampeggerebbe).
  const rangeRef = useRef(range);
  const hasRange = range !== undefined;
  const gapped = useMemo(() => withGaps(data, range), [data, range]);
  const series = gapped.slice(1, 1 + MAX_SERIES) as (number | null | undefined)[][];
  const stale = xRange ? staleFor(data, xRange[1]) : null;
  const shown = useMemo(() => gapped.slice(0, 1 + MAX_SERIES) as uPlot.AlignedData, [gapped]);
  const empty = gapped[0].length === 0;
  const thresholdKey = JSON.stringify(thresholds);
  const nSeries = series.length;
  const names = seriesLabels ?? [label];

  const fmtAxis = (v: number) => formatNumber(v, unit);
  const fmtExact = (v: number) => formatNumber(v, unit, decimals);

  // creazione: al montaggio e a ogni cambio di tema, soglie o forma
  useEffect(() => {
    const el = box.current;
    if (!el || empty) return;
    const ths: Threshold[] = JSON.parse(thresholdKey);
    const axis = (values: uPlot.Axis["values"], size: number): uPlot.Axis => ({
      stroke: theme.muted,
      font: `${AXIS_FONT_PX}px ${theme.font}`,
      grid: { stroke: theme.grid, width: 1 },
      ticks: { show: false },
      values,
      size,
    });
    const opts: uPlot.Options = {
      width: el.clientWidth || 600,
      height,
      legend: { show: false },
      cursor: { y: false, drag: { x: false, y: false }, points: { size: 8 } },
      scales: {
        x: hasRange ? { time: true, range: (_u, min, max) => rangeRef.current ?? [min, max] } : { time: true },
        y: {
          range: (_u, min, max) => {
            const lo = Math.min(min, ...ths.map((t) => t.value));
            const hi = Math.max(max, ...ths.map((t) => t.value));
            const pad = (hi - lo) * 0.12 || 1;
            return [lo - pad, hi + pad];
          },
        },
      },
      axes: [
        {
          ...axis((u, splits) => {
            const span = (u.scales.x!.max ?? 0) - (u.scales.x!.min ?? 0);
            return splits.map((s) => formatAxisTime(s * 1000, span));
          }, 32),
          // ore tonde e mezzanotti locali: mai due volte lo stesso giorno sull'asse
          splits: (u, _axis, min, max) => timeSplits(min, max, u.bbox.width / (window.devicePixelRatio || 1)),
        },
        { ...axis((_u, splits) => splits.map((s) => fmtAxis(s)), 64), grid: { stroke: theme.grid, width: 1 } },
      ],
      series: [
        {},
        ...Array.from({ length: nSeries }, (_, i) => ({
          label: names[i] ?? label,
          stroke: theme.series[i] ?? theme.series[0],
          width: 2,
          spanGaps: false,
          points: { show: false },
        })),
      ],
      hooks: { setCursor: [(u) => setHover(u.cursor.idx ?? null)] },
      plugins: ths.length > 0 ? [thresholdPlugin(ths, theme, fmtAxis)] : [],
    };
    const u = new uPlot(opts, shown, el);
    const size = (w: number, h: number) => ({ width: Math.floor(w), height: fill ? Math.max(height, Math.floor(h)) : height });
    plot.current = u;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0) u.setSize(size(rect.width, rect.height));
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      u.destroy();
      plot.current = null;
    };
    // `shown` entra con setData qui sotto: ricreare il grafico a ogni aggiornamento non serve
  }, [theme, thresholdKey, height, nSeries, unit, empty, hasRange, fill]);

  // dati e finestra nuovi sullo stesso grafico
  useEffect(() => {
    rangeRef.current = range;
    const u = plot.current;
    if (!u) return;
    u.setData(shown);
    if (range) u.setScale("x", { min: range[0], max: range[1] });
  }, [shown, range]);

  if (empty) {
    return <EmptyState className="flex min-h-32 items-center justify-center py-6 text-center text-sm text-muted">{emptyText ?? "Ancora nessun dato."}</EmptyState>;
  }

  const stats = series.map(seriesStats);
  const summary = stats
    .map((s, i) => (s ? `${nSeries > 1 ? `${names[i]} ` : ""}da ${fmtAxis(s.min)} a ${fmtAxis(s.max)}, ultimo ${fmtAxis(s.last)}` : null))
    .filter(Boolean)
    .join("; ");
  const at = hover !== null && gapped[0][hover] !== undefined ? hover : null;

  return (
    <div className={cn("flex flex-col gap-2", fill && "flex-1")}>
      <div className="flex min-h-5 flex-wrap items-baseline justify-end gap-x-4 gap-y-1 text-sm tabular-nums">
        {series.map((s, i) => {
          const value = at !== null ? s[at] : stats[i]?.last;
          return (
            <span key={names[i] ?? i} className="flex items-baseline gap-1.5">
              {nSeries > 1 && <LineKey color={theme.series[i]} />}
              {nSeries > 1 && <span className="text-muted">{names[i]}</span>}
              <span className="font-semibold text-foreground">{value === null || value === undefined ? "—" : at !== null ? fmtExact(value) : fmtAxis(value)}</span>
            </span>
          );
        })}
        <span className="text-muted">
          {at !== null ? formatPointTime(gapped[0][at]! * 1000) : stale !== null ? `ultimo valore · ${formatDuration(stale)} fa` : "ultimo valore"}
        </span>
      </div>
      {fill ? (
        // il grafico sta in un livello assoluto: la sua altezza non spinge la card (niente anelli di misure)
        <div role="img" aria-label={`${label}: ${summary}`} className="relative w-full min-w-0 flex-1" style={{ minHeight: height }}>
          <div ref={box} className="absolute inset-0" />
        </div>
      ) : (
        <div ref={box} role="img" aria-label={`${label}: ${summary}`} className="w-full min-w-0" />
      )}
      {/* le linee tratteggiate hanno già nome e valore sul grafico: qui solo per i lettori di schermo */}
      {thresholds.length > 0 && <p className="sr-only">{thresholds.map((t) => `${t.label}: ${fmtAxis(t.value)}`).join(" · ")}</p>}
      {nSeries > 1 && (
        <ul aria-label="Legenda" className="flex flex-wrap gap-4 text-xs text-muted">
          {series.map((_, i) => (
            <li key={names[i] ?? i} className="flex items-center gap-1.5">
              <LineKey color={theme.series[i]} />
              {names[i]}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Chiave a trattino del colore della serie (skill dataviz: linee, non quadratini). */
function LineKey({ color }: { color: string | undefined }) {
  return <span aria-hidden="true" className="inline-block h-0.5 w-3 self-center rounded-sm" style={{ backgroundColor: color }} />;
}
