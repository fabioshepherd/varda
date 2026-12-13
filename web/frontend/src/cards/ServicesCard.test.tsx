import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ServiceLink } from "../api/types";
import { overview, overviewWith } from "../test/fixtures";
import { serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { ServicesCard } from "./ServicesCard";

function withServices(services: ServiceLink[], extra: object = {}) {
  serveOverview(overviewWith({ settings: { ...overview.settings, services }, ...extra }));
}

describe("ServicesCard", () => {
  it("renders one link per service with new-tab name", async () => {
    renderWithClient(<ServicesCard />);
    const card = await screen.findByRole("region", { name: "Servizi" });
    const link = within(card).getByRole("link", { name: "Apri Emby (nuova scheda)" });
    expect(link).toHaveAttribute("href", "http://badpi.example:8096");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noreferrer"));
    expect(within(card).getAllByRole("link")).toHaveLength(overview.settings.services.length);
  });

  it("hides block without services", async () => {
    withServices([]);
    const { container } = renderWithClient(<ServicesCard />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("region", { name: "Servizi" })).toBeNull();
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing while the overview is loading", () => {
    const { container } = renderWithClient(<ServicesCard />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows container state dot, tooltip with the state only when not running", async () => {
    withServices([
      { name: "Emby", url: "http://badpi.example:8096", container: "emby" },
      { name: "qBittorrent", url: "http://badpi.example:8080", container: "qbittorrent" },
      { name: "Filebrowser", url: "http://badpi.example:8082", container: "filebrowser" },
    ]);
    const user = userEvent.setup();
    renderWithClient(<ServicesCard />);
    const emby = await screen.findByRole("link", { name: "Apri Emby (nuova scheda)" });
    expect(emby.querySelector("[data-slot=service-dot]")).toHaveAttribute("data-tone", "success");
    const qbit = screen.getByRole("link", { name: "Apri qBittorrent (nuova scheda)" });
    expect(qbit.querySelector("[data-slot=service-dot]")).toHaveAttribute("data-tone", "danger");
    const fb = screen.getByRole("link", { name: "Apri Filebrowser (nuova scheda)" });
    expect(fb.querySelector("[data-slot=service-dot]")).toHaveAttribute("data-tone", "danger");

    // da tastiera il tooltip si apre al focus: container fermo → stato a parole
    await user.tab(); // Emby (acceso): niente tooltip
    expect(emby).toHaveFocus();
    await new Promise((r) => setTimeout(r, 500));
    expect(screen.queryByRole("tooltip")).toBeNull();
    await user.tab(); // qBittorrent
    await user.tab(); // Filebrowser
    expect(fb).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("fermo");
  });

  it("unknown container shows no dot", async () => {
    withServices([{ name: "Altro", url: "http://badpi.example:9000", container: "non-esiste" }]);
    renderWithClient(<ServicesCard />);
    const link = await screen.findByRole("link", { name: "Apri Altro (nuova scheda)" });
    expect(link.querySelector("[data-slot=service-dot]")).toBeNull();
  });

  it("containers unavailable: links without dots", async () => {
    withServices([{ name: "Emby", url: "http://badpi.example:8096", container: "emby" }], {
      containers: { error: "Docker non raggiungibile" },
    });
    renderWithClient(<ServicesCard />);
    const link = await screen.findByRole("link", { name: "Apri Emby (nuova scheda)" });
    expect(link.querySelector("[data-slot=service-dot]")).toBeNull();
  });
});
