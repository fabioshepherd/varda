import { Button, Chip, Skeleton, Spinner, Tooltip } from "@heroui/react";
import { useState } from "react";
import { useApiMutation, useOverviewPart } from "../api/queries";
import type { ActionResult, Container, ImagesUpdateRequest, Job, RestartRequest } from "../api/types";
import { showActionError, showResult } from "../components/ActionResult";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { JobButton, useJobs } from "../components/JobLog";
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

function RestartIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.6">
      <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v2.6h-2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** ↻ del singolo container (solo `restartable`): conferma, poi esito in un toast. */
function RestartButton({ name }: { name: string }) {
  const [confirming, setConfirming] = useState(false);
  const restart = useApiMutation<ActionResult, RestartRequest>("/actions/container-restart");
  return (
    <>
      <Tooltip delay={400}>
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          aria-label={`Riavvia ${name}`}
          className="text-muted data-[hovered=true]:text-foreground"
          isPending={restart.isPending}
          onPress={() => setConfirming(true)}
        >
          {({ isPending }) => (isPending ? <Spinner size="sm" color="current" /> : <RestartIcon />)}
        </Button>
        <Tooltip.Content>
          <p>Riavvia</p>
        </Tooltip.Content>
      </Tooltip>
      <ConfirmDialog
        isOpen={confirming}
        onOpenChange={setConfirming}
        title={`Riavviare ${name}?`}
        confirmLabel="Riavvia"
        tone="danger"
        onConfirm={() =>
          restart.mutate(
            { name },
            { onSuccess: (r) => showResult(r), onError: (err) => showActionError(`${name} non riavviato`, err) },
          )
        }
      >
        <p className="text-muted">Il servizio resta fermo per qualche secondo.</p>
      </ConfirmDialog>
    </>
  );
}

/** "Aggiorna" dell'immagine di un container: aggiorna il suo progetto compose, poi il log. */
function UpdateImageButton({ c, project }: { c: Container; project: string }) {
  const [confirming, setConfirming] = useState(false);
  const jobs = useJobs();
  const update = useApiMutation<Job, ImagesUpdateRequest>("/actions/images-update");
  const title = `Aggiornamento di ${c.name}`;
  return (
    <>
      <Tooltip delay={400}>
        <JobButton
          kind={`images:${project}`}
          label="Aggiorna"
          ariaLabel={`Aggiorna l'immagine di ${c.name}`}
          variant="ghost"
          className="text-accent-soft-foreground data-[hovered=true]:bg-accent-soft"
          isPending={update.isPending}
          onPress={() => setConfirming(true)}
        />
        <Tooltip.Content>
          <p>Nuova versione di {c.image}</p>
        </Tooltip.Content>
      </Tooltip>
      <ConfirmDialog
        isOpen={confirming}
        onOpenChange={setConfirming}
        title={`Aggiornare l'immagine di ${c.name}?`}
        confirmLabel="Aggiorna"
        onConfirm={() =>
          update.mutate(
            { project },
            {
              onSuccess: (job) => jobs.track(job, `images:${project}`, title),
              onError: (err) => showActionError("Aggiornamento non avviato", err),
            },
          )
        }
      >
        <p className="text-muted">
          Scarica la nuova immagine e ricrea i container del progetto <span className="font-medium text-foreground">{project}</span>:
          restano fermi per qualche secondo.
        </p>
      </ConfirmDialog>
    </>
  );
}

function ContainerRow({ c, updatable }: { c: Container; updatable: boolean }) {
  const status = containerStatus(c);
  const ok = status.tone === "success";
  // il progetto della dashboard e i container fuori da compose non si aggiornano da qui
  const project = c.restartable && c.project && c.project_dir ? c.project : null;
  return (
    <li className="flex min-h-9 items-center gap-3 py-1">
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
      <span className="ms-auto flex shrink-0 items-center gap-1.5">
        {updatable &&
          (project ? (
            <UpdateImageButton c={c} project={project} />
          ) : (
            <Chip size="sm" variant="soft" color="accent">
              aggiornabile
            </Chip>
          ))}
        {ok ? (
          <span className="sr-only">{status.label}</span>
        ) : (
          <Chip size="sm" variant="soft" color={CHIP_COLOR[status.tone]}>
            {status.label}
          </Chip>
        )}
        {c.restartable ? <RestartButton name={c.name} /> : <span aria-hidden="true" className="size-8" />}
      </span>
    </li>
  );
}

const skeleton = (
  <>
    {[0, 1, 2, 3, 4, 5].map((i) => (
      <div key={i} className="flex items-center gap-3 py-1.5">
        <Skeleton className="size-2 rounded-full" />
        <Skeleton className="h-4 w-40 rounded-sm" />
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
