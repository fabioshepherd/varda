import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import type { LibraryItem } from "../../api/types";
import { server } from "../../test/handlers";
import { renderWithClient } from "../../test/render";
import { LibraryTable, matchesQuery } from "./LibraryTable";

const item = (name: string, mtime: number, extra: Partial<LibraryItem> = {}): LibraryItem => ({
  name,
  is_dir: true,
  size_bytes: 1_000_000_000,
  mtime,
  seasons: [],
  loose_bytes: 0,
  ...extra,
});

const names = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((r) => within(r).getAllByRole("rowheader")[0]?.textContent ?? "");

describe("matchesQuery", () => {
  it("ignores case and accents on both sides", () => {
    expect(matchesQuery("Così è la Vita (2019)", "COSI e")).toBe(true);
    expect(matchesQuery("The White Lotus", "white")).toBe(true);
    expect(matchesQuery("The White Lotus", "  ")).toBe(true);
    expect(matchesQuery("The White Lotus", "black")).toBe(false);
  });
});

describe("LibraryTable", () => {
  const items = [
    item("Vecchio (1999)", 1_000_000),
    item("The White Lotus", 3_000_000, { seasons: [{ name: "Season 1", size_bytes: 400_000_000 }, { name: "Season 2", size_bytes: 600_000_000 }], loose_bytes: 5_000 }),
    item("Recente (2024)", 5_000_000),
  ];

  it("lists newest first with size and arrival", () => {
    renderWithClient(<LibraryTable section="serie" label="Serie" items={items} withSeasons />);
    expect(names()).toEqual(["Recente (2024)", "The White Lotus", "Vecchio (1999)"]);
    expect(screen.getAllByText("1 GB").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toEqual(["Nome", "Dimensione", "Arrivo"]);
  });

  it("orders equal arrival times by name", () => {
    renderWithClient(
      <LibraryTable section="film" label="Film" items={[item("Zeta", 5), item("Alfa", 5), item("Èra", 5)]} withSeasons={false} />,
    );
    expect(names()).toEqual(["Alfa", "Èra", "Zeta"]);
  });

  it("filters by name without case or accents", async () => {
    renderWithClient(<LibraryTable section="serie" label="Serie" items={items} withSeasons />);
    await userEvent.type(screen.getByRole("searchbox", { name: "Cerca in Serie" }), "WHITE");
    expect(names()).toEqual(["The White Lotus"]);
  });

  it("says when the search finds nothing", async () => {
    renderWithClient(<LibraryTable section="serie" label="Serie" items={items} withSeasons />);
    await userEvent.type(screen.getByRole("searchbox", { name: "Cerca in Serie" }), "zzz");
    expect(screen.getByText("Nessun risultato per “zzz”.")).toBeInTheDocument();
  });

  it("expands a series to its seasons and loose files", async () => {
    renderWithClient(<LibraryTable section="serie" label="Serie" items={items} withSeasons />);
    const toggle = screen.getByRole("button", { name: "Mostra le stagioni di The White Lotus" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Season 1")).toBeNull();
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const row = screen.getByText("Season 2").closest("tr")!;
    expect(within(row).getByText("600 MB")).toBeInTheDocument();
    expect(screen.getByText("Season 1")).toBeInTheDocument();
    expect(screen.getByText("altri file")).toBeInTheDocument();
    // nessun pulsante sulle righe senza stagioni
    expect(screen.getAllByRole("button", { name: /^Mostra le stagioni/ })).toHaveLength(1);
  });

  it("has no expand buttons without seasons", () => {
    renderWithClient(<LibraryTable section="film" label="Film" items={items} withSeasons={false} />);
    expect(screen.queryByRole("button", { name: /stagioni/ })).toBeNull();
  });

  it("shows 30 rows and the rest behind 'mostra tutti'", async () => {
    const many = Array.from({ length: 35 }, (_, i) => item(`Film ${String(i).padStart(2, "0")}`, 1_000_000 + i));
    renderWithClient(<LibraryTable section="film" label="Film" items={many} withSeasons={false} />);
    expect(names()).toHaveLength(30);
    await userEvent.click(screen.getByRole("button", { name: "mostra tutti (35)" }));
    expect(names()).toHaveLength(35);
  });

  it("says when the section is empty", () => {
    renderWithClient(<LibraryTable section="film" label="Film" items={[]} withSeasons={false} />);
    expect(screen.getByText("Nessun elemento in Film.")).toBeInTheDocument();
  });
});

describe("LibraryTable, cancellazione", () => {
  const series = [
    item("The White Lotus", 3_000_000, { seasons: [{ name: "Season 1", size_bytes: 400_000_000 }], loose_bytes: 5_000 }),
    item("Recente (2024)", 5_000_000),
  ];

  it("has a delete button per row and per season, none on 'altri file'", async () => {
    renderWithClient(<LibraryTable section="serie" label="Serie" items={series} withSeasons />);
    expect(screen.getByRole("button", { name: "Cancella Recente (2024)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancella The White Lotus" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Mostra le stagioni di The White Lotus" }));
    expect(screen.getByRole("button", { name: "Cancella The White Lotus · Season 1" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Cancella (?!ricerca)/ }).map((b) => b.getAttribute("aria-label"))).toEqual(["Cancella Recente (2024)", "Cancella The White Lotus", "Cancella The White Lotus · Season 1"]);
  });

  it("opens the preview for the row and returns the focus on cancel", async () => {
    const calls: unknown[] = [];
    server.use(
      http.post("/api/actions/library/preview", async ({ request }) => {
        calls.push(await request.json());
        return HttpResponse.json({ section: "film", name: "Recente (2024)", season: null, size_bytes: 1_000_000_000, torrents: [] });
      }),
    );
    renderWithClient(<LibraryTable section="film" label="Film" items={[item("Recente (2024)", 5)]} withSeasons={false} />);
    const button = screen.getByRole("button", { name: "Cancella Recente (2024)" });
    await userEvent.click(button);
    expect(await screen.findByRole("alertdialog", { name: "Cancellare Recente (2024) (1 GB)?" })).toBeInTheDocument();
    expect(calls).toEqual([{ section: "film", name: "Recente (2024)" }]);
    await userEvent.click(screen.getByRole("button", { name: "Annulla" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("returns the focus to the opener after a delete that reports ok:false", async () => {
    server.use(
      http.post("/api/actions/library/preview", () =>
        HttpResponse.json({ section: "film", name: "Recente (2024)", season: null, size_bytes: 1_000_000_000, torrents: [] }),
      ),
      http.post("/api/actions/library/delete", () => HttpResponse.json({ ok: false, message: "permesso negato" })),
    );
    renderWithClient(<LibraryTable section="film" label="Film" items={[item("Recente (2024)", 5)]} withSeasons={false} />);
    const button = screen.getByRole("button", { name: "Cancella Recente (2024)" });
    await userEvent.click(button);
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancella" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Cancella" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog", { name: /^Cancellare/ })).toBeNull());
    await waitFor(() => expect(button).toHaveFocus());
  });
});
