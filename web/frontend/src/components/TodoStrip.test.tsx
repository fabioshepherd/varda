import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { overviewKey } from "../api/queries";
import { overview, overviewWith, qbitMountTodo } from "../test/fixtures";
import { serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { TodoStrip, shortTodoText } from "./TodoStrip";

describe("TodoStrip", () => {
  it("TodoStrip shows items in order and hides when empty", async () => {
    const { unmount } = renderWithClient(<TodoStrip />);
    const strip = await screen.findByRole("region", { name: /da fare/i });
    expect(within(strip).getByText("Da fare")).toBeInTheDocument();
    const items = within(strip).getAllByRole("button");
    expect(items.map((b) => b.querySelector(".chip__label")!.textContent)).toEqual(
      overview.todo.map((t) => shortTodoText(t)),
    );
    // i chip si separano da soli: niente "·" tra le voci
    expect(strip.textContent).not.toContain("·");
    unmount();

    serveOverview(overviewWith({ todo: [] }));
    const { client } = renderWithClient(<TodoStrip />);
    // aspetta che la panoramica sia arrivata, poi controlla che la striscia non ci sia
    await waitFor(() => expect(client.getQueryData(overviewKey)).toBeDefined());
    expect(screen.queryByRole("region", { name: /da fare/i })).not.toBeInTheDocument();
  });

  it("short labels for the reboot and RAM items", () => {
    expect(shortTodoText({ id: "reboot-required", text: "Riavvio necessario dopo gli aggiornamenti (dbus, libc6…)" })).toBe(
      "Riavvio necessario",
    );
    expect(shortTodoText({ id: "reboot-required", text: "Riavvio necessario dopo gli aggiornamenti" })).toBe("Riavvio necessario");
    expect(shortTodoText({ id: "memory", text: "RAM quasi piena (92 %)" })).toBe("RAM quasi piena");
  });

  it("colours items by level", async () => {
    serveOverview(
      overviewWith({
        todo: [
          { id: "fw", level: "critico", text: "modifica firewall da confermare", block: "firewall" },
          { id: "apt", level: "avviso", text: "4 aggiornamenti apt", block: "aggiornamenti" },
          { id: "img", level: "info", text: "1 immagine aggiornabile", block: "aggiornamenti" },
        ],
      }),
    );
    renderWithClient(<TodoStrip />);
    const crit = await screen.findByRole("button", { name: /modifica firewall/ });
    expect(crit.querySelector(".chip--danger")).not.toBeNull();
    expect(screen.getByRole("button", { name: /aggiornamenti apt/ }).querySelector(".chip--warning")).not.toBeNull();
    expect(screen.getByRole("button", { name: /immagine/ }).querySelector(".chip--default")).not.toBeNull();
  });

  it("shows the level with a visible mark, not only with colour", async () => {
    serveOverview(
      overviewWith({
        todo: [
          { id: "fw", level: "critico", text: "modifica firewall da confermare", block: "firewall" },
          { id: "apt", level: "avviso", text: "4 aggiornamenti apt", block: "aggiornamenti" },
          { id: "img", level: "info", text: "1 immagine aggiornabile", block: "aggiornamenti" },
        ],
      }),
    );
    renderWithClient(<TodoStrip />);
    expect((await screen.findByRole("button", { name: /modifica firewall/ })).textContent).toBe("‼modifica firewall da confermare");
    expect(screen.getByRole("button", { name: /aggiornamenti apt/ }).textContent).toBe("!4 aggiornamenti apt");
    expect(screen.getByRole("button", { name: /immagine/ }).textContent).toBe("1 immagine aggiornabile");
  });

  it("keeps items short and puts the full text in a tooltip", async () => {
    const apt = "4 aggiornamenti apt (toccano Docker: farli tra un lotto di ricodifica e l'altro)";
    serveOverview(
      overviewWith({
        todo: [
          { id: "apt", level: "avviso", text: apt, block: "aggiornamenti" },
          { id: "ssh-failed", level: "avviso", text: "3 accessi SSH falliti (24 h)", block: "sicurezza" },
          { id: "qbit-setup:0", level: "avviso", text: "categoria 'film' assente", block: "download" },
          { id: "container:emby", level: "avviso", text: "emby: fermo", block: "container" },
          qbitMountTodo,
        ],
      }),
    );
    renderWithClient(<TodoStrip />);
    const item = await screen.findByRole("button", { name: new RegExp("4 aggiornamenti apt \\(toccano Docker") });
    expect(item.querySelector(".chip__label")!.textContent).toBe("4 aggiornamenti apt");
    expect(screen.getByRole("button", { name: /3 accessi SSH falliti \(24 h\)/ }).querySelector(".chip__label")!.textContent).toBe(
      "3 accessi SSH falliti",
    );
    expect(screen.getByRole("button", { name: /categoria 'film' assente/ }).querySelector(".chip__label")!.textContent).toBe(
      "qBittorrent da configurare",
    );
    expect(screen.getByRole("button", { name: /emby: fermo/ }).querySelector(".chip__label")!.textContent).toBe("emby: fermo");
    expect(screen.getByRole("button", { name: /cartella \/docs non montata/ }).querySelector(".chip__label")!.textContent).toBe(
      "qBittorrent: cartella /docs non montata",
    );

    // da tastiera il tooltip si apre al focus (col mouse al passaggio)
    await userEvent.tab();
    expect(item).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent(apt);
    // il testo completo è già nel nome: il tooltip non lo fa rileggere come descrizione
    expect(item).toHaveAccessibleName(`${apt} (avviso): vai al blocco`);
    expect(item).toHaveAccessibleDescription("");
  });

  it("activates an item with Enter", async () => {
    renderWithClient(
      <>
        <TodoStrip />
        <section id="blocco-download">
          <h2 id="titolo-download" tabIndex={-1}>
            Download
          </h2>
        </section>
      </>,
    );
    const item = await screen.findByRole("button", { name: /1 torrent bloccato/ });
    item.focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: "Download" })).toHaveFocus();
  });

  it("moves focus to the heading of the item's block", async () => {
    renderWithClient(
      <>
        <TodoStrip />
        <section id="blocco-container">
          <h3 id="titolo-container" tabIndex={-1}>
            Container
          </h3>
        </section>
      </>,
    );
    await userEvent.click(await screen.findByRole("button", { name: /qbittorrent: non sano/ }));
    const heading = screen.getByRole("heading", { name: "Container" });
    expect(heading).toHaveFocus();
    expect(document.getElementById("blocco-container")!.scrollIntoView).toHaveBeenCalled();
  });
});
