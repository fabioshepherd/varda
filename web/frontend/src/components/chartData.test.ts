import { describe, expect, it } from "vitest";
import { seriesStats, timeSplits, withGaps } from "./chartData";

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

  it("applies the same gaps to every series", () => {
    const [, a, b] = withGaps([[0, 60, 120, 5000], [1, 2, 3, 4], [5, null, 7, 8]]);
    expect(a).toEqual([1, 2, 3, null, 4]);
    expect(b).toEqual([5, null, 7, null, 8]);
  });

  it("leaves short series alone", () => {
    expect(withGaps([[], []])).toEqual([[], []]);
    expect(withGaps([[5], [1]])).toEqual([[5], [1]]);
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
