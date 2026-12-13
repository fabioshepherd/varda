"""Libreria multimediale: scansione delle cartelle (solo lettura, su richiesta)."""

import logging
import os
import stat
from collections.abc import Callable
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field

from varda_azioni.config import CATEGORY_KEY_PATTERN, Config
from varda_azioni.models import ActionError

logger = logging.getLogger(__name__)

Statvfs = Callable[[Path], os.statvfs_result]


class Season(BaseModel):
    name: str
    size_bytes: int


class LibraryItem(BaseModel):
    name: str
    is_dir: bool
    size_bytes: int
    mtime: int
    seasons: list[Season] = []  # sottocartelle dirette (le serie)
    loose_bytes: int = 0  # file sciolti nella cartella: la voce "altri file"


class LibrarySpace(BaseModel):
    sections: dict[str, int]  # byte per sezione
    downloads_bytes: int | None
    free_bytes: int
    total_bytes: int


class Library(BaseModel):
    sections: dict[str, list[LibraryItem]]
    space: LibrarySpace
    computed_at: int | None
    refreshing: bool
    errors: dict[str, str]  # sezione illeggibile o non montata: le altre arrivano


def _disk_bytes(st: os.stat_result) -> int:
    return st.st_blocks * 512


def tree_size(path: Path) -> int:
    """Byte occupati su disco (blocchi da 512, come `du`); non segue i collegamenti."""
    total = 0
    stack = [path]
    while stack:
        current = stack.pop()
        try:
            total += _disk_bytes(os.lstat(current))
            with os.scandir(current) as it:
                for entry in it:
                    try:
                        if entry.is_symlink():
                            continue
                        if entry.is_dir(follow_symlinks=False):
                            stack.append(Path(entry.path))
                        else:
                            total += _disk_bytes(entry.stat(follow_symlinks=False))
                    except OSError as e:
                        logger.warning("non leggibile: %s (%s)", entry.path, e)
        except OSError as e:
            logger.warning("non leggibile: %s (%s)", current, e)
    return total


def _dir_item(entry: os.DirEntry, mtime: int) -> LibraryItem:
    seasons: list[Season] = []
    loose = 0
    size = 0
    try:
        size = _disk_bytes(entry.stat(follow_symlinks=False))
        with os.scandir(entry.path) as it:
            for child in it:
                try:
                    if child.is_symlink():
                        continue
                    if child.is_dir(follow_symlinks=False):
                        seasons.append(
                            Season(name=child.name, size_bytes=tree_size(Path(child.path)))
                        )
                    else:
                        loose += _disk_bytes(child.stat(follow_symlinks=False))
                except OSError as e:
                    logger.warning("non leggibile: %s (%s)", child.path, e)
    except OSError as e:
        logger.warning("non leggibile: %s (%s)", entry.path, e)
    seasons.sort(key=lambda s: s.name)
    size += loose + sum(s.size_bytes for s in seasons)
    return LibraryItem(
        name=entry.name,
        is_dir=True,
        size_bytes=size,
        mtime=mtime,
        seasons=seasons,
        loose_bytes=loose,
    )


def _scan_section(path: Path) -> list[LibraryItem]:
    items: list[LibraryItem] = []
    skipped = 0
    with os.scandir(path) as it:
        for entry in it:
            try:
                if entry.is_symlink():
                    skipped += 1
                    continue
                st = entry.stat(follow_symlinks=False)
                if entry.is_dir(follow_symlinks=False):
                    items.append(_dir_item(entry, int(st.st_mtime)))
                else:
                    items.append(
                        LibraryItem(
                            name=entry.name,
                            is_dir=False,
                            size_bytes=_disk_bytes(st),
                            mtime=int(st.st_mtime),
                        )
                    )
            except OSError as e:
                logger.warning("non leggibile: %s (%s)", entry.path, e)
    if skipped:
        logger.debug("%s: %d collegamenti simbolici ignorati", path, skipped)
    items.sort(key=lambda i: (-i.mtime, i.name))
    return items


def is_inside(root: Path, path: Path) -> bool:
    """`path` sta sotto `root` dopo `realpath` di entrambi (la radice stessa no)."""
    real_root, real_path = Path(os.path.realpath(root)), Path(os.path.realpath(path))
    return real_path != real_root and real_path.is_relative_to(real_root)


def _under(path: Path, root: Path) -> bool:
    return path == root or root in path.parents


def _space(cfg: Config, sections: dict[str, list[LibraryItem]], statvfs: Statvfs) -> LibrarySpace:
    total = free = 0
    try:
        st = statvfs(Path(cfg.media_mount))
        # come df: f_bavail, i blocchi riservati non contano come liberi
        total = st.f_blocks * st.f_frsize
        free = st.f_bavail * st.f_frsize
    except OSError as e:
        logger.warning("spazio del disco non leggibile (%s)", e)
    downloads = tree_size(cfg.downloads_path) if cfg.downloads_path.is_dir() else None
    return LibrarySpace(
        sections={k: sum(i.size_bytes for i in v) for k, v in sections.items()},
        downloads_bytes=downloads,
        free_bytes=free,
        total_bytes=total,
    )


def scan(
    cfg: Config,
    statvfs: Statvfs = os.statvfs,
    is_mount: Callable[[Path], bool] = os.path.ismount,
) -> Library:
    sections: dict[str, list[LibraryItem]] = {}
    errors: dict[str, str] = {}
    media = Path(cfg.media_mount)
    unmounted = not is_mount(media)
    for key, section in cfg.library.items():
        if unmounted and _under(section.path, media):
            errors[key] = f"disco non montato: {media}"
            sections[key] = []
            continue
        if not section.path.is_dir():
            errors[key] = f"cartella non trovata: {section.path}"
            sections[key] = []
            continue
        try:
            sections[key] = _scan_section(section.path)
        except OSError as e:
            errors[key] = f"cartella non leggibile: {section.path} ({e.strerror or e})"
            sections[key] = []
    if unmounted:
        # niente numeri dal disco di sistema al posto di quelli della chiavetta
        space = LibrarySpace(sections={}, downloads_bytes=None, free_bytes=0, total_bytes=0)
        if not _under(cfg.downloads_path, media):
            space.downloads_bytes = (
                tree_size(cfg.downloads_path) if cfg.downloads_path.is_dir() else None
            )
    else:
        space = _space(cfg, sections, statvfs)
    return Library(
        sections=sections,
        space=space,
        computed_at=None,  # lo imposta la cache
        refreshing=False,
        errors=errors,
    )


class LibraryTarget(BaseModel):
    """Bersaglio di un'azione sulla libreria: mai un percorso, solo chiavi e nomi."""

    model_config = ConfigDict(extra="forbid")

    section: str = Field(pattern=CATEGORY_KEY_PATTERN)
    name: str = Field(min_length=1)
    season: str | None = None


def _check_name(name: str, what: str) -> None:
    if name in ("", ".", "..") or "/" in name or "\x00" in name:
        raise ActionError(400, f"{what} non valido")
    if len(name.encode("utf-8", errors="surrogateescape")) > 255:
        raise ActionError(400, f"{what} troppo lungo")


def _checked_child(parent: Path, name: str, what: str) -> Path:
    """`parent/name`, solo se è un elemento reale di `parent` e non esce da lì."""
    _check_name(name, what)
    try:
        listed = name in os.listdir(parent)
    except OSError:
        listed = False
    if not listed:
        raise ActionError(404, "non trovato")
    child = parent / name
    try:
        st = os.lstat(child)
    except OSError:
        raise ActionError(404, "non trovato") from None
    if stat.S_ISLNK(st.st_mode):
        raise ActionError(409, "collegamento simbolico: non si cancella da qui")
    real_parent = Path(os.path.realpath(parent))
    real_child = Path(os.path.realpath(child))
    if real_child == real_parent or real_child.parent != real_parent:
        raise ActionError(409, "percorso fuori dalla cartella prevista")
    return child


def resolve_target(cfg: Config, t: LibraryTarget) -> Path:
    """Percorso (non risolto) del bersaglio, dopo tutti i controlli di sicurezza.

    Chi agisce sul percorso lo fa con operazioni che non seguono i collegamenti.
    """
    section = cfg.library.get(t.section)
    if section is None:
        raise ActionError(400, "sezione sconosciuta")
    item = _checked_child(section.path, t.name, "nome")
    if t.season is None:
        return item
    try:
        is_dir = stat.S_ISDIR(os.lstat(item).st_mode)
    except OSError:  # sparita fra un controllo e l'altro
        raise ActionError(404, "non trovato") from None
    if not is_dir:
        raise ActionError(400, "la stagione si indica solo per una cartella")
    return _checked_child(item, t.season, "nome della stagione")
