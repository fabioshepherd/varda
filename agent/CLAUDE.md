# agent/ — agente di BadServer

Servizio systemd root sull'host; ascolta solo sul socket Unix. Contiene tutta la logica.

## Pacchetti
- `src/pokedex_azioni/`: logica riusabile, senza FastAPI (config, runner, modelli, collector, azioni). Riusabile dal futuro client MCP.
- `src/pokedex_agent/`: il servizio. `api.py` rotte (`create_app(deps)`), `deps.py` `Deps` iniettabili e dipendenze reali, `overview.py` assemblaggio della panoramica, `loops.py` avvio/riconciliazione/cicli/cache aggiornamenti, `sampler.py` campioni dello storico, `cli.py` sottocomandi, `fake.py` agente finto (`serve --fake`, anche nei test API), `db.py`.

## Convenzioni
- Ogni comando di sistema passa da `Runner` (`runner.py`) con argv a lista fissa nel codice; mai `shell=True`, mai stringhe di comando.
- `SubprocessRunner` solleva `ToolMissing` (eseguibile assente) o `CommandTimeout` (tempo scaduto): il collector le trasforma in `Unavailable`.
- Una fonte che fallisce diventa `Unavailable(error=...)` (`models.py`), mai un 500: la panoramica arriva comunque.
- Ogni azione che cambia qualcosa scrive il registro e, in caso di rifiuto, solleva `ActionError(status)`.
- Configurazione non segreta in `/etc/pokedex-agent/config.toml` (esempio: `config.example.toml`); segreti solo in `/etc/mcp-homeserver.env`, letti con `load_secrets`.
- `AGENT_BIN` (`config.py`) è il percorso dell'eseguibile installato sull'host.
- Parametri validati da modelli pydantic.
- `Db` (`pokedex_agent/db.py`): una connessione SQLite per operazione (WAL), orologio iniettabile `clock`; log del registro troncato a 64 KiB.
- Servizio: un solo lucchetto (`Deps.locked()`, attesa max 90 s poi 503) serializza ogni azione che cambia qualcosa (magnet, apt, immagini, riavvii, firewall apply/confirm) e le riconciliazioni (`jobs.reconcile` + `reconcile_firewall`, ogni 60 s); l'anteprima firewall e le letture no. `now` per il firewall si legge dentro il lucchetto.
- `/overview` legge le fonti in parallelo (thread, 5 s ciascuna): ogni eccezione o timeout diventa `Unavailable` con messaggio italiano (`overview.unavailable`); apt e immagini vengono solo dalla cache (`UpdatesCache`, ricalcolata all'avvio, ogni 6 h e a fine job di aggiornamento). `QbitClient` nuovo per ogni panoramica/azione, poi chiuso.
- Ogni `apt-get` (update, simulazione, upgrade) ha `-o DPkg::Lock::Timeout=300`; `smartctl` sempre con `-n standby` (un disco fermo non si sveglia: nessun campione, nessun errore; è standby solo con rc 2 **e** messaggio "standby", altrimenti rc 2 = apertura fallita: riprova con `-d sat` e WARNING una volta per disco). I sottocomandi `run-*` scrivono l'esito del job anche se il corpo solleva (rc 1).
- Errori HTTP sempre `{"detail": str}` in italiano; validazione → 400 (mai 422). Il socket è creato dall'agente con 0660 (uvicorn con `uds=` lo farebbe 0666).

## Test
- `FakeRunner` con fixture in `tests/fixtures/` prese da output reali dei comandi, non inventati. L'agente finto usa `ufw_status_pi.txt` (`ufw_status.txt` più la regola bloccata 443/tcp su tailscale0, v4 e v6, come sulla Pi); `ufw_status.txt` resta invariato: i test ne usano i numeri.
- Nei test usare `fabio@example.com` come login.
- Comandi: `cd agent && uv run pytest -q && uv run ruff check`
- Job lunghi (`jobs.py`): unità `systemd-run` con id `pokedex-job-<ts>-<hex4>`, l'id è validato con regex perché finisce in argv. `pokedex_azioni` non importa `pokedex_agent`: il registro è il Protocol `AuditLog` (`models.py`).
- Job: stato in `state_dir/jobs/<id>.json`, esito in `<id>.result.json` scritto da `write_job_result` (a fine job, chiamata dai sottocomandi `run-*`); senza file di esito un job non attivo è "errore", mai "ok". `JobRunner.reconcile()` chiude le voci rimaste "in_corso" (da chiamare all'avvio e ogni minuto).
- Firewall (`firewall.py`, regole in `.claude/rules/firewall.md`): stato in `state_dir/fw-pending.json` + `state_dir/fw-snapshot/`, scritti atomicamente con fsync e la copia validata (`*filter`/`COMMIT`); un flock su `state_dir/fw.lock` (attesa massima 90 s, poi 503) serializza agente e `fw-revert`; le funzioni accettano `ufw_dir` per i test. Il timer transitorio scatta una volta sola: se `revert` fallisce (es. `ufw reload`) pending resta e riprovano `reconcile_firewall` (ogni minuto, da deadline + 5 s, se il timer non è attivo) e `recover_on_startup`. Porte validate solo con cifre ASCII; porta illeggibile ⇒ rifiuto.
- Firewall: le modifiche fatte via SSH durante la finestra di 120 s vanno perse se la modifica viene annullata (si ripristina la copia di prima).
- Firewall, "Annulla ora" (`revert_now`, `POST /actions/firewall/revert`): sotto il lucchetto dell'agente e poi fw.lock, riusa `_revert_locked` (ripristino, `ufw reload`, stop del timer, pulizia); senza modifica in attesa (anche se il timer è appena passato) 409, nessun secondo reload. Esito dell'ultima modifica in `state_dir/fw-last.json` (`last_change` nella panoramica: `confermata`, `annullata_auto` per timer/riconciliazione/avvio, `annullata_a_mano`, con `at`); scritto da `confirm` e da `_revert_locked` solo se c'è un `outcome` (una regola mai applicata non lo cambia); scrittura che fallisce → solo log; file assente o illeggibile → `null`. Copia delle regole mancante o non valida, su ogni percorso (timer, riconciliazione, avvio, a mano) → esito `errore` con descrizione "…, controllare ufw (<modifica>)" (R26): voce critica `firewall-error` in "Da fare" finché un esito più recente non la sostituisce; "Annulla ora" risponde 500, mai 200 con `ok=False`.
- Firewall: l'eliminazione tocca una sola famiglia IP (v4 o v6); la regola gemella dell'altra famiglia resta.
- "Da fare" (`todo.py`): `OverviewParts` (parti della panoramica, ciascuna `T | Unavailable | None`; vive in `todo.py` e non in `models.py` perché i collector importano `models` → ciclo) e `build_todo(ov, cfg)`; id stabili, ordinamento per gravità poi per ordine delle regole; `None` = non calcolata, nessuna voce.
