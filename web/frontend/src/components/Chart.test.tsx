import { act, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import type uPlot from "uplot";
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
  vi.unstubAllGlobals();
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

  it("follows the size of its box (ResizeObserver) and stops observing on unmount", () => {
    const observers: { cb: ResizeObserverCallback; disconnected: boolean }[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        state: { cb: ResizeObserverCallback; disconnected: boolean };
        constructor(cb: ResizeObserverCallback) {
          this.state = { cb, disconnected: false };
          observers.push(this.state);
        }
        observe() {}
        unobserve() {}
        disconnect() {
          this.state.disconnected = true;
        }
      },
    );
    const { unmount } = render(<Chart data={data} unit="°C" label="Temperatura SoC" height={200} />);
    expect(observers).toHaveLength(1);
    act(() => observers[0]!.cb([{ contentRect: { width: 512.6, height: 300 } } as ResizeObserverEntry], {} as ResizeObserver));
    expect(FakePlot.last().size).toEqual({ width: 512, height: 200 });
    unmount();
    expect(observers[0]!.disconnected).toBe(true);
  });

  it("keeps a single live plot under StrictMode", () => {
    render(
      <StrictMode>
        <Chart data={data} unit="°C" label="Temperatura SoC" />
      </StrictMode>,
    );
    expect(FakePlot.live()).toHaveLength(1);
  });

  it("does not redraw for style changes on <html> (modal scroll lock)", async () => {
    render(<Chart data={data} unit="°C" label="Temperatura SoC" />);
    await act(async () => {
      document.documentElement.style.setProperty("overflow", "hidden");
      await new Promise((r) => setTimeout(r, 0));
    });
    document.documentElement.style.removeProperty("overflow");
    expect(FakePlot.instances).toHaveLength(1);
  });

  it("spans the whole window ending at the Pi's now, not just the data", () => {
    const window: [number, number] = [T0 - 3600, T0 + 1200];
    render(<Chart data={data} unit="°C" label="Temperatura SoC" xRange={window} />);
    const range = FakePlot.last().opts.scales!.x!.range as uPlot.Range.Function;
    expect(range(FakePlot.last() as unknown as uPlot, T0, T0 + 600, "x")).toEqual(window);
  });

  it("moves the window on the same plot when the Pi's clock advances (no new uPlot)", () => {
    const window: [number, number] = [T0 - 3600, T0 + 1200];
    const { rerender } = render(<Chart data={data} unit="°C" label="Temperatura SoC" xRange={window} />);
    const plot = FakePlot.last();
    act(() => FakePlot.last().hover(2));
    const reading = screen.getByText(/dicembre, 14:0/).textContent;
    const next: [number, number] = [T0 - 3570, T0 + 1230];
    rerender(<Chart data={data} unit="°C" label="Temperatura SoC" xRange={next} />);
    expect(FakePlot.instances).toHaveLength(1);
    expect(plot.destroyed).toBe(false);
    expect(plot.scales.x).toEqual({ min: next[0], max: next[1] });
    const range = plot.opts.scales!.x!.range as uPlot.Range.Function;
    expect(range(plot as unknown as uPlot, T0, T0 + 600, "x")).toEqual(next);
    // il puntatore resta dov'era: la lettura sotto il puntatore non si perde
    expect(screen.getByText(/dicembre, 14:0/).textContent).toBe(reading);
  });

  it("marks a stale last value and leaves the missing hours empty", () => {
    const now = T0 + 600 + 5 * 3600;
    render(<Chart data={data} unit="°C" label="Temperatura SoC" xRange={[now - 86_400, now]} />);
    expect(screen.getByText("ultimo valore · 5 h fa")).toBeInTheDocument();
    const [x, y] = FakePlot.last().data as [number[], (number | null | undefined)[]];
    expect(x[x.length - 1]).toBe((T0 + 600 + now) / 2);
    expect(y[y.length - 1]).toBeNull();
    expect(y[0]).toBeNull(); // anche all'inizio della finestra mancano ore
  });

  it("does not call a current last value stale", () => {
    render(<Chart data={data} unit="°C" label="Temperatura SoC" xRange={[T0 - 600, T0 + 900]} />);
    expect(screen.getByText("ultimo valore")).toBeInTheDocument();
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
