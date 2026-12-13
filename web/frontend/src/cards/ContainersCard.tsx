import { Avatar, Badge, Button, Popover, Skeleton, Spinner, cn } from "@heroui/react";
import { useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import { useApiMutation, useOverviewPart } from "../api/queries";
import type { ActionResult, Container, ContainerOpRequest, ImagesUpdateRequest, Job, ProjectOpRequest } from "../api/types";
import { showActionError, showResult } from "../components/ActionResult";
import { BlockCard, PartView } from "../components/Card";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { JobButton, useJobs } from "../components/JobLog";
import { ShowMore } from "../components/ShowMore";
import type { Tone } from "../components/StatusDot";
import { ContainerLogs } from "./ContainerLogs";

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

/** Un container è "ok" se gira e non ha un healthcheck fallito o in corso. */
function isOk(c: Container) {
  return containerStatus(c).tone === "success";
}

const STATE_TEXT: Record<Tone, string> = {
  danger: "text-danger-soft-foreground",
  warning: "text-warning-soft-foreground",
  success: "text-muted",
  default: "text-muted",
};

/** Iniziali per l'avatar: "qbittorrent" → "QB", "my-app" → "MA". */
export function initials(name: string): string {
  const parts = name.split(/[-_.\s]+/).filter(Boolean);
  const [a, b] = parts;
  const text = a && b ? a.charAt(0) + b.charAt(0) : name.slice(0, 2);
  return text.toUpperCase();
}

const UNIT_IT: Record<string, [string, string]> = {
  second: ["secondo", "secondi"],
  minute: ["minuto", "minuti"],
  hour: ["ora", "ore"],
  day: ["giorno", "giorni"],
  week: ["settimana", "settimane"],
  month: ["mese", "mesi"],
  year: ["anno", "anni"],
};

const ABOUT_IT: Record<string, string> = {
  "less than a second": "meno di un secondo",
  "about a minute": "circa un minuto",
  "about an hour": "circa un'ora",
  "a minute": "un minuto",
  "an hour": "un'ora",
};

/** Durata di Docker ("3 days", "About an hour") in italiano; `null` se sconosciuta. */
function durationIt(text: string): string | null {
  const t = text.trim().toLowerCase();
  if (ABOUT_IT[t]) return ABOUT_IT[t];
  const m = /^(\d+) (second|minute|hour|day|week|month|year)s?$/.exec(t);
  if (!m) return null;
  const n = Number(m[1]);
  const [one, many] = UNIT_IT[m[2] as string] as [string, string];
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Colonna STATUS di `docker ps` in italiano: "Up 3 days (healthy)" → "attivo da 3 giorni"
 * (lo stato di salute è già nella tessera), "Exited (0) 2 weeks ago" → "uscito (codice 0)
 * 2 settimane fa". Testi non riconosciuti restano com'erano.
 */
export function dockerStatusIt(text: string): string {
  if (text === "Created") return "creato";
  let m = /^Up (.+?)(?: \((?:healthy|unhealthy|health: starting)\))?( \(Paused\))?$/.exec(text);
  if (m) {
    const d = durationIt(m[1] as string);
    if (d) return `${m[2] ? "in pausa, " : ""}attivo da ${d}`;
  }
  m = /^(Exited|Restarting) \((-?\d+)\) (.+) ago$/.exec(text);
  if (m) {
    const d = durationIt(m[3] as string);
    if (d) return `${m[1] === "Exited" ? "uscito" : "in riavvio"} (codice ${m[2]}) ${d} fa`;
  }
  return text;
}

type Op = "start" | "stop" | "restart";

const OP_VERB: Record<Op, { ask: string; label: string; done: string }> = {
  start: { ask: "Avviare", label: "Avvia", done: "non avviato" },
  stop: { ask: "Fermare", label: "Ferma", done: "non fermato" },
  restart: { ask: "Riavviare", label: "Riavvia", done: "non riavviato" },
};

/** Fermo = tutto tranne acceso o in riavvio: lì si offre "Avvia", altrimenti "Ferma". */
const isRunning = (c: Container) => c.state === "running" || c.state === "restarting";

function RestartIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.6">
      <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v2.6h-2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Tessera di un container (spec §5.5, variante D scelta dal proprietario): avatar con le
 * iniziali nel colore dello stato, nome, stato a parole; "aggiornabile" è il pallino sul
 * l'avatar. La tessera è un pulsante che apre un Popover con i dettagli e le azioni
 * (↻ Riavvia per i `restartable`, "Aggiorna immagine" se c'è una versione nuova e il
 * progetto compose è noto e non escluso): una sola fermata di tabulazione per tessera, va
 * anche col tocco, e le azioni non compaiono e spariscono sotto al cursore.
 */
function ContainerTile({ c, updatable, mates }: { c: Container; updatable: boolean; mates: Container[] }) {
  const status = containerStatus(c);
  const jobs = useJobs();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<"op" | "update" | "project" | null>(null);
  const [op, setOp] = useState<Op>("restart");
  const [logsOpen, setLogsOpen] = useState(false);
  const restart = useApiMutation<ActionResult, ContainerOpRequest>("/actions/container");
  const projectOp = useApiMutation<ActionResult, ProjectOpRequest>("/actions/project");
  const update = useApiMutation<Job, ImagesUpdateRequest>("/actions/images-update");
  // il progetto della dashboard e i container fuori da compose non si aggiornano da qui
  const project = c.restartable && c.project && c.project_dir ? c.project : null;
  const jobKind = project ? `images:${project}` : "";
  // anche "Aggiorna tutte" ricrea i container con un'immagine nuova
  const updating = project !== null && (jobs.isRunning(jobKind) || (updatable && jobs.isRunning("images")));
  // azioni sul progetto compose: solo con almeno due container e se non è escluso (restartable)
  const projectName = c.project && mates.length >= 2 && mates.every((m) => m.restartable) ? c.project : null;
  const pending = restart.isPending || projectOp.isPending;
  const transient = pending ? "operazione in corso" : updating ? "aggiornamento in corso" : null;
  const busy = transient !== null;
  const stateText = pending ? "in corso…" : updating ? "aggiornamento…" : updatable && status.tone === "success" ? "aggiornabile" : status.label;
  const jobTitle = `Aggiornamento di ${c.name}`;

  const ask = (what: "op" | "update" | "project", next: Op = "restart") => {
    setOpen(false);
    setOp(next);
    setConfirm(what);
  };
  const verb = OP_VERB[op];

  return (
    <li className="flex">
      <Popover isOpen={open} onOpenChange={setOpen}>
        <AriaButton
          aria-label={`${c.name}, ${status.label}${transient ? `, ${transient}` : ""}${updatable ? ", aggiornabile" : ""}`}
          data-tone={status.tone}
          className={cn(
            "flex w-full cursor-(--cursor-interactive) flex-col items-center justify-center gap-1.5 rounded-2xl border border-separator px-2 py-3 text-center outline-none",
            "transition-colors motion-reduce:transition-none data-[hovered=true]:bg-default/60 data-[pressed=true]:bg-default focus-visible:focus-ring",
          )}
        >
          <Badge.Anchor>
            <Avatar size="md" variant="soft" color={status.tone === "default" ? "default" : status.tone} aria-hidden="true">
              <Avatar.Fallback>{busy ? <Spinner size="sm" color="current" /> : initials(c.name)}</Avatar.Fallback>
            </Avatar>
            {updatable && <Badge color="accent" size="sm" placement="top-right" aria-hidden="true" className="rounded-full" />}
          </Badge.Anchor>
          <span className="w-full truncate text-sm font-medium">{c.name}</span>
          <span className={cn("w-full truncate text-xs", updatable && status.tone === "success" ? "text-accent-soft-foreground" : STATE_TEXT[status.tone])}>
            {stateText}
          </span>
        </AriaButton>
        <Popover.Content placement="bottom" className="w-72">
          <Popover.Dialog aria-label={c.name} className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <Popover.Heading className="font-semibold">{c.name}</Popover.Heading>
              <p className={cn("text-sm", STATE_TEXT[status.tone] === "text-muted" ? "text-foreground" : STATE_TEXT[status.tone])}>
                {status.label}
                {updatable && " · versione nuova disponibile"}
              </p>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              <dt className="text-muted">Immagine</dt>
              <dd className="break-all">{c.image}</dd>
              <dt className="text-muted">Docker</dt>
              <dd>{dockerStatusIt(c.status_text)}</dd>
              {c.project && (
                <>
                  <dt className="text-muted">Progetto</dt>
                  <dd>{c.project}</dd>
                </>
              )}
            </dl>
            <div className="flex flex-wrap gap-2 border-t border-separator pt-3">
              {c.restartable && (
                <>
                  {isRunning(c) ? (
                    <Button size="sm" variant="secondary" isDisabled={pending} onPress={() => ask("op", "stop")}>
                      Ferma
                    </Button>
                  ) : (
                    <Button size="sm" variant="secondary" isDisabled={pending} onPress={() => ask("op", "start")}>
                      Avvia
                    </Button>
                  )}
                  <Button size="sm" variant="secondary" isDisabled={pending} onPress={() => ask("op", "restart")}>
                    <RestartIcon />
                    Riavvia
                  </Button>
                </>
              )}
              <Button
                size="sm"
                variant="tertiary"
                onPress={() => {
                  setOpen(false);
                  setLogsOpen(true);
                }}
              >
                Log
              </Button>
              {updatable && project && (
                <JobButton kind={jobKind} label="Aggiorna immagine" isPending={update.isPending} onPress={() => ask("update")} />
              )}
            </div>
            {projectName && (
              <div className="flex flex-col gap-2 border-t border-separator pt-3">
                <p className="text-xs text-muted">
                  Progetto {projectName} ({mates.length} container)
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" isDisabled={pending} onPress={() => ask("project", "start")}>
                    Avvia il progetto
                  </Button>
                  <Button size="sm" variant="secondary" isDisabled={pending} onPress={() => ask("project", "stop")}>
                    Ferma il progetto
                  </Button>
                  <Button size="sm" variant="secondary" isDisabled={pending} onPress={() => ask("project", "restart")}>
                    Riavvia il progetto
                  </Button>
                </div>
              </div>
            )}
            {!c.restartable && <p className="text-xs text-muted">La dashboard non riavvia né aggiorna sé stessa.</p>}
          </Popover.Dialog>
        </Popover.Content>
      </Popover>
      <ConfirmDialog
        isOpen={confirm === "op"}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`${verb.ask} ${c.name}?`}
        confirmLabel={verb.label}
        tone={op === "start" ? "accent" : "danger"}
        onConfirm={() =>
          restart.mutate(
            { name: c.name, op },
            { onSuccess: (r) => showResult(r), onError: (err) => showActionError(`${c.name} ${verb.done}`, err) },
          )
        }
      >
        <p className="text-muted">
          {op === "start" ? "Il container riparte subito." : op === "stop" ? "Il servizio resta fermo finché non lo riavvii." : "Il servizio resta fermo per qualche secondo."}
        </p>
      </ConfirmDialog>
      {projectName && (
        <ConfirmDialog
          isOpen={confirm === "project"}
          onOpenChange={(o) => !o && setConfirm(null)}
          title={`${verb.ask} il progetto ${projectName}?`}
          confirmLabel={verb.label}
          tone={op === "start" ? "accent" : "danger"}
          onConfirm={() =>
            projectOp.mutate(
              { project: projectName, op },
              { onSuccess: (r) => showResult(r), onError: (err) => showActionError(`Progetto ${projectName} ${verb.done}`, err) },
            )
          }
        >
          <p className="text-muted">
            Riguarda tutti i container del progetto: <span className="font-medium text-foreground">{mates.map((m) => m.name).join(", ")}</span>.
          </p>
        </ConfirmDialog>
      )}
      <ContainerLogs name={c.name} isOpen={logsOpen} onOpenChange={setLogsOpen} />
      {project && (
        <ConfirmDialog
          isOpen={confirm === "update"}
          onOpenChange={(o) => !o && setConfirm(null)}
          title={`Aggiornare l'immagine di ${c.name}?`}
          confirmLabel="Aggiorna"
          onConfirm={() =>
            update.mutate(
              { project },
              {
                onSuccess: (job) => jobs.track(job, jobKind, jobTitle),
                onError: (err) => showActionError("Aggiornamento non avviato", err),
              },
            )
          }
        >
          <p className="text-muted">
            Scarica la nuova immagine e ricrea i container del progetto{" "}
            <span className="font-medium text-foreground">{project}</span>: restano fermi per qualche secondo.
          </p>
        </ConfirmDialog>
      )}
    </li>
  );
}

/* tessere strette: 4 per riga accanto ai Download, così le due card hanno altezze simili */
const TILE_GRID = "grid grid-cols-[repeat(auto-fill,minmax(6.25rem,1fr))] gap-3";

const skeleton = (
  <div className={TILE_GRID}>
    {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
      <div key={i} className="flex flex-col items-center gap-2 rounded-2xl border border-separator px-2 py-3">
        <Skeleton className="size-10 rounded-2xl" />
        <Skeleton className="h-4 w-20 rounded-2xl" />
        <Skeleton className="h-3 w-12 rounded-2xl" />
      </div>
    ))}
  </div>
);

const CONTAINER_LIMIT = 12;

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
              className={TILE_GRID}
              render={(c) => (
                <ContainerTile
                  key={c.name}
                  c={c}
                  updatable={updatable.has(c.image)}
                  mates={c.project ? sorted.filter((m) => m.project === c.project) : []}
                />
              )}
            />
          );
        }}
      </PartView>
    </BlockCard>
  );
}
