import { Card, EmptyState, cn } from "@heroui/react";
import type { ReactNode } from "react";
import type { Part } from "../api/queries";
import { Unavailable } from "./Unavailable";

/** Valori di `TodoItem.block` mandati dall'agente (`varda_azioni/todo.py`). */
export type BlockId =
  | "sistema"
  | "container"
  | "download"
  | "aggiornamenti"
  | "sicurezza"
  | "firewall"
  | "servizi"
  | "libreria"
  // solo interfaccia (scheda Storico): grafici e registro
  | "storico"
  | "storico-dischi"
  | "storico-spazio"
  | "registro";

export const blockElementId = (block: string) => `blocco-${block}`;
export const blockHeadingId = (block: string) => `titolo-${block}`;

interface BlockCardProps {
  block: BlockId;
  title: string;
  /** Riassunto sotto il titolo (es. "7 su 8 avviati"). */
  description?: ReactNode;
  /** Almeno una parte sta ancora caricando. */
  busy?: boolean;
  /** Pulsanti del blocco (Task 14–15), in fondo alla card. */
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}

/**
 * Cornice di un blocco della panoramica: regione con nome (il titolo), raggiungibile dalla
 * striscia "Da fare" tramite `blocco-<block>`; il titolo riceve il focus (`tabIndex=-1`).
 */
export function BlockCard({ block, title, description, busy, actions, className, children }: BlockCardProps) {
  const headingId = blockHeadingId(block);
  return (
    <Card
      id={blockElementId(block)}
      role="region"
      aria-labelledby={headingId}
      aria-busy={busy || undefined}
      className={cn(
        "scroll-mt-4 transition-shadow motion-reduce:transition-none data-[highlight=true]:ring-2 data-[highlight=true]:ring-focus",
        className,
      )}
    >
      <Card.Header className="gap-1 pb-1">
        <Card.Title
          id={headingId}
          tabIndex={-1}
          render={(props) => <h2 {...props} />}
          className="rounded-sm text-base font-semibold outline-none focus-visible:focus-ring">
          {title}
        </Card.Title>
        {description !== undefined && <Card.Description>{description}</Card.Description>}
      </Card.Header>
      <Card.Content className="flex min-w-0 flex-1 flex-col gap-4">{children}</Card.Content>
      {actions !== undefined && <Card.Footer className="flex flex-wrap gap-2">{actions}</Card.Footer>}
    </Card>
  );
}

interface PartViewProps<T> {
  part: Part<T>;
  /** Scheletro con la forma del contenuto, mostrato durante il primo caricamento. */
  skeleton: ReactNode;
  isEmpty?: (value: T) => boolean;
  empty?: ReactNode;
  /** Testo quando l'agente non ha ancora calcolato la parte (`null`). */
  pending?: ReactNode;
  children: (value: T) => ReactNode;
}

/** I quattro stati di una parte (caricamento, errore, non disponibile, vuoto) più i dati. */
export function PartView<T>({ part, skeleton, isEmpty, empty, pending, children }: PartViewProps<T>) {
  switch (part.kind) {
    case "loading":
      return (
        <div aria-hidden="true" className="flex flex-col gap-3">
          {skeleton}
        </div>
      );
    case "error":
      return <p className="text-sm text-muted">Dati non disponibili.</p>;
    case "unavailable":
      return <Unavailable error={part.error} />;
    case "pending":
      return <p className="text-sm text-muted">{pending ?? "In attesa del primo controllo."}</p>;
    case "ready":
      if (isEmpty?.(part.value)) {
        return <EmptyState className="py-2 text-sm text-muted">{empty}</EmptyState>;
      }
      return <>{children(part.value)}</>;
  }
}

/** Titolo di una sezione dentro un blocco. */
export function SectionTitle({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <h3 id={id} className="text-xs font-medium tracking-wide text-muted uppercase">
      {children}
    </h3>
  );
}

/** Coppie etichetta/valore compatte. */
export function Facts({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">{children}</dl>;
}

export function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-center justify-end gap-1 text-end tabular-nums">{children}</dd>
    </>
  );
}
