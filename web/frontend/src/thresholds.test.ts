import { describe, expect, it } from "vitest";
import { overview } from "./test/fixtures";
import { diskLevel, memLevel, tempLevel } from "./thresholds";

describe("thresholds from the agent's settings", () => {
  it("uses the example config: SoC 65/75 °C, disk 85/95 %", () => {
    const s = overview.settings;
    expect([60, 70, 80].map((c) => tempLevel(c, s))).toEqual(["success", "warning", "danger"]);
    expect([80, 85, 95].map((p) => diskLevel(p, s))).toEqual(["success", "warning", "danger"]);
  });

  it("follows other values", () => {
    const s = { ...overview.settings, soc_temp_warn_c: 55, soc_temp_max_c: 60, disk_warn_pct: 70, disk_crit_pct: 80 };
    expect([50, 58, 61].map((c) => tempLevel(c, s))).toEqual(["success", "warning", "danger"]);
    expect([69, 75, 80].map((p) => diskLevel(p, s))).toEqual(["success", "warning", "danger"]);
  });

  it("RAM: two levels, amber from mem_warn_pct", () => {
    expect([50, 89.9, 90, 99].map((p) => memLevel(p, overview.settings))).toEqual(["success", "success", "warning", "warning"]);
    expect([69, 70].map((p) => memLevel(p, { ...overview.settings, mem_warn_pct: 70 }))).toEqual(["success", "warning"]);
  });
});
