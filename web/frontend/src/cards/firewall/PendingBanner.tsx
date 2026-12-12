import { Alert, Button, Spinner } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { overviewKey, useApiMutation } from "../../api/queries";
import type { ActionResult, FirewallPending, Overview } from "../../api/types";
import { showActionError } from "../../components/ActionResult";
import { useNow } from "../../components/RelativeTime";
import { formatCountdown } from "../../format";

export const PENDING_TITLE = "Modifica del firewall da confermare";
export const PENDING_TITLE_ID = "firewall-pending-title";
/** Secondi rimasti a cui si avvisa chi usa un lettore di schermo (mai a ogni secondo). */
export const ANNOUNCE_AT = [60, 30, 10] as const;

/**
 * Dopo conferma o annullamento riusciti della modifica `auditId`. `useApiMutation` rilegge la
 * panoramica prima di arrivare qui: se la rilettura è arrivata la cache è già giusta e non si
 * tocca. Se no (rete, agente occupato) la cache mostra ancora quella modifica in attesa: si
 * toglie, e con lei `last_change`, che è l'esito di una modifica precedente e si vedrebbe al
 * posto di quello vero. Una modifica in attesa diversa (nata da un altro dispositivo) resta.
 */
export function clearPending(auditId: number) {
  return (old: Overview | undefined): Overview | undefined => {
    const fw = old?.firewall;
    if (!old || !fw || "error" in fw || fw.pending?.audit_id !== auditId) return old;
    return { ...old, firewall: { ...fw, pending: null, last_change: null }, todo: old.todo.filter((t) => t.id !== "firewall-pending") };
  };
}

interface PendingBannerProps {
  pending: FirewallPending;
  receivedAt: number;
  /** Messaggio per la regione live cortese del blocco (`role="status"`). */
  announce: (text: string) => void;
  /** Vero dopo un apply riuscito da qui: il fuoco va sul titolo del banner, una volta sola. */
  focusOnMount: boolean;
  /** Il fuoco è stato spostato: chi l'ha chiesto lo rimette a falso (un banner nato da un altro dispositivo non lo ruba). */
  onFocused: () => void;
}

/**
 * Modifica del firewall in attesa: descrizione, conto alla rovescia grande, "Tutto ok,
 * mantieni" e "Annulla ora". Nessuna seconda domanda per nessuno dei due: sono le strade
 * sicure. Un solo invio alla volta (ref + pulsanti disabilitati finché una risposta manca).
 *
 * Scadenza = arrivo della risposta (`receivedAt`, orologio del browser) + `seconds_left`: mai
 * l'orologio della Pi. A zero "annullamento in corso…" finché il prossimo aggiornamento non
 * porta l'esito (`last_change`, mostrato da `FirewallCard`).
 *
 * Non è una regione live: il numero cambia ogni secondo (`role="timer"` non viene letto);
 * gli annunci passano da `announce`, solo a 60, 30 e 10 s.
 */
export function PendingBanner({ pending, receivedAt, announce, focusOnMount, onFocused }: PendingBannerProps) {
  const now = useNow(1_000);
  const left = Math.ceil((receivedAt + pending.seconds_left * 1000 - now) / 1000);
  const client = useQueryClient();
  const confirm = useApiMutation<ActionResult>("/actions/firewall/confirm");
  const revert = useApiMutation<ActionResult>("/actions/firewall/revert");
  const busy = confirm.isPending || revert.isPending;
  // un doppio clic, o l'altro pulsante prima della risposta, non manda una seconda richiesta
  const sent = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!focusOnMount) return;
    heading.current?.focus();
    onFocused();
  }, [focusOnMount, onFocused]);

  // annunci quando si attraversa una soglia mentre il banner è visibile
  const prevLeft = useRef(left);
  useEffect(() => {
    const prev = prevLeft.current;
    prevLeft.current = left;
    const crossed = ANNOUNCE_AT.find((t) => prev > t && left <= t && left > 0);
    if (crossed !== undefined) announce(`Restano ${crossed} secondi per confermare la modifica del firewall.`);
  }, [left, announce]);

  const run = (mutation: typeof confirm, failTitle: string) => {
    if (sent.current) return;
    sent.current = true;
    const auditId = pending.audit_id;
    mutation.mutate(
      {},
      {
        onSuccess: (result) => {
          client.setQueryData<Overview>(overviewKey, clearPending(auditId));
          announce(result.message);
        },
        onError: (err) => {
          sent.current = false;
          showActionError(failTitle, err);
        },
      },
    );
  };

  return (
    <Alert status="warning" role="region" aria-labelledby={PENDING_TITLE_ID} className="items-center gap-4 border border-warning/40 max-lg:flex-wrap">
      <Alert.Indicator />
      <Alert.Content className="min-w-0 flex-1 basis-0 gap-1">
        <Alert.Title
          id={PENDING_TITLE_ID}
          ref={heading}
          tabIndex={-1}
          render={(props) => <h3 {...props} />}
          className="rounded-sm outline-none focus-visible:focus-ring"
        >
          {PENDING_TITLE}
        </Alert.Title>
        <Alert.Description className="font-medium text-foreground">{pending.description}</Alert.Description>
        <Alert.Description>
          Se la dashboard e SSH funzionano ancora, conferma. Se qualcosa non va, annulla ora o non fare niente: allo scadere la modifica si annulla da sola.
        </Alert.Description>
      </Alert.Content>
      {/* sotto lg conto e pulsanti vanno a capo, allineati al testo: il testo resta largo */}
      <div className="flex shrink-0 flex-wrap items-center gap-3 self-center max-lg:basis-full max-lg:ps-9">
        {left > 0 ? (
          <>
            <span role="timer" aria-label="Tempo per confermare" className="me-1 text-3xl font-semibold text-warning-soft-foreground tabular-nums">
              {formatCountdown(left)}
            </span>
            <Button variant="secondary" isDisabled={busy} isPending={revert.isPending} onPress={() => run(revert, "Modifica non annullata")}>
              {({ isPending }) => (
                <>
                  {isPending && <Spinner size="sm" color="current" />}
                  Annulla ora
                </>
              )}
            </Button>
            <Button variant="primary" isDisabled={busy} isPending={confirm.isPending} onPress={() => run(confirm, "Modifica non confermata")}>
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
