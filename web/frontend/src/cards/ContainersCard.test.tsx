import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { overviewWith } from "../test/fixtures";
import { serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { ContainersCard } from "./ContainersCard";

describe("ContainersCard", () => {
  it("ContainersCard shows unhealthy state", async () => {
    renderWithClient(<ContainersCard />);
    const card = await screen.findByRole("region", { name: "Container" });
    const row = (await within(card).findByText("qbittorrent")).closest('[role="row"]') as HTMLElement;
    const state = within(row).getByText("non sano");
    expect(state.closest(".chip")).toHaveClass("chip--danger");
    const stopped = within(card).getByText("filebrowser").closest('[role="row"]') as HTMLElement;
    expect(within(stopped).getByText("fermo")).toBeInTheDocument();
  });

  it("shows Unavailable and empty states", async () => {
    serveOverview(overviewWith({ containers: { error: "Docker non raggiungibile" } }));
    const { unmount } = renderWithClient(<ContainersCard />);
    expect(await screen.findByText("non disponibile: Docker non raggiungibile")).toBeInTheDocument();
    unmount();
    serveOverview(overviewWith({ containers: [] }));
    renderWithClient(<ContainersCard />);
    expect(await screen.findByText("Nessun container.")).toBeInTheDocument();
  });
});
