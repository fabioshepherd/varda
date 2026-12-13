# web/ — backend web di BadServer

Container non root, senza segreti. Sta fra `tailscale serve` e l'agente: autentica, controlla CSRF, inoltra un elenco chiuso di rotte sul socket Unix dell'agente e serve il frontend compilato. Nessuna logica di dominio: quella sta nell'agente.

## Moduli (`src/varda_web/`)
- `app.py`: `create_app(allowed_login, agent_socket, static_dir, transport=None)`; middleware di accesso, `/api/me`, smistamento, file statici.
- `auth.py`: login ammesso, nome Tailscale, controllo di stessa origine, Content-Type JSON.
- `proxy.py`: tabella `ROUTES`/`PARAM_ROUTES`, inoltro con httpx, limiti e tempi.
- `__main__.py`: avvio da variabili d'ambiente (`python -m varda_web` o `varda-web`).

## Regole
- Rotta nuova: aggiungerla all'agente **e** alla tabella in `proxy.py`; niente inoltri generici per prefisso. Il resto di `/api/*` → 404 senza contattare l'agente; `/api/*` non riceve mai `index.html`.
- Parametri di percorso solo con `PARAM_RE` (`[a-z0-9:_-]{1,64}`, `fullmatch`); il percorso inoltrato è ricostruito dai pezzi validati.
- All'agente vanno solo `Content-Type` e `Accept` (mai `Tailscale-*`, cookie, `Authorization`, intestazioni hop-by-hop); al browser tornano stato, corpo e `Content-Type` dell'agente, più `Cache-Control: no-store`.
- `GET`/`HEAD /healthz` (percorso esatto) è l'unica rotta senza login: risponde solo `ok` (testo, `no-store`), non contatta l'agente, nessun dato. Serve al controllo di salute del container.
- Accesso: `Tailscale-User-Login` presente una sola volta e uguale a `VARDA_ALLOWED_LOGIN` (parte locale esatta, dominio senza maiuscole), altrimenti 403. Metodi diversi da GET/HEAD: `Sec-Fetch-Site: same-origin`, oppure (se manca) `Origin` = `https://<Host>` o `https://<X-Forwarded-Host>`, altrimenti 403; `Content-Type` non JSON → 415.
- Corpo massimo 16 KiB (413). Tempi verso l'agente: 15 s per GET, 100 s per POST (il lucchetto dell'agente attende fino a 90 s). Agente irraggiungibile → 502 `agente non raggiungibile`; tempo scaduto → 504 `l'agente non ha risposto in tempo`.
- Errori sempre `{"detail": str}` in italiano. Documentazione OpenAPI di FastAPI disattivata.
- File statici: solo dentro `VARDA_STATIC_DIR`; percorso sconosciuto → `index.html` con `Cache-Control: no-store`. Percorso con un byte nullo → 404 (mai 500).
- I test di autenticazione e CSRF non si indeboliscono né si cancellano.

## Configurazione (variabili d'ambiente)
`VARDA_ALLOWED_LOGIN` (obbligatoria: senza, l'avvio è rifiutato), `VARDA_AGENT_SOCKET` (default `/run/varda-agent/agent.sock`), `VARDA_STATIC_DIR` (vuota = niente frontend), `VARDA_HOST` (default `127.0.0.1`), `VARDA_PORT` (default `8088`).

## Immagine (`Dockerfile`, build dalla radice: `docker build -f web/Dockerfile .`)
- Stadi: `node:24-alpine` (frontend, `npm ci`, build e `check:size`) → `python:3.13-slim` con uv (venv da `uv.lock`, `--no-dev`) → finale `python:3.13-slim` con solo venv e `/app/static`, utente `10001:10001`, `python -m varda_web` (un processo) su `0.0.0.0:8080`, `HEALTHCHECK` su `/healthz`.
- Contesto ristretto da `.dockerignore` (radice): solo `web/` senza `node_modules`/`dist`. File nuovo da mettere nell'immagine → aggiungerlo lì.
- Compose di esempio: `compose.example.yaml` (radice): porta solo `127.0.0.1:8088`, `read_only`, `cap_drop: [ALL]`, `no-new-privileges`, `group_add` col gid di `varda`, `mem_limit: 128m`.

## Test
- `cd web && uv run pytest -q && uv run ruff check`
- Agente finto con `httpx.MockTransport` (`tests/conftest.py`); login nei test solo `fabio@example.com`. `TestClient` di Starlette usa `httpx2` (dipendenza di sviluppo).
- Rotte inoltrate all'agente per i container: `POST /actions/container`, `POST /actions/project`, `GET /containers/logs` (la query string passa già com'è, vedi `proxy.py`).
