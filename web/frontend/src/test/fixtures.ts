import type { ActionResult, Library, RecodeReport, AuditEntry, HistoryPoint, FirewallLastChange, FirewallPending, FirewallPreview, FirewallStatus, Job, Me, Overview, Throttled } from "../api/types";
import auditJson from "./audit.json";
import libraryJson from "./library.json";
import recodeJson from "./recode.json";
import overviewJson from "./overview.json";

/**
 * Panoramica reale dell'agente finto (`varda-agent serve --fake`, fixture prese da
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
  id: "varda-job-1797085338-0267",
  action: "apt_upgrade",
  state: "in_corso",
  started_at: 1797085338,
  log: "",
  audit_id: 1,
};

export const aptJobDone: Job = { ...aptJobRunning, state: "ok", log: "Lettura degli elenchi dei pacchetti...\nFatto.\n" };

export const imagesJobRunning: Job = {
  id: "varda-job-1797085338-7265",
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

/*
 * Risposte reali dell'agente finto (`serve --fake`, 12/12/2026) al firewall (Task 15):
 * POST /actions/firewall/preview e /apply con
 * {"op":"add","action":"allow","port":"8080","proto":"tcp","source":"lan"},
 * preview di {"op":"delete","rule":<regola 7, 445/tcp da 192.168.1.0/24>}, poi /confirm.
 * Le regole comprendono la 443/tcp bloccata su tailscale0 (v4 e v6), come sulla Pi.
 * `dry_run_output` è simulato dall'agente finto ("(simulazione) " + argv dopo --dry-run).
 */
export const fwPreviewAdd: FirewallPreview = {
  argv: ["ufw", "allow", "proto", "tcp", "from", "192.168.1.0/24", "to", "any", "port", "8080"],
  dry_run_output: "(simulazione) allow proto tcp from 192.168.1.0/24 to any port 8080\n",
};
export const fwPreviewDelete: FirewallPreview = {
  argv: ["ufw", "--force", "delete", "7"],
  dry_run_output: "(simulazione) --force delete 7\n",
};
export const fwPending: FirewallPending = {
  deadline: 1797087284,
  audit_id: 1,
  description: "aggiunta: allow 8080/tcp da LAN 192.168.1.0/24",
  seconds_left: 120,
};
export const fwConfirmResult: ActionResult = { ok: true, message: "Modifica del firewall confermata", audit_id: 1 };
/** POST /actions/firewall/revert ("Annulla ora") con una modifica in attesa; senza → 409. */
export const fwRevertResult: ActionResult = { ok: true, message: "Modifica del firewall annullata", audit_id: 1 };
export const fwNothingPendingDetail = "nessuna modifica del firewall in attesa";
/** `firewall.last_change` dopo "Annulla ora" (stessa forma per "confermata" e "annullata_auto"). */
export function fwLastChange(outcome: FirewallLastChange["outcome"], at: number = overview.generated_at - 60): FirewallLastChange {
  return { description: "aggiunta: allow 8080/tcp da LAN 192.168.1.0/24", outcome, at };
}
/** 409: porta 22 o porta di una regola bloccata (anche dentro un intervallo, es. 400:500). */
export const fwLockedPortDetail = "la porta 22 e le porte delle regole bloccate non si toccano";
/** 400: porta con cifre non ASCII ("８０"). */
export const fwBadPortDetail = "regola non valida: Value error, porta non valida";
/** 409: seconda modifica mentre un'altra aspetta conferma. */
export const fwPendingConflictDetail = "c'è già una modifica del firewall in attesa di conferma";
/** Voce "Da fare" con una modifica in attesa. */
export const fwPendingTodo = { id: "firewall-pending", level: "critico", text: "modifica firewall da confermare", block: "firewall" } as const;

/** Voce critica dell'agente quando l'ultimo esito è "errore" (R26). */
export const fwErrorTodo = { id: "firewall-error", level: "critico", text: "firewall: annullamento non riuscito, controllare ufw", block: "firewall" } as const;

/** Panoramica con (o senza) una modifica del firewall in attesa, e la sua voce "Da fare". */
export function overviewWithPending(pending: FirewallPending | null, lastChange: FirewallLastChange | null = null): Overview {
  const fw = overview.firewall as FirewallStatus;
  return overviewWith({
    firewall: { ...fw, pending, last_change: lastChange },
    todo: [
      ...(pending ? [fwPendingTodo] : []),
      ...(lastChange?.outcome === "errore" ? [fwErrorTodo] : []),
      ...overview.todo,
    ],
  });
}

/*
 * Copia delle regole mancante (R26), dall'agente finto: apply, copia cancellata, poi
 * POST /actions/firewall/revert → 500 e `last_change` con esito "errore".
 */
export const fwRevertMissingDetail = "copia delle regole mancante: modifica non annullata, controllare ufw";
export function fwErrorLastChange(at: number = overview.generated_at - 60): FirewallLastChange {
  return {
    description: "copia delle regole mancante: la modifica potrebbe essere ancora attiva, controllare ufw (aggiunta: allow 8080/tcp da LAN 192.168.1.0/24)",
    outcome: "errore",
    at,
  };
}

/*
 * "Ho controllato ufw", dall'agente finto (`serve --fake`, 12/12/2026), dopo l'esito "errore"
 * qui sopra: POST /actions/firewall/ack-error → risultato e `last_change` "verificata_a_mano";
 * ripetuto senza errore da chiudere → 409.
 */
export const fwAckResult: ActionResult = { ok: true, message: "Avviso del firewall chiuso", audit_id: 2 };
export const fwNothingToAckDetail = "nessun errore del firewall da chiudere";
export function fwAckLastChange(at: number = overview.generated_at - 30): FirewallLastChange {
  return { description: "controllo manuale di ufw dichiarato dalla dashboard", outcome: "verificata_a_mano", at };
}

/** Voce "Da fare" dell'agente per una cartella di categoria non montata nel container di qBittorrent. */
export const qbitMountTodo = { id: "qbit-mount:/docs", level: "avviso", text: "qBittorrent: cartella /docs non montata", block: "download" } as const;

/** Registro dell'agente finto (`seed_demo` in `agent/src/varda_agent/fake.py`, adesso = 1797069600). */
export const audit = auditJson as unknown as AuditEntry[];
export const AUDIT_NOW_S = 1797069600;

/** Metriche dello storico dell'agente finto (`GET /history`). */
export const historyMetrics = ["disk_free_bytes", "disk_temp:sda", "soc_temp"];

/**
 * Punti brevi per i test: tre secchi da 5 min, l'ultimo 5 min prima di `generated_at` della
 * panoramica (dati al passo), con valori diversi per metrica e intervallo.
 */
export function historySeries(metric: string, range: string): HistoryPoint[] {
  const base = metric === "disk_free_bytes" ? 900e9 : metric.startsWith("disk_temp:") ? 36 : range === "7d" ? 50 : 48;
  const t0 = overview.generated_at - 900;
  return [0, 1, 2].map((i) => [t0 + i * 300, base + i] as HistoryPoint);
}

/** Libreria reale dell'agente finto (`GET /library` di `serve --fake`, 13/12/2026). */
export const library = libraryJson as unknown as Library;

/** Candidati alla ricodifica dell'agente finto (`GET /library/recode` di `serve --fake`, 13/12/2026). */
export const recode = recodeJson as unknown as RecodeReport;
