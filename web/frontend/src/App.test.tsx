import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { fwPending, overviewWithPending } from "./test/fixtures";
import { failOverview, server, serveOverview } from "./test/handlers";
import { http, HttpResponse } from "msw";
import { library } from "./test/fixtures";
import { renderWithClient } from "./test/render";

vi.mock("uplot", () => import("./test/uplotMock"));

const blockNames = () =>
  screen
    .getAllByRole("region")
    .filter((r) => r.id.startsWith("blocco-") || r.getAttribute("aria-label") === "Da fare")
    .map((r) => r.getAttribute("aria-label") ?? document.getElementById(r.getAttribute("aria-labelledby")!)?.textContent);

describe("App", () => {
  it("renders Panoramica in the order of the design sketch", async () => {
    renderWithClient(<App />);
    await screen.findByText("qbittorrent");
    expect(screen.getByRole("tab", { name: "Panoramica", selected: true })).toBeInTheDocument();
    expect(blockNames()).toEqual(["Da fare", "Sistema", "Servizi", "Download", "Container", "Aggiornamenti"]);
  });

  it("shows 'agente non disponibile' when the backend answers 502 or 504", async () => {
    failOverview(504, "l'agente non ha risposto in tempo");
    renderWithClient(<App />);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Agente non disponibile")).toBeInTheDocument();
    expect(within(alert).getByText("l'agente non ha risposto in tempo")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Sistema" })).getByText("Dati non disponibili.")).toBeInTheDocument();
  });

  it("shows 'accesso non consentito' on 403", async () => {
    failOverview(403, "accesso negato");
    renderWithClient(<App />);
    expect(await within(await screen.findByRole("alert")).findByText("Accesso non consentito")).toBeInTheDocument();
  });

  it("never skips a heading level", async () => {
    renderWithClient(<App />);
    await screen.findByText("qbittorrent");
    const levels = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")].map((h) => Number(h.tagName[1]));
    expect(levels[0]).toBe(1);
    for (let i = 1; i < levels.length; i++) expect(levels[i]! - levels[i - 1]!).toBeLessThanOrEqual(1);
  });
});

describe("App tabs", () => {
  it("opens the tab named in the hash and follows hash changes", async () => {
    window.location.hash = "#firewall";
    renderWithClient(<App />);
    expect(screen.getByRole("tab", { name: "Firewall", selected: true })).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "Firewall" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Download" })).not.toBeInTheDocument();

    act(() => {
      window.location.hash = "#storico";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(await screen.findByRole("region", { name: "Temperatura SoC" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Registro dei comandi" })).toBeInTheDocument();
  });

  it("writes the selected tab to the hash", async () => {
    renderWithClient(<App />);
    await userEvent.click(screen.getByRole("tab", { name: /Sicurezza/ }));
    expect(window.location.hash).toBe("#sicurezza");
    expect(await screen.findByRole("region", { name: "Sicurezza e rete" })).toBeInTheDocument();
  });

  it("falls back to Panoramica for an unknown hash", () => {
    window.location.hash = "#boh";
    renderWithClient(<App />);
    expect(screen.getByRole("tab", { name: "Panoramica", selected: true })).toBeInTheDocument();
  });

  it("a todo item opens the right tab and focuses its block", async () => {
    renderWithClient(<App />);
    await userEvent.click(await screen.findByRole("button", { name: /3 accessi SSH falliti/ }));
    expect(window.location.hash).toBe("#sicurezza");
    await waitFor(() => expect(screen.getByRole("heading", { name: "Sicurezza e rete" })).toHaveFocus());
    // e dalla scheda Sicurezza una voce della Panoramica riporta indietro
    await userEvent.click(screen.getByRole("button", { name: /qbittorrent: non sano/ }));
    expect(window.location.hash).toBe("#panoramica");
    await waitFor(() => expect(screen.getByRole("heading", { name: "Container" })).toHaveFocus());
  });

  it("shows how many todo items each other tab has", async () => {
    renderWithClient(<App />);
    expect(await screen.findByRole("tab", { name: "Sicurezza, 1 da fare" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Firewall" })).toBeInTheDocument();
  });
});

describe("App firewall pending", () => {
  it("the pending todo lands on the Firewall tab, with the banner on top", async () => {
    serveOverview(overviewWithPending(fwPending));
    renderWithClient(<App />);
    await userEvent.click(await screen.findByRole("button", { name: /modifica firewall da confermare/ }));
    expect(window.location.hash).toBe("#firewall");
    await waitFor(() => expect(screen.getByRole("heading", { name: "Firewall" })).toHaveFocus());
    const card = screen.getByRole("region", { name: "Firewall" });
    const banner = within(card).getByRole("region", { name: "Modifica del firewall da confermare" });
    // il banner è il primo contenuto del blocco, subito sotto il titolo
    const first = card.querySelector('[role="region"]');
    expect(first).toBe(banner);
    expect(within(banner).getByRole("button", { name: "Tutto ok, mantieni" })).toBeInTheDocument();
  });
});

describe("App, scheda Libreria", () => {
  it("orders the tabs with Libreria after Panoramica", async () => {
    renderWithClient(<App />);
    await screen.findByText("qbittorrent");
    expect(screen.getAllByRole("tab", { name: /^(Panoramica|Libreria|Sicurezza|Firewall|Storico)/ }).map((t) => t.textContent?.match(/^[A-Za-z]+/)?.[0])).toEqual([
      "Panoramica",
      "Libreria",
      "Sicurezza",
      "Firewall",
      "Storico",
    ]);
  });

  it("opens from #libreria and keeps heading levels", async () => {
    window.location.hash = "#libreria";
    renderWithClient(<App />);
    expect(await screen.findByRole("region", { name: "Libreria" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Libreria", selected: true })).toBeInTheDocument();
    await screen.findByText("Film uno (2019)");
    const levels = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")].map((h) => Number(h.tagName[1]));
    expect(levels[0]).toBe(1);
    for (let i = 1; i < levels.length; i++) expect(levels[i]! - levels[i - 1]!).toBeLessThanOrEqual(1);
  });

  it("does not read the library while another tab is active", async () => {
    let calls = 0;
    server.use(
      http.get("/api/library", () => {
        calls += 1;
        return HttpResponse.json(library);
      }),
    );
    renderWithClient(<App />);
    await screen.findByText("qbittorrent");
    await new Promise((r) => setTimeout(r, 100));
    expect(calls).toBe(0);
    await userEvent.click(screen.getByRole("tab", { name: "Libreria" }));
    await waitFor(() => expect(calls).toBe(1));
  });
});
