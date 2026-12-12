import { Tooltip } from "@heroui/react";
import { useEffect, useState } from "react";
import { formatDateTime, formatRelative } from "../format";

/** Ora corrente che si aggiorna ogni `everyMs` (per i tempi relativi). */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(t);
  }, [everyMs]);
  return now;
}

/**
 * Tempo relativo ("5 minuti fa") con data e ora complete nel tooltip. `ms` in millisecondi.
 * `plain`: senza sottolineatura, dove il tempo è un'etichetta di colonna (linea del tempo SSH)
 * e sottolineato sembrerebbe un collegamento.
 */
export function RelativeTime({ ms, prefix, plain }: { ms: number; prefix?: string; plain?: boolean }) {
  const now = useNow();
  const absolute = formatDateTime(ms);
  return (
    <Tooltip delay={300}>
      <Tooltip.Trigger aria-label={`${prefix ? `${prefix} ` : ""}${absolute}`} className="rounded-sm outline-none focus-visible:focus-ring">
        <time dateTime={new Date(ms).toISOString()} className={plain ? "cursor-help" : "underline decoration-dotted underline-offset-2"}>
          {prefix ? `${prefix} ` : ""}
          {formatRelative(ms, now)}
        </time>
      </Tooltip.Trigger>
      <Tooltip.Content>{absolute}</Tooltip.Content>
    </Tooltip>
  );
}
