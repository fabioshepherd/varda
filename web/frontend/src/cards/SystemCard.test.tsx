import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { SystemStatus } from "../api/types";
import { overview, overviewWith, throttled0x50000 } from "../test/fixtures";
import { serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { SystemCard } from "./SystemCard";

const system = overview.system as SystemStatus;

describe("SystemCard", () => {
  it("temperature: chip, meter coloured by thresholds, ticks at 65 and 75", async () => {
    renderWithClient(<SystemCard />);
    const card = await screen.findByRole("region", { name: "Sistema" });
    const temp = await within(card).findByRole("group", { name: "Temperatura SoC" });
    expect(within(temp).getByText("nella norma").closest(".chip")).toHaveClass("chip--success");
    expect(within(temp).getByRole("meter").closest(".meter")).toHaveClass("meter--success");
    expect([...temp.querySelectorAll("[data-tick]")].map((t) => t.getAttribute("data-tick"))).toEqual(["65", "75"]);
    // 85 (fondo scala) starebbe attaccato al 75: si omette, la barra finisce lì
    expect([...temp.querySelectorAll("[data-slot=scale] span")].map((t) => t.textContent)).toEqual(["0", "65", "75"]);
  });

  it.each([
    [70, "calda", "warning"],
    [80, "troppo calda", "danger"],
  ])("temperature %i °C is %s", async (celsius, label, color) => {
    serveOverview(overviewWith({ system: { ...system, soc_temp_c: celsius } }));
    renderWithClient(<SystemCard />);
    const temp = await screen.findByRole("group", { name: "Temperatura SoC" });
    expect(await within(temp).findByText(label)).toBeInTheDocument();
    expect(within(temp).getByText(label).closest(".chip")).toHaveClass(`chip--${color}`);
    expect(within(temp).getByRole("meter").closest(".meter")).toHaveClass(`meter--${color}`);
  });

  it("disk: big number, meter with ticks at 85 and 95, green like the temperature when ok", async () => {
    renderWithClient(<SystemCard />);
    const disk = await screen.findByRole("group", { name: "Disco /mnt/badhd" });
    expect(within(disk).getByText("77,5%")).toBeInTheDocument();
    expect(within(disk).getByText("900 GB liberi su 4 TB")).toBeInTheDocument();
    expect(within(disk).getByRole("meter").closest(".meter")).toHaveClass("meter--success");
    expect([...disk.querySelectorAll("[data-tick]")].map((t) => t.getAttribute("data-tick"))).toEqual(["85", "95"]);
    expect([...disk.querySelectorAll("[data-slot=scale] span")].map((t) => t.textContent)).toEqual(["0", "85", "95"]);
  });

  it("disk over the warning threshold turns amber", async () => {
    const disk = { ...(system.disk as NonNullable<SystemStatus["disk"]>), used_pct: 90 };
    serveOverview(overviewWith({ system: { ...system, disk } }));
    renderWithClient(<SystemCard />);
    const tile = await screen.findByRole("group", { name: "Disco /mnt/badhd" });
    expect(within(tile).getByRole("meter").closest(".meter")).toHaveClass("meter--warning");
  });

  it("ticks, colours and caption follow the agent's settings", async () => {
    const settings = { ...overview.settings, soc_temp_warn_c: 55, soc_temp_max_c: 60, disk_warn_pct: 70, disk_crit_pct: 80 };
    serveOverview(overviewWith({ settings }));
    renderWithClient(<SystemCard />);
    const temp = await screen.findByRole("group", { name: "Temperatura SoC" });
    expect([...temp.querySelectorAll("[data-tick]")].map((t) => t.getAttribute("data-tick"))).toEqual(["55", "60"]);
    expect(within(temp).getByText("soglia 60 °C")).toBeInTheDocument();
    expect(within(temp).getByText("nella norma")).toBeInTheDocument();
    const disk = screen.getByRole("group", { name: "Disco /mnt/badhd" });
    expect([...disk.querySelectorAll("[data-tick]")].map((t) => t.getAttribute("data-tick"))).toEqual(["70", "80"]);
    expect(within(disk).getByRole("meter").closest(".meter")).toHaveClass("meter--warning");
    // soglie lontane dal fondo scala: il fondo scala si legge
    expect([...temp.querySelectorAll("[data-slot=scale] span")].map((t) => t.textContent)).toEqual(["0", "55", "60", "85"]);
  });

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
    expect(within(card).getByRole("meter", { name: /\/mnt\/badhd/ })).toHaveAttribute("aria-valuenow", "77.5");
    expect(within(card).getByRole("meter", { name: /Temperatura SoC 48 °C/ })).toBeInTheDocument();
    expect(within(card).getByText("900 GB liberi su 4 TB")).toBeInTheDocument();
  });

  it("puts the load in the stat row, against the cores, and labels the host", async () => {
    renderWithClient(<SystemCard />);
    const card = await screen.findByRole("region", { name: "Sistema" });
    const load = await within(card).findByRole("group", { name: "Carico" });
    expect(within(load).getByText("0,42")).toBeInTheDocument();
    expect(within(load).getByText("su 4 core · media 15 min 0,61")).toBeInTheDocument();
    expect(within(load).getByText("0,42")).not.toHaveClass("text-warning-soft-foreground");
    expect(within(card).getByText("host vm")).toBeInTheDocument();
  });

  it("explains the load in a tooltip, with the real number of cores", async () => {
    renderWithClient(<SystemCard />);
    const load = await screen.findByRole("group", { name: "Carico" });
    await userEvent.tab(); // React Aria apre il tooltip al fuoco solo con la tastiera
    const info = within(load).getByRole("button", { name: "Cos'è il carico" });
    info.focus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Quanti processi in media vogliono la CPU. Con 4 core, 4 vuol dire CPU piena; sopra, qualcosa aspetta.",
    );
  });

  it("load above the cores turns amber and says so in words", async () => {
    serveOverview(overviewWith({ system: { ...system, load: [4.5, 3, 2.25], cpu_count: 4 } }));
    renderWithClient(<SystemCard />);
    const load = await screen.findByRole("group", { name: "Carico" });
    expect(await within(load).findByText("4,50")).toHaveClass("text-warning-soft-foreground");
    expect(within(load).getByText("sopra i 4 core · media 15 min 2,25")).toBeInTheDocument();
  });

  it("load without the number of cores: no core part, never amber", async () => {
    serveOverview(overviewWith({ system: { ...system, load: [9, 3, 2.25], cpu_count: null } }));
    renderWithClient(<SystemCard />);
    const load = await screen.findByRole("group", { name: "Carico" });
    expect(await within(load).findByText("media 15 min 2,25")).toBeInTheDocument();
    expect(within(load).getByText("9,00")).not.toHaveClass("text-warning-soft-foreground");
  });

  it("RAM: used percent, used of total, meter with one tick at mem_warn_pct", async () => {
    renderWithClient(<SystemCard />);
    const ram = await screen.findByRole("group", { name: "RAM" });
    expect(within(ram).getByText("3%")).toBeInTheDocument();
    expect(within(ram).getByText("513,5 MB su 16,9 GB")).toBeInTheDocument();
    expect(within(ram).queryByText(/swap/)).not.toBeInTheDocument();
    const meter = within(ram).getByRole("meter", { name: "RAM" });
    expect(meter).toHaveAttribute("aria-valuenow", "3");
    expect(meter.closest(".meter")).toHaveClass("meter--success");
    expect([...ram.querySelectorAll("[data-tick]")].map((t) => t.getAttribute("data-tick"))).toEqual(["90"]);
  });

  it("RAM over mem_warn_pct turns amber; swap in use is shown", async () => {
    const memory = {
      total_bytes: 4_000_000_000,
      available_bytes: 280_000_000,
      used_bytes: 3_720_000_000,
      used_pct: 93,
      swap_total_bytes: 1_000_000_000,
      swap_used_bytes: 120_000_000,
    };
    serveOverview(overviewWith({ system: { ...system, memory } }));
    renderWithClient(<SystemCard />);
    const ram = await screen.findByRole("group", { name: "RAM" });
    expect(await within(ram).findByText("93%")).toBeInTheDocument();
    expect(within(ram).getByText("3,7 GB su 4 GB")).toBeInTheDocument();
    expect(within(ram).getByText("swap 120 MB")).toBeInTheDocument();
    expect(within(ram).getByRole("meter").closest(".meter")).toHaveClass("meter--warning");
  });

  it("RAM tick follows the agent's settings", async () => {
    serveOverview(overviewWith({ settings: { ...overview.settings, mem_warn_pct: 80 } }));
    renderWithClient(<SystemCard />);
    const ram = await screen.findByRole("group", { name: "RAM" });
    expect([...ram.querySelectorAll("[data-tick]")].map((t) => t.getAttribute("data-tick"))).toEqual(["80"]);
  });

  it("RAM not read: a dash, like the other tiles", async () => {
    serveOverview(overviewWith({ system: { ...system, memory: null } }));
    renderWithClient(<SystemCard />);
    const ram = await screen.findByRole("group", { name: "RAM" });
    expect(await within(ram).findByText("non letta")).toBeInTheDocument();
    expect(within(ram).queryByRole("meter")).not.toBeInTheDocument();
  });

  it("gives every stat the same rows: label, big number, caption", async () => {
    renderWithClient(<SystemCard />);
    const card = await screen.findByRole("region", { name: "Sistema" });
    await within(card).findByText("48 °C");
    const tiles = within(card).getAllByRole("group");
    expect(tiles.map((t) => t.getAttribute("aria-label"))).toEqual([
      "Temperatura SoC",
      "Disco /mnt/badhd",
      "RAM",
      "Alimentazione",
      "Carico",
      "Acceso da",
    ]);
    for (const tile of tiles) {
      const slots = [...tile.querySelectorAll("[data-slot^=stat-]")].map((e) => e.getAttribute("data-slot"));
      expect(slots.slice(0, 3)).toEqual(["stat-label", "stat-value", "stat-caption"]);
    }
  });

  it("shows skeleton while loading", () => {
    renderWithClient(<SystemCard />);
    expect(screen.getByRole("region", { name: "Sistema" })).toHaveAttribute("aria-busy", "true");
  });
});
