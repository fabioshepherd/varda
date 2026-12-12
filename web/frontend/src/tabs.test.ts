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
