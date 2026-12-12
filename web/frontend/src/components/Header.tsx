import { Avatar, Button, Skeleton, Spinner, Tooltip } from "@heroui/react";
import { useMe, useOverview } from "../api/queries";
import { formatClock, formatDateTime } from "../format";

function RefreshIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.6">
      <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v2.6h-2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Intestazione: nome del server, utente Tailscale, ora dell'ultimo aggiornamento, "Aggiorna". */
export function Header() {
  const me = useMe();
  const overview = useOverview();
  const login = me.data?.login.split("@")[0];
  const updatedAt = overview.dataUpdatedAt;

  return (
    <header className="flex flex-wrap items-center gap-x-6 gap-y-2">
      <h1 className="text-2xl font-semibold tracking-tight">BadServer</h1>
      <div className="ms-auto flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted">
        {me.isPending ? (
          <Skeleton className="h-4 w-14 rounded-2xl" />
        ) : login ? (
          <span className="flex items-center gap-2">
            <Avatar size="sm" variant="soft" color="accent" aria-hidden="true">
              <Avatar.Fallback>{(me.data?.name ?? login).slice(0, 1).toUpperCase()}</Avatar.Fallback>
            </Avatar>
            <span>
              <span className="sr-only">Utente: </span>
              <span className="font-medium text-foreground">{login}</span>
            </span>
          </span>
        ) : null}
        {updatedAt > 0 ? (
          <Tooltip delay={300}>
            <Tooltip.Trigger className="rounded-sm tabular-nums outline-none focus-visible:focus-ring">
              <span>aggiornato {formatClock(updatedAt)}</span>
            </Tooltip.Trigger>
            <Tooltip.Content>
              <p>Ricevuti {formatDateTime(updatedAt)}</p>
              {overview.data && <p>Raccolti dall'agente {formatDateTime(overview.data.generated_at * 1000)}</p>}
              <p>Aggiornamento automatico ogni 30 s</p>
            </Tooltip.Content>
          </Tooltip>
        ) : overview.isError ? (
          <span>mai aggiornato</span>
        ) : (
          <Skeleton className="h-4 w-28 rounded-2xl" />
        )}
        <Button size="sm" variant="secondary" isPending={overview.isFetching} onPress={() => void overview.refetch()}>
          {({ isPending }) => (
            <>
              {isPending ? <Spinner color="current" size="sm" /> : <RefreshIcon />}
              Aggiorna
            </>
          )}
        </Button>
      </div>
    </header>
  );
}
