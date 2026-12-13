import { describe, expect, it } from "vitest";
import { tabForBlock } from "./tabs";

describe("tabForBlock", () => {
  it("sends every block to the tab that shows it", () => {
    expect(tabForBlock("sistema")).toBe("panoramica");
    expect(tabForBlock("sicurezza")).toBe("sicurezza");
    expect(tabForBlock("firewall")).toBe("firewall");
    expect(tabForBlock("storico")).toBe("storico");
    expect(tabForBlock("storico-dischi")).toBe("storico");
    expect(tabForBlock("registro")).toBe("storico");
    expect(tabForBlock("sconosciuto")).toBe("panoramica");
  });
});

describe("tabs", () => {
  it("has Libreria second, after Panoramica", async () => {
    const { TABS, isTabId } = await import("./tabs");
    expect(TABS.map((t) => t.id)).toEqual(["panoramica", "libreria", "sicurezza", "firewall", "storico"]);
    expect(isTabId("libreria")).toBe(true);
  });
});
