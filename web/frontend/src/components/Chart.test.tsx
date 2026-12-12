import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakePlot } from "../test/uplotMock";
import { Chart } from "./Chart";

vi.mock("uplot", () => import("../test/uplotMock"));

const T0 = new Date(2026, 11, 12, 14, 0).getTime() / 1000;
const data: [number[], number[]] = [
  [T0, T0 + 300, T0 + 600],
  [47.5, 48.26, 49],
];

beforeEach(() => {
  FakePlot.instances = [];
  document.documentElement.style.setProperty("--chart-1", "rgb(1, 2, 3)");
});
afterEach(() => {
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.style.removeProperty("--chart-1");
});

describe("Chart", () => {
  it("chart unmount destroys uplot", () => {
    const { unmount } = render(<Chart data={data} unit="°C" label="Temperatura SoC" />);
    expect(FakePlot.live()).toHaveLength(1);
    unmount();
    expect(FakePlot.instances).toHaveLength(1);
    expect(FakePlot.instances[0]!.destroyed).toBe(true);
  });

  it("draws in the theme colours and redraws when the theme switches", async () => {
    render(<Chart data={data} unit="°C" label="Temperatura SoC" />);
    expect(FakePlot.last().opts.series[1]!.stroke).toBe("rgb(1, 2, 3)");
    document.documentElement.style.setProperty("--chart-1", "rgb(9, 9, 9)");
    await act(async () => {
      document.documentElement.setAttribute("data-theme", "dark");
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(FakePlot.live()).toHaveLength(1);
    expect(FakePlot.last().opts.series[1]!.stroke).toBe("rgb(9, 9, 9)");
  });

  it("names the chart with its range of values and shows the latest value", () => {
    render(<Chart data={data} unit="°C" label="Temperatura SoC" />);
    expect(screen.getByRole("img", { name: "Temperatura SoC: da 48 °C a 49 °C, ultimo 49 °C" })).toBeInTheDocument();
    expect(screen.getByText("49 °C")).toBeInTheDocument();
  });

  it("reads out the exact value and time under the pointer", () => {
    render(<Chart data={data} unit="°C" label="Temperatura SoC" />);
    act(() => FakePlot.last().hover(1));
    expect(screen.getByText("48,3 °C")).toBeInTheDocument();
    expect(screen.getByText("sabato 12 dicembre, 14:05")).toBeInTheDocument();
  });

  it("does not join points across hours without data", () => {
    render(<Chart data={[[T0, T0 + 300, T0 + 600, T0 + 4 * 3600], [1, 2, 3, 4]]} unit="°C" label="x" />);
    expect(FakePlot.last().data[1]).toEqual([1, 2, 3, null, 4]);
  });

  it("shows the empty message instead of a chart without data", () => {
    render(<Chart data={[[], []]} unit="°C" label="x" emptyText="Ancora nessun dato: i campioni arrivano ogni minuto" />);
    expect(screen.getByText("Ancora nessun dato: i campioni arrivano ogni minuto")).toBeInTheDocument();
    expect(FakePlot.instances).toHaveLength(0);
  });

  it("names every series in a legend when there are several", () => {
    render(<Chart data={[[T0, T0 + 600], [35, 36], [40, 41]]} unit="°C" label="Dischi" seriesLabels={["sda", "sdb"]} />);
    const legend = screen.getByRole("list", { name: "Legenda" });
    expect(legend).toHaveTextContent("sda");
    expect(legend).toHaveTextContent("sdb");
  });
});
