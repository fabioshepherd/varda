import { Button, Disclosure, cn } from "@heroui/react";
import type { ReactNode } from "react";

interface ShowMoreProps<T> {
  items: T[];
  /** Quanti elementi mostrare sempre. */
  limit: number;
  render: (item: T) => ReactNode;
  /** Testo del pulsante, es. "mostra tutti". Il numero dei nascosti viene aggiunto. */
  label?: string;
  className?: string;
  /**
   * Distribuisce le righe visibili sull'altezza disponibile: in una riga della griglia la card
   * più corta non lascia un vuoto in fondo.
   */
  fill?: boolean;
}

/** Lista lunga: i primi `limit` elementi, gli altri dietro "mostra tutti (N)". */
export function ShowMore<T>({ items, limit, render, label = "mostra tutti", className, fill }: ShowMoreProps<T>) {
  const head = items.slice(0, limit);
  const rest = items.slice(limit);
  return (
    <div className={cn("flex flex-col", fill && "flex-1")}>
      <ul className={cn(className, fill && "flex-1 justify-between")}>{head.map(render)}</ul>
      {rest.length > 0 && (
        <Disclosure>
          {({ isExpanded }) => (
            <>
              <Disclosure.Content>
                <ul className={className}>{rest.map(render)}</ul>
              </Disclosure.Content>
              <Disclosure.Heading className="mt-2">
                <Button slot="trigger" size="sm" variant="ghost" className="text-muted">
                  {isExpanded ? "mostra meno" : `${label} (${items.length})`}
                  <Disclosure.Indicator />
                </Button>
              </Disclosure.Heading>
            </>
          )}
        </Disclosure>
      )}
    </div>
  );
}
