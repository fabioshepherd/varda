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
    expect(within(card).getByText("↓ 2,5 MB/s · ↑ 40 kB/s")).toBeInTheDocument();
    expect(within(card).getByText("bloccato")).toBeInTheDocument();
  });

  it("says so when there are no torrents", async () => {
    serveOverview(overviewWith({ downloads: [] }));
    renderWithClient(<DownloadsCard />);
    expect(await screen.findByText("Nessun torrent.")).toBeInTheDocument();
  });
});
