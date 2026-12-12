import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithClient } from "../test/render";
import { PiCard } from "./PiCard";

describe("PiCard", () => {
  it("shows load and disk usage", async () => {
    renderWithClient(<PiCard />);
    const card = await screen.findByRole("region", { name: "Pi" });
    expect(await within(card).findByText("0,42 · 0,55 · 0,61")).toBeInTheDocument();
    expect(within(card).getByText("3,1 TB di 4 TB")).toBeInTheDocument();
  });
});
