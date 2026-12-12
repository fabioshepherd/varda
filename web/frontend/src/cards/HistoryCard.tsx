import { Skeleton, Tabs } from "@heroui/react";
import { useMemo, useState } from "react";
import { describeError } from "../api/client";
import { type HistoryRange, RANGE_SECONDS, useHistory, useHistoryMetrics, useHistorySeries, useOverview, useOverviewPart, useSettings } from "../api/queries";
import type { HistoryPoint } from "../api/types";
import { BlockCard } from "../components/Card";
import { Chart, MAX_SERIES, type Threshold } from "../components/Chart";
import type { ChartData } from "../components/chartData";
import { formatEvery } from "../format";

// Metriche dell'agente (`pokedex_agent/sampler.py`).
const SOC_TEMP = "soc_temp";
const DISK_FREE = "disk_free_bytes";
const DISK_TEMP_PREFIX = "disk_temp:";

/**
 * Ogni quanto l'agente registra un campione (`pokedex_agent/loops.py`: SOC_S, DISK_FREE_S,
 * DISK_TEMP_S). Serve solo al testo "i campioni arrivano ogni …" quando lo storico è vuoto.
 */
export const SAMPLE_EVERY_S = { soc: 60, diskFree: 3600, diskTemp: 600 } as const;

const RANGE_TEXT: Record<HistoryRange, string> = { "24h": "ultime 24 ore", "7d": "ultimi 7 giorni", "30d": "ultimi 30 giorni" };
const GB = 1e9;
const CHART_HEIGHT = 200;

const emptyText = (everyS: number) => `Ancora nessun dato: i campioni arrivano ${formatEvery(everyS)}`;

/** Finestra `[ora della Pi − intervallo, ora della Pi]`; undefined finché la panoramica non c'è. */
function useWindow(range: HistoryRange): [number, number] | undefined {
  const now = useOverview().data?.generated_at;
  return now === undefined ? undefined : [now - RANGE_SECONDS[range], now];
}

function toChart(points: HistoryPoint[], scale = 1): ChartData {
  return [points.map((p) => p[0]), points.map((p) => p[1] / scale)];
}

const chartSkeleton = (
  <div aria-hidden="true" className="flex flex-col gap-2">
    <Skeleton className="ml-auto h-4 w-28 rounded-2xl" />
    <Skeleton className="w-full rounded-2xl" style={{ height: CHART_HEIGHT }} />
  </div>
);

/** Caricamento, errore o grafico di una sola query dello storico. */
function QueryChart({ q, render }: { q: { data?: ChartData; isError: boolean; error: unknown }; render: (data: ChartData) => React.ReactNode }) {
  if (q.data) return <>{render(q.data)}</>;
  if (q.isError) return <p className="text-sm text-muted">Storico non disponibile: {describeError(q.error).detail}.</p>;
  return chartSkeleton;
}

function SocChart({ range }: { range: HistoryRange }) {
  const settings = useSettings();
  const xRange = useWindow(range);
  const q = useHistory(SOC_TEMP, range);
  const data = useMemo(() => (q.data ? toChart(q.data) : undefined), [q.data]);
  const thresholds: Threshold[] = settings
    ? [
        { value: settings.soc_temp_warn_c, label: "attenzione" },
        { value: settings.soc_temp_max_c, label: "massimo" },
      ]
    : [];
  return (
    <QueryChart
      q={{ ...q, data }}
      render={(d) => <Chart data={d} unit="°C" label={`Temperatura SoC, ${RANGE_TEXT[range]}`} height={CHART_HEIGHT} thresholds={thresholds} xRange={xRange} emptyText={emptyText(SAMPLE_EVERY_S.soc)} />}
    />
  );
}

/** Temperatura della SoC, 24 h o 7 giorni, con le soglie della Pi tratteggiate. */
function SocCard({ className }: { className?: string }) {
  const [range, setRange] = useState<HistoryRange>("24h");
  return (
    <BlockCard block="storico" title="Temperatura SoC" description="media ogni 5 minuti (24 h) o 30 minuti (7 g)" className={className}>
      <Tabs selectedKey={range} onSelectionChange={(k) => setRange(k as HistoryRange)} className="gap-3">
        <Tabs.ListContainer className="self-start">
          <Tabs.List aria-label="Periodo della temperatura SoC" className="w-auto">
            <Tabs.Tab id="24h" className="w-auto px-3 text-xs">
              24 h
              <Tabs.Indicator />
            </Tabs.Tab>
            <Tabs.Tab id="7d" className="w-auto px-3 text-xs">
              7 g
              <Tabs.Indicator />
            </Tabs.Tab>
          </Tabs.List>
        </Tabs.ListContainer>
        <Tabs.Panel id="24h" className="rounded-2xl p-0 outline-none focus-visible:focus-ring">
          <SocChart range="24h" />
        </Tabs.Panel>
        <Tabs.Panel id="7d" className="rounded-2xl p-0 outline-none focus-visible:focus-ring">
          <SocChart range="7d" />
        </Tabs.Panel>
      </Tabs>
    </BlockCard>
  );
}

/** Spazio libero sul disco dei media, 30 giorni in GB; linea alla soglia d'avviso della Pi. */
function FreeSpaceCard({ className }: { className?: string }) {
  const settings = useSettings();
  const system = useOverviewPart("system");
  const disk = system.kind === "ready" ? system.value.disk : null;

  const q = useHistory(DISK_FREE, "30d");
  const xRange = useWindow("30d");
  const data = useMemo(() => (q.data ? toChart(q.data, GB) : undefined), [q.data]);
  const thresholds: Threshold[] =
    settings && disk ? [{ value: (disk.total_bytes * (1 - settings.disk_warn_pct / 100)) / GB, label: `disco all'${settings.disk_warn_pct}%` }] : [];
  return (
    <BlockCard block="storico-spazio" title={disk ? `Spazio libero su ${disk.path}` : "Spazio libero sul disco dei media"} description="ultimi 30 giorni, media oraria" className={className}>
      <QueryChart
        q={{ ...q, data }}
        render={(d) => <Chart data={d} unit="GB" label={`Spazio libero, ${RANGE_TEXT["30d"]}`} height={CHART_HEIGHT} decimals={1} thresholds={thresholds} xRange={xRange} fill emptyText={emptyText(SAMPLE_EVERY_S.diskFree)} />}
      />
    </BlockCard>
  );
}

/**
 * Serie allineate sui tempi. Un secchio che un disco non ha resta `undefined` (non `null`):
 * i buchi veri li decide `withGaps` col passo di ciascuna serie.
 */
function mergeSeries(series: HistoryPoint[][]): ChartData {
  const ts = [...new Set(series.flatMap((s) => s.map((p) => p[0])))].sort((a, b) => a - b);
  const columns = series.map((s) => {
    const byTs = new Map(s);
    return ts.map((t) => byTs.get(t));
  });
  return [ts, ...columns];
}

/** Temperatura dei dischi, 7 giorni, una serie per disco (al più tre, in ordine di nome). */
function DiskTempCard({ metrics, className }: { metrics: string[]; className?: string }) {
  const q = useHistorySeries(metrics, "7d");
  const xRange = useWindow("7d");
  const data = useMemo(() => (q.data ? mergeSeries(q.data) : undefined), [q.data]);
  const names = metrics.map((m) => m.slice(DISK_TEMP_PREFIX.length));
  return (
    <BlockCard block="storico-dischi" title="Temperatura dei dischi" description="ultimi 7 giorni, media ogni 30 minuti" className={className}>
      <QueryChart
        q={{ ...q, data }}
        render={(d) => <Chart data={d} unit="°C" label={`Temperatura dei dischi, ${RANGE_TEXT["7d"]}`} height={CHART_HEIGHT} seriesLabels={names} xRange={xRange} emptyText={emptyText(SAMPLE_EVERY_S.diskTemp)} />}
      />
    </BlockCard>
  );
}

/**
 * Grafici dello storico (scheda Storico, spec §7): SoC 24 h / 7 g, spazio libero 30 g,
 * temperatura dei dischi 7 g (solo se l'agente ne ha: senza `smartctl` la card non c'è).
 */
export function HistoryCard() {
  const metrics = useHistoryMetrics();
  const diskMetrics = (metrics.data ?? []).filter((m) => m.startsWith(DISK_TEMP_PREFIX)).sort().slice(0, MAX_SERIES);
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <SocCard className="lg:col-span-7" />
      <FreeSpaceCard className="lg:col-span-5" />
      {diskMetrics.length > 0 && <DiskTempCard metrics={diskMetrics} className="lg:col-span-12" />}
    </div>
  );
}
