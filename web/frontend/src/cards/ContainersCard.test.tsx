import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Container, ImageStatus } from "../api/types";
import { imagesJobRunning, overview, overviewWith, restartResult } from "../test/fixtures";
import { recordPost, serveJob, serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { ContainersCard, initials } from "./ContainersCard";

/** Tessera di un container: un pulsante il cui nome comincia col nome del container. */
const tile = (card: HTMLElement, name: string) => within(card).getByRole("button", { name: new RegExp(`^${name},`) });

async function openTile(name: string) {
  const card = await screen.findByRole("region", { name: "Container" });
  await userEvent.click(await within(card).findByRole("button", { name: new RegExp(`^${name},`) }));
  return screen.findByRole("dialog", { name });
}

describe("ContainersCard", () => {
  it("ContainersCard shows unhealthy state", async () => {
    renderWithClient(<ContainersCard />);
    const card = await screen.findByRole("region", { name: "Container" });
    await within(card).findByText("qbittorrent");
    expect(tile(card, "qbittorrent")).toHaveAccessibleName("qbittorrent, non sano");
    expect(tile(card, "qbittorrent")).toHaveAttribute("data-tone", "danger");
    expect(within(tile(card, "qbittorrent")).getByText("non sano")).toHaveClass("text-danger-soft-foreground");
    expect(within(tile(card, "filebrowser")).getByText("fermo")).toBeInTheDocument();
    expect(tile(card, "dockge")).toHaveAttribute("data-tone", "success");
    // le tessere con un problema vengono prima
    const names = within(card)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label")?.split(",")[0]);
    expect(names.slice(0, 2)).toEqual(["qbittorrent", "filebrowser"]);
    expect(within(tile(card, "qbittorrent")).getByText("QB")).toBeInTheDocument();
  });

  it("initials take the first letters of the name parts", () => {
    expect(initials("qbittorrent")).toBe("QB");
    expect(initials("my-app")).toBe("MA");
  });

  it("marks containers whose image has an update", async () => {
    renderWithClient(<ContainersCard />);
    const card = await screen.findByRole("region", { name: "Container" });
    await within(card).findByText("emby");
    expect(tile(card, "emby")).toHaveAccessibleName(/^emby, \w+, aggiornabile$/);
    expect(within(tile(card, "emby")).getByText("aggiornabile")).toBeInTheDocument();
    expect(tile(card, "plex")).not.toHaveAccessibleName(/aggiornabile/);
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

  it("the tile opens details and actions", async () => {
    renderWithClient(<ContainersCard />);
    const pop = await openTile("emby");
    expect(within(pop).getByText("lscr.io/linuxserver/emby:latest")).toBeInTheDocument();
    expect(within(pop).getByRole("button", { name: "Riavvia" })).toBeInTheDocument();
    expect(within(pop).getByRole("button", { name: "Aggiorna immagine" })).toBeInTheDocument();
  });

  it("keeps only the marker when the project is unknown", async () => {
    const containers = (overview.containers as Container[]).map((c) =>
      c.name === "emby" ? { ...c, project: null, project_dir: null } : c,
    );
    serveOverview(overviewWith({ containers }));
    renderWithClient(<ContainersCard />);
    const pop = await openTile("emby");
    expect(within(pop).queryByRole("button", { name: "Aggiorna immagine" })).not.toBeInTheDocument();
    expect(within(pop).getByRole("button", { name: "Riavvia" })).toBeInTheDocument();
  });

  it("updates the image of the container's compose project", async () => {
    const calls = recordPost("/actions/images-update", imagesJobRunning);
    serveJob(imagesJobRunning.id, imagesJobRunning);
    renderWithClient(<ContainersCard />);
    const pop = await openTile("emby");
    await userEvent.click(within(pop).getByRole("button", { name: "Aggiorna immagine" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Aggiornare l'immagine di emby?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Aggiorna" }));
    await waitFor(() => expect(calls).toEqual([{ project: "emby" }]));
    expect(await screen.findByRole("dialog", { name: "Aggiornamento di emby" })).toBeInTheDocument();
  });

  it("restart icon hidden for non restartable", async () => {
    renderWithClient(<ContainersCard />);
    const pop = await openTile("pokedex");
    expect(within(pop).queryByRole("button", { name: /Riavvia/ })).not.toBeInTheDocument();
    expect(within(pop).getByText("La dashboard non riavvia né aggiorna sé stessa.")).toBeInTheDocument();
  });

  it("restarts a container after confirming and shows the outcome", async () => {
    const calls = recordPost("/actions/container-restart", restartResult);
    renderWithClient(<ContainersCard />);
    const pop = await openTile("emby");
    await userEvent.click(within(pop).getByRole("button", { name: "Riavvia" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Riavviare emby?" });
    expect(within(dialog).getByRole("button", { name: "Riavvia" })).toHaveClass("button--danger");
    await userEvent.click(within(dialog).getByRole("button", { name: "Riavvia" }));
    await waitFor(() => expect(calls).toEqual([{ name: "emby" }]));
    expect(await screen.findByText("Container emby riavviato")).toBeInTheDocument();
  });

  it("restart cancel does not call api", async () => {
    const calls = recordPost("/actions/container-restart", restartResult);
    renderWithClient(<ContainersCard />);
    const pop = await openTile("emby");
    await userEvent.click(within(pop).getByRole("button", { name: "Riavvia" }));
    await userEvent.click(await screen.findByRole("button", { name: "Annulla" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(calls).toEqual([]);
  });

  it("the actions are reachable from the keyboard", async () => {
    renderWithClient(<ContainersCard />);
    const card = await screen.findByRole("region", { name: "Container" });
    await within(card).findByText("emby");
    tile(card, "emby").focus();
    await userEvent.keyboard("{Enter}");
    const pop = await screen.findByRole("dialog", { name: "emby" });
    await userEvent.tab();
    expect(within(pop).getByRole("button", { name: "Riavvia" })).toHaveFocus();
  });
});
