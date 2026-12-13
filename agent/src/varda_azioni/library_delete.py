"""Cancellazione dalla libreria (spec §4.3): anteprima, poi torrent, poi cartella.

Regole di sicurezza in `.claude/rules/library.md`. Dal browser arrivano solo sezione, nome
e stagione (`LibraryTarget`); il percorso lo ricostruisce `resolve_target`, di nuovo
subito prima di cancellare.
"""

import logging
import os
import posixpath
import shutil
import stat
from collections.abc import Callable
from pathlib import Path, PurePosixPath

import httpx
from pydantic import BaseModel

from varda_azioni.config import Config
from varda_azioni.downloads import QbitAuthError, QbitClient, TorrentLocation
from varda_azioni.library import LibraryTarget, resolve_target, tree_size
from varda_azioni.models import ActionError, ActionResult, AuditLog

logger = logging.getLogger(__name__)

ACTION = "library_delete"
CHANGED = "i torrent coinvolti sono cambiati: riapri la conferma"
SYMLINK = "collegamento simbolico: non si cancella da qui"


class InvolvedTorrent(BaseModel):
    hash: str
    name: str
    covers_more: bool  # il torrent contiene il bersaglio e anche altro (pacchetto della serie)


class DeletePreview(BaseModel):
    section: str
    name: str
    season: str | None
    size_bytes: int
    torrents: list[InvolvedTorrent]


def uses_qbit(cfg: Config, section: str) -> bool:
    """La sezione ha una categoria di qBittorrent: senza, qBittorrent non si interroga."""
    s = cfg.library.get(section)
    return s is not None and s.qbit_category is not None


def _section_of(cfg: Config, target_path: Path):
    for section in cfg.library.values():
        if target_path.is_relative_to(section.path):
            return section
    return None


def involved(
    cfg: Config, target_path: Path, locations: list[TorrentLocation]
) -> list[InvolvedTorrent]:
    """Torrent i cui file stanno dentro `target_path` o lo contengono.

    `content_path` (percorso nel container) → host sostituendo la cartella della categoria
    con quella della sezione; confronto per componenti, mai per prefisso di testo. I
    torrent fuori dalla cartella della categoria (altre sezioni, temporanei) sono ignorati.
    """
    section = _section_of(cfg, target_path)
    if section is None or section.qbit_category is None:
        return []
    container_root = PurePosixPath(posixpath.normpath(cfg.qbit_categories[section.qbit_category]))
    out: list[InvolvedTorrent] = []
    for loc in locations:
        if not loc.content_path.startswith("/"):
            continue  # senza metadati qBittorrent non dà ancora un percorso
        content = PurePosixPath(posixpath.normpath(loc.content_path))
        if not content.is_relative_to(container_root):
            continue
        host = section.path / content.relative_to(container_root)
        if host.is_relative_to(target_path):
            out.append(InvolvedTorrent(hash=loc.hash, name=loc.name, covers_more=False))
        elif target_path.is_relative_to(host):
            out.append(InvolvedTorrent(hash=loc.hash, name=loc.name, covers_more=True))
    out.sort(key=lambda t: (t.name, t.hash))
    return out


def _qbit[T](fn: Callable[[], T], on_error: Callable[[str], None] | None = None) -> T:
    """Chiamata a qBittorrent: ogni guasto è 502 (con voce di registro se `on_error`)."""
    try:
        return fn()
    except QbitAuthError as e:
        msg, log = "qBittorrent: autenticazione fallita", "qBittorrent: autenticazione fallita"
        err: Exception = e
    except httpx.HTTPError as e:
        msg, log = "qBittorrent non raggiungibile", f"qBittorrent non raggiungibile: {e!r}"
        err = e
    except (RuntimeError, ValueError) as e:
        msg, log = "risposta di qBittorrent inattesa", f"risposta di qBittorrent inattesa: {e}"
        err = e
    if on_error is not None:
        on_error(log)
    raise ActionError(502, msg) from err


def _torrents(
    cfg: Config,
    client: QbitClient | None,
    target: LibraryTarget,
    path: Path,
    on_error: Callable[[str], None] | None = None,
) -> list[InvolvedTorrent]:
    if not uses_qbit(cfg, target.section):
        return []
    if client is None:
        raise ActionError(503, "qBittorrent non disponibile")
    return involved(cfg, path, _qbit(client.locations, on_error))


def preview(cfg: Config, client: QbitClient | None, target: LibraryTarget) -> DeletePreview:
    """Lettura: nome, dimensione ricalcolata e torrent coinvolti. qBittorrent giù → 502
    (non si conferma senza sapere quali torrent verrebbero tolti)."""
    path = resolve_target(cfg, target)
    torrents = _torrents(cfg, client, target, path)
    return DeletePreview(
        section=target.section,
        name=target.name,
        season=target.season,
        size_bytes=tree_size(path),
        torrents=torrents,
    )


def _remove(cfg: Config, target: LibraryTarget) -> None:
    """Cancella il bersaglio rifacendo tutti i controlli. Si lavora per descrittori a partire
    dalla radice della sezione: un genitore sostituito da un collegamento (`O_NOFOLLOW`) o
    un bersaglio diventato collegamento fanno fallire, `rmtree` non segue i collegamenti."""
    resolve_target(cfg, target)
    root = cfg.library[target.section].path
    fds = [os.open(root, os.O_RDONLY | os.O_DIRECTORY)]
    try:
        leaf = target.name
        if target.season is not None:
            try:
                fds.append(
                    os.open(
                        target.name,
                        os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                        dir_fd=fds[0],
                    )
                )
            except OSError:
                raise ActionError(409, SYMLINK) from None
            leaf = target.season
        parent = fds[-1]
        st = os.lstat(leaf, dir_fd=parent)
        if stat.S_ISLNK(st.st_mode):
            raise ActionError(409, SYMLINK)
        if stat.S_ISDIR(st.st_mode):
            shutil.rmtree(leaf, dir_fd=parent)
        else:
            os.unlink(leaf, dir_fd=parent)
    finally:
        for fd in fds:
            os.close(fd)


def delete(
    cfg: Config,
    client: QbitClient | None,
    db: AuditLog,
    target: LibraryTarget,
    expected_hashes: list[str],
    on_removed: Callable[[Path], None] | None = None,
) -> ActionResult:
    """Ricalcola bersaglio e torrent; se i torrent non sono quelli confermati 409 e nulla
    toccato. Poi toglie i torrent (senza file) e solo dopo cancella. Da chiamare sotto
    `locked()`. `on_removed(percorso)` dopo una cancellazione riuscita (cache di ffprobe):
    un suo errore finisce solo nel log."""
    path = resolve_target(cfg, target)
    expected = sorted({h.lower() for h in expected_hashes})
    params: dict = {
        "section": target.section,
        "name": target.name,
        "season": target.season,
        "size_bytes": tree_size(path),
        "torrents": expected,
    }

    def audit_error(log: str) -> None:
        db.audit(ACTION, params, "errore", log)

    torrents = _torrents(cfg, client, target, path, audit_error)
    hashes = sorted({t.hash.lower() for t in torrents})
    if hashes != expected:
        raise ActionError(409, CHANGED)
    if hashes:
        assert client is not None  # _torrents lo ha già verificato
        _qbit(lambda: client.delete_torrents(hashes), audit_error)
    try:
        _remove(cfg, target)
    except ActionError as e:
        audit_error(f"{len(hashes)} torrent tolti, nulla cancellato: {e}")
        raise
    except OSError as e:
        logger.warning("cancellazione non riuscita: %s (%s)", path, e)
        audit_id = db.audit(
            ACTION, params, "errore", f"{len(hashes)} torrent tolti; cancellazione: {e}"
        )
        return ActionResult(
            ok=False,
            message=f"Cancellazione non riuscita: {e.strerror or e}",
            audit_id=audit_id,
        )
    audit_id = db.audit(ACTION, params, "ok")
    if on_removed is not None:
        try:
            on_removed(path)
        except Exception:
            logger.exception("pulizia dopo la cancellazione non riuscita: %s", path)
    label = f"{target.name} / {target.season}" if target.season else target.name
    return ActionResult(ok=True, message=f"Cancellato: {label}", audit_id=audit_id)
