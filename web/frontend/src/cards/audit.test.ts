import { describe, expect, it } from "vitest";
import type { AuditEntry } from "../api/types";
import { overview } from "../test/fixtures";
import auditJson from "../test/audit.json";
import { actionText, outcomeOf } from "./audit";

const entries = auditJson as unknown as AuditEntry[];
const byId = (id: number) => entries.find((e) => e.id === id)!;
const categories = overview.settings.qbit_categories;

describe("audit entries in plain Italian", () => {
  it("names every action of the agent", () => {
    expect(entries.map((e) => actionText(e, categories))).toEqual([
      "Firewall: controllo manuale di ufw",
      "Firewall: Consenti 8443/tcp da LAN",
      "Aggiunta magnet: Serie",
      "Aggiornamento immagini: emby",
      "Firewall: Consenti 8080/tcp da Tailscale",
      "Firewall: Consenti 9000/tcp da ovunque",
      "Aggiunta magnet: Film",
      "Riavvio del container emby",
      "Firewall: Consenti 8096/tcp da LAN",
      "Aggiornamento apt",
    ]);
  });

  it("describes deletions, all-images updates, reboots and unknown actions", () => {
    const rule = { number: 4, port: "8082", proto: "tcp", interface: null, action: "ALLOW", direction: "IN", source: "Anywhere", v6: false, locked: false };
    const del = { ...byId(2), params: { op: "delete", action: null, port: null, proto: null, source: null, cidr: null, rule } };
    expect(actionText(del, categories)).toBe("Firewall: elimina 8082/tcp da ovunque");
    expect(actionText({ ...byId(7), params: { project: null } }, categories)).toBe("Aggiornamento di tutte le immagini");
    expect(actionText({ ...byId(1), action: "reboot" }, categories)).toBe("Riavvio della Pi");
    const lib = { ...byId(1), action: "library_delete", params: { section: "serie", name: "The White Lotus", season: null, size_bytes: 1, torrents: [] } };
    expect(actionText(lib, categories)).toBe("Cancellazione dalla libreria: The White Lotus");
    expect(actionText({ ...lib, params: { ...lib.params, season: "Season 1" } }, categories)).toBe("Cancellazione dalla libreria: The White Lotus · Season 1");
    expect(actionText({ ...byId(1), action: "qualcosa_di_nuovo" }, categories)).toBe("qualcosa_di_nuovo");
    expect(actionText({ ...byId(4), params: { kind: "musica" } }, undefined)).toBe("Aggiunta magnet: musica");
  });

  it("makes every firewall outcome readable", () => {
    expect(outcomeOf(byId(2))).toEqual({ label: "confermata", color: "success" });
    expect(outcomeOf(byId(5))).toEqual({ label: "annullata a mano", color: "default" });
    expect(outcomeOf(byId(6))).toEqual({ label: "annullata automaticamente", color: "warning" });
    expect(outcomeOf(byId(9))).toEqual({ label: "errore", color: "danger" });
    expect(outcomeOf(byId(10))).toEqual({ label: "verificata a mano", color: "default" });
    const notApplied = { ...byId(6), log: "aggiunta: allow 8080/tcp da tailscale0: annullata (regola non applicata: ERROR)" };
    expect(outcomeOf(notApplied)).toEqual({ label: "non applicata", color: "default" });
    expect(outcomeOf({ ...byId(6), outcome: "in_corso", log: "aggiunta: allow 8080/tcp da tailscale0" })).toEqual({ label: "in attesa di conferma", color: "accent" });
    expect(outcomeOf({ ...byId(6), outcome: "in_corso", log: "x; ufw reload non riuscito: boh" })).toEqual({ label: "ripristino in sospeso", color: "warning" });
  });

  it("uses plain outcomes for the other actions", () => {
    expect(outcomeOf(byId(4))).toEqual({ label: "ok", color: "success" });
    expect(outcomeOf(byId(8))).toEqual({ label: "errore", color: "danger" });
    expect(outcomeOf({ ...byId(1), outcome: "in_corso" })).toEqual({ label: "in corso", color: "accent" });
    expect(outcomeOf({ ...byId(1), outcome: "annullato" })).toEqual({ label: "annullata", color: "default" });
  });

  it("describes start, stop and project actions", () => {
    const e = (action: string, params: Record<string, unknown>) => ({ ...byId(1), action, params }) as AuditEntry;
    expect(actionText(e("start_container", { container: "emby" }), categories)).toBe("Avvio del container emby");
    expect(actionText(e("stop_container", { container: "emby" }), categories)).toBe("Arresto del container emby");
    expect(actionText(e("project_start", { project: "media" }), categories)).toBe("Avvio del progetto media");
    expect(actionText(e("project_stop", { project: "media" }), categories)).toBe("Arresto del progetto media");
    expect(actionText(e("project_restart", { project: "media" }), categories)).toBe("Riavvio del progetto media");
  });
});
