import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { ContainerLogs } from "./ContainerLogs";

function serveLogs(over: { truncated?: boolean; text?: string } = {}) {
  const urls: string[] = [];
  server.use(
    http.get("/api/containers/logs", ({ request }) => {
      const u = new URL(request.url);
      urls.push(u.search);
      return HttpResponse.json({
        name: u.searchParams.get("name"),
        lines: Number(u.searchParams.get("lines")),
        text: over.text ?? "prima\nseconda\n",
        truncated: over.truncated ?? false,
      });
    }),
  );
  return urls;
}

const open = () => renderWithClient(<ContainerLogs name="emby" isOpen onOpenChange={() => {}} />);

describe("ContainerLogs", () => {
  it("shows the log text in a pre and starts from the bottom", async () => {
    serveLogs();
    open();
    const dialog = await screen.findByRole("dialog", { name: /Log di emby/ });
    const pre = await within(dialog).findByText(/prima/);
    expect(pre.tagName).toBe("PRE");
    expect(pre).toHaveProperty("scrollTop", pre.scrollHeight);
  });

  it("reads again with 500 lines", async () => {
    const urls = serveLogs();
    open();
    const dialog = await screen.findByRole("dialog", { name: /Log di emby/ });
    await within(dialog).findByText(/prima/);
    await userEvent.click(within(dialog).getByRole("radio", { name: "500" }));
    await waitFor(() => expect(urls).toContain("?name=emby&lines=500"));
  });

  it("Rileggi fetches again", async () => {
    const urls = serveLogs();
    open();
    const dialog = await screen.findByRole("dialog", { name: /Log di emby/ });
    await within(dialog).findByText(/prima/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Rileggi" }));
    await waitFor(() => expect(urls).toHaveLength(2));
  });

  it("warns when the output was truncated", async () => {
    serveLogs({ truncated: true });
    open();
    expect(await screen.findByText("Mostrate solo le ultime 256 KiB.")).toBeInTheDocument();
  });

  it("shows the agent detail inside the modal on error", async () => {
    server.use(http.get("/api/containers/logs", () => HttpResponse.json({ detail: "docker non raggiungibile" }, { status: 503 })));
    open();
    const dialog = await screen.findByRole("dialog", { name: /Log di emby/ });
    expect(await within(dialog).findByText("docker non raggiungibile")).toBeInTheDocument();
  });

  it("does not fetch while closed", async () => {
    const urls = serveLogs();
    renderWithClient(<ContainerLogs name="emby" isOpen={false} onOpenChange={() => {}} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(urls).toEqual([]);
  });
});
