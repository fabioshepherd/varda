import { Alert, Button, Chip, CloseButton, Skeleton, Spinner, Table, Tooltip } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { overviewKey, useApiMutation, useOverview, useOverviewPart, useSettings } from "../api/queries";
import type { ActionResult, DockerBypass, FirewallLastChange, Overview, UfwRule } from "../api/types";
import { showActionError, showResult } from "../components/ActionResult";
import { BlockCard, PartView, SectionTitle } from "../components/Card";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DisabledReason } from "../components/JobLog";
import { useAnnouncer } from "../components/useAnnouncer";
import { formatClock, formatWindow } from "../format";
import { PendingBanner } from "./firewall/PendingBanner";
import { RuleDialog, type RuleTarget } from "./firewall/RuleDialog";
import { canDelete, ruleSummary } from "./firewall/ruleSpec";

const ACTION: Record<string, { label: string; color: "default" | "danger" | "warning" }> = {
  ALLOW: { label: "consenti", color: "default" },
  DENY: { label: "nega", color: "danger" },
  REJECT: { label: "rifiuta", color: "danger" },
  LIMIT: { label: "limita", color: "warning" },
};

function LockMark() {
  return (
    <Tooltip delay={300}>
      <Tooltip.Trigger className="inline-flex rounded-sm outline-none focus-visible:focus-ring">
        <span role="img" aria-label="regola bloccata">
          🔒
        </span>
      </Tooltip.Trigger>
      <Tooltip.Content>Regola che garantisce l'accesso: non si può modificare dalla dashboard</Tooltip.Content>
    </Tooltip>
  );
}

/** "Anywhere (v6)" → "ovunque": la famiglia IP è già nel chip "IPv6". */
function sourceText(source: string): string {
  const s = source.replace(/\s*\(v6\)$/, "");
  return s === "Anywhere" ? "ovunque" : s;
}

/** Chiave per contenuto: i numeri di ufw cambiano quando si aggiunge o toglie una regola. */
function ruleKey(r: UfwRule): string {
  return [r.action, r.direction, r.to, r.source, r.interface ?? "", r.v6 ? "v6" : "v4", r.comment ?? ""].join("|");
}

/** Motivo per cui non si può cambiare niente mentre una modifica aspetta conferma. */
export const PENDING_REASON = "c'è già una modifica in attesa di conferma";
/** "Ho controllato ufw" con una modifica in attesa: l'agente risponderebbe 409. */
export const ACK_PENDING_REASON = "prima conferma o annulla la modifica in attesa";

function RulesTable({
  rules,
  busyReason,
  onDelete,
}: {
  rules: UfwRule[];
  busyReason: string | null;
  /** `opener`: il pulsante premuto, per ridargli il fuoco quando la finestra si chiude. */
  onDelete: (rule: UfwRule, opener: Element) => void;
}) {
  return (
    <Table variant="secondary" className="table-root--compact">
      <Table.ScrollContainer>
        <Table.Content aria-label="Regole ufw" className="min-w-0">
          <Table.Header>
            <Table.Column className="w-10">#</Table.Column>
            <Table.Column isRowHeader>Porta</Table.Column>
            <Table.Column>Da</Table.Column>
            <Table.Column className="w-20">
              <span className="sr-only">Azioni</span>
            </Table.Column>
          </Table.Header>
          <Table.Body renderEmptyState={() => <p className="py-2 text-sm text-muted">Nessuna regola.</p>}>
            {rules.map((r) => {
              const action = ACTION[r.action] ?? { label: r.action.toLowerCase(), color: "default" as const };
              return (
                <Table.Row key={ruleKey(r)} id={ruleKey(r)}>
                  <Table.Cell className="whitespace-nowrap text-muted tabular-nums">{r.number}</Table.Cell>
                  <Table.Cell>
                    <span className="flex flex-wrap items-center gap-1">
                      <span className="font-medium tabular-nums">{r.proto ? `${r.port}/${r.proto}` : r.port}</span>
                      {r.interface && (
                        <Chip size="sm" variant="soft">
                          {r.interface}
                        </Chip>
                      )}
                      {r.v6 && (
                        <Chip size="sm" variant="soft">
                          IPv6
                        </Chip>
                      )}
                      {r.action !== "ALLOW" && (
                        <Chip size="sm" variant="soft" color={action.color}>
                          {action.label}
                        </Chip>
                      )}
                    </span>
                  </Table.Cell>
                  <Table.Cell className="tabular-nums">{sourceText(r.source)}</Table.Cell>
                  <Table.Cell className="text-end">
                    {r.locked ? (
                      <LockMark />
                    ) : canDelete(r) ? (
                      <DisabledReason reason={busyReason}>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="-my-1.5 h-7 text-foreground/70 data-[hovered=true]:text-danger data-[disabled=true]:text-muted data-[disabled=true]:opacity-40"
                          aria-label={`Elimina ${ruleSummary(r)}`}
                          isDisabled={busyReason !== null}
                          onPress={(e) => onDelete(r, e.target)}
                        >
                          Elimina
                        </Button>
                      </DisabledReason>
                    ) : null}
                  </Table.Cell>
                </Table.Row>
              );
            })}
          </Table.Body>
        </Table.Content>
      </Table.ScrollContainer>
    </Table>
  );
}

interface BypassGroup {
  key: string;
  container: string;
  port: string;
  addresses: string[];
}

/** Una riga per container e porta: IPv4 e IPv6 dello stesso binding insieme. */
function groupBypass(items: DockerBypass[]): BypassGroup[] {
  const groups = new Map<string, BypassGroup>();
  for (const { container, port } of items) {
    const portText = `${port.host_port}/${port.proto}`;
    const key = `${container} ${portText}`;
    const group = groups.get(key) ?? { key, container, port: portText, addresses: [] };
    group.addresses.push(port.host_ip);
    groups.set(key, group);
  }
  return [...groups.values()];
}

const BYPASS_TITLE = "Porte dei container (non governate da ufw)";

function BypassTable({ items }: { items: DockerBypass[] }) {
  return (
    <section className="flex min-w-0 flex-col gap-2" aria-labelledby="firewall-bypass">
      <SectionTitle id="firewall-bypass">{BYPASS_TITLE}</SectionTitle>
      <p className="min-h-8 text-xs text-muted">Docker le apre scrivendo direttamente in iptables: le regole ufw non le filtrano.</p>
      <Table variant="secondary" className="table-root--compact">
        <Table.ScrollContainer>
          <Table.Content aria-label={BYPASS_TITLE} className="min-w-0">
            <Table.Header>
              <Table.Column isRowHeader>Container</Table.Column>
              <Table.Column className="w-24">Porta</Table.Column>
              <Table.Column className="w-24">Indirizzi</Table.Column>
            </Table.Header>
            <Table.Body renderEmptyState={() => <p className="py-2 text-sm text-muted">Nessuna porta esposta da Docker.</p>}>
              {groupBypass(items).map((g) => (
                <Table.Row key={g.key} id={g.key}>
                  <Table.Cell className="font-medium">{g.container}</Table.Cell>
                  <Table.Cell className="tabular-nums">{g.port}</Table.Cell>
                  <Table.Cell className="text-muted">{g.addresses.join(", ")}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
      </Table>
    </section>
  );
}

const skeleton = (
  <>
    {[0, 1, 2, 3, 4].map((i) => (
      <div key={i} className="flex items-center gap-3">
        <Skeleton className="h-4 w-4 rounded-2xl" />
        <Skeleton className="h-4 flex-1 rounded-2xl" />
        <Skeleton className="h-4 w-20 rounded-2xl" />
      </div>
    ))}
  </>
);

/** Avvisi dell'esito più vecchi di così non si mostrano (orologio della Pi: `at` e `generated_at`). */
const NOTICE_MAX_AGE_S = 24 * 3600;
/** `at` dell'ultimo esito chiuso dall'utente, per non riproporlo (anche dopo una ricarica). */
export const DISMISSED_KEY = "pokedex.firewall.lastChangeDismissed";

function readDismissed(): number {
  try {
    const v = Number(localStorage.getItem(DISMISSED_KEY));
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0; // localStorage non disponibile: si mostra di nuovo, niente di grave
  }
}

type NormalOutcome = Exclude<FirewallLastChange["outcome"], "errore">;

const OUTCOME: Record<NormalOutcome, { title: string; text: string; status: "success" | "accent" }> = {
  confermata: { title: "Modifica confermata", text: "Resta applicata.", status: "success" },
  annullata_auto: {
    title: "Modifica annullata automaticamente",
    // vero per ogni percorso dell'agente: timer, riconciliazione, ripresa all'avvio
    text: "Annullata automaticamente (tempo scaduto o riavvio dell'agente): le regole sono tornate come prima.",
    status: "accent",
  },
  annullata_a_mano: { title: "Modifica annullata", text: "Annullata dalla dashboard: le regole sono tornate come prima.", status: "accent" },
  verificata_a_mano: {
    title: "Controllo di ufw registrato",
    text: "Hai dichiarato di aver controllato a mano le regole ufw: l'avviso di errore è chiuso.",
    status: "accent",
  },
};

/**
 * Esito dell'ultima modifica, detto dall'agente (`firewall.last_change`), quindi valido da
 * qualsiasi scheda, dopo una ricarica o da un altro dispositivo. Si vede se non c'è una
 * modifica in attesa, se è di meno di 24 h e se non è già stato chiuso.
 */
function LastChangeNotice({ last, generatedAt }: { last: FirewallLastChange & { outcome: NormalOutcome }; generatedAt: number }) {
  const [dismissed, setDismissed] = useState(readDismissed);
  if (last.at <= dismissed || generatedAt - last.at > NOTICE_MAX_AGE_S) return null;
  const o = OUTCOME[last.outcome];
  const dismiss = () => {
    try {
      localStorage.setItem(DISMISSED_KEY, String(last.at));
    } catch {
      // resta chiuso fino alla ricarica
    }
    setDismissed(last.at);
  };
  return (
    <Alert status={o.status} role="region" aria-label={o.title}>
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{o.title}</Alert.Title>
        <Alert.Description>{last.description}</Alert.Description>
        <Alert.Description>
          {o.text} <span className="tabular-nums">Alle {formatClock(last.at * 1000)}.</span>
        </Alert.Description>
      </Alert.Content>
      <CloseButton aria-label="Chiudi l'avviso" onPress={dismiss} />
    </Alert>
  );
}

export const ERROR_TITLE = "Annullamento non riuscito: controllare ufw";
export const ACK_TEXT = "Confermi di aver controllato a mano le regole ufw sulla Pi? L'avviso sparirà; la dashboard non verifica le regole al posto tuo.";

/**
 * Dopo "Ho controllato ufw" riuscito: se la rilettura della panoramica non è arrivata, la cache
 * mostrerebbe ancora l'errore. Si toglie solo quello (con la sua voce "Da fare").
 */
function clearError(old: Overview | undefined): Overview | undefined {
  const fw = old?.firewall;
  if (!old || !fw || "error" in fw || fw.last_change?.outcome !== "errore") return old;
  return { ...old, firewall: { ...fw, last_change: null }, todo: old.todo.filter((t) => t.id !== "firewall-error") };
}

/**
 * L'agente non ha potuto ripristinare le regole (copia mancante o non valida, R26): la modifica
 * potrebbe essere ancora attiva. Avviso rosso, senza limite di età finché è l'ultimo esito.
 * Non si chiude con la ×: solo con "Ho controllato ufw" (conferma, poi l'agente registra
 * `verificata_a_mano` senza toccare le regole) o con un esito più recente.
 */
function RevertErrorNotice({ last, hasPending }: { last: FirewallLastChange; hasPending: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const client = useQueryClient();
  const ack = useApiMutation<ActionResult>("/actions/firewall/ack-error");
  const acknowledge = () =>
    ack.mutate(
      {},
      {
        onSuccess: (result) => {
          client.setQueryData<Overview>(overviewKey, clearError);
          showResult(result);
        },
        onError: (err) => showActionError("Avviso non chiuso", err),
      },
    );
  return (
    <Alert status="danger" role="region" aria-label={ERROR_TITLE} className="border border-danger/40">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{ERROR_TITLE}</Alert.Title>
        <Alert.Description className="font-medium text-foreground">{last.description}</Alert.Description>
        <Alert.Description>
          Le regole potrebbero non essere tornate come prima: controlla con <code className="font-mono">sudo ufw status numbered</code> sulla Pi.{" "}
          <span className="tabular-nums">Alle {formatClock(last.at * 1000)}.</span>
        </Alert.Description>
      </Alert.Content>
      <div className="flex shrink-0 items-center self-center">
        <DisabledReason reason={hasPending ? ACK_PENDING_REASON : null}>
          <Button size="sm" variant="secondary" isDisabled={hasPending} isPending={ack.isPending} onPress={() => setConfirming(true)}>
            {({ isPending }) => (
              <>
                {isPending && <Spinner size="sm" color="current" />}
                Ho controllato ufw
              </>
            )}
          </Button>
        </DisabledReason>
      </div>
      <ConfirmDialog isOpen={confirming} onOpenChange={setConfirming} title="Chiudere l'avviso del firewall?" confirmLabel="Ho controllato" tone="danger" onConfirm={acknowledge}>
        <p>{ACK_TEXT}</p>
      </ConfirmDialog>
    </Alert>
  );
}

function isNormal(last: FirewallLastChange): last is FirewallLastChange & { outcome: NormalOutcome } {
  return last.outcome !== "errore";
}

export function FirewallCard({ className }: { className?: string }) {
  const part = useOverviewPart("firewall");
  const overview = useOverview();
  const rollbackS = useSettings()?.fw_rollback_seconds;
  const receivedAt = overview.dataUpdatedAt;
  const [target, setTarget] = useState<RuleTarget | null>(null);
  const { text: announcement, announce } = useAnnouncer();
  const [focusBanner, setFocusBanner] = useState(false);
  const focusRequestedAt = useRef(0);
  /*
   * "Elimina" sta in una cella della tabella (griglia di React Aria): chiusa la finestra, il
   * fuoco ripristinato finirebbe sulla cella, non sul pulsante. Lo si rimette sul pulsante, salvo
   * dopo un'applicazione riuscita (lì il fuoco va al banner).
   */
  const deleteOpener = useRef<HTMLElement | null>(null);
  const focused = useCallback(() => setFocusBanner(false), []);
  const pending = part.kind === "ready" ? part.value.pending : undefined;
  const busyReason = pending ? PENDING_REASON : null;
  // il banner chiesto dopo apply non è comparso nemmeno col prossimo aggiornamento: si rinuncia,
  // così un banner nato più tardi (da un altro dispositivo) non ruba il fuoco
  useEffect(() => {
    if (focusBanner && !pending && receivedAt > focusRequestedAt.current) setFocusBanner(false);
  }, [focusBanner, pending, receivedAt]);

  return (
    <BlockCard
      block="firewall"
      title="Firewall"
      className={className}
      busy={part.kind === "loading"}
      description={
        part.kind === "ready" ? (
          part.value.active ? (
            <Chip size="sm" variant="soft" color="success">
              ufw attivo
            </Chip>
          ) : (
            <Chip size="sm" variant="soft" color="danger">
              ufw non attivo
            </Chip>
          )
        ) : undefined
      }
    >
      {/* sempre montata: una regione live inserita insieme al testo spesso non viene letta */}
      <div role="status" aria-live="polite" aria-label="Avvisi del firewall" className="sr-only">
        {announcement}
      </div>
      <PartView part={part} skeleton={skeleton}>
        {(fw) => (
          <>
            {fw.last_change && !isNormal(fw.last_change) && <RevertErrorNotice last={fw.last_change} hasPending={fw.pending != null} />}
            {fw.pending && <PendingBanner pending={fw.pending} receivedAt={receivedAt} announce={announce} focusOnMount={focusBanner} onFocused={focused} />}
            {!fw.pending && fw.last_change && isNormal(fw.last_change) && (
              <LastChangeNotice key={fw.last_change.at} last={fw.last_change} generatedAt={overview.data?.generated_at ?? 0} />
            )}
            <div className="grid items-start gap-10 lg:grid-cols-[3fr_2fr]">
              <section className="flex min-w-0 flex-col gap-2" aria-labelledby="firewall-regole">
                <div className="flex items-center justify-between gap-3">
                  <SectionTitle id="firewall-regole">Regole ufw</SectionTitle>
                  <DisabledReason reason={busyReason}>
                    <Button size="sm" variant="secondary" isDisabled={busyReason !== null} onPress={() => setTarget({ op: "add" })}>
                      Nuova regola
                    </Button>
                  </DisabledReason>
                </div>
                <p className="min-h-8 text-xs text-muted">
                  In ordine di valutazione: vale la prima che corrisponde. Il lucchetto segna le regole che garantiscono l'accesso. Ogni modifica si annulla da sola se non la confermi {rollbackS === undefined ? "in tempo" : `entro ${formatWindow(rollbackS)}`}.
                </p>
                <RulesTable
                  rules={fw.rules}
                  busyReason={busyReason}
                  onDelete={(rule, opener) => {
                    deleteOpener.current = opener instanceof HTMLElement ? opener : null;
                    setTarget({ op: "delete", rule });
                  }}
                />
              </section>
              <BypassTable items={fw.docker_bypass} />
            </div>
          </>
        )}
      </PartView>
      <RuleDialog
        target={target}
        onClose={() => {
          setTarget(null);
          // dopo il ripristino del fuoco della finestra (che porterebbe alla cella)
          window.setTimeout(() => {
            const opener = deleteOpener.current;
            deleteOpener.current = null;
            if (opener?.isConnected) opener.focus();
          }, 0);
        }}
        onApplied={() => {
          deleteOpener.current = null;
          announce(rollbackS === undefined ? "Modifica applicata: conferma in tempo" : `Modifica applicata: conferma entro ${formatWindow(rollbackS)}`);
          focusRequestedAt.current = Date.now();
          setFocusBanner(true);
        }}
      />
    </BlockCard>
  );
}
