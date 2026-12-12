import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { overview } from "../test/fixtures";
import { failOverview, server } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { formatClock } from "../format";
import { Header } from "./Header";

describe("Header", () => {
  it("Header shows login and last update time", async () => {
    const { client } = renderWithClient(<Header />);
    expect(screen.getByRole("heading", { level: 1, name: "BadServer" })).toBeInTheDocument();
    expect(await screen.findByText("fabio")).toBeInTheDocument();
    expect(screen.queryByText(/example\.com/)).not.toBeInTheDocument();
    await waitFor(() => expect(client.getQueryState(["overview"])?.dataUpdatedAt).toBeGreaterThan(0));
    const updatedAt = client.getQueryState(["overview"])!.dataUpdatedAt;
    expect(screen.getByText(`aggiornato ${formatClock(updatedAt)}`)).toBeInTheDocument();
  });

  it("refresh button refetches", async () => {
    let calls = 0;
    server.use(
      http.get("/api/overview", () => {
        calls += 1;
        return HttpResponse.json(overview);
      }),
    );
    renderWithClient(<Header />);
    await waitFor(() => expect(calls).toBe(1));
    await userEvent.click(screen.getByRole("button", { name: "Aggiorna" }));
    await waitFor(() => expect(calls).toBe(2));
  });

  it("says 'mai aggiornato' when the first load fails", async () => {
    failOverview(502, "agente non raggiungibile");
    renderWithClient(<Header />);
    expect(await screen.findByText("mai aggiornato")).toBeInTheDocument();
  });
});
