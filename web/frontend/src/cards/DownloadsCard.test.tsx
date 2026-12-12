import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { overviewWith } from "../test/fixtures";
import { serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { DownloadsCard } from "./DownloadsCard";

describe("DownloadsCard", () => {
  it("DownloadsCard shows Unavailable", async () => {
    const down = { error: "qBittorrent non raggiungibile" };
    serveOverview(overviewWith({ downloads: down, qbit_setup: down }));
    renderWithClient(<DownloadsCard />);
    const card = await screen.findByRole("region", { name: "Download" });
    expect(await within(card).findByText("non disponibile: qBittorrent non raggiungibile")).toBeInTheDocument();
    expect(within(card).queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("lists torrents with progress, speed and problems", async () => {
    renderWithClient(<DownloadsCard />);
    const card = await screen.findByRole("region", { name: "Download" });
    const bar = await within(card).findByRole("progressbar", { name: /Film in arrivo/ });
    expect(bar).toHaveAttribute("aria-valuenow", "42");
    expect(within(card).getByText("↓ 2,5 MB/s · mancano 30 min")).toBeInTheDocument();
    const stuck = within(card).getByText("bloccato").closest(".chip") as HTMLElement;
    expect(stuck).toHaveClass("chip--warning");
    // ogni riga ha la stessa forma: titolo e %, barra, una riga di dettaglio col chip in linea
    const rows = within(card).getAllByRole("listitem");
    for (const row of rows) expect(row.querySelector("[data-slot=torrent-detail]")).not.toBeNull();
    expect(stuck.parentElement).toHaveAttribute("data-slot", "torrent-detail");
    expect(stuck.parentElement).toHaveTextContent("nessuna fonte");
    // stato normale: nessuna parola, solo la barra
    expect(within(card).queryByText("in download")).not.toBeInTheDocument();
    // campo magnet in cima alla card
    expect(within(card).getByRole("form", { name: "Aggiungi un magnet" })).toBeInTheDocument();
  });

  it("says so when there are no torrents", async () => {
    serveOverview(overviewWith({ downloads: [] }));
    renderWithClient(<DownloadsCard />);
    expect(await screen.findByText("Nessun torrent.")).toBeInTheDocument();
  });
});
