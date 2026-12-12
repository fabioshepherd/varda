// Soglie del piano (Global Constraints), uguali ai default di `agent/config.example.toml`.
// Servono solo per colorare i valori: le voci "Da fare" le decide l'agente.
export const DISK_WARN_PCT = 85;
export const DISK_CRIT_PCT = 95;
export const SOC_TEMP_MAX_C = 75;
/** Sopra questa la SoC è "calda" (ambra); sopra `SOC_TEMP_MAX_C` "troppo calda" (rosso). */
export const SOC_TEMP_WARN_C = 65;
/** Fondo scala del meter della temperatura: oltre 85 °C la Pi riduce la frequenza da sola. */
export const SOC_SCALE_MAX_C = 85;

export type Level = "success" | "warning" | "danger";

export function tempLevel(celsius: number): Level {
  return celsius > SOC_TEMP_MAX_C ? "danger" : celsius > SOC_TEMP_WARN_C ? "warning" : "success";
}

export function diskLevel(usedPct: number): Level {
  return usedPct >= DISK_CRIT_PCT ? "danger" : usedPct >= DISK_WARN_PCT ? "warning" : "success";
}
