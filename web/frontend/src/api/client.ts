/** Errore di una chiamata a `/api/*`: `status` 0 = rete o server irraggiungibile. */
export class ApiError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(detail);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

/**
 * L'agente ha risposto 200 ma con `ok: false` (azione tentata e non riuscita). È un errore a
 * tutti gli effetti: mai mostrato come un successo (`useApiMutation` lo lancia). Lo stato resta
 * 200, così non passa per un esito incerto (0 o 5xx).
 */
export class ActionFailedError extends ApiError {
  constructor(message: string) {
    super(200, message);
    this.name = "ActionFailedError";
  }
}

async function request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const url = new URL(`/api${path}`, window.location.href);
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "il server della dashboard non risponde");
  }
  if (!res.ok) throw new ApiError(res.status, await readDetail(res));
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (text.trim() === "") return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError(res.status, "risposta non valida dal server");
  }
}

async function readDetail(res: Response): Promise<string> {
  try {
    const data: unknown = await res.json();
    if (data && typeof data === "object" && "detail" in data && typeof data.detail === "string") {
      return data.detail;
    }
  } catch {
    // corpo non JSON (es. pagina di errore di un proxy): si usa il codice
  }
  return `errore HTTP ${res.status}`;
}

export function apiGet<T>(path: string): Promise<T> {
  return request<T>("GET", path);
}

export function apiPost<T>(path: string, body: unknown = {}): Promise<T> {
  return request<T>("POST", path, body);
}

/** Titolo e dettaglio in italiano per un errore qualsiasi. */
export function describeError(err: unknown): { title: string; detail: string } {
  if (!(err instanceof ApiError)) {
    return { title: "Errore inatteso", detail: err instanceof Error ? err.message : String(err) };
  }
  switch (err.status) {
    case 0:
      return { title: "Server non raggiungibile", detail: err.detail };
    case 403:
      return { title: "Accesso non consentito", detail: err.detail };
    case 502:
    case 504:
      return { title: "Agente non disponibile", detail: err.detail };
    default:
      return { title: "Errore del server", detail: err.detail };
  }
}
