import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FirewallStatus, Overview } from "../api/types";
import {
  fwAckLastChange,
  fwAckResult,
  fwNothingToAckDetail,
  fwBadPortDetail,
  fwConfirmResult,
  fwLastChange,
  fwNothingPendingDetail,
  fwRevertResult,
  fwErrorLastChange,
  fwRevertMissingDetail,
  fwLockedPortDetail,
  fwPending,
  fwPendingConflictDetail,
  fwPreviewAdd,
  fwPreviewDelete,
  overview,
  overviewWith,
  overviewWithPending,
} from "../test/fixtures";
import { recordPost, server, serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { ANNOUNCE_GAP_MS } from "../components/useAnnouncer";
import { ACK_PENDING_REASON, FirewallCard } from "./FirewallCard";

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
    // come sulla Pi: le due della 22 e la 443/tcp su tailscale0 (v4 e v6)
    expect(locked).toHaveLength(4);
    const lockedRows = locked.map((l) => l.closest('[role="row"]') as HTMLElement);
    expect(lockedRows.filter((r) => within(r).queryByText("443/tcp") && within(r).queryByText("tailscale0"))).toHaveLength(2);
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
    expect(within(table).getAllByRole("button", { name: /^Elimina / })).toHaveLength(rules.length - 4);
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
    // il fuoco va sul titolo del banner e un solo annuncio, cortese
    await waitFor(() => expect(within(banner).getByRole("heading", { name: "Modifica del firewall da confermare" })).toHaveFocus());
    const status = screen.getByRole("status", { name: "Avvisi del firewall" });
    expect(status).toHaveAttribute("aria-live", "polite");
    await waitFor(() => expect(status).toHaveTextContent("Modifica applicata: conferma entro 2 minuti"));
  });

  it("focus goes to the banner once: a later banner (from another device) does not steal it", async () => {
    recordPost("/actions/firewall/preview", fwPreviewAdd);
    recordPost("/actions/firewall/apply", fwPending);
    const live = liveOverview(overview);
    server.use(
      http.post("/api/actions/firewall/confirm", () => {
        live.current = overviewWithPending(null, fwLastChange("confermata"));
        return HttpResponse.json(fwConfirmResult);
      }),
    );
    const { client } = renderWithClient(<FirewallCard />);
    const dialog = await openForm();
    await typePort(dialog, "8080");
    await userEvent.click(within(dialog).getByRole("button", { name: "Anteprima" }));
    await userEvent.click(await within(dialog).findByRole("button", { name: "Applica" }));
    live.current = overviewWithPending(fwPending);
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Applica" }));
    const title = { name: "Modifica del firewall da confermare" };
    await waitFor(() => expect(screen.getByRole("heading", title)).toHaveFocus());
    await userEvent.click(screen.getByRole("button", { name: "Tutto ok, mantieni" }));
    await waitFor(() => expect(screen.queryByRole("region", title)).not.toBeInTheDocument());
    // un'altra modifica, fatta da un altro dispositivo
    live.current = overviewWithPending({ ...fwPending, audit_id: 2 });
    await act(() => client.invalidateQueries());
    const heading = await screen.findByRole("heading", title);
    await new Promise((r) => setTimeout(r, 50));
    expect(heading).not.toHaveFocus();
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

  it.each([
    [500, "ripristino incompleto: ufw reload non riuscito", "Esito incerto: controlla la scheda"],
    [504, "l'agente non ha risposto in tempo", "Esito incerto: controlla la scheda"],
    [500, "regola non applicata: modifica annullata", "Modifica non applicata"],
    [500, "impossibile creare il timer di annullamento: nessuna modifica applicata", "Modifica non applicata"],
  ])("an apply %i (%s) closes the dialog, says %s and points to the tab", async (status, detail, title) => {
    recordPost("/actions/firewall/preview", fwPreviewAdd);
    recordPost("/actions/firewall/apply", { detail }, status);
    const live = liveOverview(overview);
    renderWithClient(<FirewallCard />);
    const dialog = await openForm();
    await typePort(dialog, "8080");
    await userEvent.click(within(dialog).getByRole("button", { name: "Anteprima" }));
    await userEvent.click(await within(dialog).findByRole("button", { name: "Applica" }));
    // l'agente potrebbe aver applicato: se c'è una modifica in attesa, la mostra il banner
    live.current = overviewWithPending(fwPending);
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Applica" }));
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getByText(detail)).toBeInTheDocument();
    if (title !== "Esito incerto: controlla la scheda") expect(screen.queryByText("Esito incerto: controlla la scheda")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByRole("region", { name: "Modifica del firewall da confermare" })).toBeInTheDocument();
  });

  it("network failure on apply is uncertain too", async () => {
    recordPost("/actions/firewall/preview", fwPreviewAdd);
    server.use(http.post("/api/actions/firewall/apply", () => HttpResponse.error()));
    renderWithClient(<FirewallCard />);
    const dialog = await openForm();
    await typePort(dialog, "8080");
    await userEvent.click(within(dialog).getByRole("button", { name: "Anteprima" }));
    await userEvent.click(await within(dialog).findByRole("button", { name: "Applica" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Applica" }));
    expect(await screen.findByText("Esito incerto: controlla la scheda")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("Enter in Porta only previews, never applies", async () => {
    const previewed = recordPost("/actions/firewall/preview", fwPreviewAdd);
    const applied = recordPost("/actions/firewall/apply", fwPending);
    renderWithClient(<FirewallCard />);
    const dialog = await openForm();
    await typePort(dialog, "8080");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(previewed).toHaveLength(1));
    expect(await within(dialog).findByText("ufw allow proto tcp from 192.168.1.0/24 to any port 8080")).toBeInTheDocument();
    // un altro Invio non applica: serve "Applica" e poi la conferma
    await userEvent.keyboard("{Enter}");
    await new Promise((r) => setTimeout(r, 50));
    expect(applied).toEqual([]);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("a delete refused with 409 shows the agent's message", async () => {
    recordPost("/actions/firewall/preview", { detail: "regola non trovata o ambigua" }, 409);
    const applied = recordPost("/actions/firewall/apply", fwPending);
    renderWithClient(<FirewallCard />);
    const table = await within(await card()).findByRole("grid", { name: "Regole ufw" });
    await userEvent.click(within(table).getByRole("button", { name: "Elimina 445/tcp da 192.168.1.0/24" }));
    const dialog = await screen.findByRole("dialog", { name: "Eliminare la regola?" });
    expect(await within(dialog).findByText("regola non trovata o ambigua")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Elimina" })).not.toBeInTheDocument();
    expect(applied).toEqual([]);
  });

  it("Escape on the delete dialog gives focus back to that rule's Elimina (not to its table cell)", async () => {
    recordPost("/actions/firewall/preview", fwPreviewDelete);
    renderWithClient(<FirewallCard />);
    const table = await within(await card()).findByRole("grid", { name: "Regole ufw" });
    const del = within(table).getByRole("button", { name: "Elimina 445/tcp da 192.168.1.0/24" });
    await userEvent.click(del);
    await screen.findByRole("dialog", { name: "Eliminare la regola?" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(del).toHaveFocus());
  });

  it("delete sends the exact rule object, through preview and confirm", async () => {
    const rule = rules.find((r) => r.number === 7)!;
    const previewed = recordPost("/actions/firewall/preview", fwPreviewDelete);
    const applied = recordPost("/actions/firewall/apply", { ...fwPending, description: "eliminazione: 445/tcp ALLOW IN da 192.168.1.0/24" });
    renderWithClient(<FirewallCard />);
    const table = await within(await card()).findByRole("grid", { name: "Regole ufw" });
    await userEvent.click(within(table).getByRole("button", { name: "Elimina 445/tcp da 192.168.1.0/24" }));
    const dialog = await screen.findByRole("dialog", { name: "Eliminare la regola?" });
    const body = { op: "delete", action: null, port: null, proto: null, source: null, cidr: null, rule };
    await waitFor(() => expect(previewed).toEqual([body]));
    expect(await within(dialog).findByText("ufw --force delete 7")).toBeInTheDocument();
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

  it("confirm clears banner, without a second confirmation, and shows the agent's outcome", async () => {
    const live = liveOverview(overviewWithPending(fwPending));
    const confirmed: unknown[] = [];
    server.use(
      http.post("/api/actions/firewall/confirm", async ({ request }) => {
        confirmed.push(await request.json());
        live.current = overviewWithPending(null, fwLastChange("confermata"));
        return HttpResponse.json(fwConfirmResult);
      }),
    );
    renderWithClient(<FirewallCard />);
    const banner = await screen.findByRole("region", { name: "Modifica del firewall da confermare" });
    await userEvent.click(within(banner).getByRole("button", { name: "Tutto ok, mantieni" }));
    // un solo clic basta: nessuna seconda domanda prima della chiamata
    await waitFor(() => expect(confirmed).toEqual([{}]));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Modifica del firewall da confermare" })).not.toBeInTheDocument());
    expect(await screen.findByRole("region", { name: "Modifica confermata" })).toBeInTheDocument();
    expect(screen.queryByText(/annullata/)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("status", { name: "Avvisi del firewall" })).toHaveTextContent("Modifica del firewall confermata"));
  });

  it("'Annulla ora' reverts at once, without a dialog, and shows 'Modifica annullata'", async () => {
    const live = liveOverview(overviewWithPending(fwPending));
    const reverted: unknown[] = [];
    server.use(
      http.post("/api/actions/firewall/revert", async ({ request }) => {
        reverted.push(await request.json());
        live.current = overviewWithPending(null, fwLastChange("annullata_a_mano"));
        return HttpResponse.json(fwRevertResult);
      }),
    );
    renderWithClient(<FirewallCard />);
    const banner = await screen.findByRole("region", { name: "Modifica del firewall da confermare" });
    await userEvent.click(within(banner).getByRole("button", { name: "Annulla ora" }));
    await waitFor(() => expect(reverted).toEqual([{}]));
    const notice = await screen.findByRole("region", { name: "Modifica annullata" });
    expect(within(notice).getByText(fwPending.description)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Modifica del firewall da confermare" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("a refused 'Annulla ora' shows the agent's message", async () => {
    serveOverview(overviewWithPending(fwPending));
    recordPost("/actions/firewall/revert", { detail: fwNothingPendingDetail }, 409);
    renderWithClient(<FirewallCard />);
    await userEvent.click(await screen.findByRole("button", { name: "Annulla ora" }));
    expect(await screen.findByText(fwNothingPendingDetail)).toBeInTheDocument();
  });

  it("'Tutto ok' and 'Annulla ora' ignore double presses and disable each other", async () => {
    serveOverview(overviewWithPending(fwPending));
    const posts: string[] = [];
    const slow = (name: string) =>
      http.post(`/api/actions/firewall/${name}`, async () => {
        posts.push(name);
        await new Promise((r) => setTimeout(r, 150));
        return HttpResponse.json(name === "confirm" ? fwConfirmResult : fwRevertResult);
      });
    server.use(slow("confirm"), slow("revert"));
    renderWithClient(<FirewallCard />);
    const ok = await screen.findByRole("button", { name: "Tutto ok, mantieni" });
    const revert = screen.getByRole("button", { name: "Annulla ora" });
    await userEvent.dblClick(ok);
    await waitFor(() => expect(revert).toBeDisabled());
    expect(ok).toBeDisabled();
    await userEvent.click(revert);
    await new Promise((r) => setTimeout(r, 250));
    expect(posts).toEqual(["confirm"]);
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

  it("after expiry the agent's outcome says 'Modifica annullata automaticamente', dismissable", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(Date.UTC(2026, 11, 12, 12, 0, 0));
    const live = liveOverview(overviewWithPending({ ...fwPending, seconds_left: 2 }));
    renderWithClient(<FirewallCard />);
    await screen.findByRole("timer");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(screen.getByText("annullamento in corso…")).toBeInTheDocument();
    live.current = overviewWithPending(null, fwLastChange("annullata_auto"));
    await act(() => vi.advanceTimersByTimeAsync(5_100));
    const notice = await screen.findByRole("region", { name: "Modifica annullata automaticamente" });
    expect(within(notice).getByText(fwPending.description)).toBeInTheDocument();
    // vero per ogni percorso dell'agente: timer, riconciliazione, riavvio
    expect(within(notice).getByText(/Annullata automaticamente \(tempo scaduto o riavvio dell'agente\)/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Modifica del firewall da confermare" })).not.toBeInTheDocument();
    await userEvent.click(within(notice).getByRole("button", { name: "Chiudi l'avviso" }));
    expect(screen.queryByText("Modifica annullata automaticamente")).not.toBeInTheDocument();
  });

  it("confirmed from another device: pending disappears, no 'annullata' notice", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const live = liveOverview(overviewWithPending({ ...fwPending, seconds_left: 2 }));
    renderWithClient(<FirewallCard />);
    await screen.findByRole("timer");
    // anche a tempo scaduto nel browser: conta l'esito dell'agente, non una stima
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    live.current = overviewWithPending(null, fwLastChange("confermata"));
    await act(() => vi.advanceTimersByTimeAsync(5_100));
    expect(await screen.findByRole("region", { name: "Modifica confermata" })).toBeInTheDocument();
    expect(screen.queryByText(/annullata/)).not.toBeInTheDocument();
  });

  it("pending gone without any outcome from the agent: no notice at all", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const live = liveOverview(overviewWithPending({ ...fwPending, seconds_left: 2 }));
    renderWithClient(<FirewallCard />);
    await screen.findByRole("timer");
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    live.current = overviewWithPending(null, null);
    await act(() => vi.advanceTimersByTimeAsync(5_100));
    await waitFor(() => expect(screen.queryByRole("timer")).not.toBeInTheDocument());
    expect(screen.queryByText(/Modifica (annullata|confermata)/)).not.toBeInTheDocument();
  });

  it("the outcome shows after a reload too, until dismissed (remembered in localStorage)", async () => {
    const at = overview.generated_at - 300;
    serveOverview(overviewWithPending(null, fwLastChange("annullata_auto", at)));
    const first = renderWithClient(<FirewallCard />);
    const notice = await screen.findByRole("region", { name: "Modifica annullata automaticamente" });
    await userEvent.click(within(notice).getByRole("button", { name: "Chiudi l'avviso" }));
    first.unmount();
    // ricarica: lo stesso esito, già chiuso, non torna
    const second = renderWithClient(<FirewallCard />);
    await within(await card()).findByRole("grid", { name: "Regole ufw" });
    expect(screen.queryByText("Modifica annullata automaticamente")).not.toBeInTheDocument();
    second.unmount();
    // un esito più recente sì
    serveOverview(overviewWithPending(null, fwLastChange("annullata_a_mano", at + 60)));
    renderWithClient(<FirewallCard />);
    expect(await screen.findByRole("region", { name: "Modifica annullata" })).toBeInTheDocument();
  });

  it("an outcome older than 24 h is not shown", async () => {
    serveOverview(overviewWithPending(null, fwLastChange("annullata_auto", overview.generated_at - 25 * 3600)));
    renderWithClient(<FirewallCard />);
    await within(await card()).findByRole("grid", { name: "Regole ufw" });
    expect(screen.queryByText("Modifica annullata automaticamente")).not.toBeInTheDocument();
  });

  it.each([
    [62, "Restano 60 secondi per confermare la modifica del firewall."],
    [32, "Restano 30 secondi per confermare la modifica del firewall."],
    [12, "Restano 10 secondi per confermare la modifica del firewall."],
  ])("announces politely at %i s left, not every second", async (secondsLeft, text) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(Date.UTC(2026, 11, 12, 12, 0, 0));
    serveOverview(overviewWithPending({ ...fwPending, seconds_left: secondsLeft }));
    renderWithClient(<FirewallCard />);
    await screen.findByRole("timer");
    const status = screen.getByRole("status", { name: "Avvisi del firewall" });
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveTextContent("");
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(status).toHaveTextContent(""); // niente a ogni secondo
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    // l'annuncio arriva dopo la pausa con cui la regione si svuota (timer messo dall'effetto,
    // che React esegue alla fine dell'`act` precedente)
    await act(() => vi.advanceTimersByTimeAsync(ANNOUNCE_GAP_MS));
    expect(status).toHaveTextContent(text);
  });
  it("a confirm answered with ok: false is a visible failure: the banner stays", async () => {
    serveOverview(overviewWithPending(fwPending));
    recordPost("/actions/firewall/confirm", { ok: false, message: "timer non fermato", audit_id: 1 });
    renderWithClient(<FirewallCard />);
    await userEvent.click(await screen.findByRole("button", { name: "Tutto ok, mantieni" }));
    expect(await screen.findByText("Modifica non confermata")).toBeInTheDocument();
    expect(screen.getByText("timer non fermato")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Modifica del firewall da confermare" })).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Avvisi del firewall" })).not.toHaveTextContent("timer non fermato");
    // e si può riprovare
    expect(screen.getByRole("button", { name: "Tutto ok, mantieni" })).toBeEnabled();
  });

  it("a revert answered with ok: false is a visible failure: the banner stays", async () => {
    serveOverview(overviewWithPending(fwPending));
    recordPost("/actions/firewall/revert", { ok: false, message: "ripristino non riuscito", audit_id: 1 });
    renderWithClient(<FirewallCard />);
    await userEvent.click(await screen.findByRole("button", { name: "Annulla ora" }));
    expect(await screen.findByText("Modifica non annullata")).toBeInTheDocument();
    expect(screen.getByText("ripristino non riuscito")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Modifica del firewall da confermare" })).toBeInTheDocument();
  });

  it("'Annulla ora' without the rules' copy: danger toast and a danger alert that cannot be dismissed", async () => {
    const live = liveOverview(overviewWithPending(fwPending));
    server.use(
      http.post("/api/actions/firewall/revert", () => {
        live.current = overviewWithPending(null, fwErrorLastChange());
        return HttpResponse.json({ detail: fwRevertMissingDetail }, { status: 500 });
      }),
    );
    renderWithClient(<FirewallCard />);
    await userEvent.click(await screen.findByRole("button", { name: "Annulla ora" }));
    expect(await screen.findByText("Modifica non annullata")).toBeInTheDocument();
    expect(screen.getByText(fwRevertMissingDetail)).toBeInTheDocument();
    const alert = await screen.findByRole("region", { name: "Annullamento non riuscito: controllare ufw" });
    expect(alert).toHaveClass("alert--danger");
    expect(within(alert).getByText(fwErrorLastChange().description)).toBeInTheDocument();
    expect(within(alert).queryByRole("button", { name: "Chiudi l'avviso" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Modifica del firewall da confermare" })).not.toBeInTheDocument();
  });

  it("the 'errore' outcome stays while it is the latest (even dismissed before, even old), until a newer one", async () => {
    const at = overview.generated_at - 30 * 3600;
    localStorage.setItem("pokedex.firewall.lastChangeDismissed", String(at + 10));
    const live = liveOverview(overviewWithPending(null, fwErrorLastChange(at)));
    const { client } = renderWithClient(<FirewallCard />);
    expect(await screen.findByRole("region", { name: "Annullamento non riuscito: controllare ufw" })).toBeInTheDocument();
    live.current = overviewWithPending(null, fwLastChange("confermata", overview.generated_at - 5));
    await act(() => client.invalidateQueries());
    expect(await screen.findByRole("region", { name: "Modifica confermata" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Annullamento non riuscito: controllare ufw" })).not.toBeInTheDocument();
  });

  it("after confirm the previous outcome is not shown from the cache while the refetch is missing", async () => {
    // l'esito vecchio (di una modifica precedente) è ancora nella panoramica in cache
    const old = fwLastChange("annullata_auto", overview.generated_at - 600);
    const live = liveOverview(overviewWithPending(fwPending, old));
    server.use(
      http.post("/api/actions/firewall/confirm", () => {
        live.current = overviewWithPending(null, fwLastChange("confermata"));
        // la rilettura subito dopo non arriva (agente occupato, rete)
        server.use(http.get("/api/overview", () => HttpResponse.json({ detail: "agente non raggiungibile" }, { status: 502 }), { once: true }));
        return HttpResponse.json(fwConfirmResult);
      }),
    );
    const { client } = renderWithClient(<FirewallCard />);
    await userEvent.click(await screen.findByRole("button", { name: "Tutto ok, mantieni" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Modifica del firewall da confermare" })).not.toBeInTheDocument());
    expect(screen.queryByText("Modifica annullata automaticamente")).not.toBeInTheDocument();
    // alla rilettura successiva l'esito vero
    await act(() => client.invalidateQueries());
    expect(await screen.findByRole("region", { name: "Modifica confermata" })).toBeInTheDocument();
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

describe("window from the agent's settings", () => {
  it("texts follow fw_rollback_seconds (here 5 minutes)", async () => {
    serveOverview(overviewWith({ settings: { ...overview.settings, fw_rollback_seconds: 300 } }));
    recordPost("/actions/firewall/preview", fwPreviewAdd);
    recordPost("/actions/firewall/apply", { ...fwPending, seconds_left: 300 });
    renderWithClient(<FirewallCard />);
    const c = await card();
    expect(await within(c).findByText(/se non la confermi entro 5 minuti\./)).toBeInTheDocument();
    const dialog = await openForm();
    await typePort(dialog, "8080");
    await userEvent.click(within(dialog).getByRole("button", { name: "Anteprima" }));
    await userEvent.click(await within(dialog).findByRole("button", { name: "Applica" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Applicare la regola?" });
    expect(within(confirm).getByText("Se non confermi entro 5 minuti, la modifica si annulla da sola.")).toBeInTheDocument();
    expect(screen.queryByText(/2 minuti/)).not.toBeInTheDocument();
    await userEvent.click(within(confirm).getByRole("button", { name: "Applica" }));
    await screen.findByRole("region", { name: "Modifica del firewall da confermare" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const status = screen.getByRole("status", { name: "Avvisi del firewall" });
    await waitFor(() => expect(status).toHaveTextContent("Modifica applicata: conferma entro 5 minuti"));
  });
});

describe("Ho controllato ufw", () => {
  const ERROR = { name: "Annullamento non riuscito: controllare ufw" };
  const ACK_TEXT = "Confermi di aver controllato a mano le regole ufw sulla Pi? L'avviso sparirà; la dashboard non verifica le regole al posto tuo.";

  it("asks first, then closes the error; the manual check shows as a dismissable info", async () => {
    const live = liveOverview(overviewWithPending(null, fwErrorLastChange()));
    const acked: unknown[] = [];
    server.use(
      http.post("/api/actions/firewall/ack-error", async ({ request }) => {
        acked.push(await request.json());
        live.current = overviewWithPending(null, fwAckLastChange());
        return HttpResponse.json(fwAckResult);
      }),
    );
    renderWithClient(<FirewallCard />);
    const alert = await screen.findByRole("region", ERROR);
    await userEvent.click(within(alert).getByRole("button", { name: "Ho controllato ufw" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(ACK_TEXT)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Annulla" })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole("button", { name: "Ho controllato" }));
    await waitFor(() => expect(acked).toEqual([{}]));
    await waitFor(() => expect(screen.queryByRole("region", ERROR)).not.toBeInTheDocument());
    const info = await screen.findByRole("region", { name: "Controllo di ufw registrato" });
    expect(within(info).getByText(fwAckLastChange().description)).toBeInTheDocument();
    await userEvent.click(within(info).getByRole("button", { name: "Chiudi l'avviso" }));
    expect(screen.queryByRole("region", { name: "Controllo di ufw registrato" })).not.toBeInTheDocument();
  });

  it("cancelling never calls the agent and the error stays", async () => {
    serveOverview(overviewWithPending(null, fwErrorLastChange()));
    const acked = recordPost("/actions/firewall/ack-error", fwAckResult);
    renderWithClient(<FirewallCard />);
    await userEvent.click(within(await screen.findByRole("region", ERROR)).getByRole("button", { name: "Ho controllato ufw" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Annulla" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(acked).toEqual([]);
    expect(screen.getByRole("region", ERROR)).toBeInTheDocument();
  });

  it("a refused ack shows the agent's message and the error stays", async () => {
    serveOverview(overviewWithPending(null, fwErrorLastChange()));
    recordPost("/actions/firewall/ack-error", { detail: fwNothingToAckDetail }, 409);
    renderWithClient(<FirewallCard />);
    await userEvent.click(within(await screen.findByRole("region", ERROR)).getByRole("button", { name: "Ho controllato ufw" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Ho controllato" }));
    expect(await screen.findByText("Avviso non chiuso")).toBeInTheDocument();
    expect(screen.getByText(fwNothingToAckDetail)).toBeInTheDocument();
    expect(screen.getByRole("region", ERROR)).toBeInTheDocument();
  });

  it("with a change pending the ack is disabled and says why (the agent would answer 409)", async () => {
    serveOverview(overviewWithPending(fwPending, fwErrorLastChange()));
    const acked = recordPost("/actions/firewall/ack-error", fwAckResult);
    renderWithClient(<FirewallCard />);
    const alert = await screen.findByRole("region", ERROR);
    expect(within(alert).getByRole("button", { name: "Ho controllato ufw" })).toBeDisabled();
    expect(within(alert).getByRole("group", { name: ACK_PENDING_REASON })).toBeInTheDocument();
    expect(acked).toEqual([]);
  });

  it("if the refetch after the ack is missing, the error does not linger from the cache", async () => {
    const live = liveOverview(overviewWithPending(null, fwErrorLastChange()));
    server.use(
      http.post("/api/actions/firewall/ack-error", () => {
        live.current = overviewWithPending(null, fwAckLastChange());
        server.use(http.get("/api/overview", () => HttpResponse.json({ detail: "agente non raggiungibile" }, { status: 502 }), { once: true }));
        return HttpResponse.json(fwAckResult);
      }),
    );
    renderWithClient(<FirewallCard />);
    await userEvent.click(within(await screen.findByRole("region", ERROR)).getByRole("button", { name: "Ho controllato ufw" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Ho controllato" }));
    await waitFor(() => expect(screen.queryByRole("region", ERROR)).not.toBeInTheDocument());
  });
});

describe("pending from another device", () => {
  it("after confirm a new pending (other audit_id) is not hidden, nor its last_change cleared", async () => {
    const live = liveOverview(overviewWithPending(fwPending));
    const other = { ...fwPending, audit_id: 2, description: "aggiunta: allow 9000/tcp da LAN 192.168.1.0/24" };
    server.use(
      http.post("/api/actions/firewall/confirm", () => {
        // la rilettura porta già la modifica nuova, fatta da un altro dispositivo
        live.current = overviewWithPending(other, fwLastChange("confermata"));
        return HttpResponse.json(fwConfirmResult);
      }),
    );
    const { client } = renderWithClient(<FirewallCard />);
    await userEvent.click(await screen.findByRole("button", { name: "Tutto ok, mantieni" }));
    const banner = await screen.findByRole("region", { name: "Modifica del firewall da confermare" });
    await waitFor(() => expect(within(banner).getByText(other.description)).toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole("region", { name: "Modifica del firewall da confermare" })).toBeInTheDocument();
    const fw = client.getQueryData<Overview>(["overview"])?.firewall as FirewallStatus;
    expect(fw.pending?.audit_id).toBe(2);
    expect(fw.last_change?.outcome).toBe("confermata");
  });

  it("focus request is dropped if the banner does not mount by the next update", async () => {
    recordPost("/actions/firewall/preview", fwPreviewAdd);
    const live = liveOverview(overview);
    server.use(
      http.post("/api/actions/firewall/apply", () => {
        // la rilettura subito dopo non riesce a leggere ufw: niente banner
        live.current = overviewWith({ firewall: { error: "nessuna risposta entro 5 s" } });
        return HttpResponse.json(fwPending);
      }),
    );
    const { client } = renderWithClient(<FirewallCard />);
    const dialog = await openForm();
    await typePort(dialog, "8080");
    await userEvent.click(within(dialog).getByRole("button", { name: "Anteprima" }));
    await userEvent.click(await within(dialog).findByRole("button", { name: "Applica" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Applica" }));
    await screen.findByText("non disponibile: nessuna risposta entro 5 s");
    // aggiornamento successivo: la modifica era già stata annullata, nessun banner
    live.current = overviewWithPending(null, fwLastChange("annullata_auto"));
    await act(() => client.invalidateQueries());
    await screen.findByRole("region", { name: "Modifica annullata automaticamente" });
    // più tardi una modifica da un altro dispositivo: il suo banner non ruba il fuoco
    live.current = overviewWithPending({ ...fwPending, audit_id: 2 });
    await act(() => client.invalidateQueries());
    const heading = await screen.findByRole("heading", { name: "Modifica del firewall da confermare" });
    await new Promise((r) => setTimeout(r, 50));
    expect(heading).not.toHaveFocus();
  });
});

