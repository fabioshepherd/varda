import { Chip, Skeleton, Table } from "@heroui/react";
import { useOverviewPart } from "../api/queries";
import type { Container } from "../api/types";
import { BlockCard, PartView } from "../components/Card";
import { StatusDot, type Tone } from "../components/StatusDot";

const STATE_IT: Record<Container["state"], string> = {
  running: "avviato",
  exited: "fermo",
  restarting: "in riavvio",
  paused: "in pausa",
  created: "creato",
  dead: "morto",
  removing: "in rimozione",
  unknown: "sconosciuto",
};

/** Stato mostrato: l'healthcheck conta più dello stato del processo. */
export function containerStatus(c: Container): { label: string; tone: Tone; rank: number } {
  if (c.health === "unhealthy") return { label: "non sano", tone: "danger", rank: 0 };
  if (c.state === "dead" || c.state === "exited") return { label: STATE_IT[c.state], tone: "danger", rank: 1 };
  if (c.state === "unknown") return { label: c.raw_state, tone: "warning", rank: 2 };
  if (c.state !== "running") return { label: STATE_IT[c.state], tone: "warning", rank: 2 };
  if (c.health === "starting") return { label: "avvio in corso", tone: "warning", rank: 3 };
  if (c.health === "healthy") return { label: "sano", tone: "success", rank: 4 };
  return { label: "avviato", tone: "success", rank: 4 };
}

const CHIP_COLOR: Record<Tone, "success" | "warning" | "danger" | "default"> = {
  success: "success",
  warning: "warning",
  danger: "danger",
  default: "default",
};

const skeleton = (
  <>
    {[0, 1, 2, 3, 4].map((i) => (
      <div key={i} className="flex items-center gap-3">
        <Skeleton className="size-2 rounded-full" />
        <Skeleton className="h-4 flex-1 rounded" />
        <Skeleton className="h-5 w-16 rounded-2xl" />
      </div>
    ))}
  </>
);

function Summary({ containers }: { containers: Container[] }) {
  const running = containers.filter((c) => c.state === "running").length;
  return (
    <>
      {running} su {containers.length} avviati
    </>
  );
}

export function ContainersCard() {
  const part = useOverviewPart("containers");
  return (
    <BlockCard
      block="container"
      title="Container"
      busy={part.kind === "loading"}
      description={part.kind === "ready" && part.value.length > 0 ? <Summary containers={part.value} /> : undefined}
    >
      <PartView part={part} skeleton={skeleton} isEmpty={(cs) => cs.length === 0} empty="Nessun container.">
        {(containers) => {
          const rows = containers
            .map((c) => ({ c, status: containerStatus(c) }))
            .sort((a, b) => a.status.rank - b.status.rank || a.c.name.localeCompare(b.c.name));
          return (
            <Table variant="secondary" className="table-root--compact">
              <Table.ScrollContainer>
                <Table.Content aria-label="Container" className="min-w-0">
                  <Table.Header>
                    <Table.Column isRowHeader>Nome</Table.Column>
                    <Table.Column className="w-28 text-end">Stato</Table.Column>
                  </Table.Header>
                  <Table.Body>
                    {rows.map(({ c, status }) => (
                      <Table.Row key={c.name} id={c.name}>
                        <Table.Cell>
                          <div className="flex min-w-0 items-center gap-2">
                            <StatusDot tone={status.tone} />
                            <div className="flex min-w-0 flex-col">
                              <span className="truncate font-medium">{c.name}</span>
                              <span className="truncate text-xs text-muted">{c.image}</span>
                            </div>
                          </div>
                        </Table.Cell>
                        <Table.Cell className="text-end">
                          <Chip size="sm" variant="soft" color={CHIP_COLOR[status.tone]}>
                            {status.label}
                          </Chip>
                        </Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table.Content>
              </Table.ScrollContainer>
            </Table>
          );
        }}
      </PartView>
    </BlockCard>
  );
}
