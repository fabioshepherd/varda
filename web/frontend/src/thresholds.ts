import type { Settings } from "./api/types";

// Soglie dell'agente (`settings` nella panoramica, da `/etc/pokedex-agent/config.toml`).
// Servono solo per colorare i valori: le voci "Da fare" le decide l'agente.
export type Thresholds = Pick<Settings, "disk_warn_pct" | "disk_crit_pct" | "soc_temp_warn_c" | "soc_temp_max_c">;

/** Fondo scala del meter della temperatura: oltre 85 °C la Pi riduce la frequenza da sola (hardware, non configurazione). */
export const SOC_SCALE_MAX_C = 85;

export type Level = "success" | "warning" | "danger";

/** Sopra `soc_temp_warn_c` la SoC è "calda" (ambra); sopra `soc_temp_max_c` "troppo calda" (rosso). */
export function tempLevel(celsius: number, t: Thresholds): Level {
  return celsius > t.soc_temp_max_c ? "danger" : celsius > t.soc_temp_warn_c ? "warning" : "success";
}

export function diskLevel(usedPct: number, t: Thresholds): Level {
  return usedPct >= t.disk_crit_pct ? "danger" : usedPct >= t.disk_warn_pct ? "warning" : "success";
}
