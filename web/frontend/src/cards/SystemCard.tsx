import { Chip, Meter, ProgressCircle, Skeleton } from "@heroui/react";
import type { ReactNode } from "react";
import { useOverviewPart } from "../api/queries";
import type { DiskUsage, SystemStatus, Throttled } from "../api/types";
import { BlockCard, PartView } from "../components/Card";
import { StatusDot } from "../components/StatusDot";
import { formatBytes, formatDuration, formatLoad, formatPercent, formatShortDateTime, formatTemp } from "../format";
import { DISK_CRIT_PCT, DISK_WARN_PCT, SOC_TEMP_MAX_C } from "../thresholds";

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

/** Scala del meter della temperatura: oltre 85 °C la Pi riduce la frequenza da sola. */
const SOC_SCALE_MAX = 85;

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
  extra,
}: {
  label: string;
  value: ReactNode;
  caption: ReactNode;
  adornment?: ReactNode;
  extra?: ReactNode;
}) {
  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-col gap-1.5 px-1 sm:px-5 sm:first:ps-0">
      <p data-slot="stat-label" className="truncate text-xs font-medium tracking-wide text-muted uppercase">
        {label}
      </p>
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

function TempTile({ temp }: { temp: number | null }) {
  if (temp === null) return <Tile label="Temperatura SoC" value={dash} caption="sensore non letto" />;
  const color = temp > SOC_TEMP_MAX_C ? "danger" : temp > SOC_TEMP_MAX_C - 10 ? "warning" : "success";
  return (
    <Tile
      label="Temperatura SoC"
      value={formatTemp(temp)}
      caption={`soglia ${SOC_TEMP_MAX_C} °C`}
      extra={
        <Meter
          aria-label={`Temperatura SoC ${formatTemp(temp)}, soglia ${SOC_TEMP_MAX_C} °C`}
          value={Math.min(temp, SOC_SCALE_MAX)}
          maxValue={SOC_SCALE_MAX}
          color={color}
          size="sm"
          className="mt-1"
        >
          <Meter.Track>
            <Meter.Fill />
          </Meter.Track>
        </Meter>
      }
    />
  );
}

function DiskTile({ disk }: { disk: DiskUsage | null }) {
  if (disk === null) return <Tile label="Disco" value={dash} caption="non montato" />;
  const color = disk.used_pct >= DISK_CRIT_PCT ? "danger" : disk.used_pct >= DISK_WARN_PCT ? "warning" : "accent";
  return (
    <Tile
      label={`Disco ${disk.path}`}
      value={formatPercent(disk.used_pct)}
      caption={`${formatBytes(disk.free_bytes)} liberi su ${formatBytes(disk.total_bytes)}`}
      adornment={
        <ProgressCircle
          aria-label={`Disco ${disk.path}`}
          value={disk.used_pct}
          color={color}
          size="lg"
          className="shrink-0"
          formatOptions={{ style: "percent", maximumFractionDigits: 1 }}
        >
          <ProgressCircle.Track>
            <ProgressCircle.TrackCircle />
            <ProgressCircle.FillCircle />
          </ProgressCircle.Track>
        </ProgressCircle>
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
  <div className="grid grid-cols-2 gap-6 lg:grid-cols-5">
    {[0, 1, 2, 3, 4].map((i) => (
      <div key={i} className="flex flex-col gap-2.5">
        <Skeleton className="h-3 w-24 rounded-sm" />
        <Skeleton className="h-8 w-24 rounded-2xl" />
        <Skeleton className="h-3 w-28 rounded-sm" />
      </div>
    ))}
  </div>
);

/** Riga dei numeri grandi in cima alla Panoramica: SoC, disco, alimentazione, carico, uptime. */
export function SystemCard() {
  const part = useOverviewPart("system");
  return (
    <BlockCard
      block="sistema"
      title="Sistema"
      busy={part.kind === "loading"}
      description={part.kind === "ready" ? `host ${part.value.hostname}` : undefined}
    >
      <PartView part={part} skeleton={skeleton}>
        {(sys) => (
          <div className="grid grid-cols-1 items-start gap-y-6 sm:grid-cols-2 lg:grid-cols-5 lg:divide-x lg:divide-separator">
            <TempTile temp={sys.soc_temp_c} />
            <DiskTile disk={sys.disk} />
            <PowerTile throttled={sys.throttled} />
            <LoadTile load={sys.load} />
            <UptimeTile sys={sys} />
          </div>
        )}
      </PartView>
    </BlockCard>
  );
}
