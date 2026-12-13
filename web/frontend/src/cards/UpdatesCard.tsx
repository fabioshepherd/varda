import { Alert, Button, Chip, ScrollShadow, Skeleton, Spinner, Tooltip } from "@heroui/react";
import { type ReactNode, useState } from "react";
import { type Part, useApiMutation, useOverviewPart } from "../api/queries";
import type { ActionResult, AptPackage, AptStatus, Container, ImageStatus, ImagesUpdateRequest, Job } from "../api/types";
import { showActionError, showResult } from "../components/ActionResult";
import { BlockCard, PartView } from "../components/Card";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DisabledReason, JobButton, useJobs } from "../components/JobLog";
import { RelativeTime } from "../components/RelativeTime";
import { StatusDot } from "../components/StatusDot";

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

/** "a", "a e b", "a, b e c". */
function joinIt(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} e ${items[items.length - 1]}`;
}

/** Nome breve di un'immagine: "lscr.io/linuxserver/emby:latest" → "emby". */
function shortImage(image: string): string {
  return (image.split("/").pop() ?? image).split(/[:@]/)[0] ?? image;
}

/**
 * Variante C scelta dal proprietario: un Alert per ciò che va aggiornato, col suo pulsante
 * dentro; se è tutto a posto, una riga sola e calma.
 */
function AptAlert({ apt }: { apt: AptStatus }) {
  const n = apt.packages.length;
  const docker = apt.touches_docker;
  return (
    <Alert status={docker.length > 0 ? "warning" : "accent"}>
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{plural(n, "pacchetto apt da aggiornare", "pacchetti apt da aggiornare")}</Alert.Title>
        {docker.length > 0 && (
          <Alert.Description>
            {joinIt(docker)} {docker.length === 1 ? "tocca" : "toccano"} Docker: meglio tra un lotto di ricodifica e l'altro.
          </Alert.Description>
        )}
        <div className="text-xs text-muted">
          <RelativeTime ms={apt.checked_at * 1000} prefix="controllato" />
        </div>
      </Alert.Content>
      <AlertAction>
        <AptUpgradeButton apt={apt} />
      </AlertAction>
    </Alert>
  );
}

/**
 * Progetti compose aggiornabili da qui, per immagine: container `restartable` con progetto noto
 * e almeno un container del progetto acceso (un progetto fermo apposta non si riaccende con
 * `up -d`). Stessa regola dell'agente per "Aggiorna tutte" (`containers.update_targets`).
 */
function updatableProjects(images: ImageStatus[], containers: Container[]): Map<string, string[]> {
  const running = new Set(containers.filter((c) => c.state === "running" && c.project).map((c) => c.project));
  const out = new Map<string, string[]>();
  for (const img of images) {
    if (!img.update_available || img.error) continue;
    const projects = containers
      .filter((c) => c.image === img.image && c.restartable && c.project && c.project_dir && running.has(c.project))
      .map((c) => c.project as string);
    out.set(img.image, [...new Set(projects)]);
  }
  return out;
}

/** Pulsante dentro un Alert: sempre centrato in verticale, qualunque sia l'altezza del testo. */
function AlertAction({ children }: { children: ReactNode }) {
  return <div className="flex shrink-0 items-center self-center">{children}</div>;
}

/**
 * `containers` è `null` quando Docker non risponde: senza sapere a quale progetto compose
 * appartiene un'immagine non si offre un pulsante, e l'Alert dice perché.
 */
function ImagesAlert({ images, containers, containersError }: { images: ImageStatus[]; containers: Container[]; containersError: string | null }) {
  const byImage = updatableProjects(images, containers);
  const updatable = [...byImage.keys()];
  const projects = [...new Set([...byImage.values()].flat())].sort();
  // container che usano le immagini aggiornabili: più parlanti del nome dell'immagine
  const names = updatable.map((img) => {
    const users = containers.filter((c) => c.image === img).map((c) => c.name);
    return users.length > 0 ? users.join(", ") : shortImage(img);
  });
  return (
    <Alert status="accent">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{plural(updatable.length, "immagine aggiornabile", "immagini aggiornabili")}</Alert.Title>
        <Alert.Description>
          {names.join(" · ")}
          <span className="text-muted"> · {plural(images.length, "immagine controllata", "immagini controllate")}</span>
        </Alert.Description>
        {projects.length === 0 && (
          <div className="text-xs text-muted">
            {containersError !== null
              ? `${containersError}: non si sa a quale progetto appartiene, niente aggiornamento da qui.`
              : "Progetto fermo, escluso o fuori da compose: da aggiornare a mano."}
          </div>
        )}
      </Alert.Content>
      {projects.length > 0 && (
        <AlertAction>
          {projects.length === 1 ? (
            <ImagesUpdateButton project={projects[0]} label="Aggiorna" count={updatable.length} />
          ) : (
            <ImagesUpdateButton label="Aggiorna tutte" count={updatable.length} projects={projects} />
          )}
        </AlertAction>
      )}
    </Alert>
  );
}

/** Riga calma per ciò che non chiede niente; i controlli falliti in un chip con i dettagli. */
function CalmLine({ apt, images }: { apt: Part<AptStatus>; images: Part<ImageStatus[]> }) {
  const aptOk = apt.kind === "ready" && apt.value.packages.length === 0;
  const imgReady = images.kind === "ready" && images.value.length > 0;
  const imgOk = imgReady && !images.value.some((i) => i.update_available && !i.error);
  const failed = images.kind === "ready" ? images.value.filter((i) => i.error) : [];
  const checkedAt = apt.kind === "ready" ? apt.value.checked_at : null;
  let text: string | null = null;
  if (aptOk && imgOk) text = "Tutto aggiornato";
  else if (aptOk) text = "Pacchetti apt aggiornati";
  else if (imgOk) text = `Immagini dei container aggiornate (${plural(images.value.length, "controllata", "controllate")})`;
  if (text === null && failed.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      {text !== null && (
        <>
          <StatusDot tone="success" />
          <span>{text}</span>
          {aptOk && checkedAt !== null && (
            <span className="text-muted">
              · <RelativeTime ms={checkedAt * 1000} prefix="controllato" />
            </span>
          )}
        </>
      )}
      {failed.length > 0 && (
        <Tooltip delay={300}>
          <Tooltip.Trigger className="rounded-2xl outline-none focus-visible:focus-ring">
            <Chip size="sm" variant="soft" color="warning">
              {plural(failed.length, "controllo non riuscito", "controlli non riusciti")}
            </Chip>
          </Tooltip.Trigger>
          <Tooltip.Content>
            {failed.map((i) => (
              <p key={i.image}>
                {i.image}: {i.error}
              </p>
            ))}
          </Tooltip.Content>
        </Tooltip>
      )}
    </div>
  );
}

const DOCKER_WARNING =
  "Tocca Docker: i container verranno riavviati. Meglio farlo tra un lotto di ricodifica e l'altro.";

function PackageList({ packages }: { packages: AptPackage[] }) {
  return (
    <ScrollShadow className="max-h-48">
      <ul aria-label="Pacchetti da aggiornare" className="flex flex-col divide-y divide-separator">
        {packages.map((p) => (
          <li key={p.name} className="flex items-baseline justify-between gap-4 py-1.5">
            <span className="shrink-0 font-medium">{p.name}</span>
            <span className="min-w-0 text-end text-xs break-all text-muted">
              {p.current ? `${p.current} → ` : "nuovo: "}
              <span className="text-foreground">{p.candidate}</span>
            </span>
          </li>
        ))}
      </ul>
    </ScrollShadow>
  );
}

/** "Aggiorna apt": conferma con i pacchetti e, se tocca Docker, l'avviso; poi il log. */
function AptUpgradeButton({ apt }: { apt: AptStatus }) {
  const [confirming, setConfirming] = useState(false);
  const jobs = useJobs();
  const upgrade = useApiMutation<Job, Record<string, never>>("/actions/apt-upgrade");
  const n = apt.packages.length;
  return (
    <>
      <JobButton
        kind="apt"
        label="Aggiorna apt"
        isPending={upgrade.isPending}
        onPress={() => setConfirming(true)}
      />
      <ConfirmDialog
        isOpen={confirming}
        onOpenChange={setConfirming}
        title={`Aggiornare ${plural(n, "pacchetto apt", "pacchetti apt")}?`}
        confirmLabel="Aggiorna"
        tone={apt.touches_docker.length > 0 ? "warning" : "accent"}
        onConfirm={() =>
          upgrade.mutate(
            {},
            {
              onSuccess: (job) => jobs.track(job, "apt", "Aggiornamento apt"),
              onError: (err) => showActionError("Aggiornamento non avviato", err),
            },
          )
        }
      >
        {apt.touches_docker.length > 0 && (
          <Alert status="warning">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Description>{DOCKER_WARNING}</Alert.Description>
            </Alert.Content>
          </Alert>
        )}
        <PackageList packages={apt.packages} />
      </ConfirmDialog>
    </>
  );
}

/**
 * Aggiornamento delle immagini: di un progetto compose o di tutti quelli in `projects`
 * (aggiornabili e accesi, gli stessi che sceglie l'agente; mai la dashboard).
 */
function ImagesUpdateButton({
  project,
  label,
  count,
  projects = [],
}: {
  project?: string;
  label: string;
  count: number;
  projects?: string[];
}) {
  const [confirming, setConfirming] = useState(false);
  const jobs = useJobs();
  const update = useApiMutation<Job, ImagesUpdateRequest>("/actions/images-update");
  const kind = project ? `images:${project}` : "images";
  const title = project ? `Aggiornamento di ${project}` : "Aggiornamento delle immagini";
  return (
    <>
      <JobButton
        kind={kind}
        label={label}
        ariaLabel={project ? `Aggiorna l'immagine di ${project}` : "Aggiorna tutte le immagini"}
        isPending={update.isPending}
        onPress={() => setConfirming(true)}
      />
      <ConfirmDialog
        isOpen={confirming}
        onOpenChange={setConfirming}
        title={project ? `Aggiornare l'immagine di ${project}?` : "Aggiornare tutte le immagini?"}
        confirmLabel="Aggiorna"
        onConfirm={() =>
          update.mutate(project ? { project } : {}, {
            onSuccess: (job) => jobs.track(job, kind, title),
            onError: (err) => showActionError("Aggiornamento non avviato", err),
          })
        }
      >
        <p className="text-muted">
          {project ? (
            <>
              Scarica la nuova immagine e ricrea i container del progetto{" "}
              <span className="font-medium text-foreground">{project}</span>: restano fermi per qualche secondo.
            </>
          ) : (
            <>
              {plural(count, "immagine ha", "immagini hanno")} una versione nuova. Per ogni progetto compose acceso: scarica le
              immagini e ricrea i container, uno alla volta. I progetti fermi restano fermi e la dashboard non aggiorna sé stessa.
            </>
          )}
        </p>
        {!project && (
          <ul aria-label="Progetti da aggiornare" className="flex flex-wrap gap-x-3 gap-y-1">
            {projects.map((p) => (
              <li key={p} className="font-medium">
                {p}
              </li>
            ))}
          </ul>
        )}
      </ConfirmDialog>
    </>
  );
}

/**
 * "Riavvia la Pi": pericoloso, conferma doppia scrivendo RIAVVIA. Uno solo per volta: dentro
 * l'Alert "Riavvio necessario" se la Pi lo chiede, altrimenti nelle `actions` del blocco.
 */
function RebootButton({ inAlert = false }: { inAlert?: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const reboot = useApiMutation<ActionResult, Record<string, never>>("/actions/reboot");
  const jobs = useJobs();
  return (
    <>
      <div className={inAlert ? undefined : "ms-auto"}>
        <DisabledReason reason={jobs.busyReason}>
          <Button
            size="sm"
            variant="ghost"
            className="text-danger-soft-foreground data-[hovered=true]:bg-danger-soft"
            isPending={reboot.isPending}
            isDisabled={jobs.isRunning()}
            onPress={() => setConfirming(true)}
          >
            {({ isPending }) => (
              <>
                {isPending && <Spinner size="sm" color="current" />}
                Riavvia la Pi
              </>
            )}
          </Button>
        </DisabledReason>
      </div>
      <ConfirmDialog
        isOpen={confirming}
        onOpenChange={setConfirming}
        title="Riavviare la Pi?"
        confirmLabel="Riavvia"
        tone="danger"
        requireText="RIAVVIA"
        onConfirm={() =>
          reboot.mutate({}, { onSuccess: (r) => showResult(r), onError: (err) => showActionError("Riavvio non programmato", err) })
        }
      >
        <p className="text-muted">
          Tutti i servizi si fermano e la dashboard non risponde per un paio di minuti. Download e ricodifiche in corso si
          interrompono.
        </p>
      </ConfirmDialog>
    </>
  );
}

/** Debian ha creato /run/reboot-required: i pacchetti (senza doppioni) li elenca l'agente. */
function RebootAlert({ packages }: { packages: string[] }) {
  return (
    <Alert status="warning">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>Riavvio necessario</Alert.Title>
        <Alert.Description>
          {packages.length > 0
            ? `Per completare l'aggiornamento di ${packages.join(", ")}.`
            : "Per completare gli aggiornamenti."}
        </Alert.Description>
      </Alert.Content>
      <AlertAction>
        <RebootButton inAlert />
      </AlertAction>
    </Alert>
  );
}

const skeleton = <Skeleton className="h-16 w-full rounded-3xl" />;

export function UpdatesCard({ className }: { className?: string }) {
  const apt = useOverviewPart("apt");
  const images = useOverviewPart("images");
  const containers = useOverviewPart("containers");
  const system = useOverviewPart("system");
  const reboot = system.kind === "ready" ? system.value.reboot_required : null;
  const containerList = containers.kind === "ready" ? containers.value : [];
  const containersError =
    containers.kind === "unavailable" ? containers.error : containers.kind === "error" ? "Container non leggibili" : null;
  return (
    <BlockCard
      block="aggiornamenti"
      title="Aggiornamenti"
      className={className}
      busy={apt.kind === "loading" || images.kind === "loading"}
      // mentre la panoramica arriva nessun pulsante: potrebbe spostarsi subito dentro l'Alert
      actions={system.kind !== "loading" && reboot === null ? <RebootButton /> : undefined}
    >
      <div className="flex flex-col gap-3">
        {reboot !== null && <RebootAlert packages={reboot} />}
        <PartView part={apt} skeleton={skeleton} pending="Primo controllo dei pacchetti in corso.">
          {(value) => (value.packages.length > 0 ? <AptAlert apt={value} /> : null)}
        </PartView>
        <PartView
          part={images}
          skeleton={skeleton}
          isEmpty={(list) => list.length === 0}
          empty="Nessuna immagine da controllare."
          pending="Primo controllo delle immagini in corso."
        >
          {(value) =>
            value.some((i) => i.update_available && !i.error) ? <ImagesAlert images={value} containers={containerList} containersError={containersError} /> : null
          }
        </PartView>
        <CalmLine apt={apt} images={images} />
      </div>
    </BlockCard>
  );
}
