import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import type { DeletePreview } from "../../api/types";
import { server } from "../../test/handlers";
import { renderWithClient } from "../../test/render";
import { DeleteDialog } from "./DeleteDialog";

const preview = (extra: Partial<DeletePreview> = {}): DeletePreview => ({
  section: "serie",
  name: "The White Lotus",
  season: null,
  size_bytes: 2_000_000_000,
  torrents: [{ hash: "aaa", name: "White.Lotus.S01.1080p", covers_more: false }],
  ...extra,
});

/** Risposte in sequenza per anteprima e cancellazione; registra i corpi ricevuti. */
function serve(previews: Array<DeletePreview | { status: number; detail: string }>, del: unknown = { ok: true, message: "ok" }, delStatus = 200) {
  const calls = { preview: [] as unknown[], del: [] as unknown[] };
  let n = 0;
  server.use(
    http.post("/api/actions/library/preview", async ({ request }) => {
      calls.preview.push(await request.json());
      const res = previews[Math.min(n++, previews.length - 1)]!;
      if ("detail" in res) return HttpResponse.json({ detail: res.detail }, { status: res.status });
      return HttpResponse.json(res);
    }),
    http.post("/api/actions/library/delete", async ({ request }) => {
      calls.del.push(await request.json());
      return HttpResponse.json(del as object, { status: delStatus });
    }),
  );
  return calls;
}

const target = { section: "serie", name: "The White Lotus", season: null };

describe("DeleteDialog", () => {
  it("shows the preview before confirming and sends the previewed hashes", async () => {
    const calls = serve([preview()]);
    const onClose = vi.fn();
    renderWithClient(<DeleteDialog target={target} onClose={onClose} />);
    const confirm = screen.getByRole("button", { name: "Cancella" });
    expect(confirm).toBeDisabled();
    expect(await screen.findByRole("alertdialog", { name: "Cancellare The White Lotus (2 GB)?" })).toBeInTheDocument();
    expect(screen.getByText("Verrà tolto da qBittorrent anche:")).toBeInTheDocument();
    expect(screen.getByText("White.Lotus.S01.1080p")).toBeInTheDocument();
    expect(calls.preview).toEqual([{ section: "serie", name: "The White Lotus" }]);
    await waitFor(() => expect(confirm).toBeEnabled());
    await userEvent.click(confirm);
    await waitFor(() => expect(calls.del).toEqual([{ section: "serie", name: "The White Lotus", torrents: ["aaa"] }]));
    await waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
    expect(await screen.findByText("Cancellato: The White Lotus")).toBeInTheDocument();
  });

  it("sends an empty torrent list and the season, and names the season in the toast", async () => {
    const calls = serve([preview({ season: "Season 1", torrents: [] })]);
    renderWithClient(<DeleteDialog target={{ ...target, season: "Season 1" }} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancella" })).toBeEnabled());
    expect(screen.queryByText(/qBittorrent anche/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Cancella" }));
    await waitFor(() => expect(calls.del).toEqual([{ section: "serie", name: "The White Lotus", season: "Season 1", torrents: [] }]));
    expect(await screen.findByText("Cancellato: The White Lotus · Season 1")).toBeInTheDocument();
  });

  it("warns when a torrent covers more files", async () => {
    serve([preview({ torrents: [{ hash: "aaa", name: "Pack.Completo", covers_more: true }] })]);
    renderWithClient(<DeleteDialog target={target} onClose={() => {}} />);
    expect(await screen.findByText("questo torrent contiene anche altri file della serie: smetterà di condividerli")).toBeInTheDocument();
  });

  it("a 409 on delete shows the detail and reloads the preview", async () => {
    const calls = serve(
      [preview(), preview({ torrents: [{ hash: "bbb", name: "Nuovo", covers_more: false }] })],
      { detail: "i torrent coinvolti sono cambiati: riapri la conferma" },
      409,
    );
    renderWithClient(<DeleteDialog target={target} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancella" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Cancella" }));
    expect(await screen.findByText("i torrent coinvolti sono cambiati: riapri la conferma")).toBeInTheDocument();
    expect(await screen.findByText("Nuovo")).toBeInTheDocument();
    expect(calls.preview).toHaveLength(2);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  it("a 502 on preview says nothing was deleted and Riprova re-runs it", async () => {
    const calls = serve([{ status: 502, detail: "qbittorrent giù" }, preview()]);
    renderWithClient(<DeleteDialog target={target} onClose={() => {}} />);
    expect(await screen.findByText("qBittorrent non raggiungibile: nulla è stato cancellato")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancella" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Riprova" }));
    expect(await screen.findByText("White.Lotus.S01.1080p")).toBeInTheDocument();
    expect(calls.preview).toHaveLength(2);
    expect(screen.queryByText(/non raggiungibile/)).toBeNull();
  });

  it("shows other preview refusals verbatim", async () => {
    serve([{ status: 404, detail: "elemento non trovato" }]);
    renderWithClient(<DeleteDialog target={target} onClose={() => {}} />);
    expect(await screen.findByText("elemento non trovato")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancella" })).toBeDisabled();
  });

  it("ok:false shows a red toast with the agent message and closes", async () => {
    serve([preview()], { ok: false, message: "cartella non rimossa: permesso negato" });
    const onClose = vi.fn();
    renderWithClient(<DeleteDialog target={target} onClose={onClose} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancella" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Cancella" }));
    expect(await screen.findByText("cartella non rimossa: permesso negato")).toBeInTheDocument();
    expect(screen.queryByText(/^Cancellato:/)).toBeNull();
    await waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
  });

  it("Annulla never calls delete", async () => {
    const calls = serve([preview()]);
    const onClose = vi.fn();
    renderWithClient(<DeleteDialog target={target} onClose={onClose} />);
    await screen.findByText("White.Lotus.S01.1080p");
    await userEvent.click(screen.getByRole("button", { name: "Annulla" }));
    expect(onClose).toHaveBeenCalledWith(false);
    expect(calls.del).toEqual([]);
  });

  it("keeps the dialog open while the delete is in flight, then shows the toast", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    serve([preview()]);
    server.use(
      http.post("/api/actions/library/delete", async () => {
        await gate;
        return HttpResponse.json({ ok: true, message: "ok" });
      }),
    );
    const onClose = vi.fn();
    renderWithClient(<DeleteDialog target={target} onClose={onClose} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancella" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Cancella" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Annulla" })).toBeDisabled());
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Annulla" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    release();
    expect(await screen.findByText("Cancellato: The White Lotus")).toBeInTheDocument();
    await waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
  });

  it("a 502 on delete says nothing was deleted", async () => {
    serve([preview()], { detail: "qbittorrent giù" }, 502);
    renderWithClient(<DeleteDialog target={target} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancella" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Cancella" }));
    expect(await screen.findByText("qBittorrent non raggiungibile: nulla è stato cancellato")).toBeInTheDocument();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });
});
