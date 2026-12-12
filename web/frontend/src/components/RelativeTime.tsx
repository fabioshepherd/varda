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

/** Tempo relativo ("5 minuti fa") con data e ora complete nel tooltip. `ms` in millisecondi. */
export function RelativeTime({ ms, prefix }: { ms: number; prefix?: string }) {
  const now = useNow();
  const absolute = formatDateTime(ms);
  return (
    <Tooltip delay={300}>
      <Tooltip.Trigger aria-label={`${prefix ? `${prefix} ` : ""}${absolute}`} className="rounded-sm outline-none focus-visible:focus-ring">
        <time dateTime={new Date(ms).toISOString()} className="underline decoration-dotted underline-offset-2">
          {prefix ? `${prefix} ` : ""}
          {formatRelative(ms, now)}
        </time>
      </Tooltip.Trigger>
      <Tooltip.Content>{absolute}</Tooltip.Content>
    </Tooltip>
  );
}
