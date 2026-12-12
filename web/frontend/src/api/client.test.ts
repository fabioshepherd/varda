import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../test/handlers";
import { ApiError, apiGet, apiPost, describeError } from "./client";

describe("client", () => {
  it("sends JSON with same-origin credentials", async () => {
    let seen: Request | undefined;
    server.use(
      http.post("/api/actions/reboot", ({ request }) => {
        seen = request;
        return HttpResponse.json({ ok: true });
      }),
    );
    await expect(apiPost("/actions/reboot", {})).resolves.toEqual({ ok: true });
    expect(seen!.headers.get("content-type")).toBe("application/json");
    expect(seen!.credentials).toBe("same-origin");
    expect(await seen!.text()).toBe("{}");
  });

  it("turns error responses into ApiError with the backend detail", async () => {
    server.use(http.get("/api/overview", () => HttpResponse.json({ detail: "agente non raggiungibile" }, { status: 502 })));
    const err = await apiGet("/overview").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 502, detail: "agente non raggiungibile" });
  });

  it("keeps a readable detail when the body is not JSON", async () => {
    server.use(http.get("/api/overview", () => new HttpResponse("Bad Gateway", { status: 502 })));
    await expect(apiGet("/overview")).rejects.toMatchObject({ status: 502, detail: "errore HTTP 502" });
  });

  it("maps network failures to status 0", async () => {
    server.use(http.get("/api/overview", () => HttpResponse.error()));
    await expect(apiGet("/overview")).rejects.toMatchObject({ status: 0 });
  });

  it("describes errors in Italian", () => {
    expect(describeError(new ApiError(502, "agente non raggiungibile")).title).toBe("Agente non disponibile");
    expect(describeError(new ApiError(504, "l'agente non ha risposto in tempo")).title).toBe("Agente non disponibile");
    expect(describeError(new ApiError(403, "accesso negato")).title).toBe("Accesso non consentito");
    expect(describeError(new ApiError(0, "rete")).title).toBe("Server non raggiungibile");
    expect(describeError(new ApiError(500, "boh"))).toEqual({ title: "Errore del server", detail: "boh" });
  });
});

describe("client success bodies", () => {
  it("returns undefined for 204 and for an empty body", async () => {
    server.use(http.post("/api/actions/a", () => new HttpResponse(null, { status: 204 })));
    await expect(apiPost("/actions/a")).resolves.toBeUndefined();
    server.use(http.post("/api/actions/b", () => new HttpResponse("", { status: 200 })));
    await expect(apiPost("/actions/b")).resolves.toBeUndefined();
  });

  it("wraps a non-JSON success body in ApiError", async () => {
    server.use(http.get("/api/overview", () => new HttpResponse("<html>proxy</html>", { status: 200 })));
    const err = await apiGet("/overview").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 200, detail: "risposta non valida dal server" });
  });
});
