import { Button } from "@heroui/react";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { aptJobDone, aptJobRunning } from "../test/fixtures";
import { HttpError, server, serveJob } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { JOB_STORAGE_KEY, JobButton, useJobs } from "./JobLog";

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

  it("keeps polling while the agent is unreachable and ends on the outcome", async () => {
    // apt riavvia Docker e con lui il container della dashboard: la prima lettura fallisce
    serveJob(aptJobRunning.id, new HttpError(502, "agente non raggiungibile"), new HttpError(502, "agente non raggiungibile"), aptJobDone);
    renderWithClient(<Starter />, undefined, { jobPollMs: 30 });
    await userEvent.click(screen.getByRole("button", { name: "Avvia" }));
    const dialog = await screen.findByRole("dialog", { name: "Aggiornamento apt" });
    expect(await within(dialog).findByText("in attesa dell'agente…")).toBeInTheDocument();
    expect(await within(dialog).findByText("completato", {}, { timeout: 2000 })).toBeInTheDocument();
    expect(within(dialog).queryByText("in attesa dell'agente…")).not.toBeInTheDocument();
  });

  it("after a reload, an unreachable agent does not stop the job from being followed", async () => {
    serveJob(aptJobRunning.id, new HttpError(502, "agente non raggiungibile"), aptJobDone);
    sessionStorage.setItem(JOB_STORAGE_KEY, JSON.stringify({ id: aptJobRunning.id, kind: "apt", title: "Aggiornamento apt" }));
    renderWithClient(<Starter />, undefined, { jobPollMs: 30 });
    expect(await screen.findByText("Aggiornamento apt: completato", {}, { timeout: 2000 })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Aggiorna apt" })).toBeEnabled());
  });

  it("forgets an expired job id (404)", async () => {
    const calls = serveJob(aptJobRunning.id, new HttpError(404, "lavoro sconosciuto"));
    sessionStorage.setItem(JOB_STORAGE_KEY, JSON.stringify({ id: aptJobRunning.id, kind: "apt", title: "Aggiornamento apt" }));
    renderWithClient(<Starter />, undefined, { jobPollMs: 30 });
    await waitFor(() => expect(sessionStorage.getItem(JOB_STORAGE_KEY)).toBeNull());
    expect(screen.getByRole("button", { name: "Aggiorna apt" })).toBeEnabled();
    const n = calls.n;
    await new Promise((r) => setTimeout(r, 120));
    expect(calls.n).toBe(n);
  });

  it("announces the status politely", async () => {
    serveJob(aptJobRunning.id, aptJobRunning);
    renderWithClient(<Starter />, undefined, { jobPollMs: 30 });
    await userEvent.click(screen.getByRole("button", { name: "Avvia" }));
    const dialog = await screen.findByRole("dialog", { name: "Aggiornamento apt" });
    const status = await within(dialog).findByRole("status");
    expect(status).toHaveTextContent("in corso");
  });

  it("a disabled job button says why in a tooltip", async () => {
    serveJob(aptJobRunning.id, aptJobRunning);
    function Two() {
      const jobs = useJobs();
      return (
        <>
          <Button onPress={() => jobs.track(aptJobRunning, "apt", "Aggiornamento apt")}>Avvia</Button>
          <JobButton kind="images" label="Aggiorna tutte" onPress={() => {}} />
        </>
      );
    }
    renderWithClient(<Two />, undefined, { jobPollMs: 30 });
    await userEvent.click(screen.getByRole("button", { name: "Avvia" }));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Aggiorna tutte" })).toBeDisabled();
    expect(screen.getByRole("group", { name: "in corso: aggiornamento apt" })).toBeInTheDocument();
  });
});

describe("JobLog scrolling", () => {
  const proto = HTMLElement.prototype;
  const saved = {
    scrollHeight: Object.getOwnPropertyDescriptor(proto, "scrollHeight"),
    clientHeight: Object.getOwnPropertyDescriptor(proto, "clientHeight"),
    scrollTop: Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop"),
  };
  afterEach(() => {
    for (const [k, d] of Object.entries(saved)) if (d) Object.defineProperty(k === "scrollTop" ? Element.prototype : proto, k, d);
  });

  it("follows the tail unless the user scrolled up", async () => {
    // altezza = 20 px per riga, finestra di 40 px; scrollTop salvato per elemento
    const tops = new WeakMap<Element, number>();
    Object.defineProperty(proto, "scrollHeight", { configurable: true, get(this: HTMLElement) { return (this.textContent ?? "").split("\n").length * 20; } });
    Object.defineProperty(proto, "clientHeight", { configurable: true, get: () => 40 });
    Object.defineProperty(Element.prototype, "scrollTop", { configurable: true, get(this: Element) { return tops.get(this) ?? 0; }, set(this: Element, v: number) { tops.set(this, v); } });
    let log = "riga 1\nriga 2\nriga 3\n";
    server.use(http.get(`/api/jobs/${aptJobRunning.id}`, () => HttpResponse.json({ ...aptJobRunning, log })));
    renderWithClient(<Starter />, undefined, { jobPollMs: 20 });
    await userEvent.click(screen.getByRole("button", { name: "Avvia" }));
    const pre = await screen.findByLabelText("Log del lavoro");
    await waitFor(() => expect(pre).toHaveTextContent("riga 3"));
    await waitFor(() => expect(pre.scrollTop).toBe(pre.scrollHeight));
    log += "riga 4\n";
    await waitFor(() => expect(pre).toHaveTextContent("riga 4"));
    expect(pre.scrollTop).toBe(pre.scrollHeight);
    // l'utente scorre in su: la coda non lo riporta giù
    pre.scrollTop = 0;
    fireEvent.scroll(pre);
    log += "riga 5\n";
    await waitFor(() => expect(pre).toHaveTextContent("riga 5"));
    expect(pre.scrollTop).toBe(0);
  });
});
