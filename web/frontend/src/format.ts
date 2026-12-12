// Formattazione italiana (it-IT) di numeri, grandezze e tempi.
const LOCALE = "it-IT";

const UNITS = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;
const SHORT_BYTE = "B";

function scale(bytes: number): [number, (typeof UNITS)[number]] {
  let value = bytes;
  let i = 0;
  while (Math.abs(value) >= 1000 && i < UNITS.length - 1) {
    value /= 1000;
    i += 1;
  }
  return [value, UNITS[i]!];
}

function unit(value: number, unitName: string, maxFraction = 1): string {
  return new Intl.NumberFormat(LOCALE, {
    style: "unit",
    unit: unitName,
    unitDisplay: "short",
    maximumFractionDigits: maxFraction,
  }).format(value);
}

/** 899999997952 → "900 GB" (unità decimali, come `df -H` e qBittorrent). */
export function formatBytes(bytes: number): string {
  const [value, u] = scale(bytes);
  if (u === "byte") return `${unit(value, "byte", 0).replace(/\s*byte$/, "")} ${SHORT_BYTE}`;
  return unit(value, u);
}

/** 2100000 → "2,1 MB/s". */
export function formatRate(bytesPerSecond: number): string {
  const [value, u] = scale(bytesPerSecond);
  if (u === "byte") return `${unit(value, "byte", 0).replace(/\s*byte$/, "")} ${SHORT_BYTE}/s`;
  return unit(value, `${u}-per-second`);
}

/** Finestra del firewall a parole: 120 → "2 minuti", 60 → "1 minuto", 90 → "90 secondi". */
export function formatWindow(seconds: number): string {
  if (seconds >= 60 && seconds % 60 === 0) {
    const m = seconds / 60;
    return m === 1 ? "1 minuto" : `${m} minuti`;
  }
  return seconds === 1 ? "1 secondo" : `${seconds} secondi`;
}

/** 52.4 → "52 °C". */
export function formatTemp(celsius: number): string {
  return unit(celsius, "celsius", 0);
}

/** 77.5 → "77,5%". */
export function formatPercent(pct: number): string {
  return new Intl.NumberFormat(LOCALE, { style: "percent", maximumFractionDigits: 1 }).format(pct / 100);
}

/** Carico medio a 1, 5 e 15 minuti: "0,42 · 0,55 · 0,61". */
export function formatLoad(load: readonly number[]): string {
  const nf = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return load.map((v) => nf.format(v)).join(" · ");
}

/** Durata compatta con le due unità più grandi: "12 g 3 h", "5 h 12 min", "30 min". */
export function formatDuration(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return h > 0 ? `${d} g ${h} h` : `${d} g`;
  if (h > 0) return m > 0 ? `${h} h ${m} min` : `${h} h`;
  if (m > 0) return `${m} min`;
  return "meno di 1 min";
}

/** Ora del giorno "HH:MM" da un timestamp in millisecondi. */
export function formatClock(ms: number): string {
  return new Intl.DateTimeFormat(LOCALE, { hour: "2-digit", minute: "2-digit" }).format(ms);
}

/** Data e ora complete, per i tooltip: "sabato 12 dicembre 2026 alle ore 13:36:45". */
export function formatDateTime(ms: number): string {
  return new Intl.DateTimeFormat(LOCALE, { dateStyle: "full", timeStyle: "medium" }).format(ms);
}

/** Data e ora brevi, per le didascalie: "8 dic, 11:05". */
export function formatShortDateTime(ms: number): string {
  const day = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "short" }).format(ms);
  return `${day}, ${formatClock(ms)}`;
}

const RELATIVE_STEPS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

/** Tempo relativo: "5 minuti fa", "ieri", "adesso". */
export function formatRelative(ms: number, now: number = Date.now()): string {
  const diff = ms - now;
  const rtf = new Intl.RelativeTimeFormat("it", { numeric: "auto" });
  for (const [u, size] of RELATIVE_STEPS) {
    if (Math.abs(diff) >= size) return rtf.format(Math.round(diff / size), u);
  }
  return "adesso";
}

/** Conto alla rovescia "mm:ss" ("01:05"); mai negativo. `seconds` interi. */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
