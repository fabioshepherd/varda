import type uPlot from "uplot";

/**
 * uPlot finto per jsdom (niente canvas): registra opzioni, dati, dimensioni e distruzione.
 * Uso: `vi.mock("uplot", () => import("../test/uplotMock"))`.
 */
export class FakePlot {
  static instances: FakePlot[] = [];
  destroyed = false;
  size: { width: number; height: number } | null = null;
  cursor: { idx: number | null } = { idx: null };

  constructor(
    readonly opts: uPlot.Options,
    public data: uPlot.AlignedData,
    readonly target: HTMLElement,
  ) {
    FakePlot.instances.push(this);
  }

  destroy() {
    this.destroyed = true;
  }

  setData(data: uPlot.AlignedData) {
    this.data = data;
  }

  /** Ultima scala impostata con `setScale`, per chiave ("x"). */
  scales: Record<string, { min: number; max: number }> = {};

  setScale(key: string, scale: { min: number; max: number }) {
    this.scales[key] = scale;
  }

  setSize(size: { width: number; height: number }) {
    this.size = size;
  }

  /** Simula il puntatore sul punto `idx` (o fuori dal grafico con `null`). */
  hover(idx: number | null) {
    this.cursor.idx = idx;
    for (const fn of this.opts.hooks?.setCursor ?? []) fn?.(this as unknown as uPlot);
  }

  static last(): FakePlot {
    const p = FakePlot.instances[FakePlot.instances.length - 1];
    if (!p) throw new Error("nessun grafico creato");
    return p;
  }

  static live(): FakePlot[] {
    return FakePlot.instances.filter((p) => !p.destroyed);
  }
}

export default FakePlot;
