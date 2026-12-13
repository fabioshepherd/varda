import { Chip, Meter, Skeleton, Tooltip } from "@heroui/react";
import type { ReactNode } from "react";
import { Button as AriaButton } from "react-aria-components";
import { useOverviewPart, useSettings } from "../api/queries";
import type { DiskUsage, Memory, SystemStatus, Throttled } from "../api/types";
import { BlockCard, PartView } from "../components/Card";
import { StatusDot } from "../components/StatusDot";
import { formatBytes, formatDuration, formatLoad, formatPercent, formatShortDateTime, formatTemp } from "../format";
import { Tile, ThresholdBar } from "../components/Tile";
import { type Level, SOC_SCALE_MAX_C, type Thresholds, diskLevel, memLevel, tempLevel } from "../thresholds";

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


const dash = <span className="text-muted">—</span>;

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

function MemoryTile({ memory, t }: { memory: Memory | null; t: Thresholds }) {
  if (memory === null) return <Tile label="RAM" value={dash} caption="non letta" />;
  const level = memLevel(memory.used_pct, t);
  return (
    <Tile
      label="RAM"
      value={formatPercent(memory.used_pct)}
      caption={`${formatBytes(memory.used_bytes)} su ${formatBytes(memory.total_bytes)}`}
      extra={
        <>
          <ThresholdBar max={100} marks={[{ at: t.mem_warn_pct, level: "warning" }]}>
            <Meter aria-label="RAM" value={memory.used_pct} color={level} size="sm">
              <Meter.Track>
                <Meter.Fill />
              </Meter.Track>
            </Meter>
          </ThresholdBar>
          {memory.swap_used_bytes > 0 && (
            <p className="text-xs text-muted tabular-nums">swap {formatBytes(memory.swap_used_bytes)}</p>
          )}
        </>
      }
    />
  );
}

/** "i" accanto a un'etichetta: pulsante raggiungibile da tastiera, spiegazione nel tooltip. */
function InfoHint({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip delay={200}>
      <AriaButton
        aria-label={label}
        className="inline-flex size-4 shrink-0 cursor-(--cursor-interactive) items-center justify-center rounded-2xl text-muted outline-none focus-visible:focus-ring data-[hovered=true]:text-foreground"
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5">
          <circle cx="8" cy="8" r="6.25" />
          <path d="M8 7.25v4" strokeLinecap="round" />
          <circle cx="8" cy="4.9" r="0.4" fill="currentColor" />
        </svg>
      </AriaButton>
      <Tooltip.Content className="max-w-64">
        <p>{children}</p>
      </Tooltip.Content>
    </Tooltip>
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

/**
 * Carico medio (processi che vogliono la CPU) letto contro i core: con 4 core, 4 = CPU piena.
 * Ambra solo sopra i core; senza il numero dei core resta neutro.
 */
function LoadTile({ load, cores }: { load: SystemStatus["load"]; cores: number | null }) {
  const [one, , fifteen] = load.map((v) => formatLoad([v]));
  const over = cores !== null && load[0] > cores;
  const coresText = cores === null ? null : `${over ? "sopra i" : "su"} ${cores} core`;
  return (
    <Tile
      label="Carico"
      value={one}
      tone={over ? "warning" : undefined}
      hint={
        <InfoHint label="Cos'è il carico">
          {cores === null
            ? "Quanti processi in media vogliono la CPU. Un valore pari al numero di core vuol dire CPU piena; sopra, qualcosa aspetta."
            : `Quanti processi in media vogliono la CPU. Con ${cores} core, ${cores} vuol dire CPU piena; sopra, qualcosa aspetta.`}
        </InfoHint>
      }
      caption={[coresText, `media 15 min ${fifteen}`].filter(Boolean).join(" · ")}
    />
  );
}

function UptimeTile({ sys }: { sys: SystemStatus }) {
  const since = Date.now() - sys.uptime_s * 1000;
  return <Tile label="Acceso da" value={formatDuration(sys.uptime_s)} caption={`avvio ${formatShortDateTime(since)}`} />;
}

const skeleton = (
  <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
    {[0, 1, 2, 3, 4, 5].map((i) => (
      <div key={i} className="flex flex-col gap-2.5">
        <Skeleton className="h-3 w-24 rounded-2xl" />
        <Skeleton className="h-8 w-24 rounded-2xl" />
        <Skeleton className="h-3 w-28 rounded-2xl" />
      </div>
    ))}
  </div>
);

/** Riga dei numeri grandi in cima alla Panoramica: SoC, disco, RAM, alimentazione, carico, uptime. */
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
            // sei celle in una riga non ci stanno (max 1280 px: etichetta e chip della temperatura,
            // tacche 85/95 del disco): da lg due righe da tre, le tre barre in alto
            <div className="grid grid-cols-1 items-start gap-x-10 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
              <TempTile temp={sys.soc_temp_c} t={settings} />
              <DiskTile disk={sys.disk} t={settings} />
              <MemoryTile memory={sys.memory} t={settings} />
              <PowerTile throttled={sys.throttled} />
              <LoadTile load={sys.load} cores={sys.cpu_count} />
              <UptimeTile sys={sys} />
            </div>
          )
        }
      </PartView>
    </BlockCard>
  );
}
