import { describe, expect, it } from "vitest";
import type { FirewallStatus, UfwRule } from "../../api/types";
import { overview } from "../../test/fixtures";
import { buildAddSpec, buildDeleteSpec, canDelete, cidrError, draftErrors, draftSummary, draftWarnings, emptyDraft, portError, portsOf, ruleSummary } from "./ruleSpec";

const rules = (overview.firewall as FirewallStatus).rules;
/** Porte d'accesso dell'agente finto (`settings.access_ports`: 22 e 443). */
const ACCESS = overview.settings.access_ports;
const rule = (n: number) => rules.find((r) => r.number === n) as UfwRule;

describe("portError (come l'agente: cifre ASCII 1–65535, a:b con a<b)", () => {
  it.each(["22", "8080", "1", "65535", "6000:6010"])("accepts %s", (p) => expect(portError(p)).toBeNull());
  it.each([
    ["", "Indica una porta."],
    ["0", "Le porte vanno da 1 a 65535."],
    ["65536", "Le porte vanno da 1 a 65535."],
    ["６０", "Solo cifre: una porta (8080) o un intervallo (6000:6010)."],
    ["80,443", "Solo cifre: una porta (8080) o un intervallo (6000:6010)."],
    ["http", "Solo cifre: una porta (8080) o un intervallo (6000:6010)."],
    [" 80", "Solo cifre: una porta (8080) o un intervallo (6000:6010)."],
    ["123456", "Solo cifre: una porta (8080) o un intervallo (6000:6010)."],
    ["6010:6000", "Nell'intervallo la prima porta deve essere minore della seconda."],
    ["6000:6000", "Nell'intervallo la prima porta deve essere minore della seconda."],
  ])("rejects %j", (p, msg) => expect(portError(p)).toBe(msg));
});

describe("cidrError", () => {
  it.each(["10.0.0.0/8", "192.168.1.7", "fd7a:115c:a1e0::/48"])("accepts %s", (c) => expect(cidrError(c)).toBeNull());
  it.each(["", "10.0.0.0/33", "300.1.1.1/8", "rete di casa", "10.0.0.0/8; rm"])("rejects %j", (c) => expect(cidrError(c)).not.toBeNull());
});

describe("draft", () => {
  it("form builds lan rule spec", () => {
    expect(buildAddSpec({ ...emptyDraft, port: "8080" })).toEqual({
      op: "add",
      action: "allow",
      port: "8080",
      proto: "tcp",
      source: "lan",
      cidr: null,
      rule: null,
    });
  });

  it("'entrambi' is proto null, cidr only with source cidr", () => {
    expect(buildAddSpec({ ...emptyDraft, action: "deny", port: "53", proto: "both", source: "cidr", cidr: " 10.0.0.0/8 " })).toEqual({
      op: "add",
      action: "deny",
      port: "53",
      proto: null,
      source: "cidr",
      cidr: "10.0.0.0/8",
      rule: null,
    });
    expect(buildAddSpec({ ...emptyDraft, port: "53", source: "any", cidr: "10.0.0.0/8" }).cidr).toBeNull();
  });

  it("range requires protocol", () => {
    expect(draftErrors({ ...emptyDraft, port: "6000:6010", proto: "both" }).proto).toBe("Per un intervallo scegli tcp o udp.");
    expect(draftErrors({ ...emptyDraft, port: "6000:6010", proto: "udp" }).proto).toBeUndefined();
    expect(draftErrors({ ...emptyDraft, port: "6000", proto: "both" }).proto).toBeUndefined();
  });

  it("asks for the network only with 'rete specifica'", () => {
    expect(draftErrors({ ...emptyDraft, port: "80", source: "cidr" }).cidr).toBe("Indica la rete, es. 10.0.0.0/8.");
    expect(draftErrors({ ...emptyDraft, port: "80", source: "lan", cidr: "boh" }).cidr).toBeUndefined();
  });

  it("summarises in plain Italian", () => {
    expect(draftSummary({ ...emptyDraft, port: "8080" })).toBe("Consenti 8080/tcp da LAN");
    expect(draftSummary({ ...emptyDraft, action: "deny", port: "6000:6010", proto: "udp", source: "any" })).toBe("Blocca 6000–6010/udp da ovunque");
    expect(draftSummary({ ...emptyDraft, port: "53", proto: "both", source: "tailscale" })).toBe("Consenti 53 (tcp e udp) da Tailscale");
    expect(draftSummary({ ...emptyDraft, port: "", source: "cidr", cidr: "10.0.0.0/8" })).toBe("Consenti … da 10.0.0.0/8");
  });

  it("warns, without blocking, for 'ovunque' and for ports 22 and 443", () => {
    expect(draftWarnings({ ...emptyDraft, port: "8080" }, ACCESS)).toEqual([]);
    expect(draftWarnings({ ...emptyDraft, port: "8080", source: "any" }, ACCESS)).toEqual([
      "Apre la porta a chiunque su internet, non solo alla LAN o a Tailscale.",
    ]);
    // una rete specifica larga quanto internet vale come "ovunque"
    const anywhere = "Apre la porta a chiunque su internet, non solo alla LAN o a Tailscale.";
    for (const cidr of ["0.0.0.0/0", "::/0", "10.0.0.0/7", "2000::/3"]) {
      expect(draftWarnings({ ...emptyDraft, port: "8080", source: "cidr", cidr }, ACCESS)).toEqual([anywhere]);
    }
    for (const cidr of ["10.0.0.0/8", "192.168.1.7", "fd7a:115c:a1e0::/48", ""]) {
      expect(draftWarnings({ ...emptyDraft, port: "8080", source: "cidr", cidr }, ACCESS)).toEqual([]);
    }
    expect(draftWarnings({ ...emptyDraft, action: "deny", port: "8080", source: "cidr", cidr: "0.0.0.0/0" }, ACCESS)).toEqual([]);
    // bloccare da ovunque non apre niente
    expect(draftWarnings({ ...emptyDraft, action: "deny", port: "8080", source: "any" }, ACCESS)).toEqual([]);
    const access = "Le porte 22 (SSH) e 443 (dashboard) tengono aperto l'accesso alla Pi: l'agente non le lascia modificare da qui.";
    expect(draftWarnings({ ...emptyDraft, port: "22" }, ACCESS)).toEqual([access]);
    expect(draftWarnings({ ...emptyDraft, port: "400:500" }, ACCESS)).toEqual([access]);
    expect(draftErrors({ ...emptyDraft, port: "22" })).toEqual({});
  });
});

describe("access ports from the agent's settings", () => {
  it("warns for every access port the agent protects, in words", () => {
    const ports = [22, 443, 8443];
    const text = "Le porte 22 (SSH), 443 (dashboard) e 8443 tengono aperto l'accesso alla Pi: l'agente non le lascia modificare da qui.";
    expect(draftWarnings({ ...emptyDraft, port: "8443" }, ports)).toEqual([text]);
    expect(draftWarnings({ ...emptyDraft, port: "8440:8450" }, ports)).toEqual([text]);
    expect(draftWarnings({ ...emptyDraft, port: "8443" }, ACCESS)).toEqual([]);
    expect(draftWarnings({ ...emptyDraft, port: "22" }, [22])).toEqual([
      "La porta 22 (SSH) tiene aperto l'accesso alla Pi: l'agente non la lascia modificare da qui.",
    ]);
  });
});

describe("delete", () => {
  it("sends the exact rule object as received", () => {
    expect(buildDeleteSpec(rule(7))).toEqual({ op: "delete", action: null, port: null, proto: null, source: null, cidr: null, rule: rule(7) });
    expect(ruleSummary(rule(7))).toBe("445/tcp da 192.168.1.0/24");
    expect(ruleSummary(rule(10))).toBe("8082 su tailscale0 da ovunque (IPv6)");
  });

  it("locked rule has no delete, nor any rule on port 22", () => {
    expect(canDelete(rule(1))).toBe(false);
    expect(canDelete(rule(7))).toBe(true);
    expect(canDelete({ ...rule(7), port: "22" })).toBe(false);
    expect(canDelete({ ...rule(7), port: "20:30" })).toBe(false);
    // porta che l'agente non sa leggere (profilo): la rifiuterebbe
    expect(canDelete({ ...rule(7), port: "OpenSSH" })).toBe(false);
  });

  it("portsOf reads ports like the agent", () => {
    expect(portsOf("80,443")).toEqual(new Set([80, 443]));
    expect(portsOf("20:22")).toEqual(new Set([20, 21, 22]));
    expect(portsOf("Anywhere")).toBeNull();
  });
});
