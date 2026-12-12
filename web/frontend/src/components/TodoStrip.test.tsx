import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { overviewKey } from "../api/queries";
import { overview, overviewWith } from "../test/fixtures";
import { serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { TodoStrip } from "./TodoStrip";

describe("TodoStrip", () => {
  it("TodoStrip shows items in order and hides when empty", async () => {
    const { unmount } = renderWithClient(<TodoStrip />);
    const strip = await screen.findByRole("region", { name: /da fare/i });
    expect(within(strip).getByText("⚠ DA FARE:")).toBeInTheDocument();
    const items = within(strip).getAllByRole("button");
    expect(items.map((b) => b.querySelector(".chip__label")!.textContent)).toEqual(overview.todo.map((t) => t.text));
    unmount();

    serveOverview(overviewWith({ todo: [] }));
    const { client } = renderWithClient(<TodoStrip />);
    // aspetta che la panoramica sia arrivata, poi controlla che la striscia non ci sia
    await waitFor(() => expect(client.getQueryData(overviewKey)).toBeDefined());
    expect(screen.queryByRole("region", { name: /da fare/i })).not.toBeInTheDocument();
  });

  it("colours items by level", async () => {
    serveOverview(
      overviewWith({
        todo: [
          { id: "fw", level: "critico", text: "modifica firewall da confermare", block: "firewall" },
          { id: "apt", level: "avviso", text: "4 aggiornamenti apt", block: "aggiornamenti" },
          { id: "img", level: "info", text: "1 immagini aggiornabili", block: "aggiornamenti" },
        ],
      }),
    );
    renderWithClient(<TodoStrip />);
    const crit = await screen.findByRole("button", { name: /modifica firewall/ });
    expect(crit.querySelector(".chip--danger")).not.toBeNull();
    expect(screen.getByRole("button", { name: /aggiornamenti apt/ }).querySelector(".chip--warning")).not.toBeNull();
    expect(screen.getByRole("button", { name: /immagini/ }).querySelector(".chip--default")).not.toBeNull();
  });

  it("shows the level with a visible mark, not only with colour", async () => {
    serveOverview(
      overviewWith({
        todo: [
          { id: "fw", level: "critico", text: "modifica firewall da confermare", block: "firewall" },
          { id: "apt", level: "avviso", text: "4 aggiornamenti apt", block: "aggiornamenti" },
          { id: "img", level: "info", text: "1 immagini aggiornabili", block: "aggiornamenti" },
        ],
      }),
    );
    renderWithClient(<TodoStrip />);
    expect((await screen.findByRole("button", { name: /modifica firewall/ })).textContent).toBe("‼modifica firewall da confermare");
    expect(screen.getByRole("button", { name: /aggiornamenti apt/ }).textContent).toBe("!4 aggiornamenti apt");
    expect(screen.getByRole("button", { name: /immagini/ }).textContent).toBe("1 immagini aggiornabili");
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
    const item = await screen.findByRole("button", { name: /1 torrent bloccati/ });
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
