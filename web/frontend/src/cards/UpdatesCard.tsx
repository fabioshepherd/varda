import { Button, Chip, Disclosure, ScrollShadow, Skeleton, Tooltip } from "@heroui/react";
import type { ReactNode } from "react";
import { useOverviewPart } from "../api/queries";
import type { AptStatus, ImageStatus } from "../api/types";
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
        action={null /* Task 14: pulsante "Aggiorna apt" */}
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
      action={null /* Task 14: pulsante "Aggiorna immagini" */}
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

const skeleton = (
  <div className="flex flex-col gap-2">
    <Skeleton className="h-3 w-28 rounded-sm" />
    <Skeleton className="h-6 w-36 rounded-md" />
    <Skeleton className="h-3 w-48 rounded-sm" />
  </div>
);

/** Posto riservato a "Riavvia la Pi" (Task 14): accanto agli aggiornamenti, che spesso lo richiedono. */
function RebootSlot() {
  return (
    <div
      data-slot="reboot"
      className="flex w-full items-center justify-between gap-3 rounded-md border border-dashed border-border px-4 py-2.5 text-sm text-muted"
    >
      <span>Riavvia la Pi</span>
      <span className="text-xs">in arrivo</span>
    </div>
  );
}

export function UpdatesCard({ className }: { className?: string }) {
  const apt = useOverviewPart("apt");
  const images = useOverviewPart("images");
  return (
    <BlockCard
      block="aggiornamenti"
      title="Aggiornamenti"
      className={className}
      busy={apt.kind === "loading" || images.kind === "loading"}
      actions={<RebootSlot />}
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
