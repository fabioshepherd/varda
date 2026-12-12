import { toast } from "@heroui/react";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithClient } from "./render";

/*
 * La coda dei toast di HeroUI è globale e `toast.clear()` li lascia montati per l'animazione
 * d'uscita (300 ms): un test veloce subito dopo vedeva i toast del test precedente (CI rossa
 * su `queryByText(...)).not.toBeInTheDocument()`). `setup.ts` li toglie subito.
 */
describe("test isolation", () => {
  it("a test leaves a toast behind", async () => {
    renderWithClient(<p>uno</p>);
    toast.success("toast del test precedente");
    expect(await screen.findByText("toast del test precedente")).toBeInTheDocument();
  });

  it("the next test does not see it, even right away", () => {
    renderWithClient(<p>due</p>);
    expect(screen.queryByText("toast del test precedente")).not.toBeInTheDocument();
    expect(toast.getQueue().visibleToasts).toEqual([]);
  });
});
