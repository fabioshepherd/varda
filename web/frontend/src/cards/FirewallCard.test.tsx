import { act, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FirewallStatus } from "../api/types";
import { overview, overviewWith } from "../test/fixtures";
import { serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { FirewallCard } from "./FirewallCard";

describe("FirewallCard", () => {
  it("FirewallCard marks locked rules and docker bypass", async () => {
    renderWithClient(<FirewallCard />);
    const card = await screen.findByRole("region", { name: "Firewall" });
    const rules = await within(card).findByRole("grid", { name: "Regole ufw" });
    const locked = within(rules).getAllByRole("img", { name: "regola bloccata" });
    expect(locked).toHaveLength(2);
    expect(locked[0]).toHaveTextContent("🔒");
    const lockedRow = locked[0]!.closest('[role="row"]') as HTMLElement;
    expect(within(lockedRow).getByText("192.168.1.0/24")).toBeInTheDocument();

    expect(within(card).getByRole("heading", { name: "Porte dei container (non governate da ufw)" })).toBeInTheDocument();
    const bypass = within(card).getByRole("grid", { name: "Porte dei container (non governate da ufw)" });
    expect(within(bypass).getByText("dockge")).toBeInTheDocument();
    expect(within(bypass).getByText("5001/tcp")).toBeInTheDocument();
  });
});

describe("FirewallCard pending change", () => {
  afterEach(() => vi.useRealTimers());

  it("counts down live and never shows a stale number", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const now = Date.UTC(2026, 11, 12, 12, 0, 0);
    vi.setSystemTime(now);
    const fw = overview.firewall as FirewallStatus;
    serveOverview(
      overviewWith({
        generated_at: now / 1000,
        firewall: { ...fw, pending: { deadline: now / 1000 + 5, audit_id: 7, description: "apri 8082/tcp", seconds_left: 5 } },
      }),
    );
    renderWithClient(<FirewallCard />);
    expect(await screen.findByText(/annullamento automatico tra 5 s/)).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByText(/annullamento automatico tra 3 s/)).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(screen.getByText(/annullamento in corso…/)).toBeInTheDocument();
    expect(screen.queryByText(/tra -?\d+ s/)).not.toBeInTheDocument();
  });

  it("ignores the Pi's clock: seconds_left counts from when the answer arrived", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const now = Date.UTC(2026, 11, 12, 12, 0, 0);
    vi.setSystemTime(now);
    const fw = overview.firewall as FirewallStatus;
    const piClock = now / 1000 - 3600; // la Pi è indietro di un'ora
    serveOverview(
      overviewWith({
        generated_at: piClock,
        firewall: { ...fw, pending: { deadline: piClock + 90, audit_id: 7, description: "apri 8082/tcp", seconds_left: 90 } },
      }),
    );
    renderWithClient(<FirewallCard />);
    expect(await screen.findByText(/annullamento automatico tra 90 s/)).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByText(/annullamento automatico tra 80 s/)).toBeInTheDocument();
  });
});
