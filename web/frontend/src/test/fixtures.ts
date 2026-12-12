import type { ActionResult, Job, Me, Overview, Throttled } from "../api/types";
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

/*
 * Risposte reali dell'agente finto (`serve --fake`, 12/12/2026) alle azioni del Task 14:
 * POST /actions/apt-upgrade, poi GET /jobs/<id>; POST /actions/container-restart {"name":"emby"}.
 */
export const aptJobRunning: Job = {
  id: "pokedex-job-1797085338-0267",
  action: "apt_upgrade",
  state: "in_corso",
  started_at: 1797085338,
  log: "",
  audit_id: 1,
};

export const aptJobDone: Job = { ...aptJobRunning, state: "ok", log: "Lettura degli elenchi dei pacchetti...\nFatto.\n" };

export const imagesJobRunning: Job = {
  id: "pokedex-job-1797085338-7265",
  action: "images_update",
  state: "in_corso",
  started_at: 1797085338,
  log: "",
  audit_id: 3,
};

export const restartResult: ActionResult = { ok: true, message: "Container emby riavviato", audit_id: 2 };
export const magnetResult: ActionResult = { ok: true, message: "Magnet aggiunto", audit_id: 4 };
export const rebootResult: ActionResult = { ok: true, message: "Riavvio tra 5 secondi", audit_id: 5 };

/** 400 dell'agente per un magnet senza hash (`{"detail": ...}`). */
export const magnetInvalidDetail = "richiesta non valida: magnet senza hash valido (xt=urn:btih: o urn:btmh:)";
