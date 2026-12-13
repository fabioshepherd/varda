import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { AptStatus, ImageStatus, SystemStatus } from "../api/types";
import { aptJobRunning, imagesJobRunning, overview, overviewWith, rebootResult } from "../test/fixtures";
import { JOB_STORAGE_KEY } from "../components/JobLog";
import { recordPost, serveJob, serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { UpdatesCard } from "./UpdatesCard";

const DOCKER_WARNING =
  "Tocca Docker: i container verranno riavviati. Meglio farlo tra un lotto di ricodifica e l'altro.";
const apt = overview.apt as AptStatus;
const images = overview.images as ImageStatus[];
const noAptUpdates = { ...apt, packages: [], touches_docker: [] };
const noImageUpdates = images.map((i) => ({ ...i, update_available: false }));
const system = overview.system as SystemStatus;
const noReboot = { ...system, reboot_required: null };

/** Gli Alert non hanno `role="alert"` (non sono urgenti): si trovano dal titolo. */
const alertOf = (el: HTMLElement) => el.closest(".alert") as HTMLElement;

async function card() {
  return screen.findByRole("region", { name: "Aggiornamenti" });
}

describe("UpdatesCard", () => {
  it("leads with an Alert per thing to update, each with its button", async () => {
    renderWithClient(<UpdatesCard />);
    const c = await card();
    const aptAlert = alertOf(await within(c).findByText("4 pacchetti apt da aggiornare"));
    const imgAlert = alertOf(within(c).getByText("1 immagine aggiornabile"));
    // l'agente finto chiede il riavvio per dbus, come oggi la Pi
    expect(c.querySelectorAll(".alert")).toHaveLength(3);
    expect(aptAlert).toHaveTextContent("docker-ce tocca Docker: meglio tra un lotto di ricodifica e l'altro.");
    expect(aptAlert).toHaveClass("alert--warning");
    expect(within(aptAlert).getByRole("button", { name: "Aggiorna apt" })).toBeInTheDocument();
    expect(imgAlert).toHaveTextContent("emby");
    expect(imgAlert).toHaveTextContent("8 immagini controllate");
    // una sola immagine, di un solo progetto: "Aggiorna" quel progetto
    expect(within(imgAlert).getByRole("button", { name: "Aggiorna l'immagine di emby" })).toHaveTextContent("Aggiorna");
    expect(within(c).queryByText("Tutto aggiornato")).not.toBeInTheDocument();
  });

  it("is a single calm line when nothing needs updating", async () => {
    serveOverview(overviewWith({ apt: noAptUpdates, images: noImageUpdates, system: noReboot }));
    renderWithClient(<UpdatesCard />);
    const c = await card();
    expect(await within(c).findByText("Tutto aggiornato")).toBeInTheDocument();
    expect(c.querySelector(".alert")).toBeNull();
    expect(within(c).getByText(/controllato/)).toBeInTheDocument();
  });

  it("says which side is up to date when only the other needs work", async () => {
    serveOverview(overviewWith({ apt: noAptUpdates, system: noReboot }));
    renderWithClient(<UpdatesCard />);
    const c = await card();
    expect(await within(c).findByText("Pacchetti apt aggiornati")).toBeInTheDocument();
    expect(c.querySelectorAll(".alert")).toHaveLength(1);
  });

  it("asks for a reboot in an Alert, with the packages and the reboot button inside", async () => {
    serveOverview(overviewWith({ system: { ...system, reboot_required: ["dbus", "libc6", "systemd"] } }));
    renderWithClient(<UpdatesCard />);
    const c = await card();
    const alert = alertOf(await within(c).findByText("Riavvio necessario"));
    expect(alert).toHaveClass("alert--warning");
    expect(alert).not.toHaveAttribute("role", "alert");
    expect(alert).toHaveTextContent("Per completare l'aggiornamento di dbus, libc6, systemd.");
    expect(within(alert).getByRole("button", { name: "Riavvia la Pi" })).toBeInTheDocument();
    // un solo "Riavvia la Pi": quello del blocco sparisce
    expect(within(c).getAllByRole("button", { name: "Riavvia la Pi" })).toHaveLength(1);
  });

  it("reboot Alert without the list of packages", async () => {
    serveOverview(overviewWith({ system: { ...system, reboot_required: [] } }));
    renderWithClient(<UpdatesCard />);
    const alert = alertOf(await screen.findByText("Riavvio necessario"));
    expect(alert).toHaveTextContent("Per completare gli aggiornamenti.");
  });

  it("no reboot needed: no Alert, the block keeps its own reboot button", async () => {
    serveOverview(overviewWith({ system: noReboot }));
    renderWithClient(<UpdatesCard />);
    const c = await card();
    await within(c).findByText("4 pacchetti apt da aggiornare");
    expect(within(c).queryByText("Riavvio necessario")).not.toBeInTheDocument();
    const button = within(c).getByRole("button", { name: "Riavvia la Pi" });
    expect(button.closest(".alert")).toBeNull();
  });

  it("the reboot button in the Alert asks for RIAVVIA like the other one", async () => {
    const calls = recordPost("/actions/reboot", rebootResult);
    renderWithClient(<UpdatesCard />);
    const c = await card();
    const alert = alertOf(await within(c).findByText("Riavvio necessario"));
    await userEvent.click(within(alert).getByRole("button", { name: "Riavvia la Pi" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Riavviare la Pi?" });
    await userEvent.type(within(dialog).getByRole("textbox", { name: /Scrivi RIAVVIA/ }), "RIAVVIA");
    await userEvent.click(within(dialog).getByRole("button", { name: "Riavvia" }));
    await waitFor(() => expect(calls).toEqual([{}]));
  });

  it("explains when the agent has not checked yet", async () => {
    serveOverview(overviewWith({ apt: null, images: null }));
    renderWithClient(<UpdatesCard />);
    expect(await screen.findByText("Primo controllo dei pacchetti in corso.")).toBeInTheDocument();
    expect(screen.getByText("Primo controllo delle immagini in corso.")).toBeInTheDocument();
  });
});

describe("UpdatesCard commands", () => {
  it("apt confirm warns about docker and lists the packages, then shows the job log", async () => {
    const calls = recordPost("/actions/apt-upgrade", aptJobRunning);
    serveJob(aptJobRunning.id, aptJobRunning);
    renderWithClient(<UpdatesCard />);
    const c = await card();
    await userEvent.click(await within(c).findByRole("button", { name: "Aggiorna apt" }));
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
    serveOverview(overviewWith({ apt: { ...apt, touches_docker: [] } }));
    renderWithClient(<UpdatesCard />);
    const c = await card();
    await userEvent.click(await within(c).findByRole("button", { name: "Aggiorna apt" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).queryByText(DOCKER_WARNING)).not.toBeInTheDocument();
  });

  it("cancel does not call api", async () => {
    const aptCalls = recordPost("/actions/apt-upgrade", aptJobRunning);
    const reboot = recordPost("/actions/reboot", rebootResult);
    renderWithClient(<UpdatesCard />);
    const c = await card();
    await userEvent.click(await within(c).findByRole("button", { name: "Aggiorna apt" }));
    await userEvent.click(await screen.findByRole("button", { name: "Annulla" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    await userEvent.click(within(c).getByRole("button", { name: "Riavvia la Pi" }));
    await screen.findByRole("alertdialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 50));
    expect(aptCalls).toEqual([]);
    expect(reboot).toEqual([]);
  });

  it("reboot requires typing RIAVVIA", async () => {
    const calls = recordPost("/actions/reboot", rebootResult);
    renderWithClient(<UpdatesCard />);
    const c = await card();
    await userEvent.click(await within(c).findByRole("button", { name: "Riavvia la Pi" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Riavviare la Pi?" });
    const confirm = within(dialog).getByRole("button", { name: "Riavvia" });
    expect(confirm).toHaveClass("button--danger");
    expect(confirm).toBeDisabled();
    await userEvent.type(within(dialog).getByRole("textbox", { name: /Scrivi RIAVVIA/ }), "RIAVVIA");
    await userEvent.click(confirm);
    await waitFor(() => expect(calls).toEqual([{}]));
    expect(await screen.findByText("Riavvio tra 5 secondi")).toBeInTheDocument();
  });

  it("a reboot answered with ok: false is a visible failure", async () => {
    recordPost("/actions/reboot", { ok: false, message: "shutdown non programmato", audit_id: 6 });
    renderWithClient(<UpdatesCard />);
    const c = await card();
    await userEvent.click(await within(c).findByRole("button", { name: "Riavvia la Pi" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.type(within(dialog).getByRole("textbox"), "RIAVVIA");
    await userEvent.click(within(dialog).getByRole("button", { name: "Riavvia" }));
    expect(await screen.findByText("Riavvio non programmato")).toBeInTheDocument();
    expect(screen.getByText("shutdown non programmato")).toBeInTheDocument();
  });

  it("shows the agent's detail when it refuses (409)", async () => {
    recordPost("/actions/reboot", { detail: "un job è in corso" }, 409);
    renderWithClient(<UpdatesCard />);
    const c = await card();
    await userEvent.click(await within(c).findByRole("button", { name: "Riavvia la Pi" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.type(within(dialog).getByRole("textbox"), "RIAVVIA");
    await userEvent.click(within(dialog).getByRole("button", { name: "Riavvia" }));
    expect(await screen.findByText("un job è in corso")).toBeInTheDocument();
  });

  it("updates the single updatable project from the images Alert", async () => {
    const calls = recordPost("/actions/images-update", imagesJobRunning);
    serveJob(imagesJobRunning.id, imagesJobRunning);
    renderWithClient(<UpdatesCard />);
    const c = await card();
    await userEvent.click(await within(c).findByRole("button", { name: "Aggiorna l'immagine di emby" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Aggiornare l'immagine di emby?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Aggiorna" }));
    await waitFor(() => expect(calls).toEqual([{ project: "emby" }]));
    expect(await screen.findByRole("dialog", { name: "Aggiornamento di emby" })).toBeInTheDocument();
  });

  it("updates all images when more projects have one", async () => {
    const two = images.map((i) => (i.image === "lscr.io/linuxserver/plex:latest" ? { ...i, update_available: true } : i));
    serveOverview(overviewWith({ images: two }));
    const calls = recordPost("/actions/images-update", imagesJobRunning);
    serveJob(imagesJobRunning.id, imagesJobRunning);
    renderWithClient(<UpdatesCard />);
    const c = await card();
    expect(await within(c).findByText("2 immagini aggiornabili")).toBeInTheDocument();
    const button = within(c).getByRole("button", { name: "Aggiorna tutte le immagini" });
    expect(button).toHaveTextContent("Aggiorna tutte");
    await userEvent.click(button);
    const dialog = await screen.findByRole("alertdialog", { name: "Aggiornare tutte le immagini?" });
    const list = within(dialog).getByRole("list", { name: "Progetti da aggiornare" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["emby", "plex"]);
    await userEvent.click(within(dialog).getByRole("button", { name: "Aggiorna" }));
    await waitFor(() => expect(calls).toEqual([{}]));
    expect(await screen.findByRole("dialog", { name: "Aggiornamento delle immagini" })).toBeInTheDocument();
  });

  it("never offers to update a project that is stopped on purpose (the agent skips it too)", async () => {
    const withStopped = images.map((i) => (i.image === "filebrowser/filebrowser:latest" ? { ...i, update_available: true } : i));
    serveOverview(overviewWith({ images: withStopped }));
    renderWithClient(<UpdatesCard />);
    const c = await card();
    const imgAlert = alertOf(await within(c).findByText("2 immagini aggiornabili"));
    // solo emby è acceso: un pulsante per lui, niente "Aggiorna tutte" che riaccenderebbe filebrowser
    expect(within(imgAlert).getByRole("button", { name: "Aggiorna l'immagine di emby" })).toBeInTheDocument();
    expect(within(imgAlert).queryByRole("button", { name: "Aggiorna tutte le immagini" })).not.toBeInTheDocument();
  });

  it("explains a missing images button when the only updatable project is stopped", async () => {
    const onlyStopped = noImageUpdates.map((i) => (i.image === "filebrowser/filebrowser:latest" ? { ...i, update_available: true } : i));
    serveOverview(overviewWith({ images: onlyStopped }));
    renderWithClient(<UpdatesCard />);
    const c = await card();
    const imgAlert = alertOf(await within(c).findByText("1 immagine aggiornabile"));
    expect(within(imgAlert).queryByRole("button")).not.toBeInTheDocument();
    expect(imgAlert).toHaveTextContent("Progetto fermo, escluso o fuori da compose: da aggiornare a mano.");
  });

  it("shows the 503 detail when the agent is busy", async () => {
    recordPost("/actions/apt-upgrade", { detail: "agente occupato: riprovare tra poco" }, 503);
    renderWithClient(<UpdatesCard />);
    const c = await card();
    await userEvent.click(await within(c).findByRole("button", { name: "Aggiorna apt" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Aggiorna" }));
    expect(await screen.findByText("agente occupato: riprovare tra poco")).toBeInTheDocument();
  });

  it("the reboot is disabled while a followed job runs, and says why", async () => {
    serveJob(aptJobRunning.id, aptJobRunning);
    sessionStorage.setItem(JOB_STORAGE_KEY, JSON.stringify({ id: aptJobRunning.id, kind: "apt", title: "Aggiornamento apt" }));
    renderWithClient(<UpdatesCard />);
    const c = await card();
    await waitFor(() => expect(within(c).getByRole("button", { name: "Riavvia la Pi" })).toBeDisabled());
    const reason = within(c).getByRole("button", { name: "Riavvia la Pi" }).closest("[role=group]");
    expect(reason).toHaveAccessibleName("in corso: aggiornamento apt");
  });

  it("explains a missing images button when containers are unavailable", async () => {
    serveOverview(overviewWith({ containers: { error: "Docker non raggiungibile" } }));
    renderWithClient(<UpdatesCard />);
    const c = await card();
    const imgAlert = alertOf(await within(c).findByText("1 immagine aggiornabile"));
    expect(within(imgAlert).queryByRole("button")).not.toBeInTheDocument();
    expect(imgAlert).toHaveTextContent("Docker non raggiungibile: non si sa a quale progetto appartiene, niente aggiornamento da qui.");
  });
});
