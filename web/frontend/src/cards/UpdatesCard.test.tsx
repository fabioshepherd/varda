import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { overviewWith } from "../test/fixtures";
import { serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { UpdatesCard } from "./UpdatesCard";

describe("UpdatesCard", () => {
  it("summarises apt and images, packages behind 'mostra pacchetti'", async () => {
    renderWithClient(<UpdatesCard />);
    const card = await screen.findByRole("region", { name: "Aggiornamenti" });
    expect(await within(card).findByText("4 pacchetti")).toBeInTheDocument();
    expect(within(card).getByText("toccano Docker").closest(".chip")).toHaveClass("chip--warning");
    expect(within(card).getByText("1 aggiornabile")).toBeInTheDocument();
    expect(within(card).queryByRole("list", { name: "Pacchetti apt aggiornabili" })).toBeNull();
    await userEvent.click(within(card).getByRole("button", { name: /mostra pacchetti/ }));
    const list = within(card).getByRole("list", { name: "Pacchetti apt aggiornabili" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
  });

  it("explains when the agent has not checked yet", async () => {
    serveOverview(overviewWith({ apt: null, images: null }));
    renderWithClient(<UpdatesCard />);
    expect(await screen.findByText("Primo controllo dei pacchetti in corso.")).toBeInTheDocument();
    expect(screen.getByText("Primo controllo delle immagini in corso.")).toBeInTheDocument();
  });
});
