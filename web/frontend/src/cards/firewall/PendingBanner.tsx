import { Alert, Button, Spinner } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { overviewKey, useApiMutation } from "../../api/queries";
import type { ActionResult, FirewallPending, Overview } from "../../api/types";
import { showActionError, showResult } from "../../components/ActionResult";
import { useNow } from "../../components/RelativeTime";
import { formatCountdown } from "../../format";

export const PENDING_TITLE = "Modifica del firewall da confermare";

/** Toglie la modifica in attesa dalla panoramica in cache (dopo una conferma riuscita). */
function clearPending(old: Overview | undefined): Overview | undefined {
  const fw = old?.firewall;
  if (!old || !fw || "error" in fw) return old;
  return { ...old, firewall: { ...fw, pending: null }, todo: old.todo.filter((t) => t.id !== "firewall-pending") };
}

/**
 * Modifica del firewall in attesa: descrizione, conto alla rovescia grande e "Tutto ok,
 * mantieni" (conferma diretta, senza seconda domanda: confermare è la strada sicura).
 *
 * Scadenza = arrivo della risposta (`receivedAt`, orologio del browser) + `seconds_left`: mai
 * l'orologio della Pi, che può differire. A zero mostra "annullamento in corso…" finché il
 * prossimo aggiornamento non dice com'è andata. L'agente non ha un "annulla ora": si aspetta.
 *
 * Non è una regione live: il numero cambia ogni secondo (`role="timer"` non viene letto).
 */
export function PendingBanner({ pending, receivedAt, onConfirmed }: { pending: FirewallPending; receivedAt: number; onConfirmed: (auditId: number) => void }) {
  const now = useNow(1_000);
  const left = Math.ceil((receivedAt + pending.seconds_left * 1000 - now) / 1000);
  const client = useQueryClient();
  const confirm = useApiMutation<ActionResult>("/actions/firewall/confirm");
  // un doppio clic (o un secondo clic prima della risposta) conferma una volta sola
  const sent = useRef(false);

  const onPress = () => {
    if (sent.current) return;
    sent.current = true;
    confirm.mutate(
      {},
      {
        onSuccess: (result) => {
          onConfirmed(pending.audit_id);
          client.setQueryData<Overview>(overviewKey, clearPending);
          showResult(result);
        },
        onError: (err) => {
          sent.current = false;
          showActionError("Modifica non confermata", err);
        },
      },
    );
  };

  return (
    <Alert status="warning" role="region" aria-label={PENDING_TITLE} className="items-center gap-4 border border-warning/40">
      <Alert.Indicator />
      <Alert.Content className="gap-1">
        <Alert.Title>{PENDING_TITLE}</Alert.Title>
        <Alert.Description className="font-medium text-foreground">{pending.description}</Alert.Description>
        <Alert.Description>Se la dashboard e SSH funzionano ancora, conferma. Altrimenti non fare niente: allo scadere la modifica si annulla da sola.</Alert.Description>
      </Alert.Content>
      <div className="flex shrink-0 flex-wrap items-center gap-4 self-center">
        {left > 0 ? (
          <>
            <span role="timer" aria-label="Tempo per confermare" className="text-3xl font-semibold text-warning-soft-foreground tabular-nums">
              {formatCountdown(left)}
            </span>
            <Button variant="primary" isPending={confirm.isPending} onPress={onPress}>
              {({ isPending }) => (
                <>
                  {isPending && <Spinner size="sm" color="current" />}
                  Tutto ok, mantieni
                </>
              )}
            </Button>
          </>
        ) : (
          <span className="flex items-center gap-2 text-sm font-medium">
            <Spinner size="sm" color="current" />
            annullamento in corso…
          </span>
        )}
      </div>
    </Alert>
  );
}
