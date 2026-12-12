import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { SystemStatus } from "../api/types";
import { overview, overviewWith, throttled0x50000 } from "../test/fixtures";
import { serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { SystemCard } from "./SystemCard";

const system = overview.system as SystemStatus;

describe("SystemCard", () => {
  it("SystemCard renders throttled flags in Italian", async () => {
    serveOverview(overviewWith({ system: { ...system, throttled: throttled0x50000 } }));
    renderWithClient(<SystemCard />);
    const card = await screen.findByRole("region", { name: "Sistema" });
    expect(await within(card).findByText("sottotensione dall'avvio")).toBeInTheDocument();
    expect(within(card).getByText("throttling dall'avvio")).toBeInTheDocument();
    expect(within(card).queryByText("nessun problema")).not.toBeInTheDocument();
  });

  it("formats temperature, uptime and disk the Italian way", async () => {
    renderWithClient(<SystemCard />);
    const card = await screen.findByRole("region", { name: "Sistema" });
    expect(await within(card).findByText("48 °C")).toBeInTheDocument();
    expect(within(card).getByText("4 g 3 h")).toBeInTheDocument();
    expect(within(card).getByText("nessun problema")).toBeInTheDocument();
    expect(within(card).getByText("77,5%")).toBeInTheDocument();
    expect(within(card).getByRole("progressbar", { name: /\/mnt\/badhd/ })).toHaveAttribute("aria-valuenow", "77.5");
    expect(within(card).getByRole("meter", { name: /Temperatura SoC 48 °C/ })).toBeInTheDocument();
    expect(within(card).getByText("900 GB liberi su 4 TB")).toBeInTheDocument();
  });

  it("shows skeleton while loading", () => {
    renderWithClient(<SystemCard />);
    expect(screen.getByRole("region", { name: "Sistema" })).toHaveAttribute("aria-busy", "true");
  });
});
