import { Chip, Label, Meter, Skeleton, Tooltip } from "@heroui/react";
import { useOverviewPart } from "../api/queries";
import type { DiskUsage, Throttled } from "../api/types";
import { BlockCard, Fact, Facts, PartView } from "../components/Card";
import { formatBytes, formatDuration, formatLoad, formatTemp } from "../format";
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

function ThrottledFlags({ throttled }: { throttled: Throttled | null }) {
  if (throttled === null) return <span className="text-muted">non disponibile</span>;
  const active = THROTTLED_FLAGS.filter(([key]) => throttled[key] === true);
  if (active.length === 0) {
    return (
      <Chip size="sm" color="success" variant="soft">
        nessun problema
      </Chip>
    );
  }
  return (
    <>
      {active.map(([key, label]) => (
        <Chip key={key} size="sm" color={key.endsWith("_now") ? "danger" : "warning"} variant="soft">
          {label}
        </Chip>
      ))}
    </>
  );
}

function DiskMeter({ disk }: { disk: DiskUsage }) {
  const color = disk.used_pct >= DISK_CRIT_PCT ? "danger" : disk.used_pct >= DISK_WARN_PCT ? "warning" : "accent";
  return (
    <div className="flex flex-col gap-1">
      <Meter value={disk.used_pct} color={color} size="sm" formatOptions={{ style: "percent", maximumFractionDigits: 1 }}>
        <Label>Disco {disk.path}</Label>
        <Meter.Output />
        <Meter.Track>
          <Meter.Fill />
        </Meter.Track>
      </Meter>
      <p className="text-xs text-muted tabular-nums">
        {formatBytes(disk.free_bytes)} liberi su {formatBytes(disk.total_bytes)}
      </p>
    </div>
  );
}

const skeleton = (
  <>
    {[0, 1, 2, 3].map((i) => (
      <div key={i} className="flex justify-between gap-4">
        <Skeleton className="h-4 w-20 rounded" />
        <Skeleton className="h-4 w-24 rounded" />
      </div>
    ))}
    <Skeleton className="mt-2 h-2 w-full rounded-full" />
  </>
);

export function SystemCard() {
  const part = useOverviewPart("system");
  return (
    <BlockCard
      block="sistema"
      title="Sistema"
      busy={part.kind === "loading"}
      description={part.kind === "ready" ? part.value.hostname : undefined}
    >
      <PartView part={part} skeleton={skeleton}>
        {(sys) => (
          <>
            <Facts>
              <Fact label="Temperatura SoC">
                {sys.soc_temp_c === null ? (
                  <span className="text-muted">non disponibile</span>
                ) : sys.soc_temp_c > SOC_TEMP_MAX_C ? (
                  <Chip size="sm" color="danger" variant="soft">
                    {formatTemp(sys.soc_temp_c)}
                  </Chip>
                ) : (
                  <span>{formatTemp(sys.soc_temp_c)}</span>
                )}
              </Fact>
              <Fact label="Alimentazione">
                <ThrottledFlags throttled={sys.throttled} />
              </Fact>
              <Fact label="Acceso da">
                <span>{formatDuration(sys.uptime_s)}</span>
              </Fact>
              <Fact label="Carico">
                <Tooltip delay={300}>
                  <Tooltip.Trigger
                    aria-label={`Carico medio a 1, 5 e 15 minuti: ${formatLoad(sys.load)}`}
                    className="rounded-sm outline-none focus-visible:focus-ring"
                  >
                    <span className="underline decoration-dotted underline-offset-2">{formatLoad(sys.load)}</span>
                  </Tooltip.Trigger>
                  <Tooltip.Content>Carico medio a 1, 5 e 15 minuti (4 core)</Tooltip.Content>
                </Tooltip>
              </Fact>
            </Facts>
            {sys.disk ? <DiskMeter disk={sys.disk} /> : <p className="text-sm text-muted">Disco dei media non montato.</p>}
          </>
        )}
      </PartView>
    </BlockCard>
  );
}
