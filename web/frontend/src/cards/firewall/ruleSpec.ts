import type { RuleSpec, UfwRule } from "../../api/types";

/**
 * Regole del modulo firewall. Rispecchiano i controlli dell'agente
 * (`pokedex_azioni/firewall.py`: `RuleSpec`, `_port_numbers`, `_check_allowed`) per dire
 * subito cosa non va; l'autorità resta l'agente, che rifiuta comunque con 400/409.
 */

export type Action = "allow" | "deny";
/** "both" = entrambi: l'agente vuole `proto: null`. */
export type Proto = "tcp" | "udp" | "both";
export type Source = "lan" | "tailscale" | "any" | "cidr";

export interface RuleDraft {
  action: Action;
  port: string;
  proto: Proto;
  source: Source;
  cidr: string;
}

export const emptyDraft: RuleDraft = { action: "allow", port: "", proto: "tcp", source: "lan", cidr: "" };

export const ACTION_LABEL: Record<Action, string> = { allow: "Consenti", deny: "Blocca" };
export const SOURCE_LABEL: Record<Source, string> = { lan: "LAN", tailscale: "Tailscale", any: "ovunque", cidr: "rete specifica" };

/** Cosa tiene aperto una porta d'accesso nota; le altre si dicono solo col numero. */
const ACCESS_PORT_ROLE: Record<number, string> = { 22: "SSH", 443: "dashboard" };

/**
 * Avviso per le porte d'accesso (`settings.access_ports` dell'agente: la 22 più le porte delle
 * regole bloccate). Con 22 e 443: "Le porte 22 (SSH) e 443 (dashboard) tengono aperto…".
 */
export function accessWarning(accessPorts: readonly number[]): string {
  const names = accessPorts.map((p) => (ACCESS_PORT_ROLE[p] ? `${p} (${ACCESS_PORT_ROLE[p]})` : String(p)));
  if (names.length === 1) return `La porta ${names[0]} tiene aperto l'accesso alla Pi: l'agente non la lascia modificare da qui.`;
  const list = `${names.slice(0, -1).join(", ")} e ${names[names.length - 1]}`;
  return `Le porte ${list} tengono aperto l'accesso alla Pi: l'agente non le lascia modificare da qui.`;
}

// solo cifre ASCII, come `_PORT_RE` dell'agente (niente \d: accetterebbe cifre Unicode)
const PORT_RE = /^[0-9]{1,5}(:[0-9]{1,5})?$/;
const DIGITS_RE = /^[0-9]{1,5}$/;

export function isRange(port: string): boolean {
  return PORT_RE.test(port) && port.includes(":");
}

export function portError(port: string): string | null {
  if (port === "") return "Indica una porta.";
  if (!PORT_RE.test(port)) return "Solo cifre: una porta (8080) o un intervallo (6000:6010).";
  const [lo, hi] = port.split(":").map(Number) as [number, number | undefined];
  if (lo < 1 || lo > 65535 || (hi !== undefined && (hi < 1 || hi > 65535))) return "Le porte vanno da 1 a 65535.";
  if (hi !== undefined && lo >= hi) return "Nell'intervallo la prima porta deve essere minore della seconda.";
  return null;
}

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/;
const IPV6_RE = /^[0-9a-fA-F:]*:[0-9a-fA-F:]*(?:\/(\d{1,3}))?$/;

/** Controllo di forma di una rete (IPv4 o IPv6, prefisso facoltativo); il resto lo fa l'agente. */
export function cidrError(cidr: string): string | null {
  const value = cidr.trim();
  if (value === "") return "Indica la rete, es. 10.0.0.0/8.";
  const v4 = IPV4_RE.exec(value);
  if (v4) {
    const octetsOk = v4.slice(1, 5).every((o) => Number(o) <= 255);
    const prefixOk = v4[5] === undefined || Number(v4[5]) <= 32;
    if (octetsOk && prefixOk) return null;
  } else {
    const v6 = IPV6_RE.exec(value);
    if (v6 && (v6[1] === undefined || Number(v6[1]) <= 128)) return null;
  }
  return "Rete non valida: usa la forma 10.0.0.0/8.";
}

export interface DraftErrors {
  port?: string;
  proto?: string;
  cidr?: string;
}

export function draftErrors(d: RuleDraft): DraftErrors {
  const out: DraftErrors = {};
  const port = portError(d.port);
  if (port) out.port = port;
  if (isRange(d.port) && d.proto === "both") out.proto = "Per un intervallo scegli tcp o udp.";
  if (d.source === "cidr") {
    const cidr = cidrError(d.cidr);
    if (cidr) out.cidr = cidr;
  }
  return out;
}

/** Corpo per `/actions/firewall/{preview,apply}`: tutti i campi, `null` dove non servono. */
export function buildAddSpec(d: RuleDraft): RuleSpec {
  return {
    op: "add",
    action: d.action,
    port: d.port,
    proto: d.proto === "both" ? null : d.proto,
    source: d.source,
    cidr: d.source === "cidr" ? d.cidr.trim() : null,
    rule: null,
  };
}

/** Eliminazione: la regola esattamente come arrivata nella panoramica (l'agente la cerca per contenuto). */
export function buildDeleteSpec(rule: UfwRule): RuleSpec {
  return { op: "delete", action: null, port: null, proto: null, source: null, cidr: null, rule };
}

function portText(port: string): string {
  return port.replace(":", "–");
}

/** Riassunto in italiano semplice: "Consenti 8080/tcp da LAN". */
export function draftSummary(d: RuleDraft): string {
  const port = d.port === "" ? "…" : portText(d.port);
  const what = d.proto === "both" ? `${port} (tcp e udp)` : `${port}/${d.proto}`;
  const from = d.source === "cidr" ? d.cidr.trim() || "una rete specifica" : SOURCE_LABEL[d.source];
  return `${ACTION_LABEL[d.action]} ${d.port === "" ? "…" : what} da ${from}`;
}

/** Riassunto di una regola esistente: "445/tcp da 192.168.1.0/24", "8082 su tailscale0 da ovunque (IPv6)". */
export function ruleSummary(r: UfwRule): string {
  const port = r.proto ? `${r.port}/${r.proto}` : r.port;
  const on = r.interface ? ` su ${r.interface}` : "";
  const src = r.source.replace(/\s*\(v6\)$/, "");
  const from = src === "Anywhere" ? "ovunque" : src;
  return `${port}${on} da ${from}${r.v6 ? " (IPv6)" : ""}`;
}

/** Porte coperte da "22", "6000:6010", "80,443"; null se non numerica (come `_port_numbers`). */
export function portsOf(port: string): Set<number> | null {
  const out = new Set<number>();
  for (const part of port.split(",")) {
    const [lo, hi = lo] = part.split(":") as [string, string | undefined];
    if (!DIGITS_RE.test(lo) || !DIGITS_RE.test(hi ?? "")) return null;
    const a = Number(lo);
    const b = Number(hi);
    if (a > b) return null;
    for (let p = a; p <= b; p++) out.add(p);
  }
  return out;
}

/** Prefisso più corto di /8 (anche /0: 0.0.0.0/0, ::/0): una "rete specifica" grande come internet. */
export const WIDE_PREFIX = 8;

export function isWideCidr(cidr: string): boolean {
  const value = cidr.trim();
  if (cidrError(value) !== null) return false;
  const slash = value.indexOf("/");
  return slash >= 0 && Number(value.slice(slash + 1)) < WIDE_PREFIX;
}

/** Avvisi che non bloccano: decide l'agente. `accessPorts` = `settings.access_ports`. */
export function draftWarnings(d: RuleDraft, accessPorts: readonly number[]): string[] {
  const out: string[] = [];
  const anywhere = d.source === "any" || (d.source === "cidr" && isWideCidr(d.cidr));
  if (d.action === "allow" && anywhere) out.push("Apre la porta a chiunque su internet, non solo alla LAN o a Tailscale.");
  const ports = portError(d.port) === null ? portsOf(d.port) : null;
  if (ports && accessPorts.some((p) => ports.has(p))) out.push(accessWarning(accessPorts));
  return out;
}

/** "Elimina" solo dove l'agente lo permette: niente regole bloccate, porta 22 o porte illeggibili. */
export function canDelete(r: UfwRule): boolean {
  if (r.locked) return false;
  const ports = portsOf(r.port);
  return ports !== null && !ports.has(22);
}
