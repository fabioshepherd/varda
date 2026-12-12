import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ImageStatus } from "../api/types";
import { overview, overviewWith } from "../test/fixtures";
import { serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { ContainersCard } from "./ContainersCard";

const row = (card: HTMLElement, name: string) => within(card).getByText(name).closest("li") as HTMLElement;

describe("ContainersCard", () => {
  it("ContainersCard shows unhealthy state", async () => {
    renderWithClient(<ContainersCard />);
    const card = await screen.findByRole("region", { name: "Container" });
    await within(card).findByText("qbittorrent");
    expect(within(row(card, "qbittorrent")).getByText("non sano").closest(".chip")).toHaveClass("chip--danger");
    expect(within(row(card, "filebrowser")).getByText("fermo")).toBeInTheDocument();
    // un container sano occupa una riga sola, senza chip di stato
    expect(row(card, "dockge").querySelector(".chip")).toBeNull();
    // i problemi vengono prima
    const names = within(card)
      .getAllByRole("listitem")
      .map((li) => li.querySelector(".truncate")?.textContent);
    expect(names.slice(0, 2)).toEqual(["qbittorrent", "filebrowser"]);
  });

  it("marks containers whose image has an update", async () => {
    renderWithClient(<ContainersCard />);
    const card = await screen.findByRole("region", { name: "Container" });
    await within(card).findByText("emby");
    expect(within(row(card, "emby")).getByText("aggiornabile")).toBeInTheDocument();
    expect(within(row(card, "plex")).queryByText("aggiornabile")).not.toBeInTheDocument();
  });

  it("ignores images whose check failed", async () => {
    const images = (overview.images as ImageStatus[]).map((i) =>
      i.image === "lscr.io/linuxserver/emby:latest" ? { ...i, error: "registro non raggiungibile" } : i,
    );
    serveOverview(overviewWith({ images }));
    renderWithClient(<ContainersCard />);
    const card = await screen.findByRole("region", { name: "Container" });
    await within(card).findByText("emby");
    expect(within(card).queryByText("aggiornabile")).not.toBeInTheDocument();
  });

  it("shows Unavailable and empty states", async () => {
    serveOverview(overviewWith({ containers: { error: "Docker non raggiungibile" } }));
    const { unmount } = renderWithClient(<ContainersCard />);
    expect(await screen.findByText("non disponibile: Docker non raggiungibile")).toBeInTheDocument();
    unmount();
    serveOverview(overviewWith({ containers: [] }));
    renderWithClient(<ContainersCard />);
    expect(await screen.findByText("Nessun container.")).toBeInTheDocument();
  });
});
