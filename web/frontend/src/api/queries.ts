import { type UseQueryResult, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionFailedError, ApiError, apiGet, apiPost } from "./client";
import type { AuditEntry, ContainerLogs, HistoryPoint, Job, Library, RecodeReport, Me, Overview, Settings, Unavailable } from "./types";

export const overviewKey = ["overview"] as const;
export const meKey = ["me"] as const;
export const auditKey = ["audit"] as const;

/** Nessun nuovo tentativo quando ripetere non serve (accesso negato, richiesta errata). */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 2;
}

/** Aggiornamento automatico della panoramica (piano: ogni 30 s). */
export const OVERVIEW_REFETCH_MS = 30_000;
/** Con una modifica del firewall in attesa di conferma (Task 15): ogni 5 s. */
export const FW_PENDING_REFETCH_MS = 5_000;

/** Modifica del firewall in attesa, se la panoramica la riporta. */
export function firewallPending(data: Overview | undefined) {
  const fw = data?.firewall;
  return fw && !isUnavailable(fw) ? fw.pending : null;
}

/**
 * Intervallo di aggiornamento: 5 s finché una modifica del firewall aspetta conferma, da
 * qualsiasi scheda (tutti gli osservatori usano la stessa funzione), altrimenti 30 s.
 */
export function overviewRefetchMs(data: Overview | undefined): number {
  return firewallPending(data) ? FW_PENDING_REFETCH_MS : OVERVIEW_REFETCH_MS;
}

export function useOverview(refetchInterval?: number) {
  return useQuery({
    queryKey: overviewKey,
    queryFn: () => apiGet<Overview>("/overview"),
    refetchInterval: refetchInterval ?? ((query) => overviewRefetchMs(query.state.data)),
    refetchOnWindowFocus: true,
  });
}

/**
 * Impostazioni dell'agente (`/etc/varda-agent/config.toml`: soglie, categorie del magnet,
 * porte d'accesso, finestra del firewall). `undefined` finché la panoramica non è arrivata:
 * chi le usa non mostra nulla che ne dipenda, senza valori di riserva scritti qui.
 */
export function useSettings(): Settings | undefined {
  return useOverview().data?.settings;
}

/** Un `ActionResult` con `ok: false`: le risposte senza `ok` (job, firewall) non lo sono. */
function isFailedResult(value: unknown): value is { ok: false; message?: string } {
  return typeof value === "object" && value !== null && "ok" in value && value.ok === false;
}

/**
 * Azione che cambia qualcosa (Task 14–15): POST JSON a `/api<path>`, poi panoramica da
 * rileggere, sia in caso di successo sia di errore (lo stato può essere cambiato comunque).
 * Un risultato `ok: false` diventa un `ActionFailedError` (va in `onError`, mai in
 * `onSuccess`): nessun chiamante può scambiarlo per un successo.
 */
export function useApiMutation<TResult, TBody = Record<string, unknown>>(path: string) {
  const client = useQueryClient();
  return useMutation<TResult, unknown, TBody>({
    mutationFn: async (body) => {
      const result = await apiPost<TResult>(path, body);
      if (isFailedResult(result)) throw new ActionFailedError(result.message || "azione non riuscita");
      return result;
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: auditKey }); // nuova voce nel registro
      return client.invalidateQueries({ queryKey: overviewKey });
    },
  });
}

/**
 * Log di un container (`GET /containers/logs`): nessun aggiornamento automatico, si rilegge
 * solo dal pulsante "Rileggi" (`refetch`); a finestra chiusa non parte.
 */
export function useContainerLogs(name: string, lines: 100 | 500, enabled: boolean) {
  return useQuery({
    queryKey: ["container-logs", name, lines] as const,
    queryFn: () => apiGet<ContainerLogs>(`/containers/logs?name=${encodeURIComponent(name)}&lines=${lines}`),
    enabled,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

/** Un job (apt, immagini) va riletto ogni 2 s finché è in corso (piano, Task 14). */
export const JOB_POLL_MS = 2_000;

export const jobKey = (id: string) => ["job", id] as const;

/**
 * Stato e log di un job. Continua a interrogare l'agente finché il job è in corso **o non se
 * ne sa ancora niente** (un aggiornamento apt può riavviare Docker e con lui la dashboard:
 * le prime letture falliscono); smette solo a job finito o con 404 (job sconosciuto).
 */
export function useJob(id: string | null, pollMs: number = JOB_POLL_MS) {
  return useQuery({
    queryKey: jobKey(id ?? ""),
    queryFn: () => apiGet<Job>(`/jobs/${encodeURIComponent(id ?? "")}`),
    enabled: id !== null,
    refetchInterval: (query) => {
      const { data, error } = query.state;
      if (error instanceof ApiError && error.status === 404) return false;
      return data === undefined || data.state === "in_corso" ? pollMs : false;
    },
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: false,
  });
}

export function useMe() {
  return useQuery({ queryKey: meKey, queryFn: () => apiGet<Me>("/me"), staleTime: Infinity });
}

/** Le parti della panoramica che possono essere `T | Unavailable | null`. */
export type PartKey = "system" | "containers" | "downloads" | "qbit_setup" | "qbit_mounts" | "apt" | "images" | "security" | "firewall";

type PartValue<K extends PartKey> = Exclude<NonNullable<Overview[K]>, Unavailable>;

/** Stato di una parte, già separato nei casi che ogni blocco deve mostrare. */
export type Part<T> =
  | { kind: "loading" }
  | { kind: "error"; error: unknown }
  | { kind: "unavailable"; error: string }
  | { kind: "pending" }
  | { kind: "ready"; value: T };

export function isUnavailable(value: unknown): value is Unavailable {
  return typeof value === "object" && value !== null && !Array.isArray(value) && "error" in value;
}

export function toPart<T>(value: T | Unavailable | null | undefined): Part<T> {
  if (value === null || value === undefined) return { kind: "pending" };
  if (isUnavailable(value)) return { kind: "unavailable", error: value.error };
  return { kind: "ready", value };
}

/**
 * Una parte della panoramica. Con dati già ricevuti mostra quelli anche se l'ultimo
 * aggiornamento è fallito (l'errore lo segnala l'avviso in cima alla pagina).
 */
export function useOverviewPart<K extends PartKey>(key: K): Part<PartValue<K>> {
  const q = useOverview();
  if (q.data !== undefined) return toPart(q.data[key] as PartValue<K> | Unavailable | null | undefined);
  if (q.isError) return { kind: "error", error: q.error };
  return { kind: "loading" };
}

/** Intervalli dello storico accettati dall'agente (`GET /history/{metric}?range=`). */
export type HistoryRange = "24h" | "7d" | "30d";

/** Lo storico cambia al più ogni minuto (campioni della SoC): si rilegge ogni 60 s. */
export const HISTORY_REFETCH_MS = 60_000;

/** Nomi delle metriche con almeno un campione (`soc_temp`, `disk_free_bytes`, `disk_temp:sda`…). */
export function useHistoryMetrics() {
  return useQuery({
    queryKey: ["history"],
    queryFn: () => apiGet<string[]>("/history"),
    refetchInterval: HISTORY_REFETCH_MS,
  });
}

/** Opzioni della query di una metrica (anche per `useQueries`, una serie per disco). */
export function historyQuery(metric: string, range: HistoryRange) {
  return {
    queryKey: ["history", metric, range],
    queryFn: () => apiGet<HistoryPoint[]>(`/history/${encodeURIComponent(metric)}?range=${range}`),
    refetchInterval: HISTORY_REFETCH_MS,
  };
}

export function useHistory(metric: string, range: HistoryRange) {
  return useQuery(historyQuery(metric, range));
}

/** Più metriche nello stesso intervallo (una serie per disco): dati solo quando ci sono tutte. */
export interface HistorySeries {
  data: HistoryPoint[][] | undefined;
  isError: boolean;
  error: unknown;
}

function combineHistory(results: UseQueryResult<HistoryPoint[]>[]): HistorySeries {
  const failed = results.find((r) => r.isError);
  const ready = results.every((r) => r.data !== undefined);
  return { data: ready ? results.map((r) => r.data!) : undefined, isError: failed !== undefined, error: failed?.error ?? null };
}

export function useHistorySeries(metrics: readonly string[], range: HistoryRange): HistorySeries {
  return useQueries({ queries: metrics.map((m) => historyQuery(m, range)), combine: combineHistory });
}

/**
 * Durata delle finestre dell'agente (`RANGES` in `varda_agent/api.py`): il grafico mostra
 * `[generated_at − finestra, generated_at]`, così le ore senza campioni ai bordi si vedono.
 */
export const RANGE_SECONDS: Record<HistoryRange, number> = { "24h": 86_400, "7d": 7 * 86_400, "30d": 30 * 86_400 };

/** Registro dei comandi (ultime `limit` voci, la più recente prima). */
export const AUDIT_LIMIT = 100;

export function useAudit(limit: number = AUDIT_LIMIT) {
  return useQuery({
    queryKey: [...auditKey, limit],
    queryFn: () => apiGet<AuditEntry[]>(`/audit?limit=${limit}`),
    refetchInterval: OVERVIEW_REFETCH_MS,
  });
}

/** Libreria (Task 11): ogni 60 s mentre la scheda è aperta, ogni 3 s finché l'agente ricalcola. */
export const LIBRARY_REFETCH_MS = 60_000;
export const LIBRARY_REFRESHING_MS = 3_000;
export const libraryKey = ["library"] as const;

export function libraryRefetchMs(data: Library | undefined): number {
  return data?.refreshing ? LIBRARY_REFRESHING_MS : LIBRARY_REFETCH_MS;
}

/** `enabled` falso (scheda non visibile): nessuna richiesta, il disco USB resta a riposo. */
export function useLibrary(enabled = true) {
  return useQuery({
    queryKey: libraryKey,
    queryFn: () => apiGet<Library>("/library"),
    enabled,
    refetchInterval: (query) => libraryRefetchMs(query.state.data),
  });
}

/** Candidati alla ricodifica (Task 13): ogni 60 s, ogni 10 s mentre l'analisi gira. */
export const RECODE_REFETCH_MS = 60_000;
export const RECODE_SCANNING_MS = 10_000;
export const recodeKey = ["library", "recode"] as const;

export function recodeRefetchMs(data: RecodeReport | undefined): number {
  return data?.scan.running ? RECODE_SCANNING_MS : RECODE_REFETCH_MS;
}

/** Il pannello esiste solo da attivo: fuori dalla scheda nessuna richiesta. */
export function useRecode() {
  return useQuery({
    queryKey: recodeKey,
    queryFn: () => apiGet<RecodeReport>("/library/recode"),
    refetchInterval: (query) => recodeRefetchMs(query.state.data),
  });
}
