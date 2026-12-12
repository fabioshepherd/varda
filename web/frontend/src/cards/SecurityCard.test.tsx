import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { SecurityStatus } from "../api/types";
import { overview, overviewWith } from "../test/fixtures";
import { serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { SecurityCard, ipOrigin } from "./SecurityCard";

const security = overview.security as SecurityStatus;

describe("SecurityCard", () => {
  it("shows failed SSH attempts, addresses and listening ports", async () => {
    renderWithClient(<SecurityCard />);
    const card = await screen.findByRole("region", { name: "Sicurezza e rete" });
    expect(await within(card).findByText("192.168.1.10")).toBeInTheDocument();
    expect(within(card).getByText("3").closest(".chip")).toHaveClass("chip--warning");
    const ssh = within(card).getByRole("list", { name: "Ultimi accessi SSH" });
    expect(within(ssh).getAllByText(/ha fallito l'accesso/)).toHaveLength(3);
    const ports = within(card).getByRole("grid", { name: "Porte in ascolto" });
    expect(within(ports).getByText("32400/tcp")).toBeInTheDocument();
  });

  it("raises SSH logins from never-seen IPs", async () => {
    serveOverview(overviewWith({ security: { ...security, ssh_new_ips: ["198.51.100.7"] } }));
    renderWithClient(<SecurityCard />);
    expect(await screen.findByText("Accesso SSH da IP mai visti")).toBeInTheDocument();
    expect(screen.getByText("198.51.100.7", { selector: ".alert__description" })).toBeInTheDocument();
  });

  it("SSH accesses are a timeline: time, coloured dot, who and what, IP and origin", async () => {
    renderWithClient(<SecurityCard />);
    const ssh = await screen.findByRole("list", { name: "Ultimi accessi SSH" });
    const items = within(ssh).getAllByRole("listitem");
    expect(items).toHaveLength(6);
    const [first, second] = items as [HTMLElement, HTMLElement];
    expect(first).toHaveTextContent("pi è entrato");
    expect(within(first).getByText("192.168.1.20 · LAN")).toBeInTheDocument();
    expect(first.querySelector(".bg-success")).not.toBeNull();
    expect(within(first).getByRole("button", { name: /^sabato 12 dicembre 2026/ })).toBeInTheDocument();
    expect(second).toHaveTextContent("test ha fallito l'accesso");
    expect(within(second).getByText("203.0.113.8 · internet")).toBeInTheDocument();
    expect(second.querySelector(".bg-warning")).not.toBeNull();
  });

  it("says when there are no recent SSH accesses", async () => {
    serveOverview(overviewWith({ security: { ...security, ssh_recent: [] } }));
    renderWithClient(<SecurityCard />);
    expect(await screen.findByText("Nessun accesso SSH recente.")).toBeInTheDocument();
  });

  it("derives the origin from the IP ranges", () => {
    expect(ipOrigin("192.168.1.20")).toBe("LAN");
    expect(ipOrigin("192.168.255.1")).toBe("LAN");
    expect(ipOrigin("192.169.0.1")).toBe("internet");
    expect(ipOrigin("100.64.0.1")).toBe("Tailscale");
    expect(ipOrigin("100.101.12.4")).toBe("Tailscale");
    expect(ipOrigin("100.127.255.254")).toBe("Tailscale");
    expect(ipOrigin("100.128.0.1")).toBe("internet");
    expect(ipOrigin("45.142.120.7")).toBe("internet");
    expect(ipOrigin("fd7a:115c:a1e0::1")).toBe("Tailscale");
    expect(ipOrigin("not an ip")).toBe("internet");
  });
});
