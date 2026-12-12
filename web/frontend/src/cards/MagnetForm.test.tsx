import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { magnetInvalidDetail, magnetResult, overview, overviewWith } from "../test/fixtures";
import { failOverview, recordPost, serveOverview } from "../test/handlers";
import { renderWithClient } from "../test/render";
import { MagnetForm } from "./MagnetForm";

const URI = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Film+di+prova";

async function confirmDialog() {
  const dialog = await screen.findByRole("alertdialog");
  await userEvent.click(within(dialog).getByRole("button", { name: "Aggiungi" }));
}

describe("MagnetForm", () => {
  it("magnet sends kind serie", async () => {
    const calls = recordPost("/actions/magnet", magnetResult);
    renderWithClient(<MagnetForm />);
    const field = screen.getByRole("textbox", { name: "Magnet" });
    // Film, la prima categoria configurata, è la scelta di partenza
    expect(await screen.findByRole("radio", { name: "Film" })).toBeChecked();
    await userEvent.click(field);
    await userEvent.paste(URI);
    await userEvent.click(screen.getByRole("radio", { name: "Serie" }));
    await userEvent.click(screen.getByRole("button", { name: "Aggiungi" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Aggiungere il torrent in Serie?" });
    expect(within(dialog).getByText("Film di prova")).toBeInTheDocument();
    await confirmDialog();
    await waitFor(() => expect(calls).toEqual([{ uri: URI, kind: "serie" }]));
    expect(await screen.findByText("Torrent aggiunto in Serie")).toBeInTheDocument();
    await waitFor(() => expect(field).toHaveValue(""));
  });

  it("magnet invalid shows server error", async () => {
    recordPost("/actions/magnet", { detail: magnetInvalidDetail }, 400);
    renderWithClient(<MagnetForm />);
    await screen.findByRole("radio", { name: "Film" });
    const field = screen.getByRole("textbox", { name: "Magnet" });
    await userEvent.click(field);
    await userEvent.paste("magnet:?xt=bad");
    await userEvent.click(screen.getByRole("button", { name: "Aggiungi" }));
    expect(await screen.findByRole("alertdialog", { name: "Aggiungere il torrent in Film?" })).toBeInTheDocument();
    await confirmDialog();
    await waitFor(() => expect(field).toHaveAttribute("aria-invalid", "true"));
    expect(field).toHaveAccessibleDescription(magnetInvalidDetail);
    // il testo resta, per correggerlo
    expect(field).toHaveValue("magnet:?xt=bad");
    // l'errore sparisce appena si modifica il campo
    await userEvent.type(field, "x");
    expect(field).not.toHaveAttribute("aria-invalid");
  });

  it("does nothing with an empty field", async () => {
    renderWithClient(<MagnetForm />);
    expect(screen.getByRole("button", { name: "Aggiungi" })).toBeDisabled();
  });

  it("Enter in the field opens the confirm without calling the API", async () => {
    const calls = recordPost("/actions/magnet", magnetResult);
    renderWithClient(<MagnetForm />);
    await screen.findByRole("radio", { name: "Film" });
    const field = screen.getByRole("textbox", { name: "Magnet" });
    await userEvent.click(field);
    await userEvent.paste(URI);
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByRole("alertdialog", { name: "Aggiungere il torrent in Film?" })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([]);
  });

  it("a magnet answered with ok: false is a visible failure and keeps the text", async () => {
    recordPost("/actions/magnet", { ok: false, message: "qBittorrent ha rifiutato il magnet", audit_id: 5 });
    renderWithClient(<MagnetForm />);
    await screen.findByRole("radio", { name: "Film" });
    const field = screen.getByRole("textbox", { name: "Magnet" });
    await userEvent.click(field);
    await userEvent.paste(URI);
    await userEvent.click(screen.getByRole("button", { name: "Aggiungi" }));
    await confirmDialog();
    expect(await screen.findByText("Torrent non aggiunto")).toBeInTheDocument();
    expect(screen.getByText("qBittorrent ha rifiutato il magnet")).toBeInTheDocument();
    expect(screen.queryByText(/Torrent aggiunto/)).not.toBeInTheDocument();
    expect(field).toHaveValue(URI);
  });

  it("offers the configured categories, in order, the first preselected, and sends the chosen key", async () => {
    const categories = [
      { key: "film", label: "Film" },
      { key: "serie", label: "Serie" },
      { key: "documentari", label: "Documentari" },
    ];
    serveOverview(overviewWith({ settings: { ...overview.settings, qbit_categories: categories } }));
    const calls = recordPost("/actions/magnet", magnetResult);
    renderWithClient(<MagnetForm />);
    const group = await screen.findByRole("radiogroup", { name: "Categoria" });
    await within(group).findByRole("radio", { name: "Documentari" });
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Film", "Serie", "Documentari"]);
    expect(within(group).getByRole("radio", { name: "Film" })).toBeChecked();
    await userEvent.click(screen.getByRole("textbox", { name: "Magnet" }));
    await userEvent.paste(URI);
    await userEvent.click(within(group).getByRole("radio", { name: "Documentari" }));
    await userEvent.click(screen.getByRole("button", { name: "Aggiungi" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Aggiungere il torrent in Documentari?" });
    expect(within(dialog).getByText(/nella cartella della categoria Documentari/)).toBeInTheDocument();
    await confirmDialog();
    await waitFor(() => expect(calls).toEqual([{ uri: URI, kind: "documentari" }]));
    expect(await screen.findByText("Torrent aggiunto in Documentari")).toBeInTheDocument();
  });

  it("preselects the first configured category, whatever it is", async () => {
    const categories = [
      { key: "serie", label: "Serie TV" },
      { key: "film", label: "Film" },
    ];
    serveOverview(overviewWith({ settings: { ...overview.settings, qbit_categories: categories } }));
    renderWithClient(<MagnetForm />);
    expect(await screen.findByRole("radio", { name: "Serie TV" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Film" })).not.toBeChecked();
  });

  it("before the overview arrives: no categories, nothing to send, nothing breaks", async () => {
    failOverview(502, "agente non raggiungibile");
    renderWithClient(<MagnetForm />);
    const field = screen.getByRole("textbox", { name: "Magnet" });
    await userEvent.click(field);
    await userEvent.paste(URI);
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Aggiungi" })).toBeDisabled();
  });
});
