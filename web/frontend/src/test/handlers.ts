import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { Overview } from "../api/types";
import { me, overview } from "./fixtures";

export const handlers = [
  http.get("/api/overview", () => HttpResponse.json(overview)),
  http.get("/api/me", () => HttpResponse.json(me)),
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
