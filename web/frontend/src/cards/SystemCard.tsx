import { Chip, Meter, ProgressCircle, Skeleton, Tooltip } from "@heroui/react";
import type { ReactNode } from "react";
import { useOverviewPart } from "../api/queries";
import type { DiskUsage, SystemStatus, Throttled } from "../api/types";
import { BlockCard, PartView } from "../components/Card";
import { StatusDot } from "../components/StatusDot";
import { formatBytes, formatDateTime, formatDuration, formatPercent, formatTemp } from "../format";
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

function Tile({ label, value, children }: { label: string; value: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 px-1 sm:px-4">
      <p className="text-xs font-medium tracking-wide text-muted uppercase">{label}</p>
      <div className="flex min-w-0 flex-col gap-2">
        <span className="text-3xl font-semibold tracking-tight tabular-nums">{value}</span>
        {children}
      </div>
    </div>
  );
}

function TempTile({ temp }: { temp: number | null }) {
  if (temp === null) return <Tile label="Temperatura SoC" value={<span className="text-muted">—</span>} />;
  const color = temp > SOC_TEMP_MAX_C ? "danger" : temp > SOC_TEMP_MAX_C - 10 ? "warning" : "success";
  return (
    <Tile label="Temperatura SoC" value={formatTemp(temp)}>
      <Meter
        aria-label={`Temperatura SoC ${formatTemp(temp)}, soglia ${SOC_TEMP_MAX_C} °C`}
        value={Math.min(temp, SOC_SCALE_MAX)}
        maxValue={SOC_SCALE_MAX}
        color={color}
        size="sm"
      >
        <Meter.Track>
          <Meter.Fill />
        </Meter.Track>
      </Meter>
      <span className="text-xs text-muted">soglia {SOC_TEMP_MAX_C} °C</span>
    </Tile>
  );
}

function DiskTile({ disk }: { disk: DiskUsage | null }) {
  if (disk === null) {
    return (
      <Tile label="Disco" value={<span className="text-muted">—</span>}>
        <span className="text-xs text-muted">non montato</span>
      </Tile>
    );
  }
  const color = disk.used_pct >= DISK_CRIT_PCT ? "danger" : disk.used_pct >= DISK_WARN_PCT ? "warning" : "accent";
  return (
    <div className="flex min-w-0 items-center gap-4 px-1 sm:px-4">
      <ProgressCircle
        aria-label={`Disco ${disk.path}`}
        value={disk.used_pct}
        color={color}
        className="progress-circle--xl shrink-0"
        formatOptions={{ style: "percent", maximumFractionDigits: 1 }}
      >
        <ProgressCircle.Track>
          <ProgressCircle.TrackCircle />
          <ProgressCircle.FillCircle />
        </ProgressCircle.Track>
      </ProgressCircle>
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-xs font-medium tracking-wide text-muted uppercase">Disco {disk.path}</p>
        <div className="flex flex-col">
          <span className="text-3xl font-semibold tracking-tight tabular-nums">{formatPercent(disk.used_pct)}</span>
          <span className="text-xs text-muted tabular-nums">
            {formatBytes(disk.free_bytes)} liberi su {formatBytes(disk.total_bytes)}
          </span>
        </div>
      </div>
    </div>
  );
}

function PowerTile({ throttled }: { throttled: Throttled | null }) {
  if (throttled === null) return <Tile label="Alimentazione" value={<span className="text-muted">—</span>} />;
  const active = THROTTLED_FLAGS.filter(([key]) => throttled[key] === true);
  const now = active.some(([key]) => key.endsWith("_now"));
  return (
    <Tile
      label="Alimentazione"
      value={
        <span className="flex items-center gap-2">
          <StatusDot tone={active.length === 0 ? "success" : now ? "danger" : "warning"} className="[&>span]:size-2.5" />
          {active.length === 0 ? "ok" : now ? "problemi" : "da controllare"}
        </span>
      }
    >
      {active.length === 0 ? (
        <span className="text-xs text-muted">nessun problema</span>
      ) : (
        <div className="flex flex-wrap gap-1">
          {active.map(([key, label]) => (
            <Chip key={key} size="sm" color={key.endsWith("_now") ? "danger" : "warning"} variant="soft">
              {label}
            </Chip>
          ))}
        </div>
      )}
    </Tile>
  );
}

function UptimeTile({ sys }: { sys: SystemStatus }) {
  const since = Date.now() - sys.uptime_s * 1000;
  return (
    <Tile label="Acceso da" value={formatDuration(sys.uptime_s)}>
      <Tooltip delay={300}>
        <Tooltip.Trigger className="w-fit rounded-sm outline-none focus-visible:focus-ring">
          <span className="text-xs text-muted underline decoration-dotted underline-offset-2">{sys.hostname}</span>
        </Tooltip.Trigger>
        <Tooltip.Content>Acceso dal {formatDateTime(since)}</Tooltip.Content>
      </Tooltip>
    </Tile>
  );
}

const skeleton = (
  <div className="grid grid-cols-2 gap-6 lg:grid-cols-4">
    {[0, 1, 2, 3].map((i) => (
      <div key={i} className="flex flex-col gap-3 px-4">
        <Skeleton className="h-3 w-24 rounded" />
        <Skeleton className="h-8 w-28 rounded-lg" />
        <Skeleton className="h-2 w-full rounded-full" />
      </div>
    ))}
  </div>
);

/** Riga dei numeri grandi in cima alla Panoramica: SoC, disco, alimentazione, uptime. */
export function SystemCard() {
  const part = useOverviewPart("system");
  return (
    <BlockCard block="sistema" title="Sistema" busy={part.kind === "loading"}>
      <PartView part={part} skeleton={skeleton}>
        {(sys) => (
          <div className="grid grid-cols-1 gap-y-6 sm:grid-cols-2 sm:divide-separator lg:grid-cols-4 lg:divide-x">
            <TempTile temp={sys.soc_temp_c} />
            <DiskTile disk={sys.disk} />
            <PowerTile throttled={sys.throttled} />
            <UptimeTile sys={sys} />
          </div>
        )}
      </PartView>
    </BlockCard>
  );
}
