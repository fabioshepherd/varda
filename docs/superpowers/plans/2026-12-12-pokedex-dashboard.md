# Project Pokédex — piano di implementazione

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dashboard web per BadServer (Raspberry Pi 4): stato, striscia "Da fare", comandi da elenco chiuso (magnet, aggiornamenti, riavvii, firewall con annullamento automatico), storico 90 giorni.

**Architecture:** Due pezzi. `pokedex-agent` è un servizio systemd root sull'host che ascolta solo su un socket Unix e contiene tutta la logica (pacchetto condivisibile `pokedex_azioni` + servizio `pokedex_agent`). Il container `pokedex` (non root, nessun segreto) autentica via intestazioni di Tailscale Serve, inoltra un elenco chiuso di rotte all'agente e serve il frontend React compilato.

**Tech Stack:** Python 3.13, FastAPI 0.168, uvicorn 0.56, pydantic 2.14, httpx 0.29, SQLite (stdlib), pytest 9, uv, ruff · React 19, **HeroUI v3 (`@heroui/react` 3.2.x, React Aria) + Tailwind CSS v4**, Vite 8, TypeScript, TanStack Query 5, uPlot 1.6, openapi-typescript, Vitest 5 + Testing Library + MSW 3 · Docker (immagine arm64 su GHCR), GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-12-dashboard-badserver-design.md`

## Global Constraints

- Nessuna esecuzione di comandi arbitrari: ogni comando di sistema è una lista di argomenti fissa nel codice, parametri validati da modelli pydantic; mai `shell=True`.
- Agente: solo socket Unix `/run/pokedex-agent/agent.sock`, `root:pokedex`, permessi 660; nessuna porta TCP.
- Container web: utente non root, filesystem in sola lettura, `cap_drop: [ALL]`, `no-new-privileges`, porta pubblicata solo come `127.0.0.1:8088:8080`, nessun socket Docker, nessun segreto.
- Autenticazione: richiesta accettata solo se `Tailscale-User-Login` == `POKEDEX_ALLOWED_LOGIN`; altrimenti 403. Richieste non-GET: anche `Sec-Fetch-Site: same-origin` (o `Origin` uguale all'host) e `Content-Type: application/json`.
- Segreti (credenziali qBittorrent) solo in `/etc/mcp-homeserver.env` (root, 600), letti solo dall'agente.
- Configurazione non segreta in `/etc/pokedex-agent/config.toml`.
- Soglie: disco `/mnt/badhd` ≥ 85% avviso, ≥ 95% critico; SoC > 75 °C; finestra di annullamento firewall 120 s; conservazione storico 90 giorni; aggiornamento dati frontend ogni 30 s.
- Categorie qBittorrent: `film` → `/movies`, `serie` → `/tv`; cartella temporanea `/downloads/incomplete`.
- Regole firewall bloccate: `22 ALLOW IN 192.168.1.0/24`, `22 ALLOW IN 100.64.0.0/10`, `443/tcp ALLOW IN on tailscale0` (vedi Task 9 e la nota finale).
- Il progetto compose `pokedex` e il container `pokedex` sono esclusi da aggiornamenti e riavvii.
- Budget: ≤ 100 MB RAM container web, ≤ 60 MB agente.
- Testo dell'interfaccia in italiano; intestazione della pagina "BadServer".
- UI con HeroUI v3 [F]: componenti HeroUI per ogni elemento che HeroUI offre (niente componenti fatti a mano se esiste l'equivalente); tema chiaro/scuro che segue il sistema; ogni blocco ha stati di caricamento (Skeleton), vuoto, errore e "non disponibile"; tutto usabile da tastiera. Prima di scrivere UI, usare la skill `heroui-react` (e `heroui-theming` per il tema) e il server MCP `heroui-react` installati nel Task 0.
- JS del frontend compresso < 300 KB.
- Ogni cartella di pacchetto ha il suo `CLAUDE.md` breve (vedi Task 0); chi cambia una convenzione aggiorna il `CLAUDE.md` nello stesso commit.
- Nessun indirizzo email o login reale nel codice o nei test: nei test usare `fabio@example.com`.

## Review Focus

1. **Una fonte non risponde** (qBittorrent spento o password errata, Docker in riavvio durante un upgrade apt, `vcgencmd`/`smartctl` assenti): la panoramica deve comunque arrivare con gli altri blocchi pieni; il blocco interessato mostra "non disponibile" e, per qBittorrent e Docker, una voce in "Da fare". Test in Task 11 (`test_overview_survives_failing_collector`).
2. **I numeri delle regole ufw cambiano tra anteprima e applicazione** (qualcuno aggiunge una regola via SSH): l'eliminazione cerca la regola per contenuto subito prima di cancellarla; se non la trova risponde 409, non cancella un'altra regola. Test in Task 9 (`test_delete_resolves_number_by_content`).
3. **Due schede aperte o doppio clic su "Applica"**: una sola modifica firewall in attesa; la seconda riceve 409 e la vista mostra il conto alla rovescia di quella già in corso. Test in Task 9 (`test_second_apply_while_pending_is_409`) e Task 15.
4. **Agente riavviato o Pi riavviata durante la finestra firewall**: all'avvio, modifica in attesa senza timer attivo → ripristino immediato e voce nel registro. Test in Task 9 (`test_startup_recovery_reverts_when_timer_missing`).
5. **Registri lenti o con limiti di richieste** (Docker Hub): il controllo delle immagini non deve mai rallentare la panoramica; gira in background con cache di 6 h, e un errore su un'immagine non blocca le altre. Test in Task 6 (`test_registry_error_on_one_image_keeps_others`) e Task 11 (`test_overview_uses_cached_updates`).

---

## Struttura dei file

```
CLAUDE.md  .mcp.json  .claude/settings.json  .claude/rules/firewall.md  .claude/skills/heroui-*/
agent/
  CLAUDE.md
  pyproject.toml                      # due pacchetti: pokedex_azioni, pokedex_agent
  src/pokedex_azioni/                 # logica riusabile (anche dal futuro client MCP)
    config.py   runner.py   models.py
    system.py   containers.py   downloads.py   updates.py   registry.py
    security.py firewall.py   jobs.py   actions.py   todo.py
  src/pokedex_agent/                  # il servizio
    db.py  sampler.py  api.py  cli.py
  tests/  tests/fixtures/             # output reali/simulati dei comandi
  systemd/pokedex-agent.service
  config.example.toml
  install.sh
web/
  CLAUDE.md
  frontend/CLAUDE.md
  pyproject.toml  src/pokedex_web/{app.py,auth.py,proxy.py}  tests/
  frontend/  (Vite app: src/api, src/components, src/cards)
  Dockerfile
compose.example.yaml
docs/installazione.md
.github/workflows/ci.yml
```

---

### Task 0: Fondamenta per lo sviluppo con Claude Code

Si fa per primo: i task successivi si appoggiano a queste istruzioni e strumenti.

**Files:**
- Create: `CLAUDE.md`, `.mcp.json`, `.claude/settings.json`, `.claude/rules/firewall.md`, `.claude/skills/heroui-react/`, `.claude/skills/heroui-theming/`, `skills-lock.json`
- Modify: `.gitignore` (`CLAUDE.local.md`, `.claude/settings.local.json`)

**Principi** (documentazione Claude Code "memory" e guide 2026):
- Il `CLAUDE.md` alla radice si carica sempre: ≤ 100 righe, solo ciò che vale ovunque e che Claude sbaglierebbe senza saperlo.
- I `CLAUDE.md` nelle sottocartelle si caricano solo quando Claude lavora lì: regole del singolo pacchetto, ≤ 60 righe ciascuno.
- `.claude/rules/*.md` con `paths:` nel frontmatter servono per regole legate a file precisi che attraversano le cartelle.
- Niente da copiare dal codice (stile, strutture ovvie): solo comandi, vincoli non negoziabili, convenzioni non deducibili e puntatori ai documenti.
- Gli `@import` servono a organizzare, non fanno risparmiare contesto: si usano poco.

**Contenuto di `CLAUDE.md` (radice)**, in italiano, a sezioni brevi:
1. Cos'è: dashboard di BadServer (Raspberry Pi 4, Debian 13 aarch64), un utente, accesso solo via Tailscale. Rimando a spec e piano in `docs/superpowers/`.
2. Architettura in 4 righe: `agent/` (root, socket Unix, logica) e `web/` (container non root, auth, inoltro, frontend).
3. Invarianti di sicurezza, non negoziabili: nessun comando arbitrario né `shell=True`; root solo nell'agente; container senza segreti né socket Docker; ogni azione che cambia qualcosa passa da conferma + registro; non indebolire le protezioni del firewall (regole bloccate, annullamento in 120 s); nessun login o email reale nel codice o nei test (`fabio@example.com`).
4. Comandi: `cd agent && uv run pytest -q && uv run ruff check`; `cd web && uv run pytest -q`; `cd web/frontend && npm run typecheck && npm test && npm run build`; `npm run gen:api` dopo ogni modifica alle rotte dell'agente.
5. Modo di lavorare: TDD; fixture dagli output reali dei comandi; commit piccoli con messaggi in italiano; UI in italiano e codice e identificatori in inglese; la dashboard non modifica sé stessa.
6. Dove guardare: `agent/CLAUDE.md`, `web/CLAUDE.md`, `web/frontend/CLAUDE.md`.

**`.claude/rules/firewall.md`** con `paths: ["agent/src/pokedex_azioni/firewall.py", "agent/tests/test_firewall*.py", "web/frontend/src/cards/firewall/**"]`: ordine obbligatorio snapshot → pending → timer → regola; eliminazione sempre per contenuto; porta 22 e regole bloccate intoccabili; ogni modifica a questi file deve mantenere verdi i test di Review Focus 2–4.

**`.mcp.json`**: server `heroui-react` → `npx -y @heroui/react-mcp@1.2.0` (versione fissata).

**`.claude/settings.json`**: permessi `allow` per i soli comandi di test, lint e build sopra (`Bash(uv run pytest:*)`, `Bash(uv run ruff:*)`, `Bash(npm test:*)`, `Bash(npm run typecheck)`, `Bash(npm run build)`, `Bash(npm run gen:api)`); `enableAllProjectMcpServers` non impostato (il server MCP va approvato).

- [ ] **Step 1:** Installare le skill ufficiali HeroUI nel progetto: `npx -y skills@1.10.1 add heroui-inc/heroui` scegliendo solo `heroui-react` e `heroui-theming`, agente Claude Code, scope di progetto (verificare i flag con `--help`; il repo pubblica `skills/heroui-react`, `skills/heroui-native`, `skills/heroui-theming`, `skills/heroui-migration`). Atteso: `.claude/skills/heroui-react/SKILL.md` e `.claude/skills/heroui-theming/SKILL.md` presenti e `skills-lock.json` creato. Leggere entrambi gli `SKILL.md` prima di andare avanti: non devono contenere istruzioni estranee a HeroUI.
- [ ] **Step 2:** Scrivere `CLAUDE.md`, `.claude/rules/firewall.md`, `.mcp.json` e `.claude/settings.json` come sopra.
- [ ] **Step 3:** Verifica: `wc -l CLAUDE.md` → ≤ 100; `python3 -m json.tool .mcp.json` e `.claude/settings.json` → validi.
- [ ] **Step 4:** Commit `claude: CLAUDE.md, regole, skill e MCP HeroUI`.

### Task 1: Base dell'agente — configurazione, esecutore comandi, CI

**Files:**
- Create: `agent/CLAUDE.md`, `agent/pyproject.toml`, `agent/src/pokedex_azioni/{__init__,config,runner,models}.py`, `agent/config.example.toml`, `agent/tests/conftest.py`, `agent/tests/test_config.py`, `agent/tests/test_runner.py`, `.github/workflows/ci.yml`, `.gitignore`

**Interfaces:**
- Produces:
  - `Config` (pydantic): `allowed_login: str`, `lan_cidr: str = "192.168.1.0/24"`, `media_mount: str = "/mnt/badhd"`, `disk_warn_pct: int = 85`, `disk_crit_pct: int = 95`, `soc_temp_max_c: float = 75.0`, `fw_rollback_seconds: int = 120`, `retention_days: int = 90`, `qbit_url: str = "http://127.0.0.1:8080"`, `qbit_categories: dict[str,str] = {"film": "/movies", "serie": "/tv"}`, `qbit_temp_path: str = "/downloads/incomplete"`, `qbit_stalled_hours: int = 6`, `excluded_projects: list[str] = ["pokedex"]`, `excluded_containers: list[str] = ["pokedex"]`, `locked_rules: list[LockedRule]`, `state_dir: Path = Path("/var/lib/pokedex-agent")`, `docker_packages: list[str]`.
  - `LockedRule`: `port: str`, `proto: str | None`, `source: str | None`, `interface: str | None`.
  - `Secrets`: `qbit_user: str`, `qbit_pass: str` letti da `QBIT_USER`/`QBIT_PASS`.
  - `load_config(path: Path) -> Config`, `load_secrets(path: Path) -> Secrets` (parser `KEY=VALUE`, ignora commenti, nessuna espansione).
  - `RunResult(returncode: int, stdout: str, stderr: str)`; `Runner` (Protocol) con `run(argv: list[str], timeout: float = 30) -> RunResult`; `SubprocessRunner`; `FakeRunner(responses: dict[tuple[str, ...], RunResult | Exception])` che registra le chiamate in `.calls` e solleva `KeyError` per argv sconosciuti.
  - `ToolMissing(Exception)`: sollevata da `SubprocessRunner` se l'eseguibile non esiste.
  - `models.py`: `Unavailable(BaseModel)`: `error: str` — tipo usato da ogni blocco che non riesce a leggere la sua fonte.

- [ ] **Step 1: Test** `test_load_config_defaults_and_locked_rules` (carica `config.example.toml`, verifica `disk_warn_pct == 85`, `fw_rollback_seconds == 120`, 3 regole bloccate con porte `"22","22","443"`), `test_load_secrets_ignores_comments_and_quotes` (`QBIT_PASS="a=b"` → `a=b`), `test_subprocess_runner_never_uses_shell` (`run(["echo", "$HOME"])` → stdout `"$HOME\n"`), `test_missing_tool_raises_ToolMissing`, `test_fake_runner_records_calls`.
- [ ] **Step 2:** `cd agent && uv run pytest -q` → FAIL (moduli mancanti).
- [ ] **Step 3:** Implementare. `agent/CLAUDE.md` (≤ 60 righe) contiene: `pokedex_azioni` è logica riusabile senza FastAPI e `pokedex_agent` è il servizio; ogni comando passa da `Runner` con argv a lista; nei test si usa `FakeRunner` con fixture in `tests/fixtures/` prese da output reali; ogni azione scrive il registro e solleva `ActionError(status)`; una fonte che fallisce diventa `Unavailable` e non un 500; i comandi di test. `config.example.toml` contiene `allowed_login = "fabio@example.com"` come segnaposto e le tre regole bloccate; `docker_packages = ["docker-ce","docker-ce-cli","containerd.io","docker-compose-plugin","docker-buildx-plugin","docker.io","containerd","runc"]`. CI: job `agent` (uv sync, ruff check, pytest).
- [ ] **Step 4:** `uv run pytest -q && uv run ruff check` → PASS.
- [ ] **Step 5:** Commit `agent: config, runner e CI`.

### Task 2: Database — campioni, registro, retention

**Files:**
- Create: `agent/src/pokedex_agent/{__init__,db}.py`, `agent/tests/test_db.py`

**Interfaces:**
- Produces: `class Db(path: Path)` con
  - `add_sample(metric: str, ts: int, value: float) -> None`
  - `series(metric: str, since: int, until: int, bucket_s: int) -> list[tuple[int, float]]` (media per secchio; secchi vuoti omessi)
  - `audit(action: str, params: dict, outcome: Literal["ok","errore","annullato","in_corso"], log: str = "") -> int` (log troncato a 64 KiB, `ts` = ora corrente)
  - `update_audit(id: int, outcome: str, log: str) -> None`
  - `audit_list(limit: int = 100) -> list[AuditEntry]`
  - `seen_ip(ip: str) -> bool` (registra e restituisce `True` se già visto)
  - `prune(now: int, retention_days: int) -> int` (cancella campioni e registro più vecchi)
- `AuditEntry` in `pokedex_azioni/models.py`: `id, ts, action, params: dict, outcome, log`.
- Metriche: `"soc_temp"`, `"disk_free_bytes"`, `"disk_temp:<dev>"`.

- [ ] **Step 1: Test** `test_series_buckets_average`, `test_prune_removes_older_than_90_days` (campione a `now-91d` rimosso, a `now-89d` resta), `test_audit_log_truncated_to_64k`, `test_seen_ip_first_false_then_true`, `test_db_uses_wal_mode`.
- [ ] **Step 2:** pytest → FAIL.
- [ ] **Step 3:** Implementare con `sqlite3`, `PRAGMA journal_mode=WAL`, una connessione per operazione (l'agente e lo script di ripristino firewall scrivono dallo stesso file). Indice `(metric, ts)`.
- [ ] **Step 4:** pytest → PASS.
- [ ] **Step 5:** Commit `agent: database storico e registro`.

### Task 3: Stato del sistema

**Files:**
- Create: `agent/src/pokedex_azioni/system.py`, `agent/tests/test_system.py`, `agent/tests/fixtures/throttled_*.txt`

**Interfaces:**
- Consumes: `Runner`, `Config`.
- Produces:
  - `SystemStatus`: `soc_temp_c: float | None`, `throttled: Throttled | None`, `uptime_s: int`, `load: tuple[float,float,float]`, `disk: DiskUsage | None`, `hostname: str`.
  - `Throttled`: `raw: str`, `undervoltage_now, freq_capped_now, throttled_now, soft_temp_limit_now, undervoltage_since_boot, freq_capped_since_boot, throttled_since_boot, soft_temp_limit_since_boot: bool` (bit 0–3 e 16–19).
  - `DiskUsage`: `path: str`, `total_bytes, used_bytes, free_bytes: int`, `used_pct: float`.
  - `read_system(runner: Runner, cfg: Config, sys_root: Path = Path("/")) -> SystemStatus` (temperatura da `sys_root/sys/class/thermal/thermal_zone0/temp`, uptime da `/proc/uptime`, carico da `/proc/loadavg`, disco con `shutil.disk_usage`, throttled da `vcgencmd get_throttled`).

- [ ] **Step 1: Test** `test_decode_throttled_0x50000` (undervoltage_since_boot e throttled_since_boot veri, nessun "now"), `test_decode_throttled_zero_all_false`, `test_soc_temp_from_millidegrees` (`"52312"` → `52.312`), `test_vcgencmd_missing_gives_none` (`ToolMissing` → `throttled is None`, nessuna eccezione), `test_disk_missing_mount_gives_none`.
- [ ] **Step 2:** FAIL. **Step 3:** implementare (`sys_root` permette fixture su `tmp_path`). **Step 4:** PASS.
- [ ] **Step 5:** Commit `agent: stato del sistema`.

### Task 4: Container e porte pubblicate

**Files:**
- Create: `agent/src/pokedex_azioni/containers.py`, `agent/tests/test_containers.py`, `agent/tests/fixtures/docker_ps.jsonl`

**Interfaces:**
- Produces:
  - `Container`: `name, image, state: Literal["running","exited","restarting","paused","created","dead"]`, `health: Literal["healthy","unhealthy","starting"] | None`, `status_text: str`, `project: str | None`, `project_dir: str | None`, `published: list[PublishedPort]`, `restartable: bool`.
  - `PublishedPort`: `host_ip: str`, `host_port: int`, `container_port: int`, `proto: str`, `all_interfaces: bool` (vero per `0.0.0.0` e `::`).
  - `list_containers(runner: Runner, cfg: Config) -> list[Container]` usando `docker ps -a --no-trunc --format {{json .}}`; progetto e cartella dalle etichette `com.docker.compose.project` e `com.docker.compose.project.working_dir`; salute dal testo di stato (`(healthy)`, `(unhealthy)`, `(health: starting)`).
  - `compose_projects(containers: list[Container], cfg: Config) -> dict[str, str]` nome → cartella, esclusi `cfg.excluded_projects`.

- [ ] **Step 1: Test** con la fixture dei 6 container reali (dockge, emby, qbittorrent, plex, homepage, filebrowser) più `pokedex`: `test_parses_state_and_health`, `test_published_ports_all_interfaces` (`"0.0.0.0:8080->8080/tcp, [::]:8080->8080/tcp"` → due porte `all_interfaces=True`; `"127.0.0.1:8088->8080/tcp"` → `False`), `test_pokedex_not_restartable`, `test_compose_projects_excludes_pokedex`.
- [ ] **Step 2–4:** FAIL → implementare → PASS.
- [ ] **Step 5:** Commit `agent: container e porte`.

### Task 5: qBittorrent — download, magnet, controllo configurazione

**Files:**
- Create: `agent/src/pokedex_azioni/downloads.py`, `agent/tests/test_downloads.py`

**Interfaces:**
- Consumes: `Config`, `Secrets`.
- Produces:
  - `QbitClient(base_url: str, user: str, password: str, transport: httpx.BaseTransport | None = None)` (sincrono, login pigro su `/api/v2/auth/login`, ripete il login una volta su 403) con `torrents() -> list[Torrent]`, `add_magnet(uri: str, category: str) -> None` (`/api/v2/torrents/add`, campi `urls`, `category`, `autoTMM=true`), `categories() -> dict[str, str]`, `preferences() -> dict`, `ensure_setup(cfg) -> list[str]` (crea le categorie mancanti con `createCategory`/`editCategory`, imposta `temp_path_enabled=true`, `temp_path=cfg.qbit_temp_path`, `auto_tmm_enabled=true`; restituisce le modifiche fatte).
  - `setup_problems(client, cfg) -> list[str]`: confronta senza modificare; messaggi in italiano, es. `"categoria 'film' assente"`, `"cartella temporanea non attiva"`.
  - `Torrent`: `hash, name, category, progress: float (0–1), dlspeed: int, upspeed: int, state: str, eta_s: int | None, problem: Literal["errore","bloccato"] | None`.
  - `problem`: `"errore"` se `state in {"error","missingFiles"}`; `"bloccato"` se `state in {"stalledDL","metaDL"}` e `now - last_activity > cfg.qbit_stalled_hours * 3600`.
  - `MagnetRequest(BaseModel)`: `uri: str` (≤ 8192 caratteri, deve iniziare con `magnet:?` e contenere `xt=urn:btih:` con 40 esadecimali o 32 base32, oppure `xt=urn:btmh:1220` + 64 esadecimali), `kind: Literal["film","serie"]`.

- [ ] **Step 1: Test** con `httpx.MockTransport`: `test_add_magnet_sends_category_and_autotmm`, `test_relogin_once_on_403`, `test_stalled_after_6h_is_bloccato`, `test_missing_files_is_errore`, `test_magnet_validation` (parametrizzato: valido btih hex, valido base32, valido btmh, rifiutati `http://…`, `magnet:?dn=x` senza xt, 8193 caratteri), `test_setup_problems_reports_missing_category_and_temp_path`, `test_ensure_setup_is_idempotent`.
- [ ] **Step 2–4:** FAIL → implementare → PASS.
- [ ] **Step 5:** Commit `agent: qBittorrent`.

### Task 6: Aggiornamenti — apt e immagini

**Files:**
- Create: `agent/src/pokedex_azioni/updates.py`, `agent/src/pokedex_azioni/registry.py`, `agent/tests/test_updates.py`, `agent/tests/test_registry.py`, `agent/tests/fixtures/apt_sim.txt`

**Interfaces:**
- Produces:
  - `AptStatus`: `checked_at: int`, `packages: list[AptPackage]`, `touches_docker: list[str]`; `AptPackage`: `name, current: str | None, candidate: str`.
  - `refresh_apt(runner) -> AptStatus`: esegue `apt-get update -q` (timeout 300) poi `apt-get -s -q upgrade`, analizza le righe `Inst <nome> [<vecchia>] (<nuova> …)`.
  - `ImageStatus`: `image: str`, `local_digest: str | None`, `remote_digest: str | None`, `update_available: bool`, `error: str | None`, `checked_at: int`.
  - `remote_digest(ref: str, client: httpx.Client) -> str`: risolve `docker.io` (prefisso `library/` per nomi senza `/`), `ghcr.io`, `lscr.io` e altri registri; `GET /v2/` → legge la sfida `WWW-Authenticate: Bearer realm=…,service=…`, ottiene un token anonimo con `scope=repository:<repo>:pull`, poi `HEAD /v2/<repo>/manifests/<tag>` con `Accept` per OCI index, Docker manifest list, OCI manifest e Docker manifest v2; restituisce `Docker-Content-Digest`.
  - `check_images(runner, containers: list[Container], client) -> list[ImageStatus]`: digest locale da `docker image inspect --format {{json .RepoDigests}}`, con la voce che corrisponde al repository; immagini uniche; ogni errore resta sulla sua immagine.

- [ ] **Step 1: Test** `test_parse_apt_sim_and_flag_docker` (fixture con `docker-ce` e `libc6` → `touches_docker == ["docker-ce"]`), `test_docker_hub_library_prefix`, `test_bearer_challenge_flow` (MockTransport: 401 con sfida → token → HEAD con Bearer), `test_lscr_resolves_via_challenge`, `test_registry_error_on_one_image_keeps_others`, `test_same_digest_no_update`.
- [ ] **Step 2–4:** FAIL → implementare → PASS.
- [ ] **Step 5:** Commit `agent: aggiornamenti apt e immagini`.

### Task 7: Sicurezza e rete (sola lettura)

**Files:**
- Create: `agent/src/pokedex_azioni/security.py`, `agent/src/pokedex_azioni/firewall.py` (solo la parte di lettura), `agent/tests/test_security.py`, `agent/tests/test_firewall_read.py`, `agent/tests/fixtures/{ufw_status.txt,ss.txt,tailscale_status.json,journal_ssh.json,who.txt,passwd,group}`

**Interfaces:**
- Produces in `firewall.py`:
  - `UfwRule`: `number: int`, `to: str`, `action: str`, `direction: str`, `source: str`, `interface: str | None`, `v6: bool`, `port: str`, `proto: str | None`, `locked: bool`.
  - `parse_ufw_status(text: str, cfg: Config) -> tuple[bool, list[UfwRule]]` (attivo?, regole) da `ufw status numbered`.
  - `is_locked(rule: UfwRule, cfg: Config) -> bool`: confronto per contenuto con `cfg.locked_rules` (porta, protocollo, sorgente, interfaccia; le versioni v6 delle regole bloccate sono bloccate).
- Produces in `security.py`:
  - `SecurityStatus`: `lan_ip: str | None`, `tailscale_ip: str | None`, `listening: list[Listener]` (`proto, address, port, process: str | None`), `tailnet: list[TailnetPeer]` (`name, os, online: bool, last_seen: str | None, ip`), `sessions: list[Session]` (`user, tty, source, since`), `ssh_recent: list[SshEvent]` (`ts, user, source_ip, ok: bool, method: str | None`), `ssh_failed_24h: int`, `ssh_new_ips: list[str]`, `privileged_users: list[str]` (uid 0 + membri di `sudo`).
  - `read_security(runner, db: Db, cfg, now: int, etc_root: Path = Path("/")) -> SecurityStatus`. SSH da `journalctl -u ssh --since -24h -o json --no-pager` (messaggi `Accepted <metodo> for <utente> from <ip>`, `Failed password for [invalid user ]<utente> from <ip>`, `Invalid user <utente> from <ip>`). `ssh_new_ips`: IP di accessi riusciti per cui `db.seen_ip` era falso. Al primo avvio (tabella vuota) gli IP vengono registrati senza segnalarli.

- [ ] **Step 1: Test** con l'output reale di `ufw status numbered` fornito da Fabio (8 regole): `test_parse_real_ufw_status` (8 regole, la 4 ha `interface == "tailscale0"`, la 7 è v6), `test_locked_rules_match_by_content` (regole 1 e 2 bloccate, 3 no), `test_ss_parse_with_process`, `test_tailnet_from_status_json`, `test_ssh_failed_count_and_new_ip`, `test_first_run_does_not_flag_ips`, `test_privileged_users_uid0_and_sudo`.
- [ ] **Step 2–4:** FAIL → implementare → PASS.
- [ ] **Step 5:** Commit `agent: sicurezza e lettura firewall`.

### Task 8: Job lunghi e comandi semplici

**Files:**
- Create: `agent/src/pokedex_azioni/jobs.py`, `agent/src/pokedex_azioni/actions.py`, `agent/tests/test_jobs.py`, `agent/tests/test_actions.py`

**Interfaces:**
- Produces:
  - `Job`: `id: str` (`pokedex-job-<timestamp>-<rand4>`), `action: str`, `state: Literal["in_corso","ok","errore"]`, `started_at: int`, `log: str`, `audit_id: int`.
  - `JobRunner(runner, db)`: `start(action: str, params: dict, argv: list[str]) -> Job` lancia `systemd-run --unit=<id> --collect --property=Type=oneshot --setenv=DEBIAN_FRONTEND=noninteractive -- <argv>` e crea la voce nel registro con esito `"in_corso"`; `get(id) -> Job` legge `systemctl show <id>.service -p ActiveState,Result` e il log da `journalctl -u <id>.service -o cat --no-pager`; al primo stato finale aggiorna il registro.
  - In `actions.py` (ognuna valida, scrive il registro, restituisce `Job` o `ActionResult(ok: bool, message: str, audit_id: int)`):
    - `apt_upgrade(jobs) -> Job`: argv `["/opt/pokedex-agent/bin/pokedex-agent","run-apt-upgrade"]` (Task 11), che esegue `apt-get update -q` e poi `apt-get -y -q -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold upgrade`; un solo `systemd-run` non può lanciare due comandi senza shell.
    - `images_update(jobs, projects: dict[str,str], project: str | None) -> Job`: progetto sconosciuto o escluso → `ValueError`; usa `pokedex-agent run-compose-update <cartella>…` (pull + `up -d` per ogni cartella).
    - `restart_container(runner, db, containers, name: str) -> ActionResult`: il nome deve essere in `containers` e avere `restartable`; argv `["docker","restart",name]`.
    - `reboot(runner, db) -> ActionResult`: `systemd-run --on-active=5 --unit=pokedex-reboot systemctl reboot`.
    - `add_magnet(client, db, req: MagnetRequest) -> ActionResult`.
  - `ActionError(Exception)` con `status: int` (400 per input non valido, 404 per elementi sconosciuti, 409 per conflitti).

- [ ] **Step 1: Test** con `FakeRunner`: `test_job_start_uses_systemd_run_with_list_argv`, `test_job_state_ok_updates_audit`, `test_job_state_failed`, `test_restart_unknown_container_404`, `test_restart_pokedex_refused_409`, `test_images_update_excluded_project_refused`, `test_reboot_scheduled_with_delay`, `test_every_action_writes_audit`.
- [ ] **Step 2–4:** FAIL → implementare → PASS.
- [ ] **Step 5:** Commit `agent: job e comandi`.

### Task 9: Firewall — regole, anteprima, applicazione con annullamento automatico

**Files:**
- Modify: `agent/src/pokedex_azioni/firewall.py`
- Create: `agent/tests/test_firewall_write.py`

**Interfaces:**
- Consumes: `UfwRule`, `parse_ufw_status`, `is_locked` (Task 7), `Db` (Task 2).
- Produces:
  - `RuleSpec(BaseModel)`: `op: Literal["add","delete"]`; per `add`: `action: Literal["allow","deny"]`, `port: str` (`^\d{1,5}(:\d{1,5})?$`, 1–65535, intervallo solo con `proto`), `proto: Literal["tcp","udp"] | None`, `source: Literal["lan","tailscale","any","cidr"]`, `cidr: str | None` (`ipaddress.ip_network`, obbligatorio se `source == "cidr"`); per `delete`: `rule: UfwRule` (contenuto della regola come mostrato, non solo il numero).
  - `to_ufw_argv(spec, cfg) -> list[str]`: `lan` → `from <cfg.lan_cidr>`; `tailscale` → `in on tailscale0`; esempi: `["ufw","allow","proto","tcp","from","192.168.1.0/24","to","any","port","8080"]`, `["ufw","allow","in","on","tailscale0","to","any","port","9000","proto","tcp"]`.
  - Rifiuti (`ActionError` 409): ogni `add` o `delete` sulla porta 22 o su una regola bloccata; eliminazione di regole bloccate; un'altra modifica già in attesa.
  - `preview(runner, cfg, spec) -> Preview(argv: list[str], dry_run_output: str)` con `ufw --dry-run …`; per `delete`, numero risolto per contenuto e `ufw --dry-run delete <n>`.
  - `apply(runner, db, cfg, spec, now) -> Pending(deadline: int, audit_id: int, description: str)`, in quest'ordine: (1) copia `/etc/ufw/user.rules` e `/etc/ufw/user6.rules` in `state_dir/fw-snapshot/`; (2) scrive `state_dir/fw-pending.json`; (3) `systemd-run --unit=pokedex-fw-rollback --on-active=<cfg.fw_rollback_seconds> /opt/pokedex-agent/bin/pokedex-agent fw-revert`; (4) solo se il timer è stato creato, esegue la regola (per `delete` rilegge `ufw status numbered` e risolve il numero per contenuto subito prima di `ufw --force delete <n>`; se non lo trova: annulla timer e pending, 409). Se il passo 4 fallisce: ripristino immediato.
  - `confirm(runner, db, cfg) -> ActionResult`: `systemctl stop pokedex-fw-rollback.timer`, cancella pending e snapshot, registro `ok`. Senza nulla in attesa → 409.
  - `revert(runner, db, cfg, reason: str) -> None`: ricopia lo snapshot, `ufw reload`, cancella pending, registro `annullato` con motivo. Idempotente.
  - `pending(cfg, now) -> Pending | None`.
  - `recover_on_startup(runner, db, cfg, now) -> None`: se esiste pending e `systemctl is-active pokedex-fw-rollback.timer` non è `active`, chiama `revert(reason="riavvio durante la finestra")`.
  - `FirewallStatus`: `active: bool`, `rules: list[UfwRule]`, `docker_bypass: list[PublishedPort & container name]` (porte con `all_interfaces`), `pending: Pending | None`.

- [ ] **Step 1: Test** (`FakeRunner` + `tmp_path` come `/etc/ufw` e `state_dir`): `test_add_lan_rule_argv`, `test_add_tailscale_rule_argv`, `test_port_22_refused`, `test_delete_locked_refused`, `test_invalid_cidr_400`, `test_apply_order_snapshot_then_timer_then_rule` (verifica l'ordine di `runner.calls`), `test_apply_aborts_if_timer_creation_fails` (nessuna chiamata `ufw allow`), `test_delete_resolves_number_by_content` (stato con numeri spostati → cancella il numero giusto), `test_delete_missing_rule_409_and_cleans_pending`, `test_second_apply_while_pending_is_409`, `test_confirm_stops_timer_and_clears`, `test_revert_restores_snapshot_and_reloads`, `test_startup_recovery_reverts_when_timer_missing`, `test_startup_recovery_keeps_active_timer`.
- [ ] **Step 2–4:** FAIL → implementare → PASS.
- [ ] **Step 5:** Commit `agent: firewall con annullamento automatico`.

### Task 10: "Da fare"

**Files:**
- Create: `agent/src/pokedex_azioni/todo.py`, `agent/tests/test_todo.py`

**Interfaces:**
- Produces: `TodoItem`: `id: str` (stabile, es. `"disk"`, `"container:emby"`), `level: Literal["info","avviso","critico"]`, `text: str` (italiano), `block: str` (blocco della pagina da evidenziare). `build_todo(ov: OverviewParts, cfg) -> list[TodoItem]`, ordinata per gravità. `OverviewParts` è il contenitore delle parti di panoramica, ognuna valore o `Unavailable`.
- Regole (testo esatto):
  - apt > 0: avviso `"{n} aggiornamenti apt"`, con `" (toccano Docker: farli tra un lotto di ricodifica e l'altro)"` se `touches_docker`.
  - immagini aggiornabili: info `"{n} immagini aggiornabili"`.
  - container `exited/dead/restarting` o `unhealthy`: avviso `"{nome}: {stato}"`.
  - disco: ≥ 95 critico, ≥ 85 avviso, `"disco {pct}%"`.
  - throttled `*_now`: critico `"throttling o sottotensione in corso"`; solo `*_since_boot`: avviso `"throttling o sottotensione dall'avvio"`.
  - SoC > 75: avviso `"SoC {t} °C"`.
  - torrent `errore`/`bloccato`: avviso `"{n} torrent in errore"` / `"{n} torrent bloccati"`.
  - problemi di setup qBittorrent: avviso, un elemento per messaggio.
  - `ssh_failed_24h > 0`: avviso `"{n} accessi SSH falliti (24 h)"`; `ssh_new_ips`: critico `"accesso SSH da IP nuovo: {ip}"`.
  - firewall in attesa: critico `"modifica firewall da confermare"`.
  - qualsiasi parte `Unavailable` di qBittorrent o Docker: avviso `"{fonte} non raggiungibile"`.

- [ ] **Step 1: Test** uno per regola + `test_order_critico_first` + `test_empty_when_all_ok`.
- [ ] **Step 2–4:** FAIL → implementare → PASS.
- [ ] **Step 5:** Commit `agent: da fare`.

### Task 11: Servizio agente — API su socket, campionatore, CLI, unità systemd

**Files:**
- Create: `agent/src/pokedex_agent/{api,sampler,cli}.py`, `agent/systemd/pokedex-agent.service`, `agent/tests/test_api.py`, `agent/tests/test_sampler.py`

**Interfaces:**
- Consumes: tutto quanto sopra.
- Produces — rotte (JSON; errori `{"detail": str}` con lo status di `ActionError`):
  - `GET /overview` → `Overview`: `generated_at`, `system`, `containers`, `downloads`, `updates: {apt, images}`, `security`, `firewall`, `todo` (ogni parte valore o `Unavailable`).
  - `GET /history/{metric}?range=24h|7d|30d` → `list[[ts, value]]` (secchi: 24h → 300 s, 7d → 1800 s, 30d → 3600 s); `GET /history` → metriche disponibili.
  - `GET /audit?limit=` · `GET /jobs/{id}`
  - `POST /actions/magnet` (`MagnetRequest`) · `POST /actions/apt-upgrade` · `POST /actions/images-update` (`{"project": str | null}`) · `POST /actions/container-restart` (`{"name": str}`) · `POST /actions/reboot` · `POST /actions/firewall/preview` (`RuleSpec`) · `POST /actions/firewall/apply` (`RuleSpec`) · `POST /actions/firewall/confirm`
  - `create_app(deps: Deps) -> FastAPI` con `Deps(runner, db, cfg, secrets, qbit_factory, http_client, clock)` per i test.
- Cache: apt e immagini aggiornati in background ogni 6 h (anche all'avvio) e dopo un job di aggiornamento concluso; le altre parti si leggono a ogni `/overview` in parallelo (`asyncio.to_thread`) con timeout di 5 s ciascuna; un timeout o un'eccezione diventa `Unavailable`.
- Campionatore: `soc_temp` ogni 60 s, `disk_free_bytes` ogni 3600 s, `disk_temp:<dev>` ogni 600 s (`smartctl -A -j` su ogni disco di `lsblk -J -d -o NAME,TYPE`, con `-d sat` per i ponti USB; se assente non registra nulla), `prune` ogni 24 h.
- CLI `pokedex-agent`: `serve` (uvicorn con `uds=/run/pokedex-agent/agent.sock`, chiama `recover_on_startup` e controlla il setup di qBittorrent), `fw-revert`, `run-apt-upgrade`, `run-compose-update <dir>…`, `setup-qbit` (chiama `ensure_setup` e stampa le modifiche), `openapi` (stampa lo schema OpenAPI dell'app, usato da `npm run gen:api`).
- Unità: `User=root`, `Group=pokedex`, `UMask=0007`, `RuntimeDirectory=pokedex-agent`, `RuntimeDirectoryMode=0750`, `StateDirectory=pokedex-agent`, `ExecStart=/opt/pokedex-agent/bin/pokedex-agent serve`, `Restart=on-failure`, `MemoryMax=80M`, `Nice=10`, `ProtectHome=read-only`, `PrivateTmp=yes`.

- [ ] **Step 1: Test** (`httpx.ASGITransport` + fake): `test_overview_shape`, `test_overview_survives_failing_collector` (qBittorrent solleva → `downloads` è `Unavailable` e `todo` contiene `"qBittorrent non raggiungibile"`, il resto c'è), `test_overview_uses_cached_updates` (nessuna chiamata apt/registro durante `/overview`), `test_action_error_maps_to_status`, `test_unknown_route_404`, `test_history_bucket_for_7d`, `test_sampler_records_soc_temp`, `test_sampler_skips_missing_smartctl`, `test_socket_created_with_group_perms` (uvicorn reale su socket in `tmp_path`, `UMask` simulata con `os.umask(0o007)` → permessi `0o660`).
- [ ] **Step 2–4:** FAIL → implementare → PASS.
- [ ] **Step 5:** Verifica manuale locale: `uv run pokedex-agent serve --socket /tmp/pk.sock --config config.example.toml --fake` (opzione `--fake` che usa fixture), poi `curl --unix-socket /tmp/pk.sock http://x/overview | head -c 400` → JSON con `"todo"`.
- [ ] **Step 6:** Commit `agent: servizio, API e campionatore`.

### Task 12: Backend web — autenticazione, CSRF, inoltro

**Files:**
- Create: `web/CLAUDE.md`, `web/pyproject.toml`, `web/src/pokedex_web/{__init__,app,auth,proxy}.py`, `web/tests/test_auth.py`, `web/tests/test_proxy.py`
- Modify: `.github/workflows/ci.yml` (job `web-backend`)

**Interfaces:**
- Produces: `create_app(allowed_login: str, agent_socket: str, static_dir: Path | None, transport: httpx.AsyncBaseTransport | None = None) -> FastAPI`.
  - Middleware: 403 `{"detail":"accesso non consentito"}` se `Tailscale-User-Login` manca o è diverso (confronto esatto, case-insensitive sul dominio). Per metodi non-GET: 403 se `Sec-Fetch-Site` è presente e diverso da `same-origin`, o se manca e `Origin` è assente o diverso da `https://<Host>`; 415 se `Content-Type` non è `application/json`.
  - `GET /api/me` → `{"login": ..., "name": Tailscale-User-Name}`.
  - Inoltro: `/api/<rotta>` → agente `/<rotta>` solo per le coppie metodo+percorso di Task 11 (tabella esplicita, `/history/{metric}` e `/jobs/{id}` con regex `^[a-z0-9:_-]{1,64}$`); il resto → 404 senza contattare l'agente. Corpo massimo 16 KiB. Le intestazioni `Tailscale-*` non vengono inoltrate. Agente irraggiungibile → 502 `{"detail":"agente non raggiungibile"}`.
  - File statici del frontend su `/`, con `index.html` per le rotte non-API; `Cache-Control: no-store` su `index.html`.
  - Variabili d'ambiente: `POKEDEX_ALLOWED_LOGIN`, `POKEDEX_AGENT_SOCKET` (default `/run/pokedex-agent/agent.sock`), `POKEDEX_STATIC_DIR`.

- [ ] **Step 0:** `web/CLAUDE.md` (≤ 40 righe): il backend non contiene logica di dominio; nuove rotte solo aggiungendole alla tabella dell'elenco chiuso e all'agente; mai inoltrare intestazioni `Tailscale-*`; i test di autenticazione non si indeboliscono.
- [ ] **Step 1: Test** `test_missing_header_403`, `test_wrong_login_403`, `test_allowed_login_passes`, `test_post_cross_site_403`, `test_post_without_json_415`, `test_post_same_origin_ok`, `test_unlisted_route_404_without_agent_call`, `test_path_param_regex_rejects_traversal` (`/api/jobs/..%2Fx` → 404), `test_tailscale_headers_not_forwarded`, `test_agent_down_502`, `test_static_fallback_to_index`.
- [ ] **Step 2–4:** FAIL → implementare → PASS.
- [ ] **Step 5:** Commit `web: autenticazione e inoltro all'agente`.

### Task 13: Frontend — base, panoramica e blocchi in sola lettura

**Files:**
- Create: `web/frontend/` (Vite React TS + `@heroui/react` 3.2.x + `tailwindcss` 4 con `@tailwindcss/vite`), `web/frontend/CLAUDE.md`, `src/api/{client.ts,schema.d.ts,queries.ts}`, `src/App.tsx`, `src/theme.css`, `src/components/{Card,Header,TodoStrip,Unavailable,StatusDot}.tsx`, `src/cards/{SystemCard,ContainersCard,DownloadsCard,UpdatesCard,SecurityCard,FirewallCard}.tsx`, `src/styles.css`, `src/test/{setup.ts,handlers.ts,fixtures.ts}`, test accanto ai componenti
- Modify: `.github/workflows/ci.yml` (job `frontend`: `npm ci`, `npm run typecheck`, `npm test`, `npm run build`)

**Interfaces:**
- Consumes: rotte `/api/*` (Task 12, Task 11).
- Produces:
  - `schema.d.ts` generato con `openapi-typescript` dall'OpenAPI dell'agente (script `npm run gen:api`, che legge `agent/openapi.json` esportato da `uv run pokedex-agent openapi > openapi.json`); il file generato è versionato.
  - `apiGet<T>(path)`, `apiPost<T>(path, body)` in `client.ts` (sempre `Content-Type: application/json`, `credentials: "same-origin"`, errori → `ApiError(status, detail)`).
  - `useOverview()` con `refetchInterval: 30_000`, `refetchOnWindowFocus: true`; `useMe()`.
  - Header: `BadServer`, login di `/api/me` prima della `@`, `aggiornato HH:MM` (da `dataUpdatedAt`) e pulsante "Aggiorna" che chiama `refetch()`.
  - `TodoStrip`: nascosta se vuota; altrimenti `⚠ DA FARE:` seguito dagli elementi separati da ` · `, colore per livello; clic su un elemento porta al blocco `block`.
  - Griglia `repeat(auto-fill, minmax(280px, 1fr))` (utility Tailwind), desktop first, ordine dei blocchi come nello schizzo del design §5.5.
  - Corrispondenza con HeroUI (verificare nomi e API con la skill `heroui-react` o il server MCP): blocchi → `Card`; stati → `Chip` colorato; striscia Da fare → `Alert` con `Chip` cliccabili; avanzamento torrent → `ProgressBar`; caricamento → `Skeleton` con la forma del contenuto; liste → `ListBox` o tabella HeroUI; informazioni secondarie → `Tooltip`; pulsanti → `Button`. Tema in `theme.css` con le variabili CSS di HeroUI (skill `heroui-theming`): una palette sobria, verde/ambra/rosso riservati agli stati, contrasto AA in entrambi i temi.
  - `web/frontend/CLAUDE.md` (≤ 60 righe): usare HeroUI v3 (non v2, sono incompatibili) e consultare skill e MCP prima di comporre componenti; nessun CSS fatto a mano se basta un'utility Tailwind o una variante HeroUI; testi in italiano; ogni blocco ha i quattro stati (caricamento, vuoto, errore, non disponibile); dati solo tramite gli hook di `src/api/queries.ts`; tipi solo da `schema.d.ts` generato; test con Vitest + MSW, da `getByRole`/etichette.
  - Ogni blocco gestisce `Unavailable` con il componente `Unavailable` ("non disponibile: {error}").
  - Firewall (sola lettura qui): regole con lucchetto 🔒 se `locked`, sezione "Porte dei container (non governate da ufw)".

- [ ] **Step 1: Test** (Vitest + MSW) `TodoStrip shows items in order and hides when empty`, `Header shows login and last update time`, `refresh button refetches`, `SystemCard renders throttled flags in Italian`, `DownloadsCard shows Unavailable`, `FirewallCard marks locked rules and docker bypass`, `ContainersCard shows unhealthy state`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implementare con HeroUI seguendo la skill `heroui-react`.
- [ ] **Step 4:** `npm run typecheck && npm test && npm run build` → PASS; bundle JS compresso < 300 KB (`npm run build` stampa le dimensioni).
- [ ] **Step 5:** Commit `frontend: panoramica in sola lettura`.

### Task 14: Frontend — comandi con conferma, esito e log

**Files:**
- Create: `src/components/{ConfirmDialog,JobLog,ActionResult}.tsx`, `src/cards/MagnetCard.tsx`
- Modify: `ContainersCard.tsx`, `UpdatesCard.tsx`, `src/api/queries.ts`

**Interfaces:**
- Produces: `useAction(path)` (mutazione TanStack; al successo invalida `overview`); `useJob(id)` con `refetchInterval: 2000` finché `state === "in_corso"`.
- `ConfirmDialog` (`Modal`/`AlertDialog` di HeroUI, focus sul pulsante "Annulla"): titolo, descrizione, pulsante di conferma (colore `danger` per riavvii e firewall); `double` richiede di scrivere `RIAVVIA` (solo riavvio della Pi).
- Comandi e testi di conferma:
  - Magnet: textarea + radio `Film`/`Serie` (default `Film`), "Aggiungi"; conferma "Aggiungere il torrent in {Film|Serie}?"; errore 400 mostrato sotto il campo.
  - apt: "Aggiorna" in UpdatesCard; conferma con l'elenco dei pacchetti e, se `touches_docker`, l'avviso "Tocca Docker: i container verranno riavviati. Meglio farlo tra un lotto di ricodifica e l'altro."; poi `JobLog`.
  - Immagini: "Aggiorna" per progetto e "Aggiorna tutte"; poi `JobLog`.
  - Riavvio container: icona ↻ per i container `restartable`; conferma "Riavviare {nome}?".
  - Riavvio Pi: "Riavvia Pi" con conferma doppia.
- `JobLog`: log in `<pre>` monospazio scorrevole che segue la coda, stato con `Spinner`/`Chip`, esito finale; esiti brevi (magnet aggiunto, container riavviato) come `Toast` di HeroUI.

- [ ] **Step 1: Test** `magnet invalid shows server error`, `magnet sends kind serie`, `apt confirm warns about docker`, `reboot requires typing RIAVVIA`, `job log polls until done`, `restart icon hidden for non restartable`, `cancel does not call api`.
- [ ] **Step 2–4:** FAIL → implementare → PASS.
- [ ] **Step 5:** Commit `frontend: comandi`.

### Task 15: Frontend — modifica del firewall

**Files:**
- Create: `src/cards/firewall/{RuleForm,PreviewPanel,PendingBanner}.tsx`
- Modify: `src/cards/FirewallCard.tsx`

**Interfaces:**
- Consumes: `/api/actions/firewall/{preview,apply,confirm}`, `overview.firewall.pending`.
- Comportamento:
  - "+ nuova regola" apre `RuleForm`: azione (consenti/blocca), porta o intervallo, protocollo (tcp/udp/entrambi; per un intervallo serve tcp o udp), sorgente (LAN, Tailscale, ovunque, rete specifica + campo CIDR). Nessun campo di testo libero oltre porta e CIDR.
  - Le regole non bloccate hanno "elimina"; quelle bloccate mostrano 🔒 e nessun pulsante.
  - "Anteprima" → `PreviewPanel` con `argv` e output del dry-run; "Applica" con conferma "Se non confermi entro 2 minuti, la modifica si annulla da sola."
  - Con `pending` presente (da qualsiasi scheda): `PendingBanner` in cima al blocco e nella striscia "Da fare", conto alla rovescia calcolato da `deadline` e dall'ora locale, pulsante "Tutto ok" → confirm. Durante l'attesa la panoramica si aggiorna ogni 5 s. A tempo scaduto: messaggio "Modifica annullata automaticamente" dopo il successivo aggiornamento.
  - Errore 409 → messaggio del server (es. "un'altra modifica è in attesa").

- [ ] **Step 1: Test** `form builds lan rule spec`, `range requires protocol`, `locked rule has no delete`, `apply shows pending countdown`, `countdown from deadline`, `confirm clears banner`, `409 shows server message`.
- [ ] **Step 2–4:** FAIL → implementare → PASS.
- [ ] **Step 5:** Commit `frontend: firewall`.

### Task 16: Frontend — storico e registro dei comandi

**Files:**
- Create: `src/cards/{HistoryCard,AuditCard}.tsx`, `src/components/Chart.tsx`

**Interfaces:**
- `Chart`: wrapper uPlot (`{ data: [number[], number[]], unit: string, height?: number }`), ridimensionato con `ResizeObserver`, distrutto all'unmount; colori letti dalle variabili CSS del tema HeroUI, così segue chiaro/scuro (HeroUI non ha grafici).
- Selettore 24 h / 7 g con `Tabs` di HeroUI.
- `HistoryCard` in una fila sotto i blocchi: SoC (selettore 24 h / 7 g), spazio libero `/mnt/badhd` (30 g, in GB), temperatura dischi (7 g; card nascosta se `/api/history` non elenca metriche `disk_temp:*`).
- `AuditCard`: ultime 100 voci (ora, azione, esito con colore), riga espandibile con parametri e log.

- [ ] **Step 1: Test** `history hides disk temps when absent`, `range switch refetches 7d`, `audit expands log`, `chart unmount destroys uplot` (uPlot simulato).
- [ ] **Step 2–4:** FAIL → implementare → PASS.
- [ ] **Step 5:** Commit `frontend: storico e registro`.

### Task 17: Pacchetto, installazione, pubblicazione

**Files:**
- Create: `web/Dockerfile`, `compose.example.yaml`, `agent/install.sh`, `docs/installazione.md`, `.dockerignore`
- Modify: `web/src/pokedex_web/app.py` (`GET /healthz` esente dall'autenticazione, risponde solo `ok`; test `test_healthz_needs_no_auth_and_leaks_nothing`)
- Modify: `.github/workflows/ci.yml` (job `image` su push a `main`: buildx + QEMU, `linux/arm64`, push su `ghcr.io/fabioshepherd/pokedex:latest` e `:sha-<short>`; permessi `packages: write`)

**Interfaces:**
- Dockerfile: stadio `node:24-alpine` (`npm ci && npm run build`), stadio finale `python:3.13-slim` con `uv` per installare `web/`, utente `10001:10001`, `POKEDEX_STATIC_DIR=/app/static`, `CMD uvicorn pokedex_web.app:app --host 0.0.0.0 --port 8080 --workers 1`. Nessun `HEALTHCHECK` che richiede intestazioni: aggiungere `GET /healthz` non autenticato che risponde solo `ok`, senza dati.
- `compose.example.yaml`: immagine GHCR, `ports: ["127.0.0.1:8088:8080"]`, `read_only: true`, `tmpfs: [/tmp]`, `cap_drop: [ALL]`, `security_opt: ["no-new-privileges:true"]`, `group_add: ["${POKEDEX_GID}"]`, `volumes: ["/run/pokedex-agent:/run/pokedex-agent"]`, `environment: POKEDEX_ALLOWED_LOGIN`, `mem_limit: 128m`, `restart: unless-stopped`.
- `install.sh` (bash, `set -euo pipefail`, idempotente, `--dry-run` stampa i passi senza eseguirli). In ordine:
  1. verifica root, `aarch64`, Debian 13;
  2. verifica che i certificati HTTPS siano attivi (`tailscale status --json` → `.CertDomains` non vuoto), altrimenti si ferma con "Attiva HTTPS Certificates nella console Tailscale (DNS)";
  3. crea il gruppo di sistema `pokedex`;
  4. installa uv se manca;
  5. crea `/opt/pokedex-agent` con `uv venv` e `uv pip install ./agent`;
  6. copia `config.example.toml` in `/etc/pokedex-agent/config.toml` se assente, chiede il login Tailscale ammesso;
  7. crea `/etc/mcp-homeserver.env` se assente (600, `QBIT_USER`/`QBIT_PASS` chiesti con `read -s`);
  8. installa e avvia l'unità systemd;
  9. aggiunge la regola `ufw allow in on tailscale0 to any port 443 proto tcp`;
  10. `tailscale serve --bg --https=443 http://127.0.0.1:8088`;
  11. esegue `pokedex-agent setup-qbit`;
  12. stampa `POKEDEX_GID` da mettere nel `.env` del compose.
- `docs/installazione.md`, in italiano:
  - prerequisiti;
  - modifica del compose di qBittorrent (aggiungere `/mnt/badhd/movies:/movies` e `/mnt/badhd/tv:/tv`, perché la copia tra mount diversi e lo spazio temporaneo servono);
  - esecuzione di `install.sh`;
  - creazione di `/home/pi/docker/pokedex` con compose ed `.env`;
  - rendere pubblico il pacchetto GHCR al primo push (Settings → Packages → Change visibility);
  - verifica: aprire `https://badpi.<tailnet>.ts.net`;
  - disinstallazione;
  - limiti noti (Mac non taggato; nomi delle cartelle delle serie).

- [ ] **Step 1:** `shellcheck agent/install.sh` aggiunto alla CI → PASS.
- [ ] **Step 2:** `docker buildx build --platform linux/arm64 -f web/Dockerfile .` → build riuscita (in locale con QEMU; se non disponibile, verificata dalla CI).
- [ ] **Step 3:** Prova locale dell'immagine amd64: `docker build -f web/Dockerfile -t pokedex:test . && docker run --rm -d -p 127.0.0.1:8088:8080 -e POKEDEX_ALLOWED_LOGIN=fabio@example.com pokedex:test`, poi:
  - `curl -s -o /dev/null -w '%{http_code}' localhost:8088/` → `403`;
  - lo stesso con `-H 'Tailscale-User-Login: fabio@example.com'` → `200`;
  - `docker stats --no-stream` → memoria < 100 MB.
- [ ] **Step 4:** `bash agent/install.sh --dry-run` → elenco dei 12 passi senza errori.
- [ ] **Step 5:** Commit `pacchetto, installazione e pubblicazione GHCR`.

### Task 18: Revisione UX e UI

**Files:**
- Create: `web/frontend/scripts/screenshots.ts` (Playwright, già presente nell'ambiente), `docs/ux/` (screenshot)
- Modify: componenti secondo quanto emerge

- [ ] **Step 1:** Script che avvia `npm run dev` con MSW nel browser (fixture "tutto ok", "molte segnalazioni", "qBittorrent giù", "firewall in attesa") e salva gli screenshot a 1440×900 e 768×1024, in chiaro e in scuro, in `docs/ux/`.
- [ ] **Step 2:** Revisione con la skill `heroui-react`: uso corretto dei componenti, coerenza di spaziature e tipografia, gerarchia (la striscia "Da fare" si legge per prima), contrasto, focus da tastiera visibile, nessun testo inglese residuo, nessun salto di layout durante il caricamento.
- [ ] **Step 3:** Prova da tastiera: Tab raggiunge tutti i comandi; Esc chiude i dialoghi; il focus torna al pulsante che li ha aperti.
- [ ] **Step 4:** Correggere quanto emerso, rifare gli screenshot e mostrarli a Fabio prima del rilascio.
- [ ] **Step 5:** Commit `frontend: revisione UX`.

---

## Nota sul design

Il design (§6.3) diceva che `tailscale serve` non ha bisogno di regole ufw. Non è certo: il traffico verso la porta 443 dell'IP Tailscale entra da `tailscale0` e passa dalla catena INPUT, dove ufw con policy deny potrebbe bloccarlo. La regola già presente `8082 on tailscale0` fa pensare che sulla Pi serva. Il piano quindi aggiunge `443/tcp ALLOW IN on tailscale0` all'installazione e la mette fra le regole bloccate (Global Constraints, Task 9, Task 17).