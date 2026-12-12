import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { AUDIT_NOW_S, audit } from "../test/fixtures";
import { server } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { AuditCard } from "./AuditCard";

describe("AuditCard", () => {
  it("asks the agent for the last 100 entries and lists them with action and outcome", async () => {
    const urls: string[] = [];
    server.use(
      http.get("/api/audit", ({ request }) => {
        urls.push(new URL(request.url).search);
        return HttpResponse.json(audit);
      }),
    );
    renderWithClient(<AuditCard />);
    const region = screen.getByRole("region", { name: "Registro dei comandi" });
    const row = await within(region).findByRole("button", { name: /Firewall: Consenti 8080\/tcp da Tailscale/ });
    expect(row).toHaveTextContent("annullata automaticamente");
    expect(urls).toEqual(["?limit=100"]);
    expect(within(region).getByRole("button", { name: /Firewall: Consenti 9000\/tcp da ovunque/ })).toHaveTextContent("annullata a mano");
    expect(within(region).getByRole("button", { name: /Firewall: Consenti 8096\/tcp da LAN/ })).toHaveTextContent("confermata");
    expect(within(region).getByRole("button", { name: /controllo manuale di ufw/ })).toHaveTextContent("verificata a mano");
  });

  it("one tab stop per entry: the time is plain text, the exact time is in the opened entry", async () => {
    renderWithClient(<AuditCard />);
    const region = screen.getByRole("region", { name: "Registro dei comandi" });
    const row = await within(region).findByRole("button", { name: /Aggiornamento immagini: emby/ });
    const entry = row.closest("li")!;
    expect(within(entry).getAllByRole("button")).toEqual([row]);
    await userEvent.click(row);
    const when = new Intl.DateTimeFormat("it-IT", { dateStyle: "full", timeStyle: "medium" }).format(audit.find((e) => e.action === "images_update")!.ts * 1000);
    expect(within(entry).getByText(`Quando: ${when}`)).toBeInTheDocument();
  });

  it("audit expands log", async () => {
    renderWithClient(<AuditCard />);
    const row = await screen.findByRole("button", { name: /Aggiornamento immagini: emby/ });
    expect(row).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(row);
    expect(row).toHaveAttribute("aria-expanded", "true");
    const log = await screen.findByLabelText("Log: Aggiornamento immagini: emby");
    expect(log).toHaveTextContent("TLS handshake timeout");
    expect(log.tagName).toBe("PRE");
    expect(screen.getByLabelText("Parametri: Aggiornamento immagini: emby")).toHaveTextContent("project");
    expect(screen.getByLabelText("Parametri: Aggiornamento immagini: emby")).toHaveTextContent("emby");
  });

  it("rows are plain buttons named with their time: no heading per row", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AUDIT_NOW_S * 1000);
    try {
      renderWithClient(<AuditCard />);
      const region = screen.getByRole("region", { name: "Registro dei comandi" });
      const row = await within(region).findByRole("button", { name: "20 ore fa, Aggiornamento immagini: emby, errore" });
      expect(row.tagName).toBe("BUTTON");
      expect(row).toHaveAttribute("aria-expanded", "false");
      expect(within(region).getAllByRole("heading")).toHaveLength(1); // solo il titolo della card
      await userEvent.click(row);
      expect(row).toHaveAttribute("aria-expanded", "true");
      expect(document.getElementById(row.getAttribute("aria-controls")!)).toHaveTextContent("TLS handshake timeout");
    } finally {
      vi.useRealTimers();
    }
  });

  it("filters to errors only", async () => {
    renderWithClient(<AuditCard />);
    await screen.findByRole("button", { name: /Aggiornamento apt/ });
    await userEvent.click(screen.getByRole("switch", { name: /solo errori/ }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Aggiornamento apt/ })).not.toBeInTheDocument());
    const rows = screen.getAllByRole("button", { name: /errore/ });
    expect(rows).toHaveLength(audit.filter((e) => e.outcome === "errore").length);
  });

  it("shows when an entry happened, with the exact time on hover", async () => {
    renderWithClient(<AuditCard />);
    await screen.findByRole("button", { name: /Aggiornamento apt/ });
    const first = new Date(audit[0]!.ts * 1000).toISOString();
    expect(document.querySelector(`time[datetime="${first}"]`)).not.toBeNull();
  });

  it("says so when nothing has been done yet", async () => {
    server.use(http.get("/api/audit", () => HttpResponse.json([])));
    renderWithClient(<AuditCard />);
    expect(await screen.findByText("Nessun comando eseguito finora.")).toBeInTheDocument();
  });

  it("says so when the register cannot be read", async () => {
    server.use(http.get("/api/audit", () => HttpResponse.json({ detail: "agente non raggiungibile" }, { status: 502 })));
    renderWithClient(<AuditCard />);
    expect(await screen.findByText("Registro non disponibile: agente non raggiungibile.")).toBeInTheDocument();
  });
});
