import type { Me, Overview, Throttled } from "../api/types";
import overviewJson from "./overview.json";

/**
 * Panoramica reale dell'agente finto (`pokedex-agent serve --fake`, fixture prese da
 * output veri dei comandi). Rigenerarla con:
 *   curl --unix-socket <sock> http://x/overview | python3 -m json.tool > src/test/overview.json
 * Il JSON importato ha stringhe generiche al posto delle unioni letterali, da qui il cast.
 */
export const overview = overviewJson as unknown as Overview;

export const me: Me = { login: "fabio@example.com", name: "Fabio" };

/** `vcgencmd get_throttled` → `throttled=0x50000` (agent/tests/fixtures/throttled_0x50000.txt). */
export const throttled0x50000: Throttled = {
  raw: "0x50000",
  undervoltage_now: false,
  freq_capped_now: false,
  throttled_now: false,
  soft_temp_limit_now: false,
  undervoltage_since_boot: true,
  freq_capped_since_boot: false,
  throttled_since_boot: true,
  soft_temp_limit_since_boot: false,
};

/** Copia profonda della panoramica con alcune parti sostituite. */
export function overviewWith(patch: Partial<Overview>): Overview {
  return { ...structuredClone(overview), ...patch };
}
