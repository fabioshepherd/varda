import { Button } from "@heroui/react";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderWithClient } from "../test/render";
import { ConfirmDialog, type ConfirmDialogProps } from "./ConfirmDialog";

function Harness(props: Partial<ConfirmDialogProps>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onPress={() => setOpen(true)}>Apri</Button>
      <ConfirmDialog
        isOpen={open}
        onOpenChange={setOpen}
        title="Riavviare emby?"
        confirmLabel="Riavvia"
        onConfirm={() => {}}
        {...props}
      />
    </>
  );
}

describe("ConfirmDialog", () => {
  it("starts with the focus on Annulla and Escape cancels", async () => {
    const onConfirm = vi.fn();
    renderWithClient(<Harness onConfirm={onConfirm} />);
    await userEvent.click(screen.getByRole("button", { name: "Apri" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Riavviare emby?" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Annulla" })).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("uses colour danger when asked and confirms once", async () => {
    const onConfirm = vi.fn();
    renderWithClient(<Harness onConfirm={onConfirm} tone="danger" />);
    await userEvent.click(screen.getByRole("button", { name: "Apri" }));
    const confirm = await screen.findByRole("button", { name: "Riavvia" });
    expect(confirm).toHaveClass("button--danger");
    await userEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("with requireText the confirm stays disabled until the word is typed", async () => {
    const onConfirm = vi.fn();
    renderWithClient(<Harness onConfirm={onConfirm} tone="danger" requireText="RIAVVIA" />);
    await userEvent.click(screen.getByRole("button", { name: "Apri" }));
    const confirm = await screen.findByRole("button", { name: "Riavvia" });
    expect(confirm).toBeDisabled();
    const field = screen.getByRole("textbox", { name: /Scrivi RIAVVIA/ });
    await userEvent.type(field, "riavvia");
    expect(confirm).toBeDisabled();
    await userEvent.clear(field);
    await userEvent.type(field, "RIAVVIA");
    expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("a fast double click confirms only once", async () => {
    // nel browser la finestra resta montata durante l'animazione d'uscita: qui resta aperta
    const onConfirm = vi.fn();
    renderWithClient(<ConfirmDialog isOpen onOpenChange={() => {}} title="Riavviare emby?" confirmLabel="Riavvia" onConfirm={onConfirm} />);
    const confirm = await screen.findByRole("button", { name: "Riavvia" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
