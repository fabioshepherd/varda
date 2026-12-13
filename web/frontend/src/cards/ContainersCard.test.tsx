import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Container, ImageStatus } from "../api/types";
import { imagesJobRunning, overview, overviewWith, restartResult } from "../test/fixtures";
import { http, HttpResponse, delay } from "msw";
import { JOB_STORAGE_KEY } from "../components/JobLog";
import { recordPost, server, serveJob, serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { ContainersCard, dockerStatusIt, initials } from "./ContainersCard";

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
    const pop = await openTile("varda");
    expect(within(pop).queryByRole("button", { name: /Riavvia/ })).not.toBeInTheDocument();
    expect(within(pop).getByText("La dashboard non riavvia né aggiorna sé stessa.")).toBeInTheDocument();
  });

  it("restarts a container after confirming and shows the outcome", async () => {
    const calls = recordPost("/actions/container", restartResult);
    renderWithClient(<ContainersCard />);
    const pop = await openTile("emby");
    await userEvent.click(within(pop).getByRole("button", { name: "Riavvia" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Riavviare emby?" });
    expect(within(dialog).getByRole("button", { name: "Riavvia" })).toHaveClass("button--danger");
    await userEvent.click(within(dialog).getByRole("button", { name: "Riavvia" }));
    await waitFor(() => expect(calls).toEqual([{ name: "emby", op: "restart" }]));
    expect(await screen.findByText("Container emby riavviato")).toBeInTheDocument();
  });

  it("a restart answered with ok: false is a visible failure, not a success", async () => {
    recordPost("/actions/container", { ok: false, message: "docker restart emby: errore 1", audit_id: 4 });
    renderWithClient(<ContainersCard />);
    const pop = await openTile("emby");
    await userEvent.click(within(pop).getByRole("button", { name: "Riavvia" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Riavvia" }));
    expect(await screen.findByText("emby non riavviato")).toBeInTheDocument();
    expect(screen.getByText("emby non riavviato").closest(".toast")).toHaveClass("toast--danger");
    expect(screen.getByText("docker restart emby: errore 1")).toBeInTheDocument();
  });

  it("restart cancel does not call api", async () => {
    const calls = recordPost("/actions/container", restartResult);
    renderWithClient(<ContainersCard />);
    const pop = await openTile("emby");
    await userEvent.click(within(pop).getByRole("button", { name: "Riavvia" }));
    await userEvent.click(await screen.findByRole("button", { name: "Annulla" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 50));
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
    expect(within(pop).getByRole("button", { name: "Ferma" })).toHaveFocus();
  });

  it("gives the focus back to the tile after the confirm", async () => {
    renderWithClient(<ContainersCard />);
    const pop = await openTile("emby");
    await userEvent.click(within(pop).getByRole("button", { name: "Riavvia" }));
    await userEvent.click(await screen.findByRole("button", { name: "Annulla" }));
    const card = screen.getByRole("region", { name: "Container" });
    await waitFor(() => expect(tile(card, "emby")).toHaveFocus());
  });

  it("the tile says when it is restarting", async () => {
    server.use(
      http.post("/api/actions/container", async () => {
        await delay(300);
        return HttpResponse.json(restartResult);
      }),
    );
    renderWithClient(<ContainersCard />);
    const pop = await openTile("emby");
    await userEvent.click(within(pop).getByRole("button", { name: "Riavvia" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Riavvia" }));
    const card = screen.getByRole("region", { name: "Container" });
    await waitFor(() => expect(tile(card, "emby")).toHaveAccessibleName(/^emby, \w+, operazione in corso/));
  });

  it("the tile shows the update during 'Aggiorna tutte' too", async () => {
    serveJob(imagesJobRunning.id, imagesJobRunning);
    sessionStorage.setItem(JOB_STORAGE_KEY, JSON.stringify({ id: imagesJobRunning.id, kind: "images", title: "Aggiornamento delle immagini" }));
    renderWithClient(<ContainersCard />);
    const card = await screen.findByRole("region", { name: "Container" });
    await waitFor(() => expect(within(tile(card, "emby")).getByText("aggiornamento…")).toBeInTheDocument());
    expect(tile(card, "emby")).toHaveAccessibleName(/aggiornamento in corso/);
    expect(within(tile(card, "plex")).queryByText("aggiornamento…")).not.toBeInTheDocument();
  });

  it("the popover translates the Docker status", async () => {
    renderWithClient(<ContainersCard />);
    const pop = await openTile("emby");
    expect(within(pop).queryByText(/^Up /)).not.toBeInTheDocument();
    expect(within(pop).getByText(/^attivo da /)).toBeInTheDocument();
  });

  it("translates Docker status texts", () => {
    expect(dockerStatusIt("Up 3 days (healthy)")).toBe("attivo da 3 giorni");
    expect(dockerStatusIt("Up 1 hour (healthy)")).toBe("attivo da 1 ora");
    expect(dockerStatusIt("Up 5 minutes (health: starting)")).toBe("attivo da 5 minuti");
    expect(dockerStatusIt("Up About an hour")).toBe("attivo da circa un'ora");
    expect(dockerStatusIt("Up Less than a second")).toBe("attivo da meno di un secondo");
    expect(dockerStatusIt("Exited (0) 2 weeks ago")).toBe("uscito (codice 0) 2 settimane fa");
    expect(dockerStatusIt("Restarting (1) 10 seconds ago")).toBe("in riavvio (codice 1) 10 secondi fa");
    expect(dockerStatusIt("Up 2 days (Paused)")).toBe("in pausa, attivo da 2 giorni");
    expect(dockerStatusIt("Created")).toBe("creato");
    expect(dockerStatusIt("Removal In Progress")).toBe("Removal In Progress");
  });

  describe("avvio, arresto e log", () => {
    const withProject = (): Container[] =>
      (overview.containers as Container[]).map((c) =>
        c.name === "plex" || c.name === "emby" ? { ...c, project: "media", project_dir: "/srv/media" } : c,
      );

    it("offers Ferma only on a running container and Avvia only on a stopped one", async () => {
      renderWithClient(<ContainersCard />);
      let pop = await openTile("emby");
      expect(within(pop).getByRole("button", { name: "Ferma" })).toBeInTheDocument();
      expect(within(pop).queryByRole("button", { name: "Avvia" })).not.toBeInTheDocument();
      expect(within(pop).getByRole("button", { name: "Log" })).toBeInTheDocument();
      await userEvent.keyboard("{Escape}");
      pop = await openTile("filebrowser");
      expect(within(pop).getByRole("button", { name: "Avvia" })).toBeInTheDocument();
      expect(within(pop).queryByRole("button", { name: "Ferma" })).not.toBeInTheDocument();
    });

    it("excluded containers only get Log", async () => {
      renderWithClient(<ContainersCard />);
      const pop = await openTile("varda");
      expect(within(pop).getByRole("button", { name: "Log" })).toBeInTheDocument();
      expect(within(pop).queryByRole("button", { name: "Ferma" })).not.toBeInTheDocument();
      expect(within(pop).queryByRole("button", { name: "Avvia" })).not.toBeInTheDocument();
      expect(within(pop).queryByRole("button", { name: "Riavvia" })).not.toBeInTheDocument();
    });

    it("Ferma asks a danger confirmation and sends op stop", async () => {
      const calls = recordPost("/actions/container", { ok: true, message: "Container emby fermato", audit_id: 7 });
      renderWithClient(<ContainersCard />);
      const pop = await openTile("emby");
      await userEvent.click(within(pop).getByRole("button", { name: "Ferma" }));
      const dialog = await screen.findByRole("alertdialog", { name: "Fermare emby?" });
      expect(within(dialog).getByRole("button", { name: "Ferma" })).toHaveClass("button--danger");
      await userEvent.click(within(dialog).getByRole("button", { name: "Ferma" }));
      await waitFor(() => expect(calls).toEqual([{ name: "emby", op: "stop" }]));
      expect(await screen.findByText("Container emby fermato")).toBeInTheDocument();
    });

    it("cancelling Ferma does not call the api", async () => {
      const calls = recordPost("/actions/container", restartResult);
      renderWithClient(<ContainersCard />);
      const pop = await openTile("emby");
      await userEvent.click(within(pop).getByRole("button", { name: "Ferma" }));
      await userEvent.click(await screen.findByRole("button", { name: "Annulla" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      await new Promise((r) => setTimeout(r, 50));
      expect(calls).toEqual([]);
    });

    it("Avvia confirms with a normal button and sends op start", async () => {
      const calls = recordPost("/actions/container", { ok: true, message: "Container filebrowser avviato", audit_id: 8 });
      renderWithClient(<ContainersCard />);
      const pop = await openTile("filebrowser");
      await userEvent.click(within(pop).getByRole("button", { name: "Avvia" }));
      const dialog = await screen.findByRole("alertdialog", { name: "Avviare filebrowser?" });
      expect(within(dialog).getByRole("button", { name: "Avvia" })).not.toHaveClass("button--danger");
      await userEvent.click(within(dialog).getByRole("button", { name: "Avvia" }));
      await waitFor(() => expect(calls).toEqual([{ name: "filebrowser", op: "start" }]));
    });

    it("a 409 from the agent is a toast with its detail", async () => {
      recordPost("/actions/container", { detail: "il container è già fermo" }, 409);
      renderWithClient(<ContainersCard />);
      const pop = await openTile("emby");
      await userEvent.click(within(pop).getByRole("button", { name: "Ferma" }));
      await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Ferma" }));
      expect(await screen.findByText("il container è già fermo")).toBeInTheDocument();
      expect(screen.getByText("emby non fermato")).toBeInTheDocument();
    });

    it("project actions appear only with at least two containers and list them", async () => {
      serveOverview(overviewWith({ containers: withProject() }));
      const calls = recordPost("/actions/project", { ok: true, message: "Progetto media fermato", audit_id: 9 });
      renderWithClient(<ContainersCard />);
      const pop = await openTile("emby");
      await userEvent.click(within(pop).getByRole("button", { name: "Ferma il progetto" }));
      const dialog = await screen.findByRole("alertdialog", { name: "Fermare il progetto media?" });
      expect(within(dialog).getByText(/emby/)).toBeInTheDocument();
      expect(within(dialog).getByText(/plex/)).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: "Ferma" })).toHaveClass("button--danger");
      await userEvent.click(within(dialog).getByRole("button", { name: "Ferma" }));
      await waitFor(() => expect(calls).toEqual([{ project: "media", op: "stop" }]));
    });

    it("project Avvia and Riavvia are available and not danger-only", async () => {
      serveOverview(overviewWith({ containers: withProject() }));
      const calls = recordPost("/actions/project", { ok: true, message: "Progetto media avviato", audit_id: 9 });
      renderWithClient(<ContainersCard />);
      const pop = await openTile("emby");
      await userEvent.click(within(pop).getByRole("button", { name: "Avvia il progetto" }));
      const dialog = await screen.findByRole("alertdialog", { name: "Avviare il progetto media?" });
      expect(within(dialog).getByRole("button", { name: "Avvia" })).not.toHaveClass("button--danger");
      await userEvent.click(within(dialog).getByRole("button", { name: "Avvia" }));
      await waitFor(() => expect(calls).toEqual([{ project: "media", op: "start" }]));
      expect(within(await openTile("emby")).getByRole("button", { name: "Riavvia il progetto" })).toBeInTheDocument();
    });

    it("no project actions for a single-container project", async () => {
      renderWithClient(<ContainersCard />);
      const pop = await openTile("emby");
      expect(within(pop).queryByRole("button", { name: /il progetto/ })).not.toBeInTheDocument();
    });

    it("no project actions for an excluded project", async () => {
      const containers = (overview.containers as Container[]).map((c) =>
        c.name === "varda" || c.name === "adhoc" ? { ...c, project: "varda" } : c,
      );
      serveOverview(overviewWith({ containers }));
      renderWithClient(<ContainersCard />);
      const pop = await openTile("adhoc");
      expect(within(pop).queryByRole("button", { name: /il progetto/ })).not.toBeInTheDocument();
    });

    it("Log opens the logs modal and asks for 100 lines", async () => {
      const urls: string[] = [];
      server.use(
        http.get("/api/containers/logs", ({ request }) => {
          urls.push(new URL(request.url).search);
          return HttpResponse.json({ name: "emby", lines: 100, text: "riga uno\nriga due\n", truncated: false });
        }),
      );
      renderWithClient(<ContainersCard />);
      const pop = await openTile("emby");
      await userEvent.click(within(pop).getByRole("button", { name: "Log" }));
      const dialog = await screen.findByRole("dialog", { name: /Log di emby/ });
      expect(await within(dialog).findByText(/riga uno/)).toBeInTheDocument();
      expect(urls).toEqual(["?name=emby&lines=100"]);
    });
  });
});
