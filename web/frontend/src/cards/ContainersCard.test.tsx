import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Container, ImageStatus } from "../api/types";
import { imagesJobRunning, overview, overviewWith, restartResult } from "../test/fixtures";
import { recordPost, serveJob, serveOverview } from "../test/handlers";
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

  it("offers an update for containers whose image has one", async () => {
    renderWithClient(<ContainersCard />);
    const card = await screen.findByRole("region", { name: "Container" });
    await within(card).findByText("emby");
    expect(within(row(card, "emby")).getByRole("button", { name: "Aggiorna l'immagine di emby" })).toHaveTextContent("Aggiorna");
    expect(within(row(card, "plex")).queryByRole("button", { name: /Aggiorna/ })).not.toBeInTheDocument();
  });

  it("keeps only the marker when the project is excluded or unknown", async () => {
    const containers = (overview.containers as Container[]).map((c) =>
      c.name === "emby" ? { ...c, project: null, project_dir: null } : c,
    );
    serveOverview(overviewWith({ containers }));
    renderWithClient(<ContainersCard />);
    const card = await screen.findByRole("region", { name: "Container" });
    await within(card).findByText("emby");
    expect(within(row(card, "emby")).queryByRole("button", { name: /Aggiorna/ })).not.toBeInTheDocument();
    expect(within(row(card, "emby")).getByText("aggiornabile")).toBeInTheDocument();
  });

  it("updates the image of the container's compose project", async () => {
    const calls = recordPost("/actions/images-update", imagesJobRunning);
    serveJob(imagesJobRunning.id, imagesJobRunning);
    renderWithClient(<ContainersCard />);
    const card = await screen.findByRole("region", { name: "Container" });
    await within(card).findByText("emby");
    await userEvent.click(within(row(card, "emby")).getByRole("button", { name: "Aggiorna l'immagine di emby" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Aggiornare l'immagine di emby?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Aggiorna" }));
    await waitFor(() => expect(calls).toEqual([{ project: "emby" }]));
    expect(await screen.findByRole("dialog", { name: "Aggiornamento di emby" })).toBeInTheDocument();
  });

  it("restart icon hidden for non restartable", async () => {
    renderWithClient(<ContainersCard />);
    const card = await screen.findByRole("region", { name: "Container" });
    await within(card).findByText("pokedex");
    expect(within(row(card, "pokedex")).queryByRole("button", { name: /Riavvia/ })).not.toBeInTheDocument();
    expect(within(row(card, "emby")).getByRole("button", { name: "Riavvia emby" })).toBeInTheDocument();
  });

  it("restarts a container after confirming and shows the outcome", async () => {
    const calls = recordPost("/actions/container-restart", restartResult);
    renderWithClient(<ContainersCard />);
    const card = await screen.findByRole("region", { name: "Container" });
    await within(card).findByText("emby");
    await userEvent.click(within(row(card, "emby")).getByRole("button", { name: "Riavvia emby" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Riavviare emby?" });
    expect(within(dialog).getByRole("button", { name: "Riavvia" })).toHaveClass("button--danger");
    await userEvent.click(within(dialog).getByRole("button", { name: "Riavvia" }));
    await waitFor(() => expect(calls).toEqual([{ name: "emby" }]));
    expect(await screen.findByText("Container emby riavviato")).toBeInTheDocument();
  });

  it("restart cancel does not call api", async () => {
    const calls = recordPost("/actions/container-restart", restartResult);
    renderWithClient(<ContainersCard />);
    const card = await screen.findByRole("region", { name: "Container" });
    await within(card).findByText("emby");
    await userEvent.click(within(row(card, "emby")).getByRole("button", { name: "Riavvia emby" }));
    await userEvent.click(await screen.findByRole("button", { name: "Annulla" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(calls).toEqual([]);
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
