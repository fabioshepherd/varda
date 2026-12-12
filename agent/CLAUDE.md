# agent/ — agente di BadServer

Servizio systemd root sull'host; ascolta solo sul socket Unix. Contiene tutta la logica.

## Pacchetti
- `src/pokedex_azioni/`: logica riusabile, senza FastAPI (config, runner, modelli, collector, azioni). Riusabile dal futuro client MCP.
- `src/pokedex_agent/`: il servizio (db, sampler, api, cli).

## Convenzioni
- Ogni comando di sistema passa da `Runner` (`runner.py`) con argv a lista fissa nel codice; mai `shell=True`, mai stringhe di comando.
- `SubprocessRunner` solleva `ToolMissing` (eseguibile assente) o `CommandTimeout` (tempo scaduto): il collector le trasforma in `Unavailable`.
- Una fonte che fallisce diventa `Unavailable(error=...)` (`models.py`), mai un 500: la panoramica arriva comunque.
- Ogni azione che cambia qualcosa scrive il registro e, in caso di rifiuto, solleva `ActionError(status)`.
- Configurazione non segreta in `/etc/pokedex-agent/config.toml` (esempio: `config.example.toml`); segreti solo in `/etc/mcp-homeserver.env`, letti con `load_secrets`.
- `AGENT_BIN` (`config.py`) è il percorso dell'eseguibile installato sull'host.
- Parametri validati da modelli pydantic.
- `Db` (`pokedex_agent/db.py`): una connessione SQLite per operazione (WAL), orologio iniettabile `clock`; log del registro troncato a 64 KiB.

## Test
- `FakeRunner` con fixture in `tests/fixtures/` prese da output reali dei comandi, non inventati.
- Nei test usare `fabio@example.com` come login.
- Comandi: `cd agent && uv run pytest -q && uv run ruff check`
- Job lunghi (`jobs.py`): unità `systemd-run` con id `pokedex-job-<ts>-<hex4>`, l'id è validato con regex perché finisce in argv. `pokedex_azioni` non importa `pokedex_agent`: il registro è il Protocol `AuditLog` (`models.py`).
- Job: stato in `state_dir/jobs/<id>.json`, esito in `<id>.result.json` scritto da `write_job_result` (a fine job, chiamata dai sottocomandi `run-*`); senza file di esito un job non attivo è "errore", mai "ok". `JobRunner.reconcile()` chiude le voci rimaste "in_corso" (da chiamare all'avvio e ogni minuto).
- Firewall (`firewall.py`, regole in `.claude/rules/firewall.md`): stato in `state_dir/fw-pending.json` + `state_dir/fw-snapshot/`, scritti atomicamente con fsync e la copia validata (`*filter`/`COMMIT`); un flock su `state_dir/fw.lock` (attesa massima 90 s, poi 503) serializza agente e `fw-revert`; le funzioni accettano `ufw_dir` per i test. Il timer transitorio scatta una volta sola: se `revert` fallisce (es. `ufw reload`) pending resta e riprovano `reconcile_firewall` (ogni minuto, da deadline + 5 s, se il timer non è attivo) e `recover_on_startup`. Porte validate solo con cifre ASCII; porta illeggibile ⇒ rifiuto.
- Firewall: le modifiche fatte via SSH durante la finestra di 120 s vanno perse se la modifica viene annullata (si ripristina la copia di prima).
- Firewall: l'eliminazione tocca una sola famiglia IP (v4 o v6); la regola gemella dell'altra famiglia resta.
- "Da fare" (`todo.py`): `OverviewParts` (parti della panoramica, ciascuna `T | Unavailable | None`; vive in `todo.py` e non in `models.py` perché i collector importano `models` → ciclo) e `build_todo(ov, cfg)`; id stabili, ordinamento per gravità poi per ordine delle regole; `None` = non calcolata, nessuna voce.
