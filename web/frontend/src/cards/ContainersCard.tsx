import { Chip, Skeleton, Tooltip } from "@heroui/react";
import { useOverviewPart } from "../api/queries";
import type { Container } from "../api/types";
import { BlockCard, PartView } from "../components/Card";
import { ShowMore } from "../components/ShowMore";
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

/** Un container è "ok" se gira e non ha un healthcheck fallito o in corso. */
function isOk(c: Container) {
  return containerStatus(c).tone === "success";
}

function ContainerRow({ c, updatable }: { c: Container; updatable: boolean }) {
  const status = containerStatus(c);
  const ok = status.tone === "success";
  return (
    <li className="flex min-h-9 items-center gap-3 py-1.5">
      <StatusDot tone={status.tone} />
      <Tooltip delay={400}>
        <Tooltip.Trigger className="min-w-0 rounded-sm outline-none focus-visible:focus-ring">
          <span className={ok ? "block truncate" : "block truncate font-medium"}>{c.name}</span>
        </Tooltip.Trigger>
        <Tooltip.Content>
          <p>{c.image}</p>
          <p>Docker: {c.status_text}</p>
          {c.project && <p>Progetto compose: {c.project}</p>}
        </Tooltip.Content>
      </Tooltip>
      <span className="ms-auto flex shrink-0 items-center gap-2">
        {updatable && (
          <Chip size="sm" variant="soft" color="accent">
            aggiornabile
          </Chip>
        )}
        {ok ? (
          <span className="sr-only">{status.label}</span>
        ) : (
          <Chip size="sm" variant="soft" color={CHIP_COLOR[status.tone]}>
            {status.label}
          </Chip>
        )}
        {/* Task 14: pulsanti "Riavvia" e "Aggiorna immagine" del singolo container */}
      </span>
    </li>
  );
}

const skeleton = (
  <>
    {[0, 1, 2, 3, 4, 5].map((i) => (
      <div key={i} className="flex items-center gap-3 py-1.5">
        <Skeleton className="size-2 rounded-full" />
        <Skeleton className="h-4 w-40 rounded" />
      </div>
    ))}
  </>
);

const CONTAINER_LIMIT = 8;

export function ContainersCard({ className }: { className?: string }) {
  const part = useOverviewPart("containers");
  const images = useOverviewPart("images");
  const updatable = new Set(
    images.kind === "ready" ? images.value.filter((i) => i.update_available && !i.error).map((i) => i.image) : [],
  );
  return (
    <BlockCard
      block="container"
      title="Container"
      className={className}
      busy={part.kind === "loading"}
      description={
        part.kind === "ready" && part.value.length > 0
          ? `${part.value.filter(isOk).length} su ${part.value.length} ok`
          : undefined
      }
    >
      <PartView part={part} skeleton={skeleton} isEmpty={(cs) => cs.length === 0} empty="Nessun container.">
        {(containers) => {
          const sorted = [...containers].sort(
            (a, b) => containerStatus(a).rank - containerStatus(b).rank || a.name.localeCompare(b.name),
          );
          return (
            <ShowMore
              items={sorted}
              limit={CONTAINER_LIMIT}
              fill
              className="flex flex-col"
              render={(c) => <ContainerRow key={c.name} c={c} updatable={updatable.has(c.image)} />}
            />
          );
        }}
      </PartView>
    </BlockCard>
  );
}
