import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, apiGet, apiPost } from "./client";
import type { Me, Overview, Unavailable } from "./types";

export const overviewKey = ["overview"] as const;
export const meKey = ["me"] as const;

/** Nessun nuovo tentativo quando ripetere non serve (accesso negato, richiesta errata). */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 2;
}

/** Aggiornamento automatico della panoramica (piano: ogni 30 s). */
export const OVERVIEW_REFETCH_MS = 30_000;

export function useOverview(refetchInterval: number = OVERVIEW_REFETCH_MS) {
  return useQuery({
    queryKey: overviewKey,
    queryFn: () => apiGet<Overview>("/overview"),
    refetchInterval,
    refetchOnWindowFocus: true,
  });
}

/**
 * Azione che cambia qualcosa (Task 14–15): POST JSON a `/api<path>`, poi panoramica da
 * rileggere, sia in caso di successo sia di errore (lo stato può essere cambiato comunque).
 */
export function useApiMutation<TResult, TBody = Record<string, unknown>>(path: string) {
  const client = useQueryClient();
  return useMutation<TResult, unknown, TBody>({
    mutationFn: (body) => apiPost<TResult>(path, body),
    onSettled: () => client.invalidateQueries({ queryKey: overviewKey }),
  });
}

export function useMe() {
  return useQuery({ queryKey: meKey, queryFn: () => apiGet<Me>("/me"), staleTime: Infinity });
}

/** Le parti della panoramica che possono essere `T | Unavailable | null`. */
export type PartKey = "system" | "containers" | "downloads" | "qbit_setup" | "apt" | "images" | "security" | "firewall";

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
