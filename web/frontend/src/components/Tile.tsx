import { cn } from "@heroui/react";
import type { ReactNode } from "react";
import type { Level } from "../thresholds";

/**
 * Una cella della riga: etichetta, numero grande, didascalia, sempre in quest'ordine e con le
 * stesse altezze, così numeri e didascalie stanno sulla stessa linea in tutte le celle.
 * `adornment` sta accanto al numero (anello del disco, pallino), `extra` sotto la didascalia.
 */
export function Tile({
  label,
  value,
  caption,
  adornment,
  badge,
  hint,
  tone,
  extra,
}: {
  label: string;
  value: ReactNode;
  caption: ReactNode;
  adornment?: ReactNode;
  /** Chip a destra dell'etichetta (stato della temperatura): la riga ha altezza fissa. */
  badge?: ReactNode;
  /** Spiegazione accanto all'etichetta (`InfoHint`). */
  hint?: ReactNode;
  /** Colore del numero quando non è nella norma; la didascalia lo dice anche a parole. */
  tone?: "warning";
  extra?: ReactNode;
}) {
  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-col gap-1.5">
      <div className="flex h-5 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1">
          <p data-slot="stat-label" className="truncate text-xs font-medium tracking-wide text-muted uppercase">
            {label}
          </p>
          {hint}
        </div>
        {badge}
      </div>
      <div data-slot="stat-value" className="flex h-10 items-center gap-2.5">
        {adornment}
        <span
          className={cn(
            "truncate text-3xl font-semibold tracking-tight tabular-nums",
            tone === "warning" && "text-warning-soft-foreground",
          )}
        >
          {value}
        </span>
      </div>
      <p data-slot="stat-caption" className="min-h-4 truncate text-xs text-muted tabular-nums">
        {caption}
      </p>
      {extra}
    </div>
  );
}

const TICK_BG: Record<Level, string> = { success: "bg-success", warning: "bg-warning", danger: "bg-danger" };
const SCALE_TEXT: Record<Level, string> = {
  success: "text-muted",
  warning: "text-warning-soft-foreground",
  danger: "text-danger-soft-foreground",
};

export interface Mark {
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
export function ThresholdBar({ children, marks, max }: { children: ReactNode; marks: Mark[]; max: number }) {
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
