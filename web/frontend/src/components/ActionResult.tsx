import { toast } from "@heroui/react";
import { ApiError, describeError } from "../api/client";
import type { ActionResult } from "../api/types";

/**
 * Testo di un errore di azione: il `detail` in italiano dell'agente (409 "un aggiornamento è
 * già in corso", 503 "agente occupato: riprovare tra poco", 404…); per rete e agente
 * irraggiungibile la spiegazione comune di `describeError`.
 */
export function actionErrorText(err: unknown): string {
  if (err instanceof ApiError && err.status !== 0) return err.detail;
  const { title, detail } = describeError(err);
  return `${title}: ${detail}`;
}

/**
 * Esito breve di un'azione senza job (magnet, riavvio): toast verde o rosso. Con
 * `useApiMutation` un `ok: false` arriva già come errore (`showActionError`); il ramo rosso
 * resta per chi non passa da lì.
 */
export function showResult(result: ActionResult, okText: string = result.message) {
  if (result.ok) toast.success(okText);
  else toast.danger(result.message, { description: "Dettagli nel registro delle azioni.", timeout: 8000 });
}

/** L'azione non è partita: titolo dell'azione e motivo dell'agente. */
export function showActionError(title: string, err: unknown) {
  toast.danger(title, { description: actionErrorText(err), timeout: 8000 });
}
