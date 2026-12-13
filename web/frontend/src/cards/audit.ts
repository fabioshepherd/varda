import type { AuditEntry, CategoryOption, UfwRule } from "../api/types";
import { type Proto, type RuleDraft, type Source, draftSummary, ruleSummary } from "./firewall/ruleSpec";

/**
 * Voci del registro dei comandi in italiano semplice. Le azioni e i testi di log sono quelli
 * scritti dall'agente (`varda_azioni/actions.py`, `jobs.py`, `firewall.py`).
 */

export type OutcomeColor = "default" | "accent" | "success" | "warning" | "danger";

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

function firewallText(params: Record<string, unknown>): string {
  if (params.op === "delete") {
    const rule = params.rule as UfwRule | null | undefined;
    return rule && typeof rule === "object" ? `elimina ${ruleSummary(rule)}` : "eliminazione di una regola";
  }
  const draft: RuleDraft = {
    action: params.action === "deny" ? "deny" : "allow",
    port: str(params.port) ?? "",
    proto: (str(params.proto) ?? "both") as Proto,
    source: (str(params.source) ?? "any") as Source,
    cidr: str(params.cidr) ?? "",
  };
  return draftSummary(draft);
}

/** "Riavvio del container emby", "Firewall: Consenti 8080/tcp da LAN", "Aggiunta magnet: Film"… */
export function actionText(entry: AuditEntry, categories: readonly CategoryOption[] | undefined): string {
  const p = entry.params;
  switch (entry.action) {
    case "add_magnet": {
      const kind = str(p.kind) ?? "?";
      return `Aggiunta magnet: ${categories?.find((c) => c.key === kind)?.label ?? kind}`;
    }
    case "restart_container":
      return `Riavvio del container ${str(p.container) ?? "?"}`;
    case "start_container":
      return `Avvio del container ${str(p.container) ?? "?"}`;
    case "stop_container":
      return `Arresto del container ${str(p.container) ?? "?"}`;
    case "project_start":
      return `Avvio del progetto ${str(p.project) ?? "?"}`;
    case "project_stop":
      return `Arresto del progetto ${str(p.project) ?? "?"}`;
    case "project_restart":
      return `Riavvio del progetto ${str(p.project) ?? "?"}`;
    case "library_delete": {
      const name = str(p.name) ?? "?";
      const season = str(p.season);
      return `Cancellazione dalla libreria: ${season ? `${name} · ${season}` : name}`;
    }
    case "reboot":
      return "Riavvio della Pi";
    case "apt_upgrade":
      return "Aggiornamento apt";
    case "images_update": {
      const project = str(p.project);
      return project ? `Aggiornamento immagini: ${project}` : "Aggiornamento di tutte le immagini";
    }
    case "firewall":
      return `Firewall: ${firewallText(p)}`;
    case "firewall_ack_error":
      return "Firewall: controllo manuale di ufw";
    default:
      return entry.action;
  }
}

// testi di `firewall.py`: MANUAL_REASON, ripristino interno ad apply, ripristino rimasto a metà
const FW_MANUAL = "annullata a mano";
const FW_NOT_APPLIED = "regola non applicata";
const FW_REVERTED = "annullata (";
const FW_REVERT_STUCK = /non riuscit|non valida/;

/**
 * Esito a parole e colore del `Chip`. Per il firewall il registro ha solo ok/annullato/errore/
 * in_corso: la distinzione (confermata, annullata a mano o automaticamente…) sta nel log.
 */
export function outcomeOf(entry: AuditEntry): { label: string; color: OutcomeColor } {
  const { outcome, log } = entry;
  if (outcome === "errore") return { label: "errore", color: "danger" };
  if (entry.action === "firewall_ack_error") return { label: "verificata a mano", color: "default" };
  if (entry.action === "firewall") {
    switch (outcome) {
      case "ok":
        return { label: "confermata", color: "success" };
      case "annullato":
        if (log.includes(FW_MANUAL)) return { label: "annullata a mano", color: "default" };
        if (log.includes(FW_REVERTED) && !log.includes(FW_NOT_APPLIED)) return { label: "annullata automaticamente", color: "warning" };
        return { label: "non applicata", color: "default" };
      case "in_corso":
        return FW_REVERT_STUCK.test(log) ? { label: "ripristino in sospeso", color: "warning" } : { label: "in attesa di conferma", color: "accent" };
    }
  }
  switch (outcome) {
    case "ok":
      return { label: "ok", color: "success" };
    case "annullato":
      return { label: "annullata", color: "default" };
    case "in_corso":
      return { label: "in corso", color: "accent" };
  }
}
