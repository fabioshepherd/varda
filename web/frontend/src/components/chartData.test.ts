import { describe, expect, it } from "vitest";
import { seriesStats, staleFor, timeSplits, withGaps } from "./chartData";

describe("withGaps", () => {
  it("breaks the line where samples are missing for much longer than the usual step", () => {
    const ts = [0, 300, 600, 900, 900 + 3 * 3600, 900 + 3 * 3600 + 300];
    const [x, y] = withGaps([ts, [1, 2, 3, 4, 5, 6]]);
    expect(x).toEqual([0, 300, 600, 900, 900 + (3 * 3600) / 2, 900 + 3 * 3600, 900 + 3 * 3600 + 300]);
    expect(y).toEqual([1, 2, 3, 4, null, 5, 6]);
  });

  it("keeps a single missed sample as a line (no gap)", () => {
    const [x, y] = withGaps([[0, 300, 900, 1200], [1, 2, 3, 4]]);
    expect(x).toEqual([0, 300, 900, 1200]);
    expect(y).toEqual([1, 2, 3, 4]);
  });

  it("finds the gaps of each series with its own step", () => {
    const [x, a, b] = withGaps([[0, 60, 120, 5000], [1, 2, 3, 4], [5, null, 7, 8]]);
    expect(x).toEqual([0, 60, 120, 2560, 5000]);
    expect(a).toEqual([1, 2, 3, null, 4]);
    // b manca a 60: un secchio perso nel suo passo resta una linea (undefined, non null)
    expect(b).toEqual([5, undefined, 7, null, 8]);
  });

  it("a disk missing one bucket keeps its line: no isolated points", () => {
    const ts = [0, 1800, 3600, 5400, 7200, 9000];
    const [x, sda, sdb] = withGaps([ts, [30, 31, 32, 33, 34, 35], [40, null, 42, null, 44, 45]]);
    expect(x).toEqual(ts);
    expect(sda).toEqual([30, 31, 32, 33, 34, 35]);
    expect(sdb).toEqual([40, undefined, 42, undefined, 44, 45]);
    expect(sdb).not.toContain(null);
  });

  it("leaves short series alone", () => {
    expect(withGaps([[], []])).toEqual([[], []]);
    expect(withGaps([[5], [1]])).toEqual([[5], [1]]);
  });

  it("shows hours without samples at the end and at the start of the window", () => {
    const ts = [36_000, 36_300, 36_600, 36_900];
    const [x, y] = withGaps([ts, [1, 2, 3, 4]], [0, 86_400]);
    expect(x).toEqual([18_000, ...ts, (36_900 + 86_400) / 2]);
    expect(y).toEqual([null, 1, 2, 3, 4, null]);
  });

  it("adds no edge gap when the samples reach the window's edges", () => {
    const ts = [0, 300, 600, 900];
    expect(withGaps([ts, [1, 2, 3, 4]], [-300, 1200])).toEqual([ts, [1, 2, 3, 4]]);
  });
});

describe("staleFor", () => {
  it("says how old the last sample is when it is more than three steps behind now", () => {
    const ts = [0, 300, 600, 900];
    expect(staleFor([ts, [1, 2, 3, 4]], 900 + 5 * 3600)).toBe(5 * 3600);
    expect(staleFor([ts, [1, 2, 3, 4]], 900 + 900)).toBeNull();
    expect(staleFor([ts, [1, 2, 3, null]], 600 + 5 * 3600)).toBe(5 * 3600);
    expect(staleFor([[], []], 100)).toBeNull();
  });

  it("uses the freshest series", () => {
    expect(staleFor([[0, 300, 600, 900], [1, 2, null, null], [1, 2, 3, 4]], 1200)).toBeNull();
  });
});

describe("seriesStats", () => {
  it("gives min, max and the last value, skipping gaps", () => {
    expect(seriesStats([3, null, 1, 7, 4])).toEqual({ min: 1, max: 7, last: 4 });
    expect(seriesStats([2, null])).toEqual({ min: 2, max: 2, last: 2 });
    expect(seriesStats([])).toBeNull();
  });
});

describe("timeSplits", () => {
  const at = (d: number, h = 0, m = 0) => new Date(2026, 11, d, h, m).getTime() / 1000;

  it("puts one tick per local midnight on a wide week, never twice the same day", () => {
    const ticks = timeSplits(at(5, 17, 20), at(12, 17, 20), 1100);
    expect(ticks).toEqual([6, 7, 8, 9, 10, 11, 12].map((d) => at(d)));
  });

  it("skips days when they would be too close", () => {
    const ticks = timeSplits(at(5, 17, 20), at(12, 17, 20), 300);
    expect(ticks.length).toBeLessThanOrEqual(4);
    expect(ticks.every((t) => new Date(t * 1000).getHours() === 0)).toBe(true);
  });

  it("uses round local hours within a day", () => {
    const ticks = timeSplits(at(11, 17, 20), at(12, 17, 20), 580);
    expect(ticks[0]).toBe(at(11, 18));
    expect(ticks[1]! - ticks[0]!).toBe(3 * 3600);
    expect(ticks.every((t) => new Date(t * 1000).getMinutes() === 0)).toBe(true);
  });
});
