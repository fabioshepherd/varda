# Varda, secondo giro — piano di implementazione

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Gestione dei container (avvia/ferma/riavvia, log), blocco Servizi, scheda Libreria con cancellazione e candidati alla ricodifica H.265.

**Architecture:** Come nel primo giro: tutta la logica nell'agente root (`varda_azioni` riusabile + `varda_agent` servizio), il container web aggiunge solo rotte alla tabella chiusa di `proxy.py`, il frontend React/HeroUI legge con TanStack Query. Le dimensioni della libreria si calcolano su richiesta (cache in memoria, 10 min); ffprobe gira in background con cache SQLite.

**Tech Stack:** invariato (Python 3.13, FastAPI, pydantic 2, SQLite, pytest, ruff · React 19, HeroUI v3, TanStack Query 5, Vitest + MSW) + `ffprobe` (pacchetto Debian `ffmpeg`) sull'host.

**Spec:** `docs/superpowers/specs/2026-12-13-secondo-giro-design.md` e `docs/superpowers/specs/2026-12-13-candidati-h265-design.md` (più lo spec principale per tutto ciò che non cambia). Convenzioni: `CLAUDE.md` della radice e dei pacchetti.

## Global Constraints

- Mai `shell=True`; ogni comando passa da `Runner` con argv fisso; parametri dal browser validati da modelli pydantic (`extra="forbid"`), errori `{"detail": str}` in italiano, validazione → 400.
- Nessuna azione su `excluded_containers`/`excluded_projects` (oggi `["varda"]`).
- Ogni azione che cambia qualcosa: conferma nell'interfaccia, `deps.locked()`, voce di registro. Letture (log, libreria, candidati) senza registro.
- Dal browser per la libreria arrivano solo `section` (chiave di `cfg.library`), `name`, `season` facoltativo: mai percorsi.
- Il disco USB non si sveglia per giri periodici: dimensioni solo su richiesta (TTL 600 s), ffprobe una volta al giorno (alle 03:30 ora locale della Pi) e dopo un ricalcolo della libreria che trova cartelle nuove.
- Ricodifica: `recode_reduction = 0.65`, `recode_floor_1080p_mbps = 2.0`, `recode_min_saving = 0.10`; esclusi HEVC, AV1, HDR (`smpte2084`, `arib-std-b67`), Dolby Vision, interlacciati.
- Log dei container: `lines` solo 100 o 500, uscita troncata a 256 KiB.
- Filebrowser resta: nessun cambiamento a regole 8082 o compose.
- Nessun login reale: `fabio@example.com`; URL d'esempio `http://badpi.example:8096`.
- Fixture dagli output reali dei comandi (`agent/tests/fixtures/`): per ffprobe, output vero di `ffprobe` su file generati con `ffmpeg` (dirlo nel `CLAUDE.md` dell'agente, come per `docker inspect`).
- Dopo ogni modifica alle rotte dell'agente: `npm run gen:api` e versionare `agent/openapi.json` e `schema.d.ts`.
- UI: prima dei componenti, skill `heroui-react` e server MCP `heroui-react`; quattro stati per ogni parte (`PartView`), `BlockCard`, testi in italiano.
- Commit piccoli in italiano; chi cambia una convenzione aggiorna il `CLAUDE.md` del pacchetto nello stesso commit.

## Review Focus

1. **Nome con caratteri strani o collegamento simbolico nella libreria** (`../movies`, `a/b`, `.`, nome con NUL, collegamento a `/etc`, cartella sostituita da un collegamento fra anteprima e cancellazione): 400/404, nulla cancellato. Test in Task 4 (`test_resolve_rejects_*`, `test_delete_rechecks_symlink_at_delete_time`).
2. **qBittorrent spento o password sbagliata al momento della cancellazione**: 502 e cartella intatta (mai cartella cancellata con torrent ancora attivo). Test in Task 5 (`test_delete_qbit_down_deletes_nothing`).
3. **Libreria enorme o disco lento** (migliaia di file, scansione > 5 s): la panoramica non rallenta e la scheda risponde col dato precedente e `refreshing: true`. Test in Task 3 (`test_library_returns_stale_while_refreshing`).
4. **File che ffprobe non legge o con metadati mancanti** (MKV senza `BPS`, `bit_rate` assente, durata assente, ffprobe che va in timeout): il file resta in elenco "stima non disponibile" o viene saltato con un log, mai un'eccezione che ferma il giro. Test in Task 6 (`test_estimate_without_bitrates_is_none_saving`) e Task 7 (`test_scan_survives_probe_failure`).
5. **Container fermato mentre il popover è aperto** (pulsante "Ferma" su un container già fermo, progetto senza `working_dir`): 409 chiaro, nessun comando lanciato. Test in Task 2 (`test_stop_already_stopped_is_409`, `test_project_without_dir_is_404`).

---

## Struttura dei file

```
agent/src/varda_azioni/
  config.py        # + ServiceLink, LibrarySection, services, library, recode_*
  settings.py      # + services in Settings
  models.py        # + ServiceLink in Settings
  actions.py       # + container_op, project_op (restart_container passa da container_op)
  containers.py    # + read_logs
  library.py       # nuovo: scansione, risoluzione sicura dei bersagli, spazio
  library_delete.py# nuovo: anteprima e cancellazione con i torrent
  downloads.py     # + TorrentLocation, QbitClient.locations(), QbitClient.delete_torrents()
  recode.py        # nuovo: parse di ffprobe, esclusioni, stima, raggruppamento
agent/src/varda_agent/
  deps.py          # + LibraryCache, RecodeState
  db.py            # + tabella probe_cache
  loops.py         # + giro notturno di ffprobe
  api.py           # rotte nuove
  fake.py          # dati finti per libreria e ricodifica
agent/install.sh   # passo nuovo: ffmpeg
web/src/varda_web/proxy.py
web/frontend/src/
  tabs.ts                        # + libreria
  cards/ServicesCard.tsx         # nuovo
  cards/ContainersCard.tsx       # + azioni e log
  cards/ContainerLogs.tsx        # nuovo
  cards/library/LibraryCard.tsx  # nuovo: spazio + Tabs Film/Serie/Da ricodificare
  cards/library/LibraryTable.tsx # nuovo
  cards/library/DeleteDialog.tsx # nuovo
  cards/library/RecodeList.tsx   # nuovo
```

---

### Task 1: Configurazione e impostazioni (servizi, libreria, ricodifica)

**Files:**
- Modify: `agent/src/varda_azioni/config.py`, `agent/src/varda_azioni/models.py`, `agent/src/varda_azioni/settings.py`, `agent/config.example.toml`, `agent/CLAUDE.md`
- Test: `agent/tests/test_config.py`, `agent/tests/test_settings.py`

**Interfaces:**
- Produces:
  - `class ServiceLink(BaseModel)`: `name: str` (1–40), `url: str` (solo `http://`/`https://`, `AnyHttpUrl` come stringa), `container: str | None` (`CONTAINER_NAME_PATTERN`). Sta in `models.py` (serve a `Settings`), `config.py` lo importa.
  - `class LibrarySection(BaseModel)`: `path: Path` (assoluto), `qbit_category: str | None` (chiave di `qbit_categories`), `label: str | None`.
  - `Config.services: list[ServiceLink] = []`, `Config.library: dict[str, LibrarySection]` (default `{"film": {path=/mnt/badhd/movies, qbit_category="film"}, "serie": {path=/mnt/badhd/tv, qbit_category="serie"}}`), `Config.downloads_path: Path = /mnt/badhd/download`, `recode_reduction: float = Field(0.65, gt=0, lt=1)`, `recode_floor_1080p_mbps: float = Field(2.0, gt=0)`, `recode_min_saving: float = Field(0.10, ge=0, lt=1)`.
  - `Settings.services: list[ServiceLink]`, `Settings.library_sections: list[CategoryOption]` (chiave + etichetta, stessa regola di `category_label`).

- [ ] **Step 1: Test che falliscono**

```python
def test_library_defaults_map_to_qbit_categories():
    cfg = Config(allowed_login="fabio@example.com", locked_rules=[...])
    assert cfg.library["film"].path == Path("/mnt/badhd/movies")
    assert cfg.library["serie"].qbit_category == "serie"

def test_library_rejects_unknown_qbit_category():  # messaggio italiano
    with pytest.raises(ValueError, match="library.film: categoria qBittorrent sconosciuta"): ...

def test_library_rejects_relative_or_nested_paths():
    # path relativo → "deve essere assoluto"; una sezione dentro un'altra → "sezioni annidate"
    ...

def test_service_url_must_be_http():
    with pytest.raises(ValueError): ServiceLink(name="x", url="file:///etc/passwd")

def test_settings_expose_services_and_sections():
    s = build_settings(cfg_with_services)
    assert s.services[0].url == "http://badpi.example:8096"
    assert [o.key for o in s.library_sections] == ["film", "serie"]
```
Chiave di sezione: `CATEGORY_KEY_PATTERN`. `check-config` deve stampare i messaggi nuovi (`test_cli.py::test_check_config_reports_library_error`).

- [ ] **Step 2:** `cd agent && uv run pytest -q tests/test_config.py tests/test_settings.py` → FAIL.
- [ ] **Step 3:** Implementare modelli e validatori; `config.example.toml` con un `[[services]]` d'esempio (Emby su `http://badpi.example:8096`, `container = "emby"`), `[library.film]`, `[library.serie]`, chiavi `recode_*` commentate; riga nuova in `agent/CLAUDE.md` (vincoli di `check-config`).
- [ ] **Step 4:** Test passano; `uv run ruff check && uv run ruff format --check`.
- [ ] **Step 5:** Commit `agente: configurazione di servizi, libreria e ricodifica`.

### Task 2: Avvia, ferma, riavvia container e progetti; log

**Files:**
- Modify: `agent/src/varda_azioni/actions.py`, `agent/src/varda_azioni/containers.py`, `agent/src/varda_agent/api.py`, `agent/src/varda_agent/fake.py`, `web/src/varda_web/proxy.py`, `agent/CLAUDE.md`, `web/CLAUDE.md`
- Test: `agent/tests/test_actions.py`, `agent/tests/test_containers.py`, `agent/tests/test_api.py`, `web/tests/test_proxy.py`

**Interfaces:**
- Consumes: `Container`, `list_containers`, `compose_projects` (esistenti).
- Produces:
  - `ContainerOp = Literal["start", "stop", "restart"]`
  - `actions.container_op(runner, db: AuditLog, containers: list[Container], name: str, op: ContainerOp) -> ActionResult`; `restart_container` diventa `container_op(..., "restart")` (azione di registro resta `restart_container` per il riavvio; `start_container`, `stop_container` per gli altri).
  - `actions.project_op(runner, db, containers, cfg, project: str, op: ContainerOp) -> ActionResult`; argv `["docker", "compose", "--project-directory", dir, op]`, timeout 180 s; registro `project_<op>` con `{"project": ...}`.
  - `containers.read_logs(runner, containers, name: str, lines: Literal[100, 500]) -> ContainerLogs` con `ContainerLogs(name, lines, text, truncated: bool)`; argv `["docker", "logs", "--tail", str(lines), "--timestamps", name]`, stdout+stderr uniti nell'ordine in cui arrivano (`2>&1` non esiste: il runner restituisce entrambi; concatenare stdout poi stderr e dirlo nel docstring), troncato a 256 KiB tenendo la **coda**.
  - Rotte: `POST /actions/container` `{name, op}`, `POST /actions/project` `{project, op}`, `GET /containers/logs?name=&lines=` (query validata: `name` con `CONTAINER_NAME_PATTERN`, `lines` 100|500). `POST /actions/container-restart` resta (il frontend esistente la usa) e chiama `container_op`.
  - `proxy.ROUTES` + `("POST","/actions/container")`, `("POST","/actions/project")`, `("GET","/containers/logs")` (la query passa già, `proxy.py:84`).

- [ ] **Step 1: Test che falliscono**

```python
def test_start_runs_docker_start_and_audits(): ...   # argv ["docker","start","emby"], registro start_container ok
def test_stop_already_stopped_is_409(): ...          # stato "exited" → 409 "il container è già fermo", nessun comando
def test_start_already_running_is_409(): ...
def test_op_on_excluded_container_is_409(): ...       # "varda"
def test_project_op_uses_project_directory(): ...     # argv con --project-directory /home/x/docker/emby
def test_project_without_dir_is_404(): ...            # nessun container con working_dir → 404 "progetto sconosciuto o escluso"
def test_read_logs_keeps_tail_when_truncated(): ...   # 300 KiB → ultimi 256 KiB, truncated True
def test_logs_route_rejects_lines_200(): ...          # 400
def test_logs_route_unknown_container_404(): ...
```
Web: `test_new_routes_are_forwarded` e `test_logs_query_is_forwarded`.

- [ ] **Step 2:** `uv run pytest -q tests/test_actions.py tests/test_containers.py tests/test_api.py` → FAIL.
- [ ] **Step 3:** Implementare; l'agente finto (`fake.py`) risponde ai nuovi argv (log finto di 20 righe con timestamp nel formato di `docker logs --timestamps`).
- [ ] **Step 4:** Test agente e web passano; `cd web/frontend && npm run gen:api` e versionare `agent/openapi.json`, `schema.d.ts`.
- [ ] **Step 5:** Commit `agente: avvio, arresto, riavvio di container e progetti, log in sola lettura`.

### Task 3: Libreria, lettura (scansione su richiesta)

**Files:**
- Create: `agent/src/varda_azioni/library.py`
- Modify: `agent/src/varda_agent/deps.py`, `agent/src/varda_agent/api.py`, `agent/src/varda_agent/fake.py`, `web/src/varda_web/proxy.py`, `agent/CLAUDE.md`
- Test: `agent/tests/test_library.py`, `agent/tests/test_api.py`

**Interfaces:**
- Produces:
  - `class LibraryItem(BaseModel)`: `name: str`, `is_dir: bool`, `size_bytes: int`, `mtime: int`, `seasons: list[Season]` (solo sezioni con serie: sottocartelle dirette; `Season(name, size_bytes)`), `loose_bytes: int` (file sciolti nella cartella della serie, voce "altri file").
  - `class LibrarySpace(BaseModel)`: `sections: dict[str, int]` (byte per sezione), `downloads_bytes: int | None`, `free_bytes: int`, `total_bytes: int`.
  - `class Library(BaseModel)`: `sections: dict[str, list[LibraryItem]]`, `space: LibrarySpace`, `computed_at: int | None`, `refreshing: bool`, `errors: dict[str, str]` (sezione illeggibile o non montata → messaggio, le altre arrivano).
  - `library.tree_size(path: Path) -> int`: somma `st_blocks * 512` con `os.scandir`, `follow_symlinks=False`, errori di permesso ignorati con log.
  - `library.scan(cfg: Config, statvfs) -> Library` (con `refreshing=False`).
  - `deps.LibraryCache`: `value: Library | None`, `computed_at: float`, `busy: threading.Lock`; `deps.library(force: bool = False) -> Library`: se il dato ha meno di `LIBRARY_TTL_S = 600` lo restituisce; altrimenti avvia (se non già in corso) un ricalcolo in un thread e aspetta al più `LIBRARY_WAIT_S = 5`; se non finisce, restituisce il dato precedente con `refreshing=True` (o `Library` vuota con `computed_at=None`, `refreshing=True`).
  - Rotta `GET /library` (+ proxy).
  - Tutte le sezioni calcolano `seasons` per le cartelle (nessun caso speciale per "serie"); il frontend mostra le stagioni solo nella scheda Serie.

- [ ] **Step 1: Test che falliscono** (cartelle vere in `tmp_path`)

```python
def test_scan_lists_direct_children_newest_first(): ...
def test_scan_series_has_seasons_and_loose_bytes(): ...
def test_tree_size_does_not_follow_symlinks(): ...   # collegamento a una cartella grande fuori: non contato
def test_missing_section_goes_in_errors(): ...        # "cartella non trovata: /mnt/badhd/movies"
def test_library_uses_cache_within_ttl(): ...         # due chiamate, una scansione
def test_library_returns_stale_while_refreshing(): ...# scansione finta lenta (Event), risposta entro LIBRARY_WAIT_S con refreshing True
```
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implementare; agente finto: `fake.py` crea all'avvio in una cartella temporanea una libreria finta (3 film, 2 serie con stagioni, file sparsi da pochi KB) e la usa come `cfg.library`.
- [ ] **Step 4:** PASS, ruff, `gen:api`.
- [ ] **Step 5:** Commit `agente: libreria con dimensioni calcolate su richiesta`.

### Task 4: Libreria, risoluzione sicura del bersaglio

**Files:**
- Modify: `agent/src/varda_azioni/library.py`
- Test: `agent/tests/test_library.py`

**Interfaces:**
- Produces:
  - `class LibraryTarget(BaseModel)`: `section: str` (`CATEGORY_KEY_PATTERN`), `name: str` (1–255 byte), `season: str | None`; `extra="forbid"`.
  - `library.resolve_target(cfg: Config, t: LibraryTarget) -> Path`: solleva `ActionError(400, ...)` per sezione sconosciuta o nome non valido (`/`, NUL, `.`, `..`, vuoto, > 255 byte), `ActionError(404, "non trovato")` se il nome non è in `os.listdir` della radice (o della serie); `ActionError(409, "collegamento simbolico: non si cancella da qui")` se `lstat` dice collegamento; controlla che `realpath(bersaglio).parent == realpath(radice)` (o della serie) e che il bersaglio non sia la radice.

- [ ] **Step 1: Test che falliscono**

```python
@pytest.mark.parametrize("name", ["..", ".", "", "a/b", "x\x00y", "é" * 200])
def test_resolve_rejects_bad_names(name): ...            # 400
def test_resolve_rejects_unknown_section(): ...          # 400 "sezione sconosciuta"
def test_resolve_rejects_symlink_child(): ...            # collegamento a /tmp/altro → 409
def test_resolve_rejects_symlinked_root_escape(): ...    # radice che è un collegamento: confronto sui realpath, bersaglio dentro → ok; season che punta fuori → 409
def test_resolve_season_inside_series(): ...
def test_resolve_season_of_a_file_is_400(): ...          # season su un film-file
```
- [ ] **Step 2–4:** FAIL → implementare → PASS + ruff.
- [ ] **Step 5:** Commit `agente: risoluzione sicura dei bersagli della libreria`.

### Task 5: Libreria, anteprima e cancellazione con i torrent

**Files:**
- Create: `agent/src/varda_azioni/library_delete.py`
- Modify: `agent/src/varda_azioni/downloads.py`, `agent/src/varda_agent/api.py`, `agent/src/varda_agent/fake.py`, `web/src/varda_web/proxy.py`, `agent/CLAUDE.md`, `.claude/rules/` (nuovo `library.md` con le regole di sicurezza della §4.3, caricato per `agent/src/varda_azioni/library*.py`)
- Test: `agent/tests/test_library_delete.py`, `agent/tests/test_downloads.py`, `agent/tests/test_api.py`

**Interfaces:**
- Consumes: `resolve_target`, `LibraryTarget`, `deps.qbit()`, `deps.library(force=True)`.
- Produces:
  - `downloads.TorrentLocation(hash, name, content_path: str)`; `QbitClient.locations() -> list[TorrentLocation]` (da `torrents/info`, campo `content_path`); `QbitClient.delete_torrents(hashes: list[str]) -> None` (`POST /api/v2/torrents/delete`, `hashes` uniti da `|`, `deleteFiles=false`; hash validati con la regex di `_HASH_RE`).
  - `library_delete.InvolvedTorrent(hash, name, covers_more: bool)`; `DeletePreview(section, name, season, size_bytes, torrents: list[InvolvedTorrent])`.
  - `library_delete.involved(cfg, target_path: Path, locations) -> list[InvolvedTorrent]`: `content_path` del container → host sostituendo il prefisso `cfg.qbit_categories[sez.qbit_category]` con `sez.path` (solo percorsi sotto quel prefisso; gli altri ignorati); coinvolto se il percorso host sta dentro il bersaglio o lo contiene (`covers_more=True` nel secondo caso, quando è diverso dal bersaglio).
  - `library_delete.preview(cfg, client, target: LibraryTarget) -> DeletePreview`.
  - `library_delete.delete(cfg, client, db: AuditLog, target: LibraryTarget, expected_hashes: list[str]) -> ActionResult`: ricalcola bersaglio e coinvolti; se l'insieme degli hash ≠ `expected_hashes` → 409 "i torrent coinvolti sono cambiati: riapri la conferma", nulla toccato; poi `delete_torrents`, poi `shutil.rmtree(path)` (o `os.unlink` per un file); registro `library_delete` con `{section, name, season, size_bytes, torrents: [hash…]}`; errore dopo aver tolto i torrent → registro "errore" col log, `ok=False`.
  - Rotte: `POST /actions/library/preview` (lettura, niente lucchetto né registro) e `POST /actions/library/delete` `{section, name, season?, torrents: [hash]}` sotto `deps.locked()`; dopo la cancellazione `deps.library(force=True)` in un thread (non si aspetta).

- [ ] **Step 1: Test che falliscono**

```python
def test_involved_maps_container_to_host_paths(): ...   # /movies/Film (2019) ↔ /mnt/.../movies/Film (2019)
def test_involved_marks_series_pack_as_covers_more(): ...# torrent = cartella serie, bersaglio = stagione
def test_involved_ignores_other_sections(): ...
def test_delete_removes_torrents_then_folder(): ...      # ordine delle chiamate registrato
def test_delete_with_changed_torrents_is_409(): ...
def test_delete_qbit_down_deletes_nothing(): ...         # httpx.ConnectError → 502, cartella intatta, registro "errore"
def test_delete_rechecks_symlink_at_delete_time(): ...   # cartella sostituita da collegamento dopo l'anteprima → 409
def test_delete_without_qbit_category_skips_qbit(): ...  # sezione senza qbit_category: nessuna chiamata a qBittorrent
```
Per `QbitClient`: `test_delete_torrents_sends_hashes_without_files` con `httpx.MockTransport`.
- [ ] **Step 2–4:** FAIL → implementare (agente finto: torrent finti con `content_path` su una delle serie finte) → PASS, ruff, `gen:api`.
- [ ] **Step 5:** Commit `agente: cancellazione dalla libreria con rimozione dei torrent`.

### Task 6: Ricodifica, lettura di ffprobe e stima

**Files:**
- Create: `agent/src/varda_azioni/recode.py`, `agent/tests/fixtures/ffprobe_*.json`, `agent/tests/fixtures/README-ffprobe.md` (come sono stati generati: comandi `ffmpeg` esatti, versione)
- Test: `agent/tests/test_recode.py`

**Interfaces:**
- Produces:
  - `FFPROBE_ARGV = ["nice", "-n", "19", "ionice", "-c3", "ffprobe", "-v", "error", "-print_format", "json", "-show_streams", "-show_format"]` (+ percorso).
  - `class Probe(BaseModel)`: `codec: str`, `width: int`, `height: int`, `duration_s: float | None`, `video_bytes: int | None`, `other_bytes: int | None`, `hdr: bool`, `dolby_vision: bool`, `interlaced: bool`.
  - `recode.parse_probe(data: dict, file_size: int) -> Probe`: prima traccia video non `attached_pic`; `video_bytes` da tag `NUMBER_OF_BYTES` (anche `NUMBER_OF_BYTES-eng`), poi `BPS`×durata, poi `bit_rate`×durata, poi `file_size` − somma delle altre tracce (se tutte hanno un bitrate); altrimenti `None`.
  - `class Estimate(BaseModel)`: `size_bytes`, `after_bytes: int | None`, `saving_bytes: int | None`, `excluded: Literal["hevc","av1","hdr","dolby_vision","interlaced","small_saving"] | None`.
  - `recode.estimate(p: Probe, size_bytes: int, cfg: Config) -> Estimate`: `floor = recode_floor_1080p_mbps × 1e6 / 8 × duration × (w×h)/(1920×1080)`; `video_after = max(video_bytes × (1 − recode_reduction), floor)`; `saving = video_bytes − video_after`; `small_saving` se `saving / size_bytes < recode_min_saving`; senza `video_bytes` o durata → `after_bytes=None`, `saving_bytes=None`, non escluso.

- [ ] **Step 1: Generare le fixture reali** (nel container di sviluppo, `ffmpeg` disponibile): H.264 1080p MKV con statistiche (via `mkvmerge` se presente, altrimenti MKV di ffmpeg senza `NUMBER_OF_BYTES`), H.264 MP4 con `bit_rate`, HEVC, AV1 (se l'encoder c'è; altrimenti segnarlo nel README e saltare il test con `skip`), H.264 interlacciato (`-flags +ildct+ilme`), H.264 con `color_transfer smpte2084`. Clip da 2 s, `testsrc2`. Salvare il JSON di `ffprobe` e annotare la dimensione dei file nel README.
- [ ] **Step 2: Test che falliscono**

```python
def test_parse_mkv_uses_number_of_bytes(): ...
def test_parse_mp4_uses_stream_bit_rate(): ...
def test_parse_hdr_and_interlaced_flags(): ...
@pytest.mark.parametrize("fixture,reason", [("ffprobe_hevc.json","hevc"), ("ffprobe_av1.json","av1"), ("ffprobe_hdr.json","hdr"), ("ffprobe_interlaced.json","interlaced")])
def test_estimate_excludes(fixture, reason): ...
def test_estimate_applies_reduction(): ...      # Probe sintetico: 1080p, 3600 s, video 10 GB → after 3.5 GB (sopra il pavimento 0.9 GB)
def test_estimate_floor_wins_for_light_files(): # 1080p, 3600 s, video 1.0 GB, file 1.2 GB → after 0.9 GB (pavimento), saving 0.1 GB, excluded small_saving
def test_estimate_small_saving_excluded(): ...  # saving < 10% del file
def test_estimate_without_bitrates_is_none_saving(): ...
```
- [ ] **Step 3–5:** FAIL → implementare → PASS + ruff → commit `agente: stima del risparmio della ricodifica H.265`.

### Task 7: Ricodifica, giro di ffprobe con cache e rotta

**Files:**
- Modify: `agent/src/varda_agent/db.py`, `agent/src/varda_agent/deps.py`, `agent/src/varda_agent/loops.py`, `agent/src/varda_agent/api.py`, `agent/src/varda_agent/fake.py`, `agent/src/varda_azioni/recode.py`, `web/src/varda_web/proxy.py`, `agent/CLAUDE.md`
- Test: `agent/tests/test_recode_scan.py`, `agent/tests/test_db.py`, `agent/tests/test_api.py`

**Interfaces:**
- Consumes: `parse_probe`, `estimate`, `FFPROBE_ARGV`, `resolve_target`-style controllo di percorso (`library.is_inside(root, path)`), `cfg.library`.
- Produces:
  - Tabella `probe_cache(path TEXT PRIMARY KEY, mtime INTEGER, size INTEGER, probe TEXT /* JSON di Probe o NULL */, error TEXT)`; `Db.get_probe(path, mtime, size) -> Probe | None | Literal["error"]`, `Db.put_probe(...)`, `Db.prune_probes(existing: set[str])`.
  - `recode.VIDEO_EXT = {".mkv", ".mp4", ".m4v", ".avi", ".mov", ".ts", ".wmv"}`.
  - `recode.scan(cfg, runner, db, progress: RecodeState) -> None`: cammina nelle sezioni (senza seguire collegamenti), per ogni file video non in cache lancia ffprobe (timeout 60 s, un file alla volta), salva; errori → riga con `error`, log una volta, si continua.
  - `deps.RecodeState`: `running: bool`, `done: int`, `total: int`, `finished_at: int | None`, `busy: threading.Lock`; `loops.recode_scan(deps)` non parte se già in corso.
  - Pianificazione: `loops.start` aggiunge un ciclo che controlla ogni 60 s se è passata l'ora `RECODE_AT = "03:30"` (ora locale) e il giro di oggi non è fatto; inoltre `deps.library()` che trova nomi nuovi rispetto al calcolo precedente chiede un giro (`loops.request_recode(deps)`).
  - `class RecodeGroup(BaseModel)`: `section`, `title` (cartella), `season: str | None`, `size_bytes`, `after_bytes`, `saving_bytes`, `files: list[RecodeFile]` (`RecodeFile(name, codec, width, height, video_mbps: float | None, size_bytes, after_bytes, saving_bytes)`); raggruppamento: film = cartella diretta; serie = cartella + stagione (sottocartella diretta), file sciolti con `season=None`.
  - `class RecodeReport(BaseModel)`: `groups` (ordinati per `saving_bytes` decrescente, quelli senza stima in fondo), `total_saving_bytes`, `scan: RecodeState` come modello (`running, done, total, finished_at`).
  - Rotta `GET /library/recode` (solo dalla cache SQLite, nessun ffprobe nella richiesta).

- [ ] **Step 1: Test che falliscono**

```python
def test_scan_probes_only_new_or_changed_files(): ...  # secondo giro senza modifiche: zero chiamate a ffprobe
def test_scan_survives_probe_failure(): ...            # rc 1 su un file, gli altri analizzati
def test_scan_ignores_symlinks_and_non_video(): ...
def test_prune_drops_deleted_files(): ...
def test_report_groups_by_season_and_sorts(): ...
def test_report_puts_unestimated_last(): ...
def test_recode_due_at_0330_once_per_day(): ...       # orologio iniettato
def test_route_never_runs_ffprobe(): ...
```
- [ ] **Step 2–4:** FAIL → implementare (agente finto: report finto con 3 gruppi, uno senza stima, `scan.running` falso) → PASS, ruff, `gen:api`.
- [ ] **Step 5:** Commit `agente: giro notturno di ffprobe e candidati alla ricodifica`.

### Task 8: Installazione di ffprobe

**Files:**
- Modify: `agent/install.sh`, `docs/installazione.md`, `.github/workflows/ci.yml` (conteggio `/12` → `/13`), `agent/CLAUDE.md` (12 → 13 passi)
- Test: `agent/tests/test_install.py`

- [ ] **Step 1:** Test: `test_ffmpeg_step_skips_when_ffprobe_present` (`ffprobe` finto nel `PATH`: nessun `apt-get`) e `test_ffmpeg_step_installs_when_missing` (`apt-get` finto registra `install -y --no-install-recommends ffmpeg`).
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Passo nuovo dopo "installa uv se manca": "installa ffmpeg (ffprobe) se manca", `apt-get install -y --no-install-recommends -o DPkg::Lock::Timeout=300 ffmpeg`; guida aggiornata (cosa installa e perché).
- [ ] **Step 4:** `uv run pytest -q tests/test_install.py`, `shellcheck agent/install.sh`, `bash agent/install.sh --dry-run | grep -c '^\[[0-9]*/13\]'` = 13.
- [ ] **Step 5:** Commit `install: ffprobe per i candidati alla ricodifica`.

### Task 9: Frontend, blocco Servizi

**Files:**
- Create: `web/frontend/src/cards/ServicesCard.tsx`, `ServicesCard.test.tsx`
- Modify: `web/frontend/src/App.tsx`, `src/test/fixtures.ts`, `web/frontend/CLAUDE.md`

**Interfaces:**
- Consumes: `useSettings().services`, `useOverviewPart("containers")`.
- Produces: `ServicesCard()`: niente se `services` vuoto o impostazioni assenti; per ogni servizio un collegamento (`Link` di HeroUI con aspetto di pulsante, `target="_blank"`, `rel="noreferrer"`, icona di uscita, nome accessibile "Apri Emby (nuova scheda)"); con `container`, pallino nel colore dello stato (stessi colori delle tessere dei container) e stato a parole nel tooltip solo se non è "acceso".

- [ ] **Step 1:** Test: `renders one link per service with new-tab name`, `hides block without services`, `shows container state dot`, `unknown container shows no dot`.
- [ ] **Step 2:** `npm test -- ServicesCard` → FAIL.
- [ ] **Step 3:** Implementare (skill `heroui-react` prima); posizione: Panoramica, sotto `SystemCard`, a tutta larghezza, una riga.
- [ ] **Step 4:** `npm run typecheck && npm test && npm run build && npm run check:size`.
- [ ] **Step 5:** Commit `frontend: blocco Servizi`.

### Task 10: Frontend, azioni sui container e log

**Files:**
- Create: `web/frontend/src/cards/ContainerLogs.tsx`, `ContainerLogs.test.tsx`
- Modify: `web/frontend/src/cards/ContainersCard.tsx`, `ContainersCard.test.tsx`, `src/api/queries.ts`, `src/test/handlers.ts`, `src/cards/audit.ts` (testi di `start_container`, `stop_container`, `project_*`), `web/frontend/CLAUDE.md`

**Interfaces:**
- Consumes: `POST /actions/container`, `POST /actions/project`, `GET /containers/logs`.
- Produces: `useContainerLogs(name: string, lines: 100 | 500, enabled: boolean)` in `queries.ts` (nessun refetch automatico, `refetch` dal pulsante "Rileggi"); `ContainerLogs({ name, isOpen, onOpenChange })` (`Modal`, `<pre>` monospazio che parte dal fondo, `ToggleButtonGroup` 100/500, "Rileggi", avviso "mostrate le ultime 256 KiB" se `truncated`).

- [ ] **Step 1:** Test: nel popover "Avvia" solo se fermo, "Ferma" solo se acceso, "Log" sempre; "Ferma" apre `ConfirmDialog` `tone="danger"` e manda `{name, op:"stop"}`; annullare non chiama l'API; azioni di progetto solo con ≥ 2 container nel progetto, conferma con l'elenco dei container; 409 → toast col `detail`; log: 500 righe rilegge con `lines=500`; `actionText` per le voci nuove del registro.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implementare; il "Riavvia" esistente passa a `POST /actions/container` `{op:"restart"}` (la rotta vecchia resta nell'agente per compatibilità).
- [ ] **Step 4:** comandi del frontend.
- [ ] **Step 5:** Commit `frontend: avvio, arresto e log dei container`.

### Task 11: Frontend, scheda Libreria (lettura)

**Files:**
- Create: `web/frontend/src/cards/library/LibraryCard.tsx`, `LibraryTable.tsx`, test accanto
- Modify: `src/tabs.ts` (+ `{ id: "libreria", label: "Libreria" }` dopo Panoramica), `src/App.tsx`, `src/api/queries.ts`, `src/test/fixtures.ts` (risposta reale di `serve --fake` per `/library`), `web/frontend/CLAUDE.md`

**Interfaces:**
- Produces: `useLibrary()` (rilegge ogni 60 s solo mentre la scheda è visibile; ogni 3 s finché `refreshing`); `LibraryCard()`: riga di `Tile` (Film, Serie, Download, Libero con `ThresholdBar` del disco), poi `Tabs` "Film" / "Serie" / "Da ricodificare"; `LibraryTable({ section, items, withSeasons })`: `SearchField` (filtro per nome, senza maiuscole/accenti), `Table` con Nome / Dimensione / Arrivo (`RelativeTime`), dal più recente, `ShowMore` oltre 30 righe; con `withSeasons` la riga si espande e mostra stagioni e "altri file". Didascalia "calcolato …" o "aggiornamento in corso…"; `errors` di una sezione → `Unavailable` solo per quella.

- [ ] **Step 1:** Test: ordine per data, ricerca "white" trova "The White Lotus", espansione delle stagioni con dimensioni, sezione in errore mostra "non disponibile" e l'altra resta, `#libreria` apre la scheda, intestazioni senza livelli saltati.
- [ ] **Step 2–4:** FAIL → implementare (skill HeroUI) → comandi del frontend.
- [ ] **Step 5:** Commit `frontend: scheda Libreria`.

### Task 12: Frontend, cancellazione dalla libreria

**Files:**
- Create: `web/frontend/src/cards/library/DeleteDialog.tsx`, test
- Modify: `LibraryTable.tsx`, `src/cards/audit.ts` (`library_delete`), `src/test/handlers.ts`

**Interfaces:**
- Consumes: `POST /actions/library/preview`, `POST /actions/library/delete`.
- Produces: `DeleteDialog({ target, onClose })`: chiede l'anteprima all'apertura; mostra "Cancellare *nome* (*dimensione*)?" più, se ci sono torrent, "Verrà tolto da qBittorrent anche: …" e, per `covers_more`, "questo torrent contiene anche altri file della serie: smetterà di condividerli"; `tone="danger"`, conferma che manda `torrents` = hash dell'anteprima; 409 → messaggio nella finestra e anteprima riletta; successo → toast "Cancellato: nome" e rilettura della libreria.

- [ ] **Step 1:** Test: anteprima mostrata prima della conferma, corpo inviato con gli hash, `covers_more` mostra l'avviso, 409 rilegge l'anteprima, 502 mostra "qBittorrent non raggiungibile: nulla è stato cancellato", annullare non chiama `delete`; pulsante "Cancella" per riga (icona con `aria-label` "Cancella nome") e per stagione.
- [ ] **Step 2–5:** FAIL → implementare → comandi → commit `frontend: cancellazione dalla libreria`.

### Task 13: Frontend, "Da ricodificare"

**Files:**
- Create: `web/frontend/src/cards/library/RecodeList.tsx`, test
- Modify: `LibraryCard.tsx`, `src/api/queries.ts`, `src/test/fixtures.ts`

**Interfaces:**
- Consumes: `GET /library/recode`.
- Produces: `useRecode()` (60 s; 10 s mentre `scan.running`); `RecodeList()`: in cima "recuperabili ~N GB · analisi di oggi 03:32" o "analisi in corso: N file su M" o "analisi non ancora fatta"; righe per gruppo "Titolo · S05", "32,0 GB → ~10,4 GB", "−21,6 GB"; riga espandibile con i file (codec, risoluzione, Mbps video, risparmio); gruppi senza stima in fondo con "stima non disponibile". Nessuna azione.

- [ ] **Step 1:** Test: ordine per risparmio, totale formattato in GB con virgola, stato del giro, gruppo senza stima in fondo, espansione dei file.
- [ ] **Step 2–5:** FAIL → implementare → comandi → commit `frontend: candidati alla ricodifica`.

### Task 14: Correzioni allo spec principale e ai testi

**Files:**
- Modify: `docs/superpowers/specs/2026-12-12-dashboard-badserver-design.md` (§2 anti-obiettivo, §5.5 schede, §6.2, §6.3), `agent/src/varda_azioni/todo.py` e il testo dell'avviso apt nel frontend (via "farli tra un lotto di ricodifica e l'altro"/"Meglio farlo tra un lotto di ricodifica e l'altro"), test che controllano quei testi, `CLAUDE.md` della radice (schede, `ffprobe`), `docs/superpowers/2026-12-13-prossima-sessione.md` (punto 5 sospeso, rimando a questo piano)

- [ ] **Step 1:** Aggiornare i test dei testi (`test_todo.py`, `UpdatesCard.test.tsx`) al nuovo testo: apt che tocca Docker → `" (toccano Docker: i container verranno riavviati)"`; conferma → "Tocca Docker: i container verranno riavviati."
- [ ] **Step 2:** FAIL → modificare → test agente e frontend passano.
- [ ] **Step 3:** Commit `docs: spec principale allineato al secondo giro`.

### Chiusura
- [ ] Tutti i comandi di `CLAUDE.md` (agente, web, frontend, `shellcheck`, `docker build -f web/Dockerfile .`).
- [ ] Screenshot chiaro e scuro della scheda Libreria e del popover dei container con l'agente finto (script esistente degli screenshot).
- [ ] Dire a Fabio che servono **entrambi** gli aggiornamenti sulla Pi: agente (`git pull` + `sudo bash agent/install.sh`, che ora installa ffmpeg) e container (`docker compose pull && docker compose up -d`), più le sezioni nuove in `/etc/varda-agent/config.toml` (`[[services]]`, `[library.*]`) da aggiungere a mano perché l'installazione non lo sovrascrive. Dopo il primo giro notturno: tarare `recode_floor_1080p_mbps` sui bitrate video dei White Lotus già ricodificati.
