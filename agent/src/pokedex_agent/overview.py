"""Assemblaggio della panoramica: ogni fonte in parallelo, con tempo massimo; mai un 500."""

import asyncio
import logging
from collections.abc import Callable
from typing import Any

import httpx

from pokedex_agent.deps import Deps, QbitCredentialsMissing
from pokedex_azioni.containers import Container, list_containers
from pokedex_azioni.downloads import QbitAuthError, Torrent, missing_mounts, setup_problems
from pokedex_azioni.firewall import read_firewall
from pokedex_azioni.models import Settings, Unavailable
from pokedex_azioni.runner import CommandTimeout, ToolMissing
from pokedex_azioni.security import read_security
from pokedex_azioni.settings import build_settings
from pokedex_azioni.todo import OverviewParts, TodoItem, build_todo

logger = logging.getLogger(__name__)

MOUNTS_TTL_S = 300  # `docker inspect` costa: non a ogni panoramica


class Overview(OverviewParts):
    generated_at: int
    todo: list[TodoItem]
    settings: Settings  # sempre presente: viene dalla configurazione, mai Unavailable


def unavailable(e: BaseException, timeout_s: float = 5.0) -> Unavailable:
    """Messaggio breve in italiano per una fonte che non risponde."""
    match e:
        case QbitCredentialsMissing():
            msg = str(e)
        case QbitAuthError():
            msg = "qBittorrent: autenticazione fallita"
        case ToolMissing():
            msg = f"comando non disponibile: {e}"
        case CommandTimeout():
            msg = f"il comando {e} non ha risposto in tempo"
        case TimeoutError():
            msg = f"nessuna risposta entro {timeout_s:g} s"
        case httpx.TimeoutException():
            msg = "nessuna risposta"
        case httpx.HTTPStatusError():
            msg = f"risposta inattesa ({e.response.status_code})"
        case httpx.HTTPError():
            msg = "non raggiungibile"
        case OSError():
            msg = "lettura non riuscita"
        case RuntimeError():
            msg = str(e)[:200] or "errore di lettura"
        case _:
            msg = f"errore inatteso ({type(e).__name__})"
    return Unavailable(error=msg)


async def _part(fn: Callable[[], Any], label: str, timeout_s: float) -> Any:
    try:
        return await asyncio.wait_for(asyncio.to_thread(fn), timeout_s)
    except Exception as e:
        logger.warning("fonte %s non disponibile: %s: %s", label, type(e).__name__, e)
        return unavailable(e, timeout_s)


def _read_qbit(deps: Deps, now: int) -> tuple[list[Torrent], list[str]]:
    client = deps.qbit()
    try:
        torrents = client.torrents(now=now, stalled_hours=deps.cfg.qbit_stalled_hours)
        return torrents, setup_problems(client, deps.cfg)
    finally:
        client.close()


async def _qbit_mounts(deps: Deps, now: int, timeout_s: float) -> Any:
    cache = deps.mounts
    if cache.value is not None and now - cache.checked_at < MOUNTS_TTL_S:
        return cache.value
    value = await _part(
        lambda: missing_mounts(deps.runner, deps.cfg), "mount di qBittorrent", timeout_s
    )
    cache.value, cache.checked_at = value, now
    return value


async def build_overview(deps: Deps) -> Overview:
    cfg, runner, t = deps.cfg, deps.runner, deps.collector_timeout_s
    now = deps.clock()

    containers_task = asyncio.create_task(
        _part(lambda: list_containers(runner, cfg), "container", t)
    )

    async def firewall() -> Any:
        containers = await containers_task
        known: list[Container] = containers if isinstance(containers, list) else []
        return await _part(lambda: read_firewall(runner, cfg, known, now), "firewall", t)

    system, qbit, security, fw, mounts = await asyncio.gather(
        _part(deps.read_system, "sistema", t),
        _part(lambda: _read_qbit(deps, now), "qBittorrent", t),
        _part(lambda: read_security(runner, deps.db, cfg, now, deps.etc_root), "sicurezza", t),
        firewall(),
        _qbit_mounts(deps, now, t),
    )
    downloads, qbit_setup = (qbit, qbit) if isinstance(qbit, Unavailable) else qbit

    parts = OverviewParts(
        system=system,
        containers=await containers_task,
        downloads=downloads,
        qbit_setup=qbit_setup,
        qbit_mounts=mounts,
        apt=deps.cache.apt,
        images=deps.cache.images,
        security=security,
        firewall=fw,
    )
    return Overview(
        **dict(parts),
        generated_at=now,
        todo=build_todo(parts, cfg),
        settings=build_settings(cfg),
    )
