import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FirewallStatus, Overview } from "../api/types";
import {
  fwBadPortDetail,
  fwConfirmResult,
  fwLockedPortDetail,
  fwPending,
  fwPendingConflictDetail,
  fwPreviewAdd,
  fwPreviewDelete,
  overview,
  overviewWithPending,
} from "../test/fixtures";
import { recordPost, server, serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { FirewallCard } from "./FirewallCard";

const REVERT_TEXT = "Se non confermi entro 2 minuti, la modifica si annulla da sola.";
const rules = (overview.firewall as FirewallStatus).rules;

/** `/api/overview` risponde con `state.current`, che il test (o un handler) può cambiare. */
function liveOverview(initial: Overview) {
  const state = { current: initial, gets: 0 };
  server.use(
    http.get("/api/overview", () => {
      state.gets += 1;
      return HttpResponse.json(state.current);
    }),
  );
  return state;
}

async function card() {
  return screen.findByRole("region", { name: "Firewall" });
}

async function openForm() {
  const c = await card();
  await userEvent.click(await within(c).findByRole("button", { name: "Nuova regola" }));
  return screen.findByRole("dialog", { name: "Nuova regola" });
}

async function typePort(dialog: HTMLElement, port: string) {
  const field = within(dialog).getByRole("textbox", { name: "Porta" });
  await userEvent.clear(field);
  await userEvent.type(field, port);
  return field;
}

describe("FirewallCard", () => {
  it("FirewallCard marks locked rules and docker bypass", async () => {
    renderWithClient(<FirewallCard />);
    const c = await card();
    const table = await within(c).findByRole("grid", { name: "Regole ufw" });
    const locked = within(table).getAllByRole("img", { name: "regola bloccata" });
    expect(locked).toHaveLength(2);
    expect(locked[0]).toHaveTextContent("🔒");
    const lockedRow = locked[0]!.closest('[role="row"]') as HTMLElement;
    expect(within(lockedRow).getByText("192.168.1.0/24")).toBeInTheDocument();

    expect(within(c).getByRole("heading", { name: "Porte dei container (non governate da ufw)" })).toBeInTheDocument();
    const bypass = within(c).getByRole("grid", { name: "Porte dei container (non governate da ufw)" });
    expect(within(bypass).getByText("dockge")).toBeInTheDocument();
    expect(within(bypass).getByText("5001/tcp")).toBeInTheDocument();
  });

  it("locked rule has no delete", async () => {
    renderWithClient(<FirewallCard />);
    const table = await within(await card()).findByRole("grid", { name: "Regole ufw" });
    for (const lock of within(table).getAllByRole("img", { name: "regola bloccata" })) {
      const row = lock.closest('[role="row"]') as HTMLElement;
      expect(within(row).queryByRole("button", { name: /Elimina/ })).not.toBeInTheDocument();
    }
    // le altre sei regole sì
    expect(within(table).getAllByRole("button", { name: /^Elimina / })).toHaveLength(rules.length - 2);
  });

  it("hides Elimina on any port-22 rule, locked or not", async () => {
    const fw = overview.firewall as FirewallStatus;
    const ssh = { ...fw.rules[5]!, number: 9, to: "22/tcp", port: "22", source: "10.0.0.0/8" };
    serveOverview({ ...overview, firewall: { ...fw, rules: [...fw.rules, ssh] } });
    renderWithClient(<FirewallCard />);
    const table = await within(await card()).findByRole("grid", { name: "Regole ufw" });
    const row = within(table).getByText("10.0.0.0/8").closest('[role="row"]') as HTMLElement;
    expect(within(row).queryByRole("button", { name: /Elimina/ })).not.toBeInTheDocument();
  });
});

describe("RuleForm", () => {
  it("form builds lan rule spec and shows the preview", async () => {
    const calls = recordPost("/actions/firewall/preview", fwPreviewAdd);
    renderWithClient(<FirewallCard />);
    const dialog = await openForm();
    // partenza: Consenti, tcp, LAN
    expect(within(dialog).getByRole("radio", { name: "Consenti" })).toBeChecked();
    expect(within(dialog).getByRole("radio", { name: "tcp" })).toBeChecked();
    expect(within(dialog).getByRole("radio", { name: "LAN" })).toBeChecked();
    // il campo CIDR c'è solo con "rete specifica"
    expect(within(dialog).queryByRole("textbox", { name: "Rete" })).not.toBeInTheDocument();
    await typePort(dialog, "8080");
    expect(within(dialog).getByText("Consenti 8080/tcp da LAN")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Anteprima" }));
    await waitFor(() =>
      expect(calls).toEqual([{ op: "add", action: "allow", port: "8080", proto: "tcp", source: "lan", cidr: null, rule: null }]),
    );
    expect(await within(dialog).findByText("ufw allow proto tcp from 192.168.1.0/24 to any port 8080")).toBeInTheDocument();
    expect(within(dialog).getByText(/\(simulazione\) allow proto tcp from 192\.168\.1\.0\/24 to any port 8080/)).toBeInTheDocument();
  });

  it("builds a cidr rule with udp and Blocca", async () => {
    const calls = recordPost("/actions/firewall/preview", fwPreviewAdd);
    renderWithClient(<FirewallCard />);
    const dialog = await openForm();
    await userEvent.click(within(dialog).getByRole("radio", { name: "Blocca" }));
    await typePort(dialog, "53");
    await userEvent.click(within(dialog).getByRole("radio", { name: "udp" }));
    await userEvent.click(within(dialog).getByRole("radio", { name: "rete specifica" }));
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Rete" }), "10.0.0.0/8");
    expect(within(dialog).getByText("Blocca 53/udp da 10.0.0.0/8")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Anteprima" }));
    await waitFor(() =>
      expect(calls).toEqual([{ op: "add", action: "deny", port: "53", proto: "udp", source: "cidr", cidr: "10.0.0.0/8", rule: null }]),
    );
  });

  it("range requires protocol", async () => {
    const calls = recordPost("/actions/firewall/preview", fwPreviewAdd);
    renderWithClient(<FirewallCard />);
    const dialog = await openForm();
    await userEvent.click(within(dialog).getByRole("radio", { name: "entrambi" }));
    await typePort(dialog, "6000:6010");
    // "entrambi" si disabilita e dice perché; la scelta torna a tcp
    expect(within(dialog).getByRole("radio", { name: "entrambi" })).toBeDisabled();
    expect(within(dialog).getByText("Per un intervallo scegli tcp o udp.")).toBeInTheDocument();
    expect(within(dialog).getByRole("radio", { name: "tcp" })).toBeChecked();
    await userEvent.click(within(dialog).getByRole("button", { name: "Anteprima" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ port: "6000:6010", proto: "tcp" });
  });

  it("does not call the agent with an invalid port", async () => {
    const calls = recordPost("/actions/firewall/preview", fwPreviewAdd);
    renderWithClient(<FirewallCard />);
    const dialog = await openForm();
    const field = await typePort(dialog, "６０");
    await userEvent.click(within(dialog).getByRole("button", { name: "Anteprima" }));
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(/Solo cifre: una porta \(8080\) o un intervallo \(6000:6010\)\./);
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([]);
  });

  it("warns without blocking for 'ovunque' and for port 443", async () => {
    const calls = recordPost("/actions/firewall/preview", { detail: fwLockedPortDetail }, 409);
    renderWithClient(<FirewallCard />);
    const dialog = await openForm();
    await typePort(dialog, "443");
    await userEvent.click(within(dialog).getByRole("radio", { name: "ovunque" }));
    expect(within(dialog).getByText("Apre la porta a chiunque su internet, non solo alla LAN o a Tailscale.")).toBeInTheDocument();
    expect(within(dialog).getByText(/Le porte 22 \(SSH\) e 443 \(dashboard\)/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Anteprima" }));
    await waitFor(() => expect(calls).toHaveLength(1)); // decide l'agente
  });

  it("409 shows server message in the form", async () => {
    recordPost("/actions/firewall/preview", { detail: fwLockedPortDetail }, 409);
    renderWithClient(<FirewallCard />);
    const dialog = await openForm();
    await typePort(dialog, "400:500");
    await userEvent.click(within(dialog).getByRole("button", { name: "Anteprima" }));
    expect(await within(dialog).findByText(fwLockedPortDetail)).toBeInTheDocument();
    // il modulo resta, per correggere
    expect(within(dialog).getByRole("textbox", { name: "Porta" })).toHaveValue("400:500");
  });

  it("the 400 detail is shown verbatim in the form", async () => {
    recordPost("/actions/firewall/preview", { detail: fwBadPortDetail }, 400);
    renderWithClient(<FirewallCard />);
    const dialog = await openForm();
    await typePort(dialog, "8080");
    await userEvent.click(within(dialog).getByRole("button", { name: "Anteprima" }));
    expect(await within(dialog).findByText(fwBadPortDetail)).toBeInTheDocument();
  });
});

describe("apply", () => {
  it("apply shows pending countdown", async () => {
    recordPost("/actions/firewall/preview", fwPreviewAdd);
    const applied = recordPost("/actions/firewall/apply", fwPending);
    renderWithClient(<FirewallCard />);
    const dialog = await openForm();
    await typePort(dialog, "8080");
    await userEvent.click(within(dialog).getByRole("button", { name: "Anteprima" }));
    await userEvent.click(await within(dialog).findByRole("button", { name: "Applica" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Applicare la regola?" });
    expect(within(confirm).getByText(REVERT_TEXT)).toBeInTheDocument();
    expect(within(confirm).getByText("Consenti 8080/tcp da LAN")).toBeInTheDocument();
    // il fuoco parte su Annulla
    expect(within(confirm).getByRole("button", { name: "Annulla" })).toHaveFocus();
    await userEvent.click(within(confirm).getByRole("button", { name: "Applica" }));
    await waitFor(() => expect(applied).toEqual([{ op: "add", action: "allow", port: "8080", proto: "tcp", source: "lan", cidr: null, rule: null }]));
    // il banner compare subito, con la risposta di apply, senza aspettare la panoramica
    const banner = await screen.findByRole("region", { name: "Modifica del firewall da confermare" });
    expect(within(banner).getByText(fwPending.description)).toBeInTheDocument();
    expect(within(banner).getByRole("timer", { name: "Tempo per confermare" })).toHaveTextContent(/0[12]:\d\d/);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("cancelling the confirm never calls apply", async () => {
    recordPost("/actions/firewall/preview", fwPreviewAdd);
    const applied = recordPost("/actions/firewall/apply", fwPending);
    renderWithClient(<FirewallCard />);
    const dialog = await openForm();
    await typePort(dialog, "8080");
    await userEvent.click(within(dialog).getByRole("button", { name: "Anteprima" }));
    await userEvent.click(await within(dialog).findByRole("button", { name: "Applica" }));
    await screen.findByRole("alertdialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 50));
    expect(applied).toEqual([]);
  });

  it("409 shows server message when another change is pending", async () => {
    recordPost("/actions/firewall/preview", fwPreviewAdd);
    recordPost("/actions/firewall/apply", { detail: fwPendingConflictDetail }, 409);
    renderWithClient(<FirewallCard />);
    const dialog = await openForm();
    await typePort(dialog, "8080");
    await userEvent.click(within(dialog).getByRole("button", { name: "Anteprima" }));
    await userEvent.click(await within(dialog).findByRole("button", { name: "Applica" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Applica" }));
    expect(await within(dialog).findByText(fwPendingConflictDetail)).toBeInTheDocument();
  });

  it("delete sends the exact rule object, through preview and confirm", async () => {
    const rule = rules.find((r) => r.number === 6)!;
    const previewed = recordPost("/actions/firewall/preview", fwPreviewDelete);
    const applied = recordPost("/actions/firewall/apply", { ...fwPending, description: "eliminazione: 445/tcp ALLOW IN da 192.168.1.0/24" });
    renderWithClient(<FirewallCard />);
    const table = await within(await card()).findByRole("grid", { name: "Regole ufw" });
    await userEvent.click(within(table).getByRole("button", { name: "Elimina 445/tcp da 192.168.1.0/24" }));
    const dialog = await screen.findByRole("dialog", { name: "Eliminare la regola?" });
    const body = { op: "delete", action: null, port: null, proto: null, source: null, cidr: null, rule };
    await waitFor(() => expect(previewed).toEqual([body]));
    expect(await within(dialog).findByText("ufw --force delete 6")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Elimina" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Eliminare la regola?" });
    expect(within(confirm).getByText(REVERT_TEXT)).toBeInTheDocument();
    await userEvent.click(within(confirm).getByRole("button", { name: "Elimina" }));
    await waitFor(() => expect(applied).toEqual([body]));
  });
});

describe("PendingBanner", () => {
  afterEach(() => vi.useRealTimers());

  it("countdown from deadline: counts down live from when the answer arrived", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const now = Date.UTC(2026, 11, 12, 12, 0, 0);
    vi.setSystemTime(now);
    serveOverview(overviewWithPending({ ...fwPending, seconds_left: 65 }));
    renderWithClient(<FirewallCard />);
    expect(await screen.findByRole("timer", { name: "Tempo per confermare" })).toHaveTextContent("01:05");
    // (prima del prossimo aggiornamento, fra 5 s, che riporterebbe un nuovo seconds_left)
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(screen.getByRole("timer")).toHaveTextContent("01:01");
  });

  it("ignores the Pi's clock: seconds_left counts from when the answer arrived", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const now = Date.UTC(2026, 11, 12, 12, 0, 0);
    vi.setSystemTime(now);
    const piClock = now / 1000 - 3600; // la Pi è indietro di un'ora
    serveOverview({ ...overviewWithPending({ ...fwPending, deadline: piClock + 90, seconds_left: 90 }), generated_at: piClock });
    renderWithClient(<FirewallCard />);
    expect(await screen.findByRole("timer", { name: "Tempo per confermare" })).toHaveTextContent("01:30");
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(screen.getByRole("timer")).toHaveTextContent("01:26");
  });

  it("at zero shows 'annullamento in corso…', never a stale or negative number", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(Date.UTC(2026, 11, 12, 12, 0, 0));
    serveOverview(overviewWithPending({ ...fwPending, seconds_left: 3 }));
    renderWithClient(<FirewallCard />);
    const banner = await screen.findByRole("region", { name: "Modifica del firewall da confermare" });
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(within(banner).getByText("annullamento in corso…")).toBeInTheDocument();
    expect(within(banner).queryByRole("timer")).not.toBeInTheDocument();
    expect(within(banner).queryByRole("button", { name: "Tutto ok, mantieni" })).not.toBeInTheDocument();
  });

  it("confirm clears banner, without a second confirmation", async () => {
    const live = liveOverview(overviewWithPending(fwPending));
    const confirmed: unknown[] = [];
    server.use(
      http.post("/api/actions/firewall/confirm", async ({ request }) => {
        confirmed.push(await request.json());
        live.current = overviewWithPending(null);
        return HttpResponse.json(fwConfirmResult);
      }),
    );
    renderWithClient(<FirewallCard />);
    const banner = await screen.findByRole("region", { name: "Modifica del firewall da confermare" });
    await userEvent.click(within(banner).getByRole("button", { name: "Tutto ok, mantieni" }));
    // un solo clic basta: nessuna seconda domanda prima della chiamata
    await waitFor(() => expect(confirmed).toEqual([{}]));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Modifica del firewall da confermare" })).not.toBeInTheDocument());
    expect(await screen.findByText("Modifica del firewall confermata")).toBeInTheDocument();
    // confermata da qui: nessun avviso di annullamento
    expect(screen.queryByText("Modifica annullata automaticamente")).not.toBeInTheDocument();
  });

  it("'Tutto ok' ignores a double press", async () => {
    serveOverview(overviewWithPending(fwPending));
    const confirmed: unknown[] = [];
    server.use(
      http.post("/api/actions/firewall/confirm", async ({ request }) => {
        confirmed.push(await request.json());
        await new Promise((r) => setTimeout(r, 100));
        return HttpResponse.json(fwConfirmResult);
      }),
    );
    renderWithClient(<FirewallCard />);
    const button = await screen.findByRole("button", { name: "Tutto ok, mantieni" });
    await userEvent.dblClick(button);
    await userEvent.click(button);
    await new Promise((r) => setTimeout(r, 200));
    expect(confirmed).toHaveLength(1);
  });

  it("a refused confirm shows the agent's message", async () => {
    serveOverview(overviewWithPending(fwPending));
    recordPost("/actions/firewall/confirm", { detail: "tempo scaduto: la modifica verrà annullata" }, 409);
    renderWithClient(<FirewallCard />);
    await userEvent.click(await screen.findByRole("button", { name: "Tutto ok, mantieni" }));
    expect(await screen.findByText("tempo scaduto: la modifica verrà annullata")).toBeInTheDocument();
  });

  it("refetches the overview every 5 s while a change is pending", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const live = liveOverview(overviewWithPending(fwPending));
    renderWithClient(<FirewallCard />);
    await screen.findByRole("timer");
    const before = live.gets;
    await act(() => vi.advanceTimersByTimeAsync(5_100));
    await waitFor(() => expect(live.gets).toBe(before + 1));
    // senza modifiche in attesa si torna ai 30 s
    live.current = overviewWithPending(null);
    await act(() => vi.advanceTimersByTimeAsync(5_100));
    await waitFor(() => expect(screen.queryByRole("timer")).not.toBeInTheDocument());
    const after = live.gets;
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(live.gets).toBe(after);
  });

  it("after expiry says 'Modifica annullata automaticamente', dismissable", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(Date.UTC(2026, 11, 12, 12, 0, 0));
    const live = liveOverview(overviewWithPending({ ...fwPending, seconds_left: 2 }));
    renderWithClient(<FirewallCard />);
    await screen.findByRole("timer");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(screen.getByText("annullamento in corso…")).toBeInTheDocument();
    live.current = overviewWithPending(null);
    await act(() => vi.advanceTimersByTimeAsync(5_100));
    const notice = await screen.findByRole("region", { name: "Modifica annullata automaticamente" });
    expect(within(notice).getByText(fwPending.description)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Modifica del firewall da confermare" })).not.toBeInTheDocument();
    await userEvent.click(within(notice).getByRole("button", { name: "Chiudi l'avviso" }));
    expect(screen.queryByText("Modifica annullata automaticamente")).not.toBeInTheDocument();
  });

  it("disables Nuova regola and Elimina while a change is pending, saying why", async () => {
    serveOverview(overviewWithPending(fwPending));
    renderWithClient(<FirewallCard />);
    const c = await card();
    await within(c).findByRole("timer");
    const reason = "c'è già una modifica in attesa di conferma";
    expect(within(c).getByRole("button", { name: "Nuova regola" })).toBeDisabled();
    const deletes = within(c).getAllByRole("button", { name: /^Elimina / });
    for (const b of deletes) expect(b).toBeDisabled();
    expect(within(c).getAllByRole("group", { name: reason }).length).toBe(deletes.length + 1);
  });
});
