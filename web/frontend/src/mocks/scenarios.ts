/*
 * Scenari della panoramica per `npm run dev` con MSW nel browser (`?mock=<scenario>`, solo in
 * sviluppo) e per gli screenshot del Task 18 (`scripts/screenshots.ts`). Partono dalla
 * panoramica reale dell'agente finto (`src/test/overview.json`); le voci "Da fare" hanno i testi
 * e l'ordine di `varda_azioni/todo.py` (critico, avviso, info).
 */
import type { Container, FirewallStatus, HistoryPoint, Overview, SecurityStatus, SystemStatus, TodoItem, Torrent } from "../api/types";
import { fwErrorLastChange, fwErrorTodo, fwPending, fwPendingTodo, overview } from "../test/fixtures";

export const SCENARIOS = ["tutto-ok", "molte-segnalazioni", "qbittorrent-giu", "firewall-in-attesa"] as const;
export type Scenario = (typeof SCENARIOS)[number];

export const isScenario = (s: string | null): s is Scenario => (SCENARIOS as readonly string[]).includes(s ?? "");

const base = () => structuredClone(overview);
const sys = (o: Overview) => o.system as SystemStatus;
const sec = (o: Overview) => o.security as SecurityStatus;
const fw = (o: Overview) => o.firewall as FirewallStatus;

function allOk(): Overview {
  const o = base();
  o.containers = (o.containers as Container[]).map((c) => ({
    ...c,
    state: "running",
    raw_state: "running",
    health: c.health === null ? null : "healthy",
    status_text: c.health === null ? "Up 3 days" : "Up 3 days (healthy)",
  }));
  o.downloads = (o.downloads as Torrent[]).filter((t) => t.problem === null);
  o.apt = { checked_at: o.generated_at - 1800, packages: [], touches_docker: [] };
  o.images = (o.images as NonNullable<Extract<Overview["images"], unknown[]>>).map((i) => ({
    ...i,
    remote_digest: i.local_digest,
    update_available: false,
  }));
  const s = sec(o);
  s.ssh_recent = s.ssh_recent.filter((a) => a.ok);
  s.ssh_failed_24h = 0;
  sys(o).reboot_required = null;
  o.todo = [];
  return o;
}

function manyAlerts(): Overview {
  const o = base();
  const s = sys(o);
  s.soc_temp_c = 78.4;
  s.throttled = { ...s.throttled!, raw: "0x50005", undervoltage_now: true, throttled_now: true };
  const total = s.disk!.total_bytes;
  s.disk = { ...s.disk!, used_bytes: total * 0.962, free_bytes: total * 0.038, used_pct: 96.2 };
  // Pi 4 da 4 GB con la RAM quasi piena e un po' di swap; carico sopra i 4 core
  s.memory = {
    total_bytes: 3_978_485_760,
    available_bytes: 306_343_403,
    used_bytes: 3_672_142_357,
    used_pct: 92.3,
    swap_total_bytes: 104_853_504,
    swap_used_bytes: 41_943_040,
  };
  s.load = [5.12, 4.4, 3.05];
  const torrents = o.downloads as Torrent[];
  torrents.push({
    hash: "dddddddddddddddddddddddddddddddddddddddd",
    name: "Documentario con file mancanti",
    category: "film",
    progress: 0.63,
    dlspeed: 0,
    upspeed: 0,
    state: "missingFiles",
    eta_s: null,
    problem: "errore",
  });
  sec(o).ssh_new_ips = ["198.51.100.7"];
  fw(o).last_change = fwErrorLastChange();
  const todo: TodoItem[] = [
    { id: "disk", level: "critico", text: "disco 96%", block: "sistema" },
    { id: "throttled", level: "critico", text: "throttling o sottotensione in corso", block: "sistema" },
    { id: "ssh-new:198.51.100.7", level: "critico", text: "accesso SSH da IP nuovo: 198.51.100.7", block: "sicurezza" },
    fwErrorTodo,
    ...overview.todo.filter((t) => t.level === "avviso" && t.block !== "sistema" && t.id !== "reboot-required" && t.id !== "torrent:bloccato" && t.id !== "ssh-failed"),
    { id: "memory", level: "avviso", text: "RAM quasi piena (92 %)", block: "sistema" },
    ...overview.todo.filter((t) => t.id === "reboot-required"),
    { id: "soc", level: "avviso", text: "SoC 78 °C", block: "sistema" },
    { id: "torrent:errore", level: "avviso", text: "1 torrent in errore", block: "download" },
    ...overview.todo.filter((t) => t.id === "torrent:bloccato" || t.id === "ssh-failed"),
    ...overview.todo.filter((t) => t.level === "info"),
  ];
  o.todo = todo;
  return o;
}

function qbitDown(): Overview {
  const o = base();
  o.downloads = { error: "non raggiungibile" };
  o.qbit_setup = { error: "non raggiungibile" };
  const todo = overview.todo.filter((t) => t.id !== "torrent:bloccato");
  const info = todo.findIndex((t) => t.level === "info");
  todo.splice(info, 0, { id: "qbit", level: "avviso", text: "qBittorrent non raggiungibile", block: "download" });
  o.todo = todo;
  return o;
}

function firewallPending(): Overview {
  const o = base();
  fw(o).pending = { ...fwPending, seconds_left: 87 };
  o.todo = [fwPendingTodo, ...overview.todo];
  return o;
}

export function scenarioOverview(s: Scenario): Overview {
  switch (s) {
    case "tutto-ok":
      return allOk();
    case "molte-segnalazioni":
      return manyAlerts();
    case "qbittorrent-giu":
      return qbitDown();
    case "firewall-in-attesa":
      return firewallPending();
  }
}

/**
 * Storico plausibile per i grafici: un punto ogni 5 min (24 h) o ogni ora (7 g, 30 g) fino a
 * `generated_at`, con un ciclo giornaliero; lo spazio libero scende piano.
 */
export function scenarioHistory(metric: string, range: string, end: number): HistoryPoint[] {
  const span = range === "24h" ? 86_400 : range === "7d" ? 7 * 86_400 : 30 * 86_400;
  const step = range === "24h" ? 300 : 3600;
  const points: HistoryPoint[] = [];
  for (let t = end - span + step; t <= end; t += step) {
    const day = Math.sin(((t % 86_400) / 86_400) * 2 * Math.PI - Math.PI / 2);
    const jitter = Math.sin(t / 997) * 0.6;
    let v: number;
    if (metric === "soc_temp") v = 49 + 4 * day + jitter;
    else if (metric.startsWith("disk_temp:")) v = 37 + 2 * day + jitter / 2;
    else v = 900e9 + ((end - t) / 86_400) * 6e9 + Math.sin(t / 50_000) * 2e9;
    points.push([t, Math.round(v * 10) / 10] as HistoryPoint);
  }
  return points;
}
