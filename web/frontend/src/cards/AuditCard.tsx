import { Chip, Skeleton, Switch } from "@heroui/react";
import { useId, useState } from "react";
import { describeError } from "../api/client";
import { AUDIT_LIMIT, type Part, useAudit, useSettings } from "../api/queries";
import type { AuditEntry, CategoryOption } from "../api/types";
import { BlockCard, PartView } from "../components/Card";
import { useNow } from "../components/RelativeTime";
import { ShowMore } from "../components/ShowMore";
import { formatDateTime, formatRelative } from "../format";
import { actionText, outcomeOf } from "./audit";

/** Righe sempre visibili; le altre dietro "mostra tutti (N)". */
const VISIBLE_ROWS = 12;

const skeleton = [0, 1, 2, 3, 4].map((i) => (
  <div key={i} className="grid grid-cols-[7rem_1fr_auto] items-center gap-4 py-1">
    <Skeleton className="h-4 w-20 rounded-2xl" />
    <Skeleton className="h-4 w-56 rounded-2xl" />
    <Skeleton className="h-5 w-16 rounded-2xl" />
  </div>
));

function paramValue(v: unknown): string {
  return typeof v === "string" ? v : JSON.stringify(v);
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className={`size-4 text-muted transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="m4 6 4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Una voce: ora relativa (testo semplice: un tooltip sarebbe una seconda fermata del Tab per
 * ognuna delle 100 voci; l'ora esatta sta nella voce aperta) e un pulsante semplice con `aria-expanded`
 * (niente intestazione per riga: fino a 100 voci). Il nome del pulsante dice ora, azione ed esito.
 */
function AuditRow({ entry, categories }: { entry: AuditEntry; categories: readonly CategoryOption[] | undefined }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const now = useNow();
  const text = actionText(entry, categories);
  const outcome = outcomeOf(entry);
  const params = Object.entries(entry.params).filter(([, v]) => v !== null && v !== "");
  return (
    <li className="border-b border-separator last:border-b-0">
      <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] items-center gap-3 py-1">
        <time dateTime={new Date(entry.ts * 1000).toISOString()} className="text-sm text-muted tabular-nums">
          {formatRelative(entry.ts * 1000, now)}
        </time>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={`${formatRelative(entry.ts * 1000, now)}, ${text}, ${outcome.label}`}
          onClick={() => setOpen((o) => !o)}
          className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-2xl px-2 py-1.5 text-start outline-none hover:bg-default/60 focus-visible:focus-ring"
        >
          <span className="min-w-0 truncate text-sm text-foreground">{text}</span>
          <span className="flex shrink-0 items-center gap-2">
            <Chip size="sm" variant="soft" color={outcome.color}>
              {outcome.label}
            </Chip>
            <Chevron open={open} />
          </span>
        </button>
      </div>
      <div id={panelId} hidden={!open} className="flex flex-col gap-3 pb-4 pl-[8.25rem] pr-2">
        {open && (
          <>
            <p className="text-xs text-muted">Quando: {formatDateTime(entry.ts * 1000)}</p>
            {params.length > 0 ? (
              <dl aria-label={`Parametri: ${text}`} className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 font-mono text-xs">
                {params.map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-muted">{k}</dt>
                    <dd className="break-all text-foreground">{paramValue(v)}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-xs text-muted">Nessun parametro.</p>
            )}
            {entry.log.trim() !== "" ? (
              <pre aria-label={`Log: ${text}`} className="max-h-64 overflow-auto rounded-2xl bg-default/60 p-3 font-mono text-xs break-words whitespace-pre-wrap text-foreground">
                {entry.log.trimEnd()}
              </pre>
            ) : (
              <p className="text-xs text-muted">Nessun log.</p>
            )}
          </>
        )}
      </div>
    </li>
  );
}

/**
 * Registro dei comandi (scheda Storico): ultime 100 voci dell'agente, la più recente prima.
 * Ogni riga si apre per parametri e log; filtro "solo errori".
 */
export function AuditCard({ className }: { className?: string }) {
  const q = useAudit();
  const categories = useSettings()?.qbit_categories;
  const [onlyErrors, setOnlyErrors] = useState(false);
  const part: Part<AuditEntry[]> = q.data ? { kind: "ready", value: q.data } : q.isError ? { kind: "error", error: q.error } : { kind: "loading" };
  const errors = q.data?.filter((e) => e.outcome === "errore").length ?? 0;
  const shown = onlyErrors ? (q.data ?? []).filter((e) => e.outcome === "errore") : (q.data ?? []);

  return (
    <BlockCard block="registro" title="Registro dei comandi" description={`ultime ${AUDIT_LIMIT} voci`} busy={part.kind === "loading"} className={className}>
      {part.kind === "error" ? (
        <p className="text-sm text-muted">Registro non disponibile: {describeError(part.error).detail}.</p>
      ) : (
        <PartView part={part} skeleton={skeleton} isEmpty={(v) => v.length === 0} empty="Nessun comando eseguito finora.">
          {() => (
            <div className="flex flex-col gap-2">
              <div className="flex justify-end">
                <Switch size="sm" isSelected={onlyErrors} onChange={setOnlyErrors} isDisabled={errors === 0 && !onlyErrors}>
                  <Switch.Content>
                    <Switch.Control>
                      <Switch.Thumb />
                    </Switch.Control>
                    <span className="text-sm text-muted">solo errori ({errors})</span>
                  </Switch.Content>
                </Switch>
              </div>
              <ShowMore key={String(onlyErrors)} items={shown} limit={VISIBLE_ROWS} render={(e) => <AuditRow key={e.id} entry={e} categories={categories} />} />
            </div>
          )}
        </PartView>
      )}
    </BlockCard>
  );
}
