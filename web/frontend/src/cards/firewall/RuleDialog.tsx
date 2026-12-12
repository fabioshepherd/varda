import { Alert, Button, Modal, Spinner, toast } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiError, apiPost } from "../../api/client";
import { overviewKey, useApiMutation, useSettings } from "../../api/queries";
import type { FirewallPending, FirewallPreview, Overview, RuleSpec, UfwRule } from "../../api/types";
import { actionErrorText } from "../../components/ActionResult";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { formatWindow } from "../../format";
import { PreviewPanel } from "./PreviewPanel";
import { RuleForm } from "./RuleForm";
import { type RuleDraft, buildAddSpec, buildDeleteSpec, draftErrors, draftSummary, emptyDraft, ruleSummary } from "./ruleSpec";

/** Cosa si sta modificando: una regola nuova o l'eliminazione di una esistente. */
export type RuleTarget = { op: "add" } | { op: "delete"; rule: UfwRule };

export const UNCERTAIN_TITLE = "Esito incerto: controlla la scheda";
/** Con 120 s: "Se non confermi entro 2 minuti, la modifica si annulla da sola." */
export function revertText(seconds: number | undefined): string {
  const within = seconds === undefined ? "in tempo" : `entro ${formatWindow(seconds)}`;
  return `Se non confermi ${within}, la modifica si annulla da sola.`;
}
const FORM_ID = "fw-rule-form";

function errorBox(err: unknown): { title: string; detail: string } {
  const refused = err instanceof ApiError && err.status >= 400 && err.status < 500;
  return { title: refused ? "L'agente non accetta la modifica" : "Anteprima non riuscita", detail: actionErrorText(err) };
}

/** Mette subito in cache la modifica appena applicata: il banner compare senza aspettare la panoramica. */
function withPending(pending: FirewallPending) {
  return (old: Overview | undefined): Overview | undefined => {
    const fw = old?.firewall;
    if (!old || !fw || "error" in fw) return old;
    return { ...old, firewall: { ...fw, pending } };
  };
}

/**
 * Finestra di modifica: modulo (solo per le aggiunte) → Anteprima (argv + dry-run
 * dell'agente) → Applica/Elimina → `ConfirmDialog` con l'annullamento automatico → apply.
 * Ogni rifiuto dell'agente resta qui dentro, col suo testo.
 */
export function RuleDialog({ target, onClose, onApplied }: { target: RuleTarget | null; onClose: () => void; onApplied: () => void }) {
  return (
    <Modal.Backdrop isOpen={target !== null} onOpenChange={(open) => !open && onClose()}>
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog>
          {target && <RuleDialogBody target={target} onClose={onClose} onApplied={onApplied} />}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

/** 5xx o rete: l'agente potrebbe aver applicato comunque. */
function isUncertain(err: unknown): boolean {
  return !(err instanceof ApiError) || err.status === 0 || err.status >= 500;
}

/**
 * Titolo del toast di un apply finito male. Alcuni 500 dell'agente dicono l'esito ("regola non
 * applicata: modifica annullata", "…: nessuna modifica applicata"): allora "Modifica non
 * applicata"; altrimenti l'esito è incerto.
 */
export function applyFailureTitle(err: unknown): string {
  const detail = err instanceof ApiError ? err.detail : "";
  return /modifica annullata|nessuna modifica applicata/.test(detail) ? "Modifica non applicata" : UNCERTAIN_TITLE;
}

function RuleDialogBody({ target, onClose, onApplied }: { target: RuleTarget; onClose: () => void; onApplied: () => void }) {
  const isDelete = target.op === "delete";
  const [draft, setDraft] = useState<RuleDraft>(emptyDraft);
  const [showErrors, setShowErrors] = useState(false);
  const [preview, setPreview] = useState<{ spec: RuleSpec; summary: string; result: FirewallPreview } | null>(null);
  const [error, setError] = useState<{ title: string; detail: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const client = useQueryClient();
  const revertNotice = revertText(useSettings()?.fw_rollback_seconds);

  const previewMutation = useMutation<FirewallPreview, unknown, RuleSpec>({
    mutationFn: (spec) => apiPost<FirewallPreview>("/actions/firewall/preview", spec),
  });
  const apply = useApiMutation<FirewallPending, RuleSpec>("/actions/firewall/apply");

  const runPreview = (spec: RuleSpec, summary: string) => {
    setError(null);
    previewMutation.mutate(spec, {
      onSuccess: (result) => setPreview({ spec, summary, result }),
      onError: (err) => setError(errorBox(err)),
    });
  };

  // Eliminazione: l'anteprima parte subito, una volta sola.
  const started = useRef(false);
  useEffect(() => {
    if (target.op !== "delete" || started.current) return;
    started.current = true;
    runPreview(buildDeleteSpec(target.rule), `Elimina ${ruleSummary(target.rule)}`);
  }, []);

  const submitForm = () => {
    setShowErrors(true);
    if (Object.keys(draftErrors(draft)).length > 0) return;
    runPreview(buildAddSpec(draft), draftSummary(draft));
  };

  const doApply = () => {
    if (!preview) return;
    setError(null);
    apply.mutate(preview.spec, {
      onSuccess: (pending) => {
        client.setQueryData<Overview>(overviewKey, withPending(pending));
        onClose();
        onApplied();
      },
      onError: (err) => {
        if (isUncertain(err)) {
          // la panoramica viene riletta (useApiMutation): se la modifica è in attesa, il banner la mostra
          toast.danger(applyFailureTitle(err), { description: actionErrorText(err), timeout: 10_000 });
          onClose();
        } else {
          setError({ title: "Modifica non applicata", detail: actionErrorText(err) });
        }
      },
    });
  };

  const verb = isDelete ? "Elimina" : "Applica";
  const heading = isDelete ? "Eliminare la regola?" : preview ? "Anteprima della regola" : "Nuova regola";

  return (
    <>
      <Modal.CloseTrigger aria-label="Chiudi" />
      <Modal.Header>
        <Modal.Heading>{heading}</Modal.Heading>
      </Modal.Header>
      <Modal.Body className="flex flex-col gap-4">
        {preview ? (
          <PreviewPanel summary={preview.summary} preview={preview.result} />
        ) : isDelete ? (
          previewMutation.isPending && (
            <p className="flex items-center gap-2 text-sm text-muted">
              <Spinner size="sm" color="current" />
              Anteprima in corso…
            </p>
          )
        ) : (
          <RuleForm id={FORM_ID} draft={draft} onChange={setDraft} showErrors={showErrors} serverError={error} onSubmit={submitForm} />
        )}
        {(preview || isDelete) && error && (
          <Alert status="danger" role="alert" className="py-2.5">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>{error.title}</Alert.Title>
              <Alert.Description>{error.detail}</Alert.Description>
            </Alert.Content>
          </Alert>
        )}
        {preview && <p className="text-sm text-muted">{revertNotice}</p>}
      </Modal.Body>
      <Modal.Footer>
        {preview && !isDelete ? (
          <Button
            variant="tertiary"
            onPress={() => {
              setPreview(null);
              setError(null);
            }}
          >
            Modifica
          </Button>
        ) : (
          <Button variant="tertiary" onPress={onClose}>
            Annulla
          </Button>
        )}
        {preview ? (
          <Button variant="danger" isPending={apply.isPending} onPress={() => setConfirming(true)}>
            {({ isPending }) => (
              <>
                {isPending && <Spinner size="sm" color="current" />}
                {verb}
              </>
            )}
          </Button>
        ) : (
          !isDelete && (
            <Button type="submit" form={FORM_ID} variant="primary" isPending={previewMutation.isPending}>
              {({ isPending }) => (
                <>
                  {isPending && <Spinner size="sm" color="current" />}
                  Anteprima
                </>
              )}
            </Button>
          )
        )}
      </Modal.Footer>
      <ConfirmDialog
        isOpen={confirming}
        onOpenChange={setConfirming}
        title={isDelete ? "Eliminare la regola?" : "Applicare la regola?"}
        confirmLabel={verb}
        tone="danger"
        onConfirm={doApply}
      >
        {preview && <p className="font-medium">{preview.summary}</p>}
        <p>{revertNotice}</p>
        <p className="text-muted">Dopo, conferma con "Tutto ok, mantieni" in cima alla scheda Firewall.</p>
      </ConfirmDialog>
    </>
  );
}
