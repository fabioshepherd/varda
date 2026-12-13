import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { LIBRARY_REFETCH_MS, LIBRARY_REFRESHING_MS, libraryRefetchMs } from "../../api/queries";
import { http, HttpResponse } from "msw";
import { library, recode } from "../../test/fixtures";
import { server, serveLibrary } from "../../test/handlers";
import { renderWithClient } from "../../test/render";
import { LibraryCard } from "./LibraryCard";

const rowNames = () => screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("rowheader")[0]?.textContent);

describe("libraryRefetchMs", () => {
  it("is 60 s normally and 3 s while refreshing", () => {
    expect(libraryRefetchMs(undefined)).toBe(LIBRARY_REFETCH_MS);
    expect(libraryRefetchMs(library)).toBe(60_000);
    expect(libraryRefetchMs({ ...library, refreshing: true })).toBe(LIBRARY_REFRESHING_MS);
    expect(LIBRARY_REFRESHING_MS).toBe(3_000);
  });
});

describe("LibraryCard", () => {
  it("shows the space tiles, with free space on a threshold bar", async () => {
    renderWithClient(<LibraryCard />);
    const card = await screen.findByRole("region", { name: "Libreria" });
    await screen.findByRole("group", { name: "Film" });
    expect(within(card).getByRole("group", { name: "Film" })).toHaveTextContent("36,9 kB");
    expect(within(card).getByRole("group", { name: "Serie" })).toHaveTextContent("77,8 kB");
    expect(within(card).getByRole("group", { name: "Download" })).toHaveTextContent("8,2 kB");
    const free = within(card).getByRole("group", { name: "Libero" });
    expect(free).toHaveTextContent("900 GB");
    expect(within(free).getByRole("meter")).toBeInTheDocument();
    expect(card.querySelector("[data-tick='85']")).not.toBeNull(); // disk_warn_pct dalle impostazioni
  });

  it("shows 'non disponibile' for free space when the disk is not mounted", async () => {
    serveLibrary({ ...library, space: { ...library.space, total_bytes: 0, free_bytes: 0 } });
    renderWithClient(<LibraryCard />);
    const free = within(await screen.findByRole("group", { name: "Libero" }));
    expect(free.getByText("non disponibile")).toBeInTheDocument();
    expect(free.queryByRole("meter")).toBeNull();
  });

  it("has the inner tabs Film, Serie and Da ricodificare", async () => {
    renderWithClient(<LibraryCard />);
    await screen.findByRole("tab", { name: "Film" });
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Film", "Serie", "Da ricodificare"]);
    expect(screen.getByRole("tab", { name: "Film", selected: true })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Da ricodificare" }));
    expect(await screen.findByText(/recuperabili/)).toBeInTheDocument();
  });

  it("reads the recode candidates only while their tab is shown", async () => {
    const calls: string[] = [];
    server.use(
      http.get("/api/library/recode", () => {
        calls.push("recode");
        return HttpResponse.json(recode);
      }),
    );
    renderWithClient(<LibraryCard />);
    await screen.findByRole("tab", { name: "Film" });
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([]);
    await userEvent.click(screen.getByRole("tab", { name: "Da ricodificare" }));
    await screen.findByText(/recuperabili/);
    expect(calls).toEqual(["recode"]);
  });

  it("lists a section and expands the seasons of a series", async () => {
    renderWithClient(<LibraryCard />);
    await screen.findByRole("tab", { name: "Film" });
    await waitFor(() => expect(rowNames()).toHaveLength(3));
    expect(screen.queryByRole("button", { name: /stagioni/ })).toBeNull();
    await userEvent.click(screen.getByRole("tab", { name: "Serie" }));
    expect(rowNames()).toEqual(expect.arrayContaining(["Serie prima", "Serie seconda"]));
    await userEvent.click(screen.getByRole("button", { name: "Mostra le stagioni di Serie prima" }));
    expect(screen.getAllByText("Season 1").length).toBeGreaterThan(0);
  });

  it("marks only the failing section as unavailable", async () => {
    serveLibrary({ ...library, errors: { film: "disco non montato: /mnt/badhd/movies" } });
    renderWithClient(<LibraryCard />);
    expect(await screen.findByText("non disponibile: disco non montato: /mnt/badhd/movies")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Serie" }));
    expect(screen.queryByText(/non disponibile: disco/)).toBeNull();
    expect(rowNames()).toHaveLength(2);
  });

  it("shows a scan failure as a warning above the tables", async () => {
    serveLibrary({ ...library, errors: { _scan: "scansione della libreria non riuscita" } });
    renderWithClient(<LibraryCard />);
    expect(await screen.findByText("scansione della libreria non riuscita")).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(3);
  });

  it("says when it was computed, or that an update is running", async () => {
    const { unmount } = renderWithClient(<LibraryCard />);
    expect(await screen.findByText(/^calcolato /)).toBeInTheDocument();
    unmount();
    serveLibrary({ ...library, refreshing: true });
    renderWithClient(<LibraryCard />);
    expect(await screen.findByText("aggiornamento in corso…")).toBeInTheDocument();
  });

  it("shows a pending message when nothing was computed yet", async () => {
    serveLibrary({ ...library, sections: {}, computed_at: null, refreshing: true });
    renderWithClient(<LibraryCard />);
    expect(await screen.findByText("aggiornamento in corso…")).toBeInTheDocument();
  });

  it("shows the scan failure, not the pending message, when the first scan failed", async () => {
    serveLibrary({
      ...library,
      sections: {},
      computed_at: null,
      refreshing: false,
      errors: { _scan: "scansione della libreria non riuscita" },
    });
    renderWithClient(<LibraryCard />);
    expect(await screen.findByText("scansione della libreria non riuscita")).toBeInTheDocument();
    expect(screen.queryByText(/il primo calcolo è in corso/)).toBeNull();
  });
});
