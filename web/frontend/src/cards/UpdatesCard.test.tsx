import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { overviewWith } from "../test/fixtures";
import { serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { UpdatesCard } from "./UpdatesCard";

describe("UpdatesCard", () => {
  it("lists apt packages, flags the ones touching Docker and updatable images", async () => {
    renderWithClient(<UpdatesCard />);
    const card = await screen.findByRole("region", { name: "Aggiornamenti" });
    expect(await within(card).findByText("4 pacchetti da aggiornare")).toBeInTheDocument();
    expect(within(card).getByText("Toccano Docker: docker-ce")).toBeInTheDocument();
    const table = within(card).getByRole("grid", { name: "Pacchetti apt aggiornabili" });
    expect(within(table).getAllByRole("row")).toHaveLength(5);
    expect(within(card).getByText("1 immagine aggiornabile")).toBeInTheDocument();
    expect(within(card).getByText("lscr.io/linuxserver/emby:latest")).toBeInTheDocument();
  });

  it("explains when the agent has not checked yet", async () => {
    serveOverview(overviewWith({ apt: null, images: null }));
    renderWithClient(<UpdatesCard />);
    expect(await screen.findByText("Primo controllo dei pacchetti in corso.")).toBeInTheDocument();
    expect(screen.getByText("Primo controllo delle immagini in corso.")).toBeInTheDocument();
  });
});
