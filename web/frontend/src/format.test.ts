import { describe, expect, it } from "vitest";
import {
  formatAxisTime,
  formatGigabytes,
  formatMbps,
  formatSaving,
  formatScanTime,
  formatBytes,
  formatEvery,
  formatNumber,
  formatCountdown,
  formatDuration,
  formatLoad,
  formatPercent,
  formatRate,
  formatRelative,
  formatShortDateTime,
  formatTemp,
  formatWindow,
} from "./format";

describe("format (it-IT)", () => {
  it("formats rates and sizes", () => {
    expect(formatRate(2_100_000)).toBe("2,1 MB/s");
    expect(formatRate(40_000)).toBe("40 kB/s");
    expect(formatRate(0)).toBe("0 B/s");
    expect(formatBytes(899_999_997_952)).toBe("900 GB");
    expect(formatBytes(4_000_000_000_000)).toBe("4 TB");
    expect(formatBytes(512)).toBe("512 B");
  });

  it("formats temperature, load and percent", () => {
    expect(formatTemp(52.4)).toBe("52 °C");
    expect(formatLoad([0.42, 0.5, 1])).toBe("0,42 · 0,50 · 1,00");
    expect(formatPercent(77.5)).toBe("77,5%");
  });

  it("formats a short date and time for captions", () => {
    expect(formatShortDateTime(new Date(2026, 11, 8, 11, 5).getTime())).toBe("8 dic, 11:05");
  });

  it("formats durations compactly", () => {
    expect(formatDuration(12 * 86400 + 3 * 3600 + 59)).toBe("12 g 3 h");
    expect(formatDuration(5 * 3600 + 12 * 60)).toBe("5 h 12 min");
    expect(formatDuration(1800)).toBe("30 min");
    expect(formatDuration(20)).toBe("meno di 1 min");
  });

  it("formats relative times", () => {
    const now = Date.UTC(2026, 11, 12, 12, 0, 0);
    expect(formatRelative(now - 5 * 60_000, now)).toBe("5 minuti fa");
    expect(formatRelative(now - 2 * 3_600_000, now)).toBe("2 ore fa");
    expect(formatRelative(now - 10_000, now)).toBe("adesso");
    expect(formatRelative(now - 26 * 3_600_000, now)).toBe("ieri");
  });
});

describe("formatCountdown", () => {
  it("shows mm:ss and never a negative number", () => {
    expect(formatCountdown(120)).toBe("02:00");
    expect(formatCountdown(65)).toBe("01:05");
    expect(formatCountdown(5)).toBe("00:05");
    expect(formatCountdown(-3)).toBe("00:00");
  });
});

describe("formatWindow", () => {
  it("says the firewall window in words: minutes when exact, otherwise seconds", () => {
    expect(formatWindow(120)).toBe("2 minuti");
    expect(formatWindow(60)).toBe("1 minuto");
    expect(formatWindow(300)).toBe("5 minuti");
    expect(formatWindow(90)).toBe("90 secondi");
    expect(formatWindow(1)).toBe("1 secondo");
  });

  it("formats sampling intervals in words", () => {
    expect(formatEvery(60)).toBe("ogni minuto");
    expect(formatEvery(600)).toBe("ogni 10 minuti");
    expect(formatEvery(3600)).toBe("ogni ora");
    expect(formatEvery(7200)).toBe("ogni 2 ore");
  });

  it("formats numbers with a unit for the charts", () => {
    expect(formatNumber(48.26, "°C")).toBe("48 °C");
    expect(formatNumber(48.26, "°C", 1)).toBe("48,3 °C");
    expect(formatNumber(1234.5, "GB")).toBe("1235 GB");
  });

  it("labels the time axis by the span shown", () => {
    const t = new Date(2026, 11, 8, 11, 5).getTime();
    expect(formatAxisTime(t, 86_400)).toBe("11:05");
    expect(formatAxisTime(t, 7 * 86_400)).toBe("mar 8");
    expect(formatAxisTime(t, 30 * 86_400)).toBe("8 dic");
  });
});

describe("recode formats", () => {
  it("formats GB with one decimal and a comma, saving with U+2212", () => {
    expect(formatGigabytes(32_000_000_000)).toBe("32,0 GB");
    expect(formatGigabytes(10_400_000_000)).toBe("10,4 GB");
    expect(formatSaving(21_600_000_000)).toBe("\u221221,6 GB");
    expect(formatMbps(11.259)).toBe("11,3 Mbps");
  });
  it("says today, yesterday or the date", () => {
    const now = new Date(2026, 11, 13, 10, 0).getTime();
    expect(formatScanTime(new Date(2026, 11, 13, 3, 32).getTime() / 1000, now)).toBe("di oggi 03:32");
    expect(formatScanTime(new Date(2026, 11, 12, 23, 59).getTime() / 1000, now)).toBe("di ieri 23:59");
    expect(formatScanTime(new Date(2026, 11, 8, 3, 32).getTime() / 1000, now)).toBe("del 8 dic 03:32");
  });
});
