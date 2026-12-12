import { Alert, Chip, Skeleton, Table, Tooltip } from "@heroui/react";
import { useOverview, useOverviewPart } from "../api/queries";
import type { DockerBypass, FirewallStatus, UfwRule } from "../api/types";
import { BlockCard, PartView, SectionTitle } from "../components/Card";
import { useNow } from "../components/RelativeTime";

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
      <Tooltip.Content>Regola bloccata: tiene aperto l'accesso SSH o la dashboard, non si può togliere da qui.</Tooltip.Content>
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

type Pending = NonNullable<FirewallStatus["pending"]>;

/**
 * Conto alla rovescia dal vivo: scadenza = arrivo della risposta (`dataUpdatedAt`, orologio del
 * browser) + `seconds_left`. Non usa l'orologio della Pi, che può differire da quello del
 * browser. Aggiornato ogni secondo; a zero non mostra numeri vecchi.
 */
function PendingAlert({ pending, receivedAt }: { pending: Pending; receivedAt: number }) {
  const now = useNow(1_000);
  const deadlineMs = receivedAt + pending.seconds_left * 1000;
  const left = Math.ceil((deadlineMs - now) / 1000);
  return (
    <Alert status="danger">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>Modifica in attesa di conferma</Alert.Title>
        <Alert.Description>
          {pending.description}: {left > 0 ? `annullamento automatico tra ${left} s.` : "annullamento in corso…"}
        </Alert.Description>
      </Alert.Content>
    </Alert>
  );
}

function RulesTable({ rules }: { rules: UfwRule[] }) {
  return (
    <Table variant="secondary" className="table-root--compact">
      <Table.ScrollContainer>
        <Table.Content aria-label="Regole ufw" className="min-w-0">
          <Table.Header>
            <Table.Column className="w-8">#</Table.Column>
            <Table.Column isRowHeader>Porta</Table.Column>
            <Table.Column>Da</Table.Column>
            <Table.Column className="w-9">
              <span className="sr-only">Bloccata</span>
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
                  <Table.Cell>{r.locked ? <LockMark /> : null}</Table.Cell>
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

export function FirewallCard({ className }: { className?: string }) {
  const part = useOverviewPart("firewall");
  const receivedAt = useOverview().dataUpdatedAt;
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
            {fw.pending && <PendingAlert pending={fw.pending} receivedAt={receivedAt} />}
            <div className="grid items-start gap-10 lg:grid-cols-[3fr_2fr]">
              <section className="flex min-w-0 flex-col gap-2" aria-labelledby="firewall-regole">
                <SectionTitle id="firewall-regole">Regole ufw</SectionTitle>
                <p className="min-h-8 text-xs text-muted">In ordine di valutazione: vale la prima che corrisponde. Il lucchetto segna le regole che non si possono togliere.</p>
                <RulesTable rules={fw.rules} />
              </section>
              <BypassTable items={fw.docker_bypass} />
            </div>
          </>
        )}
      </PartView>
    </BlockCard>
  );
}
