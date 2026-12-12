import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "./App";
import { failOverview } from "./test/handlers";
import { renderWithClient } from "./test/render";

describe("App", () => {
  it("renders the blocks in the order of the design sketch", async () => {
    renderWithClient(<App />);
    await screen.findByRole("grid", { name: "Container" });
    const names = screen
      .getAllByRole("region")
      .filter((r) => r.id.startsWith("blocco-") || r.getAttribute("aria-label") === "Da fare")
      .map((r) => r.getAttribute("aria-label") ?? document.getElementById(r.getAttribute("aria-labelledby")!)?.textContent);
    expect(names).toEqual(["Da fare", "Sistema", "Container", "Download", "Aggiornamenti", "Sicurezza e rete", "Firewall"]);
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
});

describe("App headings", () => {
  it("never skips a heading level", async () => {
    renderWithClient(<App />);
    await screen.findByRole("grid", { name: "Container" });
    const levels = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")].map((h) => Number(h.tagName[1]));
    expect(levels[0]).toBe(1);
    for (let i = 1; i < levels.length; i++) expect(levels[i]! - levels[i - 1]!).toBeLessThanOrEqual(1);
  });
});
