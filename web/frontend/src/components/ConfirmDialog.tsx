import { AlertDialog, Button, Input, Label, TextField } from "@heroui/react";
import { type ReactNode, useRef, useState } from "react";

export interface ConfirmDialogProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  /** Domanda breve, es. "Riavviare emby?". */
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  /** `danger` per riavvii e firewall, `warning` se c'è un avviso, altrimenti `accent`. */
  tone?: "accent" | "warning" | "danger";
  /** Conferma doppia: il pulsante si abilita solo scrivendo questa parola (riavvio della Pi). */
  requireText?: string;
  onConfirm: () => void;
}

/**
 * Conferma prima di ogni azione che cambia qualcosa. Il fuoco parte su "Annulla", Escape
 * annulla; annullare non chiama mai l'API (la chiamata parte solo da `onConfirm`).
 */
export function ConfirmDialog({ isOpen, onOpenChange, title, children, confirmLabel, tone = "accent", requireText, onConfirm }: ConfirmDialogProps) {
  return (
    <AlertDialog.Backdrop isOpen={isOpen} onOpenChange={onOpenChange} isKeyboardDismissDisabled={false}>
      <AlertDialog.Container size="sm">
        <AlertDialog.Dialog>
          <ConfirmBody
            title={title}
            confirmLabel={confirmLabel}
            tone={tone}
            requireText={requireText}
            onConfirm={() => {
              onOpenChange(false);
              onConfirm();
            }}
            onCancel={() => onOpenChange(false)}
          >
            {children}
          </ConfirmBody>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}

/** Contenuto montato solo a finestra aperta: il testo scritto riparte vuoto ogni volta. */
function ConfirmBody({
  title,
  children,
  confirmLabel,
  tone,
  requireText,
  onConfirm,
  onCancel,
}: Omit<ConfirmDialogProps, "isOpen" | "onOpenChange" | "tone" | "onConfirm"> & {
  tone: NonNullable<ConfirmDialogProps["tone"]>;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [typed, setTyped] = useState("");
  // un doppio clic veloce (la finestra resta montata durante l'animazione) conferma una volta
  const fired = useRef(false);
  const ready = requireText === undefined || typed === requireText;
  return (
    <>
      <AlertDialog.Header>
        <AlertDialog.Icon status={tone} />
        <AlertDialog.Heading>{title}</AlertDialog.Heading>
      </AlertDialog.Header>
      <AlertDialog.Body className="flex flex-col gap-3 text-sm">
        {children}
        {requireText !== undefined && (
          <TextField value={typed} onChange={setTyped} autoComplete="off" spellCheck="false">
            <Label>Scrivi {requireText} per confermare</Label>
            <Input className="font-mono" />
          </TextField>
        )}
      </AlertDialog.Body>
      <AlertDialog.Footer>
        <Button variant="tertiary" autoFocus onPress={onCancel}>
          Annulla
        </Button>
        <Button
          variant={tone === "danger" ? "danger" : "primary"}
          isDisabled={!ready}
          onPress={() => {
            if (fired.current) return;
            fired.current = true;
            onConfirm();
          }}
        >
          {confirmLabel}
        </Button>
      </AlertDialog.Footer>
    </>
  );
}
