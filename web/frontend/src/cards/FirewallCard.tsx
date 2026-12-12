import { Alert, Button, Chip, CloseButton, Skeleton, Table, Tooltip } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import { useOverview, useOverviewPart } from "../api/queries";
import type { DockerBypass, FirewallPending, UfwRule } from "../api/types";
import { BlockCard, PartView, SectionTitle } from "../components/Card";
import { DisabledReason } from "../components/JobLog";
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

function RulesTable({ rules, busyReason, onDelete }: { rules: UfwRule[]; busyReason: string | null; onDelete: (rule: UfwRule) => void }) {
  return (
    <Table variant="secondary" className="table-root--compact">
      <Table.ScrollContainer>
        <Table.Content aria-label="Regole ufw" className="min-w-0">
          <Table.Header>
            <Table.Column className="w-8">#</Table.Column>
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
                  <Table.Cell className="text-muted tabular-nums">{r.number}</Table.Cell>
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
                          className="-my-1.5 h-7 text-muted data-[hovered=true]:text-danger"
                          aria-label={`Elimina ${ruleSummary(r)}`}
                          isDisabled={busyReason !== null}
                          onPress={() => onDelete(r)}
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
        <Skeleton className="h-4 w-4 rounded" />
        <Skeleton className="h-4 flex-1 rounded" />
        <Skeleton className="h-4 w-20 rounded" />
      </div>
    ))}
  </>
);

/** Tolleranza sulla scadenza stimata nel browser (arrotondamenti, latenza della risposta). */
const EXPIRY_SLACK_MS = 2_000;

/**
 * "Modifica annullata automaticamente": la modifica in attesa è sparita dalla panoramica
 * senza una conferma da questa scheda, a tempo scaduto (stima del browser). Sparita prima
 * della scadenza = confermata altrove (o annullata dall'agente per un errore, che lo scrive
 * nel registro): nessun avviso, per non affermare cosa non si sa.
 */
function useExpiredNotice(pending: FirewallPending | null | undefined, receivedAt: number, confirmed: Set<number>) {
  const last = useRef<{ pending: FirewallPending; deadlineMs: number } | null>(null);
  const [expired, setExpired] = useState<string | null>(null);
  useEffect(() => {
    if (pending === undefined) return; // parte non disponibile: non si sa niente
    if (pending) {
      last.current = { pending, deadlineMs: receivedAt + pending.seconds_left * 1000 };
      setExpired(null);
      return;
    }
    const prev = last.current;
    last.current = null;
    if (prev && !confirmed.has(prev.pending.audit_id) && Date.now() >= prev.deadlineMs - EXPIRY_SLACK_MS) {
      setExpired(prev.pending.description);
    }
  }, [pending, receivedAt, confirmed]);
  return [expired, () => setExpired(null)] as const;
}

const EXPIRED_TITLE = "Modifica annullata automaticamente";

function ExpiredNotice({ description, onDismiss }: { description: string; onDismiss: () => void }) {
  return (
    <Alert status="accent" role="region" aria-label={EXPIRED_TITLE}>
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{EXPIRED_TITLE}</Alert.Title>
        <Alert.Description>{description}</Alert.Description>
        <Alert.Description>Non è arrivata la conferma entro 2 minuti: le regole sono tornate come prima.</Alert.Description>
      </Alert.Content>
      <CloseButton aria-label="Chiudi l'avviso" onPress={onDismiss} />
    </Alert>
  );
}

export function FirewallCard({ className }: { className?: string }) {
  const part = useOverviewPart("firewall");
  const receivedAt = useOverview().dataUpdatedAt;
  const [target, setTarget] = useState<RuleTarget | null>(null);
  // modifiche confermate da questa scheda (per audit_id): sparire dopo una conferma non è un annullamento
  const confirmed = useRef(new Set<number>()).current;
  const pending = part.kind === "ready" ? part.value.pending : undefined;
  const [expired, dismissExpired] = useExpiredNotice(pending, receivedAt, confirmed);
  const busyReason = pending ? PENDING_REASON : null;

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
      <PartView part={part} skeleton={skeleton}>
        {(fw) => (
          <>
            {fw.pending && <PendingBanner pending={fw.pending} receivedAt={receivedAt} onConfirmed={(id) => confirmed.add(id)} />}
            {!fw.pending && expired && <ExpiredNotice description={expired} onDismiss={dismissExpired} />}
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
                  In ordine di valutazione: vale la prima che corrisponde. Il lucchetto segna le regole che garantiscono l'accesso. Ogni modifica si annulla da sola se non la confermi entro 2 minuti.
                </p>
                <RulesTable rules={fw.rules} busyReason={busyReason} onDelete={(rule) => setTarget({ op: "delete", rule })} />
              </section>
              <BypassTable items={fw.docker_bypass} />
            </div>
          </>
        )}
      </PartView>
      <RuleDialog target={target} onClose={() => setTarget(null)} />
    </BlockCard>
  );
}
