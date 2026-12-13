# Varda

## Cos'è
Dashboard di BadServer (Raspberry Pi 4, Debian 13 aarch64): un solo utente, accesso solo via Tailscale. Stato, striscia "Da fare", scheda Libreria (cancellazione, candidati H.265), comandi da elenco chiuso, storico 90 giorni.
Spec e piano: `docs/superpowers/` (spec in `specs/`, piano in `plans/`). Leggili prima di cambiare il comportamento.

## Architettura
- `agent/`: servizio systemd root, ascolta solo sul socket Unix `/run/varda-agent/agent.sock`; contiene tutta la logica (`varda_azioni` riusabile, `varda_agent` servizio).
- `web/`: container non root, senza segreti; autentica con le intestazioni di Tailscale Serve, inoltra un elenco chiuso di rotte all'agente e serve il frontend React compilato (`web/frontend/`).

## Invarianti di sicurezza (non negoziabili)
- Nessun comando arbitrario e mai `shell=True`: ogni comando è una lista di argomenti fissa nel codice, parametri validati da modelli pydantic.
- Root solo nell'agente. Il container non ha segreti né socket Docker.
- Ogni azione che cambia qualcosa passa da conferma e registro.
- Non indebolire le protezioni del firewall: regole bloccate e annullamento automatico in 120 s (vedi `.claude/rules/firewall.md`).
- Nessun indirizzo email o login reale nel codice o nei test: usare `fabio@example.com`.

## Comandi
- Agente: `cd agent && uv run pytest -q && uv run ruff check && uv run ruff format --check`
- Web (backend): `cd web && uv run pytest -q`
- Frontend: `cd web/frontend && npm run typecheck && npm test && npm run build`
- Dopo ogni modifica alle rotte dell'agente: `npm run gen:api` (in `web/frontend`) e versionare `agent/openapi.json` e `schema.d.ts` (la CI controlla che siano aggiornati).
- `ffprobe` (pacchetto `ffmpeg`) è installato sull'host da `agent/install.sh`: serve alla Libreria.
- Pacchetto: `shellcheck agent/install.sh`; immagine `docker build -f web/Dockerfile .` (dalla radice). L'immagine arm64 la pubblica la CI (job `image`, solo push su `main`).

## Modo di lavorare
- TDD: prima il test che fallisce.
- Fixture dagli output reali dei comandi (`agent/tests/fixtures/`), non inventati.
- Commit piccoli, messaggi in italiano.
- Interfaccia in italiano; codice e identificatori in inglese.
- La dashboard non modifica sé stessa: Claude Code resta il canale di sviluppo.
- UI: prima di scrivere componenti usare la skill `heroui-react` (e `heroui-theming` per il tema) e il server MCP `heroui-react`.
- Chi cambia una convenzione aggiorna il `CLAUDE.md` del pacchetto nello stesso commit.

## Dove guardare
- `docs/installazione.md`: installazione sulla Pi (per il proprietario); `agent/install.sh`, `web/Dockerfile`, `compose.example.yaml`
- `agent/CLAUDE.md`: agente e logica
- `web/CLAUDE.md`: backend web
- `web/frontend/CLAUDE.md`: frontend
