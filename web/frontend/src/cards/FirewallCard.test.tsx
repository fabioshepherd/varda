import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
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
