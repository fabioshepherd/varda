import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { historySeries, overview, overviewWith } from "../test/fixtures";
import { recordHistory, server, serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { FakePlot } from "../test/uplotMock";
import { HistoryCard } from "./HistoryCard";

vi.mock("uplot", () => import("../test/uplotMock"));

beforeEach(() => {
  FakePlot.instances = [];
});

const SOC = { name: "Temperatura SoC" };
const FREE = { name: "Spazio libero su /mnt/badhd" };
const DISKS = { name: "Temperatura dei dischi" };

describe("HistoryCard", () => {
  it("history hides disk temps when absent", async () => {
    server.use(http.get("/api/history", () => HttpResponse.json(["disk_free_bytes", "soc_temp"])));
    renderWithClient(<HistoryCard />);
    expect(await screen.findByRole("region", SOC)).toBeInTheDocument();
    await screen.findByRole("img", { name: /^Spazio libero/ });
    expect(screen.queryByRole("region", DISKS)).not.toBeInTheDocument();
  });

  it("shows one series per disk when the agent has disk temperatures", async () => {
    server.use(http.get("/api/history", () => HttpResponse.json(["disk_free_bytes", "disk_temp:sda", "disk_temp:sdb", "soc_temp"])));
    const calls = recordHistory();
    renderWithClient(<HistoryCard />);
    const region = await screen.findByRole("region", DISKS);
    const legend = await within(region).findByRole("list", { name: "Legenda" });
    expect(legend).toHaveTextContent("sda");
    expect(legend).toHaveTextContent("sdb");
    expect(calls).toEqual(expect.arrayContaining(["disk_temp:sda?range=7d", "disk_temp:sdb?range=7d"]));
  });

  it("range switch refetches 7d", async () => {
    const calls = recordHistory();
    renderWithClient(<HistoryCard />);
    const region = await screen.findByRole("region", SOC);
    await within(region).findByRole("img", { name: /Temperatura SoC, ultime 24 ore: da 48 °C a 50 °C/ });
    expect(calls).toContain("soc_temp?range=24h");
    expect(calls).not.toContain("soc_temp?range=7d");
    await userEvent.click(within(region).getByRole("tab", { name: "7 g" }));
    await waitFor(() => expect(calls).toContain("soc_temp?range=7d"));
    expect(await within(region).findByRole("img", { name: /Temperatura SoC, ultimi 7 giorni: da 50 °C a 52 °C/ })).toBeInTheDocument();
    // SoC (il pannello 24 h è smontato), spazio libero, dischi: un uPlot vivo ciascuno
    expect(FakePlot.live()).toHaveLength(3);
  });

  it("shows the whole window up to the Pi's clock, not just the samples", async () => {
    renderWithClient(<HistoryCard />);
    const region = await screen.findByRole("region", SOC);
    await within(region).findByRole("img", { name: /Temperatura SoC/ });
    const now = overview.generated_at;
    const soc = FakePlot.live().find((p) => p.target.closest("[role=region]") === region)!;
    const range = soc.opts.scales!.x!.range as (...a: unknown[]) => [number, number];
    expect(range(soc, 0, 0, "x")).toEqual([now - 86_400, now]);
  });

  it("overview polling moves the windows without recreating the charts", async () => {
    const { client } = renderWithClient(<HistoryCard />);
    const region = await screen.findByRole("region", SOC);
    await within(region).findByRole("img", { name: /Temperatura SoC/ });
    await within(await screen.findByRole("region", DISKS)).findByRole("img", { name: /Temperatura dei dischi/ });
    const created = FakePlot.instances.length;
    expect(FakePlot.live()).toHaveLength(3);
    const later = overview.generated_at + 30;
    serveOverview(overviewWith({ generated_at: later }));
    await client.refetchQueries({ queryKey: ["overview"] });
    const soc = FakePlot.live().find((p) => p.target.closest("[role=region]") === region)!;
    await waitFor(() => expect(soc.scales.x).toEqual({ min: later - 86_400, max: later }));
    expect(FakePlot.instances).toHaveLength(created);
    expect(FakePlot.live()).toHaveLength(3);
  });

  it("says how old the last value is when the samples stopped hours ago", async () => {
    const now = overview.generated_at;
    recordHistory((metric) => (metric === "soc_temp" ? [0, 1, 2].map((i) => [now - 5 * 3600 - 600 + i * 300, 48]) : historySeries(metric, "30d")));
    renderWithClient(<HistoryCard />);
    const region = await screen.findByRole("region", SOC);
    expect(await within(region).findByText("ultimo valore · 5 h fa")).toBeInTheDocument();
    expect(within(await screen.findByRole("region", FREE)).getByText("ultimo valore")).toBeInTheDocument();
  });

  it("draws the SoC thresholds from the Pi's settings", async () => {
    serveOverview(overviewWith({ settings: { ...overview.settings, soc_temp_warn_c: 60, soc_temp_max_c: 70 } }));
    renderWithClient(<HistoryCard />);
    const region = await screen.findByRole("region", SOC);
    expect(await within(region).findByText("attenzione: 60 °C · massimo: 70 °C")).toBeInTheDocument();
  });

  it("shows free space over 30 days in GB with the warning line from settings and disk size", async () => {
    const calls = recordHistory();
    renderWithClient(<HistoryCard />);
    const region = await screen.findByRole("region", FREE);
    // 4 TB, avviso all'85% di uso → 600 GB liberi
    expect(await within(region).findByText("disco all'85%: 600 GB")).toBeInTheDocument();
    expect(await within(region).findByRole("img", { name: /da 900 GB a 900 GB/ })).toBeInTheDocument();
    expect(calls).toContain("disk_free_bytes?range=30d");
  });

  it("draws no threshold lines before the settings arrive", async () => {
    server.use(http.get("/api/overview", () => new Promise(() => {})));
    renderWithClient(<HistoryCard />);
    const region = await screen.findByRole("region", SOC);
    await within(region).findByRole("img", { name: /Temperatura SoC/ });
    expect(within(region).queryByText(/attenzione/)).not.toBeInTheDocument();
  });

  it("says when the first samples will come instead of an empty chart", async () => {
    const calls = recordHistory(() => []);
    server.use(http.get("/api/history", () => HttpResponse.json([])));
    renderWithClient(<HistoryCard />);
    expect(await screen.findByText("Ancora nessun dato: i campioni arrivano ogni minuto")).toBeInTheDocument();
    expect(await screen.findByText("Ancora nessun dato: i campioni arrivano ogni ora")).toBeInTheDocument();
    expect(calls).toEqual(expect.arrayContaining(["soc_temp?range=24h", "disk_free_bytes?range=30d"]));
  });

  it("says so when the history cannot be read", async () => {
    server.use(http.get("/api/history/:metric", () => HttpResponse.json({ detail: "agente non raggiungibile" }, { status: 502 })));
    renderWithClient(<HistoryCard />);
    const region = await screen.findByRole("region", SOC);
    expect(await within(region).findByText("Storico non disponibile: agente non raggiungibile.")).toBeInTheDocument();
  });
});
