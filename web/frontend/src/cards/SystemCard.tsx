import { Chip, Meter, Skeleton, cn } from "@heroui/react";
import type { ReactNode } from "react";
import { useOverviewPart, useSettings } from "../api/queries";
import type { DiskUsage, SystemStatus, Throttled } from "../api/types";
import { BlockCard, PartView } from "../components/Card";
import { StatusDot } from "../components/StatusDot";
import { formatBytes, formatDuration, formatLoad, formatPercent, formatShortDateTime, formatTemp } from "../format";
import { type Level, SOC_SCALE_MAX_C, type Thresholds, diskLevel, tempLevel } from "../thresholds";

/** Bit di `vcgencmd get_throttled`, già decodificati dall'agente. */
const THROTTLED_FLAGS: [keyof Throttled, string][] = [
  ["undervoltage_now", "sottotensione in corso"],
  ["freq_capped_now", "frequenza limitata in corso"],
  ["throttled_now", "throttling in corso"],
  ["soft_temp_limit_now", "limite termico in corso"],
  ["undervoltage_since_boot", "sottotensione dall'avvio"],
  ["freq_capped_since_boot", "frequenza limitata dall'avvio"],
  ["throttled_since_boot", "throttling dall'avvio"],
  ["soft_temp_limit_since_boot", "limite termico dall'avvio"],
];


/**
 * Una cella della riga: etichetta, numero grande, didascalia, sempre in quest'ordine e con le
 * stesse altezze, così numeri e didascalie stanno sulla stessa linea in tutte le celle.
 * `adornment` sta accanto al numero (anello del disco, pallino), `extra` sotto la didascalia.
 */
function Tile({
  label,
  value,
  caption,
  adornment,
  badge,
  extra,
}: {
  label: string;
  value: ReactNode;
  caption: ReactNode;
  adornment?: ReactNode;
  /** Chip a destra dell'etichetta (stato della temperatura): la riga ha altezza fissa. */
  badge?: ReactNode;
  extra?: ReactNode;
}) {
  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-col gap-1.5 xl:px-5 xl:first:ps-0">
      <div className="flex h-5 items-center justify-between gap-2">
        <p data-slot="stat-label" className="truncate text-xs font-medium tracking-wide text-muted uppercase">
          {label}
        </p>
        {badge}
      </div>
      <div data-slot="stat-value" className="flex h-10 items-center gap-2.5">
        {adornment}
        <span className="truncate text-3xl font-semibold tracking-tight tabular-nums">{value}</span>
      </div>
      <p data-slot="stat-caption" className="min-h-4 truncate text-xs text-muted tabular-nums">
        {caption}
      </p>
      {extra}
    </div>
  );
}

const dash = <span className="text-muted">—</span>;

const TICK_BG: Record<Level, string> = { success: "bg-success", warning: "bg-warning", danger: "bg-danger" };
const SCALE_TEXT: Record<Level, string> = {
  success: "text-muted",
  warning: "text-warning-soft-foreground",
  danger: "text-danger-soft-foreground",
};

interface Mark {
  at: number;
  level: Level;
}

/** Sotto questa distanza (frazione della scala) dall'ultima soglia il fondo scala non si scrive. */
const MAX_LABEL_GAP = 0.15;

/**
 * Barra con le soglie (variante C scelta dal proprietario): tacche sulla barra e, sotto, la
 * scala 0 · soglie · fondo. Tacche e scala sono decorative: i numeri sono già nel testo.
 * Il fondo scala si omette quando starebbe attaccato all'ultima soglia (75 e 85 °C, 95 e 100 %):
 * la barra finisce lì e basta.
 */
function ThresholdBar({ children, marks, max }: { children: ReactNode; marks: Mark[]; max: number }) {
  const pos = (v: number) => ({ left: `${(v / max) * 100}%` });
  const last = Math.max(0, ...marks.map((m) => m.at));
  const showMax = (max - last) / max >= MAX_LABEL_GAP;
  return (
    <div className="mt-1 flex flex-col gap-1">
      <div className="relative">
        {children}
        {marks.map((m) => (
          <span
            key={m.at}
            data-tick={m.at}
            aria-hidden="true"
            className={cn("absolute -top-1 h-3 w-0.5 -translate-x-1/2 rounded-full", TICK_BG[m.level])}
            style={pos(m.at)}
          />
        ))}
      </div>
      <div data-slot="scale" aria-hidden="true" className="relative mt-0.5 h-4 text-[11px] text-muted tabular-nums">
        <span className="absolute left-0">0</span>
        {marks.map((m) => (
          <span key={m.at} className={cn("absolute -translate-x-1/2", SCALE_TEXT[m.level])} style={pos(m.at)}>
            {m.at}
          </span>
        ))}
        {showMax && <span className="absolute right-0">{max}</span>}
      </div>
    </div>
  );
}

const TEMP_TEXT: Record<Level, string> = { success: "nella norma", warning: "calda", danger: "troppo calda" };

function TempTile({ temp, t }: { temp: number | null; t: Thresholds }) {
  if (temp === null) return <Tile label="Temperatura SoC" value={dash} caption="sensore non letto" />;
  const level = tempLevel(temp, t);
  return (
    <Tile
      label="Temperatura SoC"
      value={formatTemp(temp)}
      badge={
        <Chip size="sm" variant="soft" color={level}>
          {TEMP_TEXT[level]}
        </Chip>
      }
      caption={`soglia ${formatTemp(t.soc_temp_max_c)}`}
      extra={
        <ThresholdBar
          max={SOC_SCALE_MAX_C}
          marks={[
            { at: t.soc_temp_warn_c, level: "warning" },
            { at: t.soc_temp_max_c, level: "danger" },
          ]}
        >
          <Meter
            aria-label={`Temperatura SoC ${formatTemp(temp)}, soglia ${formatTemp(t.soc_temp_max_c)}`}
            value={Math.min(temp, SOC_SCALE_MAX_C)}
            maxValue={SOC_SCALE_MAX_C}
            color={level}
            size="sm"
          >
            <Meter.Track>
              <Meter.Fill />
            </Meter.Track>
          </Meter>
        </ThresholdBar>
      }
    />
  );
}

function DiskTile({ disk, t }: { disk: DiskUsage | null; t: Thresholds }) {
  if (disk === null) return <Tile label="Disco" value={dash} caption="non montato" />;
  const level = diskLevel(disk.used_pct, t);
  return (
    <Tile
      label={`Disco ${disk.path}`}
      value={formatPercent(disk.used_pct)}
      caption={`${formatBytes(disk.free_bytes)} liberi su ${formatBytes(disk.total_bytes)}`}
      extra={
        <ThresholdBar
          max={100}
          marks={[
            { at: t.disk_warn_pct, level: "warning" },
            { at: t.disk_crit_pct, level: "danger" },
          ]}
        >
          {/* Meter come la temperatura: una misura in una scala nota, colorata per soglia */}
          <Meter aria-label={`Disco ${disk.path}`} value={disk.used_pct} color={level} size="sm">
            <Meter.Track>
              <Meter.Fill />
            </Meter.Track>
          </Meter>
        </ThresholdBar>
      }
    />
  );
}

function PowerTile({ throttled }: { throttled: Throttled | null }) {
  if (throttled === null) return <Tile label="Alimentazione" value={dash} caption="non letta" />;
  const active = THROTTLED_FLAGS.filter(([key]) => throttled[key] === true);
  const now = active.some(([key]) => key.endsWith("_now"));
  return (
    <Tile
      label="Alimentazione"
      value={active.length === 0 ? "ok" : now ? "problemi" : "da controllare"}
      adornment={<StatusDot tone={active.length === 0 ? "success" : now ? "danger" : "warning"} className="[&>span]:size-2.5" />}
      caption={active.length === 0 ? "nessun problema" : now ? "in corso adesso" : "dall'ultimo avvio"}
      extra={
        active.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {active.map(([key, label]) => (
              <Chip key={key} size="sm" color={key.endsWith("_now") ? "danger" : "warning"} variant="soft">
                {label}
              </Chip>
            ))}
          </div>
        )
      }
    />
  );
}

function LoadTile({ load }: { load: SystemStatus["load"] }) {
  const [one, five, fifteen] = load.map((v) => formatLoad([v]));
  return <Tile label="Carico" value={one} caption={`5 min ${five} · 15 min ${fifteen}`} />;
}

function UptimeTile({ sys }: { sys: SystemStatus }) {
  const since = Date.now() - sys.uptime_s * 1000;
  return <Tile label="Acceso da" value={formatDuration(sys.uptime_s)} caption={`avvio ${formatShortDateTime(since)}`} />;
}

const skeleton = (
  <div className="grid grid-cols-2 gap-6 lg:grid-cols-3 xl:grid-cols-5">
    {[0, 1, 2, 3, 4].map((i) => (
      <div key={i} className="flex flex-col gap-2.5">
        <Skeleton className="h-3 w-24 rounded-2xl" />
        <Skeleton className="h-8 w-24 rounded-2xl" />
        <Skeleton className="h-3 w-28 rounded-2xl" />
      </div>
    ))}
  </div>
);

/** Riga dei numeri grandi in cima alla Panoramica: SoC, disco, alimentazione, carico, uptime. */
export function SystemCard() {
  const part = useOverviewPart("system");
  // arrivano con la stessa panoramica della parte: pronta la parte, pronte le soglie
  const settings = useSettings();
  return (
    <BlockCard
      block="sistema"
      title="Sistema"
      busy={part.kind === "loading"}
      description={part.kind === "ready" ? `host ${part.value.hostname}` : undefined}
    >
      <PartView part={part} skeleton={skeleton}>
        {(sys) =>
          settings && (
            <div className="grid grid-cols-1 items-start gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 xl:gap-x-0 xl:divide-x xl:divide-separator">
              <TempTile temp={sys.soc_temp_c} t={settings} />
              <DiskTile disk={sys.disk} t={settings} />
              <PowerTile throttled={sys.throttled} />
              <LoadTile load={sys.load} />
              <UptimeTile sys={sys} />
            </div>
          )
        }
      </PartView>
    </BlockCard>
  );
}
