import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { AptStatus } from "../api/types";
import { aptJobRunning, imagesJobRunning, overview, overviewWith, rebootResult } from "../test/fixtures";
import { recordPost, serveJob, serveOverview } from "../test/handlers";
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

describe("UpdatesCard commands", () => {
  const DOCKER_WARNING =
    "Tocca Docker: i container verranno riavviati. Meglio farlo tra un lotto di ricodifica e l'altro.";

  it("apt confirm warns about docker and lists the packages, then shows the job log", async () => {
    const calls = recordPost("/actions/apt-upgrade", aptJobRunning);
    serveJob(aptJobRunning.id, aptJobRunning);
    renderWithClient(<UpdatesCard />);
    const card = await screen.findByRole("region", { name: "Aggiornamenti" });
    await userEvent.click(await within(card).findByRole("button", { name: "Aggiorna apt" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Aggiornare 4 pacchetti apt?" });
    expect(within(dialog).getByText(DOCKER_WARNING)).toBeInTheDocument();
    const list = within(dialog).getByRole("list", { name: "Pacchetti da aggiornare" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    expect(within(list).getByText("docker-ce")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Aggiorna" }));
    await waitFor(() => expect(calls).toEqual([{}]));
    expect(await screen.findByRole("dialog", { name: "Aggiornamento apt" })).toBeInTheDocument();
  });

  it("apt confirm has no Docker warning when Docker is not touched", async () => {
    const apt = { ...(overview.apt as AptStatus), touches_docker: [] };
    serveOverview(overviewWith({ apt }));
    renderWithClient(<UpdatesCard />);
    const card = await screen.findByRole("region", { name: "Aggiornamenti" });
    await userEvent.click(await within(card).findByRole("button", { name: "Aggiorna apt" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).queryByText(DOCKER_WARNING)).not.toBeInTheDocument();
  });

  it("cancel does not call api", async () => {
    const apt = recordPost("/actions/apt-upgrade", aptJobRunning);
    const reboot = recordPost("/actions/reboot", rebootResult);
    renderWithClient(<UpdatesCard />);
    const card = await screen.findByRole("region", { name: "Aggiornamenti" });
    await userEvent.click(await within(card).findByRole("button", { name: "Aggiorna apt" }));
    await userEvent.click(await screen.findByRole("button", { name: "Annulla" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    await userEvent.click(within(card).getByRole("button", { name: "Riavvia la Pi" }));
    await screen.findByRole("alertdialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(apt).toEqual([]);
    expect(reboot).toEqual([]);
  });

  it("reboot requires typing RIAVVIA", async () => {
    const calls = recordPost("/actions/reboot", rebootResult);
    renderWithClient(<UpdatesCard />);
    const card = await screen.findByRole("region", { name: "Aggiornamenti" });
    await userEvent.click(await within(card).findByRole("button", { name: "Riavvia la Pi" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Riavviare la Pi?" });
    const confirm = within(dialog).getByRole("button", { name: "Riavvia" });
    expect(confirm).toHaveClass("button--danger");
    expect(confirm).toBeDisabled();
    await userEvent.type(within(dialog).getByRole("textbox", { name: /Scrivi RIAVVIA/ }), "RIAVVIA");
    await userEvent.click(confirm);
    await waitFor(() => expect(calls).toEqual([{}]));
    expect(await screen.findByText("Riavvio tra 5 secondi")).toBeInTheDocument();
  });

  it("shows the agent's detail when it refuses (409)", async () => {
    recordPost("/actions/reboot", { detail: "un job è in corso" }, 409);
    renderWithClient(<UpdatesCard />);
    const card = await screen.findByRole("region", { name: "Aggiornamenti" });
    await userEvent.click(await within(card).findByRole("button", { name: "Riavvia la Pi" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.type(within(dialog).getByRole("textbox"), "RIAVVIA");
    await userEvent.click(within(dialog).getByRole("button", { name: "Riavvia" }));
    expect(await screen.findByText("un job è in corso")).toBeInTheDocument();
  });

  it("updates all images after confirming", async () => {
    const calls = recordPost("/actions/images-update", imagesJobRunning);
    serveJob(imagesJobRunning.id, imagesJobRunning);
    renderWithClient(<UpdatesCard />);
    const card = await screen.findByRole("region", { name: "Aggiornamenti" });
    await userEvent.click(await within(card).findByRole("button", { name: "Aggiorna tutte le immagini" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Aggiornare tutte le immagini?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Aggiorna" }));
    await waitFor(() => expect(calls).toEqual([{}]));
    expect(await screen.findByRole("dialog", { name: "Aggiornamento delle immagini" })).toBeInTheDocument();
  });
});
