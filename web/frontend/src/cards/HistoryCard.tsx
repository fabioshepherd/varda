import { EmptyState } from "@heroui/react";
import { BlockCard } from "../components/Card";

/** Icona semplice (linea di un grafico), disegnata qui per non aggiungere una libreria di icone. */
function ChartIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="1.75">
      <path d="M3 3v18h18" strokeLinecap="round" strokeLinejoin="round" />
      <path d="m7 15 4-5 3 3 5-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Scheda Storico: grafici a 90 giorni e registro delle azioni arrivano col Task 16. */
export function HistoryCard() {
  return (
    <BlockCard block="storico" title="Storico" description="ultimi 90 giorni">
      <EmptyState className="flex min-h-72 flex-col items-center justify-center gap-3 py-12 text-center">
        <span className="flex size-12 items-center justify-center rounded-2xl bg-default text-muted">
          <ChartIcon />
        </span>
        <span className="text-base font-medium text-foreground">In arrivo</span>
        <span className="max-w-sm text-sm text-muted">
          Qui ci saranno i grafici degli ultimi 90 giorni (temperatura, disco, carico) e il registro delle azioni.
        </span>
      </EmptyState>
    </BlockCard>
  );
}
