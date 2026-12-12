import { Alert, Button, Chip, Disclosure, ScrollShadow, Skeleton, Spinner, Tooltip } from "@heroui/react";
import { type ReactNode, useState } from "react";
import { useApiMutation, useOverviewPart } from "../api/queries";
import type { ActionResult, AptPackage, AptStatus, ImageStatus, ImagesUpdateRequest, Job } from "../api/types";
import { showActionError, showResult } from "../components/ActionResult";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { JobButton, useJobs } from "../components/JobLog";
import { BlockCard, PartView } from "../components/Card";
import { RelativeTime } from "../components/RelativeTime";

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Riga di riepilogo: etichetta, valore grande, dettagli; a destra il posto per il pulsante. */
function SummaryLine({ label, value, children, action }: { label: string; value: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-xs font-medium tracking-wide text-muted uppercase">{label}</span>
        <span className="text-xl font-semibold tracking-tight tabular-nums">{value}</span>
        {children}
      </div>
      <div className="ms-auto flex items-center gap-2">{action}</div>
    </div>
  );
}

function AptSummary({ apt }: { apt: AptStatus }) {
  const n = apt.packages.length;
  return (
    <div className="flex flex-col gap-3">
      <SummaryLine
        label="Pacchetti apt"
        value={n > 0 ? plural(n, "pacchetto", "pacchetti") : "aggiornati"}
        action={n > 0 ? <AptUpgradeButton apt={apt} /> : null}
      >
        <span className="flex flex-wrap items-center gap-2 text-xs text-muted">
          {apt.touches_docker.length > 0 && (
            <Tooltip delay={300}>
              <Tooltip.Trigger className="rounded-2xl outline-none focus-visible:focus-ring">
                <Chip size="sm" variant="soft" color="warning">
                  toccano Docker
                </Chip>
              </Tooltip.Trigger>
              <Tooltip.Content>
                <p>{apt.touches_docker.join(", ")}</p>
                <p>Da fare tra un lotto di ricodifica e l'altro.</p>
              </Tooltip.Content>
            </Tooltip>
          )}
          <RelativeTime ms={apt.checked_at * 1000} prefix="controllato" />
        </span>
      </SummaryLine>
      {n > 0 && (
        <Disclosure>
          {({ isExpanded }) => (
            <>
              <Disclosure.Heading>
                <Button slot="trigger" size="sm" variant="ghost" className="-ms-2 text-muted">
                  {isExpanded ? "nascondi pacchetti" : "mostra pacchetti"}
                  <Disclosure.Indicator />
                </Button>
              </Disclosure.Heading>
              <Disclosure.Content>
                <ScrollShadow className="max-h-64">
                  <ul aria-label="Pacchetti apt aggiornabili" className="flex flex-col divide-y divide-separator text-sm">
                    {apt.packages.map((p) => (
                      <li key={p.name} className="flex items-baseline justify-between gap-4 py-2">
                        <span className="font-medium">{p.name}</span>
                        <span className="min-w-0 text-end text-xs break-all text-muted">
                          {p.current ? `${p.current} → ` : "nuovo: "}
                          <span className="text-foreground">{p.candidate}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </ScrollShadow>
              </Disclosure.Content>
            </>
          )}
        </Disclosure>
      )}
    </div>
  );
}

function ImagesSummary({ images }: { images: ImageStatus[] }) {
  const updatable = images.filter((i) => i.update_available && !i.error);
  const failed = images.filter((i) => i.error);
  return (
    <SummaryLine
      label="Immagini dei container"
      value={updatable.length > 0 ? plural(updatable.length, "aggiornabile", "aggiornabili") : "aggiornate"}
      action={updatable.length > 0 ? <ImagesUpdateButton count={updatable.length} /> : null}
    >
      <span className="flex flex-wrap items-center gap-2 text-xs text-muted">
        <span>{plural(images.length, "immagine controllata", "immagini controllate")}</span>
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
      </span>
    </SummaryLine>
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
            <span className="font-medium">{p.name}</span>
            <span className="min-w-0 text-end text-xs break-all text-muted">{p.candidate}</span>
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

/** "Aggiorna tutte le immagini": tutti i progetti compose tranne quello della dashboard. */
function ImagesUpdateButton({ count }: { count: number }) {
  const [confirming, setConfirming] = useState(false);
  const jobs = useJobs();
  const update = useApiMutation<Job, ImagesUpdateRequest>("/actions/images-update");
  return (
    <>
      <JobButton
        kind="images"
        label="Aggiorna tutte le immagini"
        isPending={update.isPending}
        onPress={() => setConfirming(true)}
      />
      <ConfirmDialog
        isOpen={confirming}
        onOpenChange={setConfirming}
        title="Aggiornare tutte le immagini?"
        confirmLabel="Aggiorna"
        onConfirm={() =>
          update.mutate(
            {},
            {
              onSuccess: (job) => jobs.track(job, "images", "Aggiornamento delle immagini"),
              onError: (err) => showActionError("Aggiornamento non avviato", err),
            },
          )
        }
      >
        <p className="text-muted">
          {plural(count, "immagine ha", "immagini hanno")} una versione nuova. Per ogni progetto compose: scarica le immagini e
          ricrea i container, uno alla volta. La dashboard non aggiorna sé stessa.
        </p>
      </ConfirmDialog>
    </>
  );
}

/** "Riavvia la Pi": pericoloso, conferma doppia scrivendo RIAVVIA. */
function RebootButton() {
  const [confirming, setConfirming] = useState(false);
  const reboot = useApiMutation<ActionResult, Record<string, never>>("/actions/reboot");
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="ms-auto text-danger-soft-foreground data-[hovered=true]:bg-danger-soft"
        isPending={reboot.isPending}
        onPress={() => setConfirming(true)}
      >
        {({ isPending }) => (
          <>
            {isPending && <Spinner size="sm" color="current" />}
            Riavvia la Pi
          </>
        )}
      </Button>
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

const skeleton = (
  <div className="flex flex-col gap-2">
    <Skeleton className="h-3 w-28 rounded-sm" />
    <Skeleton className="h-6 w-36 rounded-2xl" />
    <Skeleton className="h-3 w-48 rounded-sm" />
  </div>
);

export function UpdatesCard({ className }: { className?: string }) {
  const apt = useOverviewPart("apt");
  const images = useOverviewPart("images");
  return (
    <BlockCard
      block="aggiornamenti"
      title="Aggiornamenti"
      className={className}
      busy={apt.kind === "loading" || images.kind === "loading"}
      actions={<RebootButton />}
    >
      <div className="grid items-start gap-8 md:grid-cols-2">
        <PartView part={apt} skeleton={skeleton} pending="Primo controllo dei pacchetti in corso.">
          {(value) => <AptSummary apt={value} />}
        </PartView>
        <PartView
          part={images}
          skeleton={skeleton}
          isEmpty={(list) => list.length === 0}
          empty="Nessuna immagine da controllare."
          pending="Primo controllo delle immagini in corso."
        >
          {(value) => <ImagesSummary images={value} />}
        </PartView>
      </div>
    </BlockCard>
  );
}
