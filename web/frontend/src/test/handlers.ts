import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { Overview } from "../api/types";
import { audit, library, recode, historyMetrics, historySeries, me, overview } from "./fixtures";

export const handlers = [
  http.get("/api/overview", () => HttpResponse.json(overview)),
  http.get("/api/library", () => HttpResponse.json(library)),
  http.get("/api/library/recode", () => HttpResponse.json(recode)),
  http.get("/api/me", () => HttpResponse.json(me)),
  http.get("/api/audit", () => HttpResponse.json(audit)),
  http.get("/api/history", () => HttpResponse.json(historyMetrics)),
  http.get("/api/history/:metric", ({ params, request }) =>
    HttpResponse.json(historySeries(String(params.metric), new URL(request.url).searchParams.get("range") ?? "24h")),
  ),
];

export const server = setupServer(...handlers);

/** Sostituisce la risposta di `/api/overview` per un singolo test. */
export function serveOverview(body: Overview) {
  server.use(http.get("/api/overview", () => HttpResponse.json(body)));
}

/** `/api/overview` risponde con un errore del backend web (`{"detail": ...}`). */
export function failOverview(status: number, detail: string) {
  server.use(http.get("/api/overview", () => HttpResponse.json({ detail }, { status })));
}

/**
 * Registra le POST a `/api<path>` e risponde con `body` (stato `status`): i corpi ricevuti
 * finiscono in `calls`, così un test può dimostrare che l'API non è stata chiamata.
 */
export function recordPost(path: string, body: unknown, status = 200) {
  const calls: unknown[] = [];
  server.use(
    http.post(`/api${path}`, async ({ request }) => {
      calls.push(await request.json());
      return HttpResponse.json(body as object, { status });
    }),
  );
  return calls;
}

/** Risposta d'errore dell'API (`{"detail": ...}` con lo stato dato), per `serveJob`. */
export class HttpError {
  constructor(
    readonly status: number,
    readonly detail: string,
  ) {}
}

/**
 * `/api/jobs/<id>` risponde con le risposte date, una per richiesta (l'ultima poi resta);
 * un `HttpError` risponde con quello stato.
 */
export function serveJob(id: string, ...responses: unknown[]) {
  const calls = { n: 0 };
  server.use(
    http.get(`/api/jobs/${id}`, () => {
      const res = responses[Math.min(calls.n, responses.length - 1)];
      calls.n += 1;
      if (res instanceof HttpError) return HttpResponse.json({ detail: res.detail }, { status: res.status });
      return HttpResponse.json(res as object);
    }),
  );
  return calls;
}

/**
 * Registra le richieste a `/api/history/<metrica>` (`metric?range=`) e risponde con `body`
 * (o con i punti finti di `historySeries`).
 */
export function recordHistory(body?: (metric: string, range: string) => unknown) {
  const calls: string[] = [];
  server.use(
    http.get("/api/history/:metric", ({ params, request }) => {
      const metric = String(params.metric);
      const range = new URL(request.url).searchParams.get("range") ?? "24h";
      calls.push(`${metric}?range=${range}`);
      return HttpResponse.json((body ?? historySeries)(metric, range) as object);
    }),
  );
  return calls;
}

/** Sostituisce la risposta di `/api/library` per un singolo test. */
export function serveLibrary(body: unknown) {
  server.use(http.get("/api/library", () => HttpResponse.json(body as object)));
}

/** Sostituisce la risposta di `/api/library/recode` per un singolo test. */
export function serveRecode(body: unknown) {
  server.use(http.get("/api/library/recode", () => HttpResponse.json(body as object)));
}
