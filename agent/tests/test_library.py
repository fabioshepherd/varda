import os
import threading
from pathlib import Path

import pytest

from varda_agent.deps import LIBRARY_TTL_S, Deps
from varda_agent.fake import build_fake_deps
from varda_azioni import library
from varda_azioni.config import Config, LibrarySection, load_config
from varda_azioni.library import Library, LibrarySpace

NOW = 1797069600


def write(path: Path, size: int, mtime: int | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size)
    if mtime is not None:
        os.utime(path, (mtime, mtime))


def disk(path: Path) -> int:
    """Byte occupati come li conta la libreria: blocchi da 512."""
    return os.lstat(path).st_blocks * 512


def make_cfg(tmp_path: Path, example_config_path: Path) -> Config:
    cfg = load_config(example_config_path)
    return cfg.model_copy(
        update={
            "library": {
                "film": LibrarySection(path=tmp_path / "movies", qbit_category="film"),
                "serie": LibrarySection(path=tmp_path / "tv", qbit_category="serie"),
            },
            "downloads_path": tmp_path / "download",
        }
    )


def fake_statvfs(_path: Path) -> os.statvfs_result:
    return os.statvfs_result((4096, 4096, 1000, 400, 300, 0, 0, 0, 0, 255))


def test_scan_lists_direct_children_newest_first(tmp_path: Path, example_config_path: Path):
    cfg = make_cfg(tmp_path, example_config_path)
    write(tmp_path / "movies" / "Vecchio" / "v.mkv", 5000, mtime=1000)
    write(tmp_path / "movies" / "Nuovo" / "n.mkv", 5000, mtime=3000)
    write(tmp_path / "movies" / "Singolo.mkv", 100, mtime=2000)
    (tmp_path / "tv").mkdir()
    os.utime(tmp_path / "movies" / "Vecchio", (1000, 1000))
    os.utime(tmp_path / "movies" / "Nuovo", (3000, 3000))
    lib = library.scan(cfg, fake_statvfs)
    items = lib.sections["film"]
    assert [i.name for i in items] == ["Nuovo", "Singolo.mkv", "Vecchio"]
    nuovo, singolo, _ = items
    assert nuovo.is_dir and not singolo.is_dir
    assert singolo.mtime == 2000
    assert singolo.size_bytes == disk(tmp_path / "movies" / "Singolo.mkv")
    assert nuovo.size_bytes >= 5000
    assert lib.sections["serie"] == []
    assert lib.refreshing is False and lib.errors == {}


def test_scan_series_has_seasons_and_loose_bytes(tmp_path: Path, example_config_path: Path):
    cfg = make_cfg(tmp_path, example_config_path)
    serie = tmp_path / "tv" / "Serie"
    write(serie / "Season 1" / "e1.mkv", 8000)
    write(serie / "Season 1" / "e2.mkv", 8000)
    write(serie / "Season 2" / "e1.mkv", 4000)
    write(serie / "poster.jpg", 300)
    (tmp_path / "movies").mkdir()
    lib = library.scan(cfg, fake_statvfs)
    (item,) = lib.sections["serie"]
    assert [s.name for s in item.seasons] == ["Season 1", "Season 2"]
    assert item.seasons[0].size_bytes == library.tree_size(serie / "Season 1")
    assert item.seasons[0].size_bytes > item.seasons[1].size_bytes
    assert item.loose_bytes == disk(serie / "poster.jpg")
    assert item.size_bytes == (
        sum(s.size_bytes for s in item.seasons) + item.loose_bytes + disk(serie)
    )
    assert lib.space.sections["serie"] == item.size_bytes


def test_tree_size_does_not_follow_symlinks(tmp_path: Path):
    outside = tmp_path / "fuori"
    write(outside / "grande.bin", 1_000_000)
    inside = tmp_path / "dentro"
    write(inside / "piccolo.bin", 10)
    (inside / "link").symlink_to(outside)
    (inside / "linkfile").symlink_to(outside / "grande.bin")
    assert library.tree_size(inside) < 100_000


def test_scan_skips_symlinked_children(tmp_path: Path, example_config_path: Path):
    cfg = make_cfg(tmp_path, example_config_path)
    outside = tmp_path / "fuori"
    write(outside / "grande.bin", 1_000_000)
    write(tmp_path / "movies" / "Vero" / "a.mkv", 10)
    (tmp_path / "movies" / "Collegamento").symlink_to(outside)
    (tmp_path / "tv").mkdir()
    lib = library.scan(cfg, fake_statvfs)
    assert [i.name for i in lib.sections["film"]] == ["Vero"]


def test_scan_space(tmp_path: Path, example_config_path: Path):
    cfg = make_cfg(tmp_path, example_config_path)
    write(tmp_path / "movies" / "F" / "f.mkv", 5000)
    (tmp_path / "tv").mkdir()
    write(tmp_path / "download" / "d.part", 7000)
    lib = library.scan(cfg, fake_statvfs)
    assert lib.space.total_bytes == 1000 * 4096
    assert lib.space.free_bytes == 300 * 4096  # f_bavail, come df
    assert lib.space.downloads_bytes == library.tree_size(tmp_path / "download")
    assert lib.space.sections["film"] == lib.sections["film"][0].size_bytes
    assert lib.space.sections["serie"] == 0
    (tmp_path / "download" / "d.part").unlink()
    (tmp_path / "download").rmdir()
    assert library.scan(cfg, fake_statvfs).space.downloads_bytes is None


def test_missing_section_goes_in_errors(tmp_path: Path, example_config_path: Path):
    cfg = make_cfg(tmp_path, example_config_path)
    write(tmp_path / "movies" / "F" / "f.mkv", 10)
    lib = library.scan(cfg, fake_statvfs)
    assert lib.errors == {"serie": f"cartella non trovata: {tmp_path / 'tv'}"}
    assert [i.name for i in lib.sections["film"]] == ["F"]
    assert lib.sections["serie"] == []


# --- cache in Deps -------------------------------------------------------------------


@pytest.fixture
def deps(tmp_path: Path, example_config_path: Path) -> Deps:
    d = build_fake_deps(load_config(example_config_path), tmp_path)
    d.clock = lambda: NOW
    d.library_wait_s = 0.2
    return d


def lib_marker(n: int) -> Library:
    space = LibrarySpace(sections={}, downloads_bytes=None, free_bytes=n, total_bytes=n)
    return Library(sections={}, space=space, computed_at=NOW, refreshing=False, errors={})


def test_library_uses_cache_within_ttl(deps: Deps):
    calls: list[int] = []

    def scan(cfg, statvfs):
        calls.append(1)
        return lib_marker(len(calls))

    deps.library_scan = scan
    first = deps.library()
    deps.clock = lambda: NOW + LIBRARY_TTL_S - 1
    second = deps.library()
    assert len(calls) == 1
    assert first.space.free_bytes == second.space.free_bytes == 1
    assert first.computed_at == NOW
    deps.clock = lambda: NOW + LIBRARY_TTL_S
    assert deps.library().space.free_bytes == 2
    assert deps.library(force=True).space.free_bytes == 3


def test_library_returns_stale_while_refreshing(deps: Deps):
    gate = threading.Event()
    calls: list[int] = []

    def scan(cfg, statvfs):
        calls.append(1)
        if len(calls) > 1:
            assert gate.wait(10)
        return lib_marker(len(calls))

    deps.library_scan = scan
    assert deps.library().space.free_bytes == 1
    deps.clock = lambda: NOW + LIBRARY_TTL_S + 1
    stale = deps.library()  # la scansione è bloccata: dato precedente
    assert stale.refreshing is True
    assert stale.space.free_bytes == 1 and stale.computed_at == NOW
    again = deps.library()  # nessuna seconda scansione in parallelo
    assert again.refreshing is True and len(calls) == 2
    gate.set()
    fresh = deps.library()  # aspetta la scansione in corso
    assert fresh.refreshing is False
    assert fresh.space.free_bytes == 2 and fresh.computed_at == NOW + LIBRARY_TTL_S + 1
    assert len(calls) == 2


def test_library_first_call_slow_is_empty_and_refreshing(deps: Deps):
    gate = threading.Event()

    def scan(cfg, statvfs):
        assert gate.wait(10)
        return lib_marker(7)

    deps.library_scan = scan
    empty = deps.library()
    assert empty.refreshing is True and empty.computed_at is None and empty.sections == {}
    gate.set()
    assert deps.library().space.free_bytes == 7


def test_library_refresh_does_not_hold_agent_lock(deps: Deps):
    seen: list[bool] = []

    def scan(cfg, statvfs):
        seen.append(deps.lock.locked())
        return lib_marker(1)

    deps.library_scan = scan
    deps.library()
    assert seen == [False]


def test_library_scan_failure_keeps_previous_value(deps: Deps):
    results: list = [lib_marker(1), RuntimeError("disco scollegato")]

    def scan(cfg, statvfs):
        r = results.pop(0)
        if isinstance(r, Exception):
            raise r
        return r

    deps.library_scan = scan
    assert deps.library().space.free_bytes == 1
    deps.clock = lambda: NOW + LIBRARY_TTL_S + 1
    again = deps.library()
    assert again.space.free_bytes == 1 and again.computed_at == NOW
