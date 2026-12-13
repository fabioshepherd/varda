"""Dipendenze del servizio (iniettabili nei test) e costruzione di quelle reali."""

import logging
import os
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path

import httpx

from varda_agent.db import Db
from varda_azioni import library as library_mod
from varda_azioni.config import Config, Secrets, load_secrets
from varda_azioni.downloads import QbitClient
from varda_azioni.firewall import UFW_DIR
from varda_azioni.jobs import JobRunner
from varda_azioni.library import Library, LibrarySpace
from varda_azioni.models import ActionError, Unavailable
from varda_azioni.registry import ImageStatus
from varda_azioni.runner import Runner, SubprocessRunner
from varda_azioni.system import SystemStatus, read_system
from varda_azioni.updates import AptStatus

logger = logging.getLogger(__name__)

DB_NAME = "varda.db"
LOCK_WAIT_S = 90.0
QBIT_MISSING = "credenziali qBittorrent mancanti"
LIBRARY_TTL_S = 600
LIBRARY_WAIT_S = 5.0
LIBRARY_RETRY_S = 60  # attesa minima dopo una scansione fallita
LIBRARY_SCAN_FAILED = "scansione della libreria non riuscita"


class QbitCredentialsMissing(Exception):
    """Il file dei segreti manca o è incompleto: qBittorrent non è interrogabile."""


@dataclass
class UpdatesCache:
    """apt e immagini: calcolati in background, letti da `/overview` senza comandi."""

    apt: AptStatus | Unavailable | None = None
    images: list[ImageStatus] | Unavailable | None = None
    last_started: float = 0.0
    busy: threading.Lock = field(default_factory=threading.Lock)
    seen_jobs: set[str] = field(default_factory=set)
    # ricalcolo chiesto a fine job e non ancora fatto; un solo thread lo esegue (`drainer`)
    dirty: bool = False
    drainer: threading.Lock = field(default_factory=threading.Lock)


@dataclass
class MountsCache:
    """Cartelle di qBittorrent non montate nel container (`docker inspect`): calcolate
    all'avvio e poi al più ogni `MOUNTS_TTL_S` dalla panoramica."""

    value: list[str] | Unavailable | None = None
    checked_at: int = 0


@dataclass
class LibraryCache:
    """Ultima scansione della libreria; il ricalcolo gira in un thread (`busy` = in corso)."""

    value: Library | None = None
    computed_at: float = 0.0
    busy: threading.Lock = field(default_factory=threading.Lock)
    done: threading.Event | None = None  # scatta a fine del ricalcolo in corso
    failed_at: float | None = None  # ultima scansione fallita (None = l'ultima è riuscita)
    # cresce a ogni invalidazione (`refresh_library_soon`): una scansione partita prima
    # ha letto il disco vecchio e non conta come dato fresco
    generation: int = 0
    guard: threading.Lock = field(default_factory=threading.Lock)  # generation + computed_at


@dataclass
class RecodeState:
    """Giro di ffprobe: avanzamento letto dalla rotta, `busy` = un solo giro alla volta."""

    running: bool = False
    done: int = 0
    total: int = 0
    finished_at: int | None = None
    busy: threading.Lock = field(default_factory=threading.Lock)
    again: bool = False  # un giro chiesto mentre ne girava un altro: se ne fa uno dopo


def _empty_library() -> Library:
    space = LibrarySpace(sections={}, downloads_bytes=None, free_bytes=0, total_bytes=0)
    return Library(sections={}, space=space, computed_at=None, refreshing=True, errors={})


def _has_new_names(before: Library, after: Library) -> bool:
    """Nomi di primo livello comparsi in una sezione rispetto alla scansione precedente."""
    for key, items in after.sections.items():
        known = {i.name for i in before.sections.get(key, [])}
        if any(i.name not in known for i in items):
            return True
    return False


@dataclass
class Deps:
    runner: Runner
    db: Db
    cfg: Config
    secrets: Secrets | None
    qbit_factory: Callable[[], QbitClient] | None  # None = credenziali mancanti
    http_client: httpx.Client  # per i registri delle immagini
    clock: Callable[[], int] = lambda: int(time.time())
    sys_root: Path = Path("/")
    etc_root: Path = Path("/")
    is_mount: Callable[[Path], bool] = os.path.ismount
    statvfs: Callable[[Path], os.statvfs_result] = os.statvfs
    ufw_dir: Path = UFW_DIR
    background: bool = True  # cicli e lavori di avvio nel lifespan (spenti nei test)
    collector_timeout_s: float = 5.0
    lock_wait_s: float = LOCK_WAIT_S
    lock: threading.Lock = field(default_factory=threading.Lock)
    cache: UpdatesCache = field(default_factory=UpdatesCache)
    mounts: MountsCache = field(default_factory=MountsCache)
    library_cache: LibraryCache = field(default_factory=LibraryCache)
    library_scan: Callable[
        [Config, Callable[[Path], os.statvfs_result], Callable[[Path], bool]], Library
    ] = library_mod.scan
    library_wait_s: float = LIBRARY_WAIT_S
    recode: RecodeState = field(default_factory=RecodeState)
    # chiamato quando un ricalcolo della libreria trova cartelle nuove (`loops.start` lo imposta)
    on_new_library_items: Callable[[], None] | None = None
    jobs: JobRunner = field(init=False)

    def __post_init__(self) -> None:
        self.jobs = JobRunner(self.runner, self.db, state_dir=self.cfg.state_dir, clock=self.clock)

    def read_system(self) -> SystemStatus:
        return read_system(self.runner, self.cfg, self.sys_root, self.is_mount, self.statvfs)

    def library(self, force: bool = False) -> Library:
        """Libreria con dimensioni: cache di `LIBRARY_TTL_S`; se il ricalcolo supera
        `library_wait_s` risponde col dato precedente e `refreshing=True`. Lettura: niente
        `locked()`."""
        c = self.library_cache
        if not force and c.value is not None and self.clock() - c.computed_at < LIBRARY_TTL_S:
            # anche col dato ancora valido, una scansione forzata fallita si vede
            return self._library_answer(refreshing=False)
        if not force and c.failed_at is not None and self.clock() - c.failed_at < LIBRARY_RETRY_S:
            return self._library_answer(refreshing=False)
        if c.busy.acquire(blocking=False):
            done = c.done = threading.Event()
            threading.Thread(target=self._refresh_library, args=(done,), daemon=True).start()
        else:
            done = c.done
        if done is not None:
            done.wait(self.library_wait_s)
        return self._library_answer(refreshing=not (done is not None and done.is_set()))

    def refresh_library_soon(self) -> None:
        """Dopo una cancellazione: il dato in cache non vale più (chi legge aspetta il
        ricalcolo o riceve `refreshing=True`); il ricalcolo forzato parte in un thread."""
        c = self.library_cache
        with c.guard:
            c.generation += 1
            c.computed_at = 0.0
        threading.Thread(target=lambda: self.library(force=True), daemon=True).start()

    def _library_answer(self, refreshing: bool) -> Library:
        c = self.library_cache
        lib = c.value if c.value is not None else _empty_library()
        update: dict[str, object] = {"refreshing": refreshing}
        if c.failed_at is not None and not refreshing:
            update["errors"] = {**lib.errors, "_scan": LIBRARY_SCAN_FAILED}
        return lib.model_copy(update=update)

    def _refresh_library(self, done: threading.Event) -> None:
        c = self.library_cache
        try:
            started = self.clock()
            generation = c.generation
            lib = self.library_scan(self.cfg, self.statvfs, self.is_mount)
            previous = c.value
            c.value = lib.model_copy(update={"computed_at": started, "refreshing": False})
            with c.guard:
                # invalidata durante la scansione: il dato si mostra ma va ricalcolato
                c.computed_at = started if c.generation == generation else 0.0
            c.failed_at = None
            if previous is not None and _has_new_names(previous, lib):
                self._notify_new_items()
        except Exception:
            logger.exception("scansione della libreria non riuscita")
            c.failed_at = self.clock()
        finally:
            done.set()
            c.busy.release()

    def _notify_new_items(self) -> None:
        if self.on_new_library_items is None:
            return
        try:
            self.on_new_library_items()
        except Exception:
            logger.exception("giro di ricodifica non richiesto")

    def qbit(self) -> QbitClient:
        """Un client nuovo per ogni panoramica o azione (non è thread-safe): chiuderlo."""
        if self.qbit_factory is None:
            raise QbitCredentialsMissing(QBIT_MISSING)
        return self.qbit_factory()

    @contextmanager
    def locked(self) -> Iterator[None]:
        """Il lucchetto unico dell'agente: azioni che cambiano qualcosa e riconciliazioni."""
        if not self.lock.acquire(timeout=self.lock_wait_s):
            raise ActionError(503, "agente occupato: riprovare tra poco")
        try:
            yield
        finally:
            self.lock.release()


def build_real_deps(cfg: Config, secrets_path: Path) -> Deps:
    try:
        secrets: Secrets | None = load_secrets(secrets_path)
    except (OSError, ValueError) as e:
        logger.warning("segreti non leggibili (%s): qBittorrent non disponibile", e)
        secrets = None
    qbit_factory = None
    if secrets is not None:
        s = secrets

        def qbit_factory() -> QbitClient:
            return QbitClient(cfg.qbit_url, s.qbit_user, s.qbit_pass)

    return Deps(
        runner=SubprocessRunner(),
        db=Db(cfg.state_dir / DB_NAME),
        cfg=cfg,
        secrets=secrets,
        qbit_factory=qbit_factory,
        http_client=httpx.Client(),
    )
