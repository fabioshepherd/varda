import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithClient } from "../test/render";
import { BlockCard } from "./Card";

describe("BlockCard", () => {
  it("renders an h2 title and an actions slot", () => {
    renderWithClient(
      <BlockCard block="download" title="Download" actions={<button type="button">Aggiungi</button>}>
        <p>contenuto</p>
      </BlockCard>,
    );
    const card = screen.getByRole("region", { name: "Download" });
    expect(within(card).getByRole("heading", { level: 2, name: "Download" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Aggiungi" })).toBeInTheDocument();
  });
});
