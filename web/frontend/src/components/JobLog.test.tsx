import { Button } from "@heroui/react";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { aptJobDone, aptJobRunning } from "../test/fixtures";
import { serveJob } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { JobButton, useJobs } from "./JobLog";

function Starter() {
  const jobs = useJobs();
  return (
    <>
      <Button onPress={() => jobs.track(aptJobRunning, "apt", "Aggiornamento apt")}>Avvia</Button>
      <JobButton kind="apt" label="Aggiorna apt" onPress={() => {}} />
    </>
  );
}

describe("JobLog", () => {
  it("job log polls until done", async () => {
    const running = { ...aptJobRunning, log: "Lettura degli elenchi dei pacchetti...\n" };
    const calls = serveJob(aptJobRunning.id, running, running, aptJobDone);
    renderWithClient(<Starter />, undefined, { jobPollMs: 30 });
    await userEvent.click(screen.getByRole("button", { name: "Avvia" }));
    const dialog = await screen.findByRole("dialog", { name: "Aggiornamento apt" });
    expect(await within(dialog).findByText("in corso")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Log del lavoro")).toHaveTextContent("Lettura degli elenchi dei pacchetti...");
    expect(await within(dialog).findByText("completato", {}, { timeout: 2000 })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Log del lavoro")).toHaveTextContent("Fatto.");
    const n = calls.n;
    expect(n).toBe(3);
    await new Promise((r) => setTimeout(r, 150));
    expect(calls.n).toBe(n); // finito: niente più richieste
  });

  it("closing does not cancel: the button stays pending and reopens the log", async () => {
    serveJob(aptJobRunning.id, aptJobRunning);
    renderWithClient(<Starter />, undefined, { jobPollMs: 30 });
    await userEvent.click(screen.getByRole("button", { name: "Avvia" }));
    const dialog = await screen.findByRole("dialog", { name: "Aggiornamento apt" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Chiudi" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const pending = screen.getByRole("button", { name: /Aggiornamento apt in corso/ });
    await userEvent.click(pending);
    expect(await screen.findByRole("dialog", { name: "Aggiornamento apt" })).toBeInTheDocument();
  });

  it("a running job survives a reload (sessionStorage)", async () => {
    serveJob(aptJobRunning.id, aptJobRunning);
    const first = renderWithClient(<Starter />, undefined, { jobPollMs: 30 });
    await userEvent.click(screen.getByRole("button", { name: "Avvia" }));
    await screen.findByRole("dialog", { name: "Aggiornamento apt" });
    first.unmount();
    renderWithClient(<Starter />, undefined, { jobPollMs: 30 });
    expect(await screen.findByRole("button", { name: /Aggiornamento apt in corso/ })).toBeInTheDocument();
  });

  it("a job that finished while the log was closed ends with a toast", async () => {
    serveJob(aptJobRunning.id, aptJobRunning, aptJobDone);
    sessionStorage.setItem(
      "pokedex.job",
      JSON.stringify({ id: aptJobRunning.id, kind: "apt", title: "Aggiornamento apt" }),
    );
    renderWithClient(<Starter />, undefined, { jobPollMs: 30 });
    expect(await screen.findByText("Aggiornamento apt: completato")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Aggiorna apt" })).toBeEnabled());
    expect(sessionStorage.getItem("pokedex.job")).toBeNull();
  });
});
