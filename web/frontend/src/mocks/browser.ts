/*
 * MSW nel browser, solo con `npm run dev` e `?mock=<scenario>` (vedi `main.tsx`): l'API finta
 * per gli screenshot e per provare l'interfaccia senza agente. Il service worker lo serve il
 * plugin `mswWorker` di `vite.config.ts`, solo in sviluppo: niente di questo finisce nel bundle.
 */
import { http, HttpResponse } from "msw";
import { setupWorker } from "msw/browser";
import { audit, fwConfirmResult, fwPreviewAdd, fwRevertResult, historyMetrics, me, restartResult } from "../test/fixtures";
import { type Scenario, scenarioHistory, scenarioOverview } from "./scenarios";

export async function startMock(scenario: Scenario) {
  const ov = scenarioOverview(scenario);
  const ok = (body: unknown) => () => HttpResponse.json(body as object);
  const worker = setupWorker(
    http.get("/api/overview", ok(ov)),
    http.get("/api/me", ok(me)),
    http.get("/api/audit", ok(audit)),
    http.get("/api/history", ok(historyMetrics)),
    http.get("/api/history/:metric", ({ params, request }) =>
      HttpResponse.json(scenarioHistory(String(params.metric), new URL(request.url).searchParams.get("range") ?? "24h", ov.generated_at)),
    ),
    http.post("/api/actions/container-restart", ok(restartResult)),
    http.post("/api/actions/firewall/preview", ok(fwPreviewAdd)),
    http.post("/api/actions/firewall/confirm", ok(fwConfirmResult)),
    http.post("/api/actions/firewall/revert", ok(fwRevertResult)),
  );
  await worker.start({ quiet: true });
}
