"""Lavori in background: avvio, riconciliazione, campionatore, cache degli aggiornamenti."""

import asyncio
import logging
import threading
import time
from collections.abc import Callable

from varda_agent import sampler
from varda_agent.deps import Deps
from varda_agent.overview import unavailable
from varda_azioni import firewall, recode
from varda_azioni.containers import list_containers
from varda_azioni.downloads import missing_mounts, setup_problems
from varda_azioni.registry import check_images
from varda_azioni.updates import refresh_apt

logger = logging.getLogger(__name__)

RECONCILE_S = 60
SOC_S = 60
DISK_FREE_S = 3600
DISK_TEMP_S = 600
PRUNE_S = 24 * 3600
UPDATES_S = 6 * 3600
BUSY_RETRY_S = 5
RECODE_AT = "03:30"  # ora locale della Pi
RECODE_CHECK_S = 60
RECODE_DAY_KEY = "recode_done_day"
UPDATE_ACTIONS = frozenset({"apt_upgrade", "images_update"})


# --- cache degli aggiornamenti --------------------------------------------------------


def refresh_updates(deps: Deps) -> bool:
    """Ricalcola apt e immagini (lento: rete e registri). Una sola esecuzione alla volta."""
    cache = deps.cache
    if not cache.busy.acquire(blocking=False):
        return False
    try:
        cache.last_started = time.monotonic()
        cache.dirty = False
        # durante un upgrade apt il lock di dpkg è occupato: si tiene il valore precedente
        if not deps.jobs.running("apt_upgrade"):
            try:
                cache.apt = refresh_apt(deps.runner, deps.cfg)
            except Exception as e:
                logger.warning("aggiornamenti apt non calcolabili: %s", e)
                cache.apt = unavailable(e)
        try:
            containers = list_containers(deps.runner, deps.cfg)
            cache.images = check_images(deps.runner, containers, deps.http_client)
        except Exception as e:
            logger.warning("immagini non controllabili: %s", e)
            cache.images = unavailable(e)
        return True
    finally:
        cache.busy.release()


def request_refresh(deps: Deps) -> None:
    """Dopo un job di aggiornamento: ricalcolo in un thread. Mai saltato: se un ricalcolo
    è già in corso (forse iniziato prima della fine del job) se ne fa un altro dopo."""
    deps.cache.dirty = True
    threading.Thread(target=drain_refresh, args=(deps,), daemon=True).start()


def drain_refresh(deps: Deps, sleep: Callable[[float], None] = time.sleep) -> None:
    """Ricalcola finché resta una richiesta in sospeso; più richieste diventano una."""
    cache = deps.cache
    while cache.dirty:
        if not cache.drainer.acquire(blocking=False):
            return  # se ne occupa un altro thread
        try:
            while cache.dirty:
                if not refresh_updates(deps):
                    sleep(BUSY_RETRY_S)
        finally:
            cache.drainer.release()


def job_finished(deps: Deps, job_id: str, action: str) -> None:
    if action in UPDATE_ACTIONS and job_id not in deps.cache.seen_jobs:
        deps.cache.seen_jobs.add(job_id)
        request_refresh(deps)


# --- giro di ffprobe -------------------------------------------------------------------


def recode_scan(deps: Deps) -> bool:
    """Giro di ffprobe (lento: bloccante, da un thread). Se ne gira già uno ne chiede un altro
    dopo e torna False. Mai sotto `deps.locked()`: non cambia nulla."""
    state = deps.recode
    if not state.busy.acquire(blocking=False):
        state.again = True
        return False
    try:
        while True:
            state.again = False
            recode.scan(
                deps.cfg, deps.runner, deps.db, state, is_mount=deps.is_mount, clock=deps.clock
            )
            if not state.again:
                return True
    finally:
        state.busy.release()


def request_recode(deps: Deps) -> None:
    """Dopo un ricalcolo della libreria con cartelle nuove: giro in un thread."""
    threading.Thread(target=recode_scan, args=(deps,), daemon=True).start()


def recode_tick(deps: Deps) -> None:
    """Ogni minuto: dopo le `RECODE_AT` (ora locale) e se oggi non è già fatto, un giro.
    Il segno del giorno sta nel Db (sopravvive ai riavvii) e si scrive prima di partire."""
    lt = time.localtime(deps.clock())
    hour, minute = (int(x) for x in RECODE_AT.split(":"))
    if (lt.tm_hour, lt.tm_min) < (hour, minute):
        return
    today = time.strftime("%Y-%m-%d", lt)
    if deps.db.get_meta(RECODE_DAY_KEY) == today:
        return
    deps.db.set_meta(RECODE_DAY_KEY, today)
    recode_scan(deps)


# --- riconciliazione -----------------------------------------------------------------


def startup(deps: Deps) -> None:
    """All'avvio: firewall in attesa senza timer → ripristino; job rimasti aperti → chiusi."""
    with deps.locked():
        firewall.recover_on_startup(
            deps.runner, deps.db, deps.cfg, deps.clock(), ufw_dir=deps.ufw_dir
        )
        deps.jobs.reconcile()


def check_qbit_setup(deps: Deps) -> None:
    try:
        client = deps.qbit()
    except Exception as e:
        logger.warning("qBittorrent: %s", e)
        return
    try:
        for problem in setup_problems(client, deps.cfg):
            logger.warning("qBittorrent: %s (eseguire `varda-agent setup-qbit`)", problem)
    except Exception as e:
        logger.warning("qBittorrent non raggiungibile all'avvio: %s", type(e).__name__)
    finally:
        client.close()


def check_qbit_mounts(deps: Deps) -> None:
    """All'avvio: cartelle di qBittorrent non montate nel container (riempie la cache)."""
    try:
        value = missing_mounts(deps.runner, deps.cfg)
        for path in value:
            logger.warning("qBittorrent: cartella %s non montata nel container", path)
    except Exception as e:
        logger.warning("mount di qBittorrent non controllabili: %s", e)
        value = unavailable(e)
    deps.mounts.value, deps.mounts.checked_at = value, deps.clock()


def reconcile(deps: Deps) -> None:
    with deps.locked():
        closed = deps.jobs.reconcile()
        firewall.reconcile_firewall(
            deps.runner, deps.db, deps.cfg, deps.clock(), ufw_dir=deps.ufw_dir
        )
    if closed:
        request_refresh(deps)


def prune(deps: Deps) -> None:
    """Pulizia quotidiana: campioni e registro oltre la conservazione, stato dei job chiusi."""
    now = deps.clock()
    sampler.prune(deps.db, deps.cfg, now)
    deps.jobs.prune(now, deps.cfg.retention_days)


# --- cicli ---------------------------------------------------------------------------


async def _every(interval_s: float, fn: Callable[[], object], name: str, delay_s: float = 0):
    await asyncio.sleep(delay_s)
    while True:
        try:
            await asyncio.to_thread(fn)
        except Exception:
            logger.exception("lavoro periodico %s non riuscito", name)
        await asyncio.sleep(interval_s)


def start(deps: Deps) -> list[asyncio.Task]:
    db, runner, clock = deps.db, deps.runner, deps.clock
    jobs: list[tuple[float, Callable[[], object], str, float]] = [
        (RECONCILE_S, lambda: reconcile(deps), "riconciliazione", RECONCILE_S),
        (SOC_S, lambda: sampler.sample_soc_temp(db, deps.read_system, clock()), "soc", 0),
        (DISK_FREE_S, lambda: sampler.sample_disk_free(db, deps.read_system, clock()), "disco", 0),
        (DISK_TEMP_S, lambda: sampler.sample_disk_temps(db, runner, clock()), "smart", 0),
        (PRUNE_S, lambda: prune(deps), "pulizia", 0),
        (UPDATES_S, lambda: refresh_updates(deps), "aggiornamenti", 0),
        (RECODE_CHECK_S, lambda: recode_tick(deps), "ricodifica", RECODE_CHECK_S),
    ]
    deps.on_new_library_items = lambda: request_recode(deps)
    return [
        asyncio.create_task(_every(interval, fn, name, delay), name=name)
        for interval, fn, name, delay in jobs
    ]
