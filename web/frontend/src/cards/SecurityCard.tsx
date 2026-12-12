import { Alert, Chip, Skeleton, Table } from "@heroui/react";
import { useOverviewPart } from "../api/queries";
import type { SecurityStatus } from "../api/types";
import { BlockCard, Fact, Facts, PartView, SectionTitle } from "../components/Card";
import { RelativeTime } from "../components/RelativeTime";
import { StatusDot } from "../components/StatusDot";

function Network({ sec }: { sec: SecurityStatus }) {
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-labelledby="sicurezza-rete">
      <SectionTitle id="sicurezza-rete">Rete</SectionTitle>
      <Facts>
        <Fact label="IP LAN">{sec.lan_ip ?? <span className="text-muted">nessuno</span>}</Fact>
        <Fact label="IP Tailscale">{sec.tailscale_ip ?? <span className="text-muted">nessuno</span>}</Fact>
      </Facts>
      {sec.tailnet.length > 0 && (
        <ul className="flex flex-col gap-1.5 text-sm" aria-label="Dispositivi della tailnet">
          {sec.tailnet.map((p) => (
            <li key={p.ip} className="flex items-center gap-2">
              <StatusDot tone={p.online ? "success" : "default"} />
              <span className="min-w-0 truncate font-medium">{p.name}</span>
              <span className="text-xs text-muted">{p.os}</span>
              <span className="ms-auto text-xs text-muted">
                {p.online ? (
                  "online"
                ) : p.last_seen ? (
                  <RelativeTime ms={Date.parse(p.last_seen)} prefix="offline, visto" />
                ) : (
                  "offline"
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Access({ sec }: { sec: SecurityStatus }) {
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-labelledby="sicurezza-accessi">
      <SectionTitle id="sicurezza-accessi">Accessi</SectionTitle>
      <Facts>
        <Fact label="SSH falliti (24 h)">
          <Chip size="sm" variant="soft" color={sec.ssh_failed_24h > 0 ? "warning" : "success"}>
            {sec.ssh_failed_24h}
          </Chip>
        </Fact>
        <Fact label="Collegati ora">
          {sec.sessions.length === 0 ? (
            <span className="text-muted">nessuno</span>
          ) : (
            <ul className="flex flex-wrap justify-end gap-1" aria-label="Collegati ora">
              {sec.sessions.map((s) => (
                <li key={`${s.user}-${s.tty}`}>
                  <Chip size="sm" variant="soft">
                    {s.user}
                    {" "}· {s.source ?? s.tty}
                  </Chip>
                </li>
              ))}
            </ul>
          )}
        </Fact>
        <Fact label="Utenti con privilegi">
          {sec.privileged_users.map((u) => (
            <Chip key={u} size="sm" variant="soft">
              {u}
            </Chip>
          ))}
        </Fact>
      </Facts>
      {sec.ssh_new_ips.length > 0 && (
        <Alert status="danger" className="py-2">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>Accesso SSH da IP mai visti</Alert.Title>
            <Alert.Description>{sec.ssh_new_ips.join(", ")}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}
    </section>
  );
}

/** Da dove arriva un indirizzo: LAN (192.168.0.0/16), Tailscale (100.64.0.0/10, fd7a:115c:a1e0::/48), altrimenti internet. */
export function ipOrigin(ip: string): "LAN" | "Tailscale" | "internet" {
  if (ip.toLowerCase().startsWith("fd7a:115c:a1e0:")) return "Tailscale";
  const parts = ip.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) return "internet";
  const [a, b] = parts.map(Number) as [number, number];
  if (a === 192 && b === 168) return "LAN";
  if (a === 100 && b >= 64 && b <= 127) return "Tailscale";
  return "internet";
}

/** Accessi SSH come linea del tempo: ora a sinistra, pallino (riuscito/fallito), chi e cosa, IP e provenienza. */
function SshLog({ sec }: { sec: SecurityStatus }) {
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-labelledby="sicurezza-ssh">
      <SectionTitle id="sicurezza-ssh">Ultimi accessi SSH</SectionTitle>
      {sec.ssh_recent.length === 0 ? (
        <p className="text-sm text-muted">Nessun accesso SSH recente.</p>
      ) : (
        <ol aria-label="Ultimi accessi SSH" className="relative flex flex-col gap-4">
          <span aria-hidden="true" className="absolute top-2 bottom-2 left-[7rem] w-px -translate-x-1/2 bg-separator" />
          {sec.ssh_recent.map((e, i) => (
            <li key={`${i}-${e.ts}-${e.source_ip}-${e.user}`} className="relative flex items-start gap-3">
              <span className="w-24 shrink-0 pt-px text-end text-xs text-muted">
                <RelativeTime ms={e.ts * 1000} plain />
              </span>
              <StatusDot tone={e.ok ? "success" : "warning"} className="mt-1.5 rounded-full ring-4 ring-surface" />
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="truncate text-sm">
                  <span className="font-medium">{e.user}</span> {e.ok ? "è entrato" : "ha fallito l'accesso"}
                </p>
                <p className="truncate text-xs text-muted tabular-nums">
                  {e.source_ip} · {ipOrigin(e.source_ip)}
                </p>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Listening({ sec }: { sec: SecurityStatus }) {
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-labelledby="sicurezza-porte">
      <SectionTitle id="sicurezza-porte">Porte in ascolto</SectionTitle>
      <Table variant="secondary" className="table-root--compact">
        <Table.ScrollContainer>
          <Table.Content aria-label="Porte in ascolto" className="min-w-0">
            <Table.Header>
              <Table.Column isRowHeader className="w-24">Porta</Table.Column>
              <Table.Column>Indirizzo</Table.Column>
              <Table.Column>Processo</Table.Column>
            </Table.Header>
            <Table.Body renderEmptyState={() => <p className="py-2 text-sm text-muted">Nessuna porta in ascolto.</p>}>
              {sec.listening.map((l) => (
                <Table.Row key={`${l.proto}-${l.address}-${l.port}`} id={`${l.proto}-${l.address}-${l.port}`}>
                  <Table.Cell className="font-medium tabular-nums">
                    {l.port}/{l.proto}
                  </Table.Cell>
                  <Table.Cell className="tabular-nums">{l.address}</Table.Cell>
                  <Table.Cell className="text-muted">{l.process ?? "sconosciuto"}</Table.Cell>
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
  <div className="grid gap-6 md:grid-cols-2">
    {[0, 1].map((col) => (
      <div key={col} className="flex flex-col gap-3">
        <Skeleton className="h-3 w-24 rounded-2xl" />
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex justify-between gap-4">
            <Skeleton className="h-4 w-24 rounded-2xl" />
            <Skeleton className="h-4 w-28 rounded-2xl" />
          </div>
        ))}
      </div>
    ))}
  </div>
);

export function SecurityCard({ className }: { className?: string }) {
  const part = useOverviewPart("security");
  return (
    <BlockCard block="sicurezza" title="Sicurezza e rete" busy={part.kind === "loading"} className={className}>
      <PartView part={part} skeleton={skeleton}>
        {(sec) => (
          <>
            {sec.errors.length > 0 && (
              <Alert status="warning" className="py-2">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Title>Alcune informazioni mancano</Alert.Title>
                  <Alert.Description>{sec.errors.join("; ")}</Alert.Description>
                </Alert.Content>
              </Alert>
            )}
            {/* due colonne indipendenti: sotto "Accessi" (spesso corto) segue subito la linea del tempo */}
            <div className="grid items-start gap-x-10 gap-y-8 md:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-8">
                <Access sec={sec} />
                <SshLog sec={sec} />
              </div>
              <div className="flex min-w-0 flex-col gap-8">
                <Network sec={sec} />
                <Listening sec={sec} />
              </div>
            </div>
          </>
        )}
      </PartView>
    </BlockCard>
  );
}
