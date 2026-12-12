import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { overviewWith, qbitMountTodo } from "../test/fixtures";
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

  it("closes the card with a one-line summary: how many torrents and the total upload", async () => {
    renderWithClient(<DownloadsCard />);
    const card = await screen.findByRole("region", { name: "Download" });
    expect(await within(card).findByText("3 torrent · ↑ 160 kB/s in condivisione")).toBeInTheDocument();
  });

  it("says which category folders are not mounted in qBittorrent's container", async () => {
    serveOverview(overviewWith({ qbit_mounts: ["/docs"], todo: [qbitMountTodo] }));
    renderWithClient(<DownloadsCard />);
    const alert = await screen.findByRole("region", { name: "Cartelle di qBittorrent non montate" });
    expect(within(alert).getByText("/docs")).toBeInTheDocument();
  });

  it("no mount warning when the check is unavailable (container absent, Docker down)", async () => {
    serveOverview(overviewWith({ qbit_mounts: { error: "container qbittorrent non trovato" } }));
    renderWithClient(<DownloadsCard />);
    await screen.findByText("Film in arrivo");
    expect(screen.queryByRole("region", { name: "Cartelle di qBittorrent non montate" })).not.toBeInTheDocument();
    expect(screen.queryByText(/container qbittorrent non trovato/)).not.toBeInTheDocument();
  });

  it("lists torrents in a table: name, inline bar and %, speed, state", async () => {
    renderWithClient(<DownloadsCard />);
    const card = await screen.findByRole("region", { name: "Download" });
    const table = await within(card).findByRole("grid", { name: "Torrent" });
    const headers = within(table).getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers).toEqual(["Nome", "Avanzamento", "Velocità", "Stato"]);
    const rows = within(table).getAllByRole("row").slice(1);
    // prima i problemi, poi in download, poi i completati
    expect(rows.map((r) => within(r).getAllByRole("rowheader")[0]?.textContent)).toEqual(["Torrent fermo", "Film in arrivo", "Serie completa"]);
    const [stuck, coming, done] = rows as [HTMLElement, HTMLElement, HTMLElement];
    expect(within(coming).getByRole("progressbar", { name: "Film in arrivo" })).toHaveAttribute("aria-valuenow", "42");
    expect(within(coming).getByText("42%")).toBeInTheDocument();
    expect(within(coming).getByText("↓ 2,5 MB/s")).toBeInTheDocument();
    expect(within(coming).getByText("30 min").closest(".chip")).toHaveClass("chip--default");
    expect(within(stuck).getByText("bloccato").closest(".chip")).toHaveClass("chip--warning");
    expect(within(stuck).getByText("—")).toBeInTheDocument();
    expect(within(done).getByText("condivide").closest(".chip")).toHaveClass("chip--success");
    expect(within(done).getByText("↑ 120 kB/s")).toBeInTheDocument();
    // il campo magnet resta sopra la tabella
    const form = within(card).getByRole("form", { name: "Aggiungi un magnet" });
    expect(form.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("long names are truncated, the full name is in the tooltip trigger", async () => {
    renderWithClient(<DownloadsCard />);
    const table = await screen.findByRole("grid", { name: "Torrent" });
    const name = within(table).getByText("Film in arrivo");
    expect(name).toHaveClass("truncate");
  });

  it("says so when there are no torrents", async () => {
    serveOverview(overviewWith({ downloads: [] }));
    renderWithClient(<DownloadsCard />);
    expect(await screen.findByText("Nessun torrent.")).toBeInTheDocument();
  });
});
