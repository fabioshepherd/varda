import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { SecurityStatus } from "../api/types";
import { overview, overviewWith } from "../test/fixtures";
import { serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { SecurityCard } from "./SecurityCard";

const security = overview.security as SecurityStatus;

describe("SecurityCard", () => {
  it("shows failed SSH attempts, addresses and listening ports", async () => {
    renderWithClient(<SecurityCard />);
    const card = await screen.findByRole("region", { name: "Sicurezza e rete" });
    expect(await within(card).findByText("192.168.1.10")).toBeInTheDocument();
    expect(within(card).getByText("3").closest(".chip")).toHaveClass("chip--warning");
    const ssh = within(card).getByRole("grid", { name: "Ultimi accessi SSH" });
    expect(within(ssh).getAllByText("fallito")).toHaveLength(3);
    const ports = within(card).getByRole("grid", { name: "Porte in ascolto" });
    expect(within(ports).getByText("32400/tcp")).toBeInTheDocument();
  });

  it("raises SSH logins from never-seen IPs", async () => {
    serveOverview(overviewWith({ security: { ...security, ssh_new_ips: ["198.51.100.7"] } }));
    renderWithClient(<SecurityCard />);
    expect(await screen.findByText("Accesso SSH da IP mai visti")).toBeInTheDocument();
    expect(screen.getByText("198.51.100.7", { selector: ".alert__description" })).toBeInTheDocument();
  });
});
