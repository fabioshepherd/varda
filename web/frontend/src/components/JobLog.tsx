import { Button, Chip, Modal, Spinner, Tooltip, toast } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../api/client";
import { JOB_POLL_MS, overviewKey, useJob } from "../api/queries";
import type { Job, JobState } from "../api/types";
import { formatClock } from "../format";

/**
 * Job seguito dalla pagina: `kind` dice quale pulsante lo ha avviato ("apt", "images",
 * "images:<progetto>"), `title` è il titolo del log ("Aggiornamento apt").
 * L'agente non espone i job in corso nella panoramica: l'ultimo resta in sessionStorage,
 * così dopo un ricaricamento il pulsante è ancora "in corso" e il log si riapre.
 */
interface TrackedJob {
  id: string;
  kind: string;
  title: string;
}

export const JOB_STORAGE_KEY = "pokedex.job";

function loadTracked(): TrackedJob | null {
  try {
    const raw = sessionStorage.getItem(JOB_STORAGE_KEY);
    if (!raw) return null;
    const v: unknown = JSON.parse(raw);
    if (v && typeof v === "object" && "id" in v && "kind" in v && "title" in v) {
      const { id, kind, title } = v as Record<string, unknown>;
      if (typeof id === "string" && typeof kind === "string" && typeof title === "string") return { id, kind, title };
    }
  } catch {
    // valore rovinato: si ignora
  }
  return null;
}

function saveTracked(job: TrackedJob | null) {
  try {
    if (job) sessionStorage.setItem(JOB_STORAGE_KEY, JSON.stringify(job));
    else sessionStorage.removeItem(JOB_STORAGE_KEY);
  } catch {
    // sessionStorage non disponibile: il job si segue solo finché la pagina resta aperta
  }
}

interface JobsContextValue {
  /** Un job seguito è ancora in corso (di questo tipo, se dato). */
  isRunning: (kind?: string) => boolean;
  /** Segue un job appena avviato dall'agente e apre il log. */
  track: (job: Job, kind: string, title: string) => void;
  /** Riapre il log del job seguito. */
  open: () => void;
  /** Titolo del job seguito ("Aggiornamento apt"). */
  title: string | null;
  /** Perché le altre azioni sono ferme ("in corso: aggiornamento apt"), o `null`. */
  busyReason: string | null;
}

const JobsContext = createContext<JobsContextValue | null>(null);

export function useJobs(): JobsContextValue {
  const ctx = useContext(JobsContext);
  if (!ctx) throw new Error("useJobs fuori da JobsProvider");
  return ctx;
}

const OUTCOME: Record<JobState, { label: string; color: "accent" | "success" | "danger" }> = {
  in_corso: { label: "in corso", color: "accent" },
  ok: { label: "completato", color: "success" },
  errore: { label: "non riuscito", color: "danger" },
};

export function JobsProvider({ pollMs = JOB_POLL_MS, children }: { pollMs?: number; children: ReactNode }) {
  const client = useQueryClient();
  const [tracked, setTracked] = useState<TrackedJob | null>(loadTracked);
  const [isOpen, setOpen] = useState(false);
  const job = useJob(tracked?.id ?? null, pollMs);
  const state: JobState | undefined = job.data?.state;
  const finished = state !== undefined && state !== "in_corso";

  // Job finito: la panoramica cambia (pacchetti, immagini); se il log è chiuso, un toast.
  const notified = useRef<string | null>(null);
  useEffect(() => {
    if (!tracked || !finished || notified.current === tracked.id) return;
    notified.current = tracked.id;
    saveTracked(null);
    void client.invalidateQueries({ queryKey: overviewKey });
    if (!isOpen) {
      const text = `${tracked.title}: ${OUTCOME[state].label}`;
      if (state === "ok") toast.success(text);
      else toast.danger(text, { description: "Il log è nel registro delle azioni.", timeout: 8000 });
      setTracked(null);
    }
  }, [tracked, finished, state, isOpen, client]);

  // L'agente non conosce più il job (es. stato perso): si smette di seguirlo.
  useEffect(() => {
    if (job.error instanceof ApiError && job.error.status === 404) {
      saveTracked(null);
      setTracked(null);
    }
  }, [job.error]);

  const track = useCallback((j: Job, kind: string, title: string) => {
    const next = { id: j.id, kind, title };
    notified.current = null;
    saveTracked(next);
    setTracked(next);
    setOpen(true);
  }, []);

  const onOpenChange = useCallback(
    (open: boolean) => {
      setOpen(open);
      if (!open && finished) setTracked(null);
    },
    [finished],
  );

  const value = useMemo<JobsContextValue>(
    () => ({
      isRunning: (kind) => tracked !== null && !finished && (kind === undefined || tracked.kind === kind),
      track,
      open: () => setOpen(true),
      title: tracked?.title ?? null,
      busyReason: tracked !== null && !finished ? `in corso: ${tracked.title.charAt(0).toLowerCase()}${tracked.title.slice(1)}` : null,
    }),
    [tracked, finished, track],
  );

  return (
    <JobsContext.Provider value={value}>
      {children}
      {tracked && <JobLog
          title={tracked.title}
          job={job.data}
          waiting={job.isError && !finished}
          isOpen={isOpen}
          onOpenChange={onOpenChange}
        />}
    </JobsContext.Provider>
  );
}

/**
 * Log di un job: stato dal vivo (ogni 2 s), log monospazio che segue la coda finché
 * l'utente non scorre in su, esito finale. Chiudere non interrompe il job.
 */
function JobLog({
  title,
  job,
  waiting,
  isOpen,
  onOpenChange,
}: {
  title: string;
  job: Job | undefined;
  /** L'ultima lettura non è riuscita (agente o dashboard in riavvio): si riprova. */
  waiting: boolean;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const outcome = OUTCOME[job?.state ?? "in_corso"];
  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={onOpenChange}>
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger aria-label="Chiudi il log" />
          <Modal.Header className="gap-2">
            <Modal.Heading>{title}</Modal.Heading>
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
              <span role="status">
                <Chip size="sm" variant="soft" color={outcome.color}>
                  {job?.state === "in_corso" || job === undefined ? <Spinner size="sm" color="current" className="size-3" aria-hidden="true" /> : null}
                  {outcome.label}
                </Chip>
              </span>
              {job && <span className="tabular-nums">avviato alle {formatClock(job.started_at * 1000)}</span>}
              {waiting && <span>in attesa dell'agente…</span>}
            </div>
          </Modal.Header>
          <Modal.Body>
            <LogView log={job?.log ?? ""} running={job?.state !== "ok" && job?.state !== "errore"} />
          </Modal.Body>
          <Modal.Footer className="items-center">
            <p className="me-auto text-xs text-muted">Chiudere questa finestra non interrompe il lavoro.</p>
            <Button slot="close" variant="secondary">
              Chiudi
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

function LogView({ log, running }: { log: string; running: boolean }) {
  const ref = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [log]);
  return (
    <pre
      ref={ref}
      tabIndex={0}
      aria-label="Log del lavoro"
      onScroll={(e) => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className="max-h-[55vh] min-h-40 overflow-auto rounded-2xl bg-default p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere outline-none focus-visible:focus-ring"
    >
      {log || (running ? "In attesa delle prime righe…" : "Nessun output.")}
    </pre>
  );
}

/**
 * Pulsante che avvia un job. Mentre il job di questo tipo è in corso mostra lo spinner e
 * riapre il log; mentre ne gira un altro è disabilitato (l'agente risponderebbe 409).
 */
export function JobButton({
  kind,
  label,
  onPress,
  ariaLabel,
  size = "sm",
  variant = "secondary",
  isPending,
  className,
}: {
  kind: string;
  label: ReactNode;
  onPress: () => void;
  ariaLabel?: string;
  size?: "sm" | "md";
  variant?: "secondary" | "tertiary" | "ghost" | "outline";
  className?: string;
  /** La richiesta di avvio è in volo. */
  isPending?: boolean;
}) {
  const jobs = useJobs();
  if (jobs.isRunning(kind)) {
    return (
      <Button size={size} variant="secondary" aria-label={`${jobs.title ?? "Lavoro"} in corso, mostra il log`} onPress={jobs.open}>
        <Spinner size="sm" color="current" />
        in corso
      </Button>
    );
  }
  return (
    <DisabledReason reason={jobs.busyReason}>
      <Button size={size} variant={variant} className={className} aria-label={ariaLabel} isPending={isPending} isDisabled={jobs.isRunning()} onPress={onPress}>
        {({ isPending: pending }) => (
          <>
            {pending && <Spinner size="sm" color="current" />}
            {label}
          </>
        )}
      </Button>
    </DisabledReason>
  );
}

/**
 * Un pulsante disabilitato non riceve né puntatore né fuoco: il motivo sta in un Tooltip su
 * un gruppo raggiungibile da tastiera che lo contiene (nome accessibile = motivo).
 */
export function DisabledReason({ reason, children }: { reason: string | null; children: ReactNode }) {
  if (reason === null) return <>{children}</>;
  return (
    <Tooltip delay={200}>
      <Tooltip.Trigger role="group" aria-label={reason} className="inline-flex rounded-2xl outline-none focus-visible:focus-ring">
        {children}
      </Tooltip.Trigger>
      <Tooltip.Content>
        <p>{reason.charAt(0).toUpperCase() + reason.slice(1)}</p>
      </Tooltip.Content>
    </Tooltip>
  );
}
