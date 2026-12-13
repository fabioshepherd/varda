import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { RECODE_REFETCH_MS, RECODE_SCANNING_MS, recodeRefetchMs } from "../../api/queries";
import type { RecodeReport } from "../../api/types";
import { recode } from "../../test/fixtures";
import { serveRecode } from "../../test/handlers";
import { renderWithClient } from "../../test/render";
import { RecodeList } from "./RecodeList";

const at = (d: Date) => d.getTime() / 1000;
const withScan = (scan: Partial<RecodeReport["scan"]>): RecodeReport => ({ ...recode, scan: { ...recode.scan, ...scan } });

describe("recodeRefetchMs", () => {
  it("is 60 s normally and 10 s while the scan runs", () => {
    expect(recodeRefetchMs(undefined)).toBe(RECODE_REFETCH_MS);
    expect(recodeRefetchMs(recode)).toBe(60_000);
    expect(recodeRefetchMs(withScan({ running: true }))).toBe(RECODE_SCANNING_MS);
    expect(RECODE_SCANNING_MS).toBe(10_000);
  });
});

describe("RecodeList", () => {
  it("shows the total and when the analysis ran today", async () => {
    const now = new Date();
    now.setHours(3, 32, 0, 0);
    serveRecode(withScan({ finished_at: at(now) }));
    renderWithClient(<RecodeList />);
    expect(await screen.findByText("recuperabili ~10,5 GB · analisi di oggi 03:32")).toBeInTheDocument();
  });

  it("says yesterday, or the date for older analyses", async () => {
    const y = new Date();
    y.setDate(y.getDate() - 1);
    y.setHours(3, 32, 0, 0);
    serveRecode(withScan({ finished_at: at(y) }));
    const { unmount } = renderWithClient(<RecodeList />);
    expect(await screen.findByText(/analisi di ieri 03:32$/)).toBeInTheDocument();
    unmount();
    const old = new Date(2026, 11, 8, 3, 32);
    serveRecode(withScan({ finished_at: at(old) }));
    renderWithClient(<RecodeList />);
    expect(await screen.findByText(/analisi del 8 dic 03:32$/)).toBeInTheDocument();
  });

  it("shows progress while the scan is running", async () => {
    serveRecode(withScan({ running: true, done: 12, total: 40 }));
    renderWithClient(<RecodeList />);
    expect(await screen.findByText(/analisi in corso: 12 file su 40/)).toBeInTheDocument();
  });

  it("says the analysis has not been done yet", async () => {
    renderWithClient(<RecodeList />);
    expect(await screen.findByText(/analisi non ancora fatta/)).toBeInTheDocument();
  });

  it("lists groups in the agent order with sizes, saving and season", async () => {
    renderWithClient(<RecodeList />);
    await screen.findByText(/recuperabili/);
    const rows = screen.getAllByRole("listitem").filter((li) => li.dataset.slot === "recode-group");
    expect(rows.map((r) => within(r).getByRole("button").textContent)).toEqual([
      expect.stringContaining("Film uno (2019)"),
      expect.stringContaining("Serie prima · Season 1"),
      expect.stringContaining("Serie seconda · Season 1"),
    ]);
    expect(rows[0]).toHaveTextContent("9,0 GB → ~3,4 GB");
    expect(rows[0]).toHaveTextContent("−5,6 GB");
    expect(rows[1]).toHaveTextContent("8,0 GB → ~3,1 GB");
    expect(rows[1]).toHaveTextContent("−4,9 GB");
  });

  it("puts the group without estimate last, with 'stima non disponibile'", async () => {
    renderWithClient(<RecodeList />);
    await screen.findByText(/recuperabili/);
    const rows = screen.getAllByRole("listitem").filter((li) => li.dataset.slot === "recode-group");
    const last = rows[rows.length - 1]!;
    expect(last).toHaveTextContent("Serie seconda");
    expect(last).toHaveTextContent("stima non disponibile");
    expect(last).not.toHaveTextContent("→");
    expect(last).not.toHaveTextContent("−");
  });

  it("expands a group to show its files", async () => {
    renderWithClient(<RecodeList />);
    const btn = await screen.findByRole("button", { name: /Serie prima/ });
    expect(btn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Serie prima S01E01.mkv")).toBeNull();
    await userEvent.click(btn);
    expect(btn).toHaveAttribute("aria-expanded", "true");
    const file = (await screen.findByText("Serie prima S01E01.mkv")).closest("li")!;
    expect(file).toHaveTextContent("H264");
    expect(file).toHaveTextContent("1920×1080");
    expect(file).toHaveTextContent("11,3 Mbps");
    expect(file).toHaveTextContent("−2,5 GB");
    await userEvent.click(btn);
    await waitFor(() => expect(screen.queryByText("Serie prima S01E01.mkv")).toBeNull());
  });

  it("shows a dash for a missing video bitrate", async () => {
    renderWithClient(<RecodeList />);
    await userEvent.click(await screen.findByRole("button", { name: /Serie seconda/ }));
    const file = (await screen.findByText("Serie seconda S01E01.mkv")).closest("li")!;
    expect(file).toHaveTextContent("—");
    expect(file).not.toHaveTextContent("Mbps");
  });

  it("shows the empty message when there is nothing to recode", async () => {
    serveRecode({ ...withScan({ finished_at: at(new Date()) }), groups: [], total_saving_bytes: 0 });
    renderWithClient(<RecodeList />);
    expect(await screen.findByText("Niente da ricodificare: tutto è già in HEVC o non conviene.")).toBeInTheDocument();
  });
});
