import { EmptyState } from "@heroui/react";
import { BlockCard } from "../components/Card";

/** Scheda Storico: grafici a 90 giorni e registro delle azioni arrivano col Task 16. */
export function HistoryCard() {
  return (
    <BlockCard block="storico" title="Storico">
      <EmptyState className="flex flex-col items-center gap-2 py-12 text-center">
        <span className="text-base font-medium">In arrivo</span>
        <span className="max-w-sm text-sm text-muted">
          Qui ci saranno i grafici degli ultimi 90 giorni (temperatura, disco, carico) e il registro delle azioni.
        </span>
      </EmptyState>
    </BlockCard>
  );
}
