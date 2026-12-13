import os
import threading
from pathlib import Path

import pytest

from varda_agent.deps import LIBRARY_RETRY_S, LIBRARY_TTL_S, Deps
from varda_agent.fake import build_fake_deps
from varda_azioni import library
from varda_azioni.config import Config, LibrarySection, load_config
from varda_azioni.library import Library, LibraryItem, LibrarySpace
from varda_azioni.models import ActionError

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


def mounted(_path: Path) -> bool:
    return True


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
    lib = library.scan(cfg, fake_statvfs, mounted)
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
    lib = library.scan(cfg, fake_statvfs, mounted)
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
    lib = library.scan(cfg, fake_statvfs, mounted)
    assert [i.name for i in lib.sections["film"]] == ["Vero"]


def test_scan_space(tmp_path: Path, example_config_path: Path):
    cfg = make_cfg(tmp_path, example_config_path)
    write(tmp_path / "movies" / "F" / "f.mkv", 5000)
    (tmp_path / "tv").mkdir()
    write(tmp_path / "download" / "d.part", 7000)
    lib = library.scan(cfg, fake_statvfs, mounted)
    assert lib.space.total_bytes == 1000 * 4096
    assert lib.space.free_bytes == 300 * 4096  # f_bavail, come df
    assert lib.space.downloads_bytes == library.tree_size(tmp_path / "download")
    assert lib.space.sections["film"] == lib.sections["film"][0].size_bytes
    assert lib.space.sections["serie"] == 0
    (tmp_path / "download" / "d.part").unlink()
    (tmp_path / "download").rmdir()
    assert library.scan(cfg, fake_statvfs, mounted).space.downloads_bytes is None


def test_missing_section_goes_in_errors(tmp_path: Path, example_config_path: Path):
    cfg = make_cfg(tmp_path, example_config_path)
    write(tmp_path / "movies" / "F" / "f.mkv", 10)
    lib = library.scan(cfg, fake_statvfs, mounted)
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

    def scan(cfg, statvfs, is_mount):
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

    def scan(cfg, statvfs, is_mount):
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

    def scan(cfg, statvfs, is_mount):
        assert gate.wait(10)
        return lib_marker(7)

    deps.library_scan = scan
    empty = deps.library()
    assert empty.refreshing is True and empty.computed_at is None and empty.sections == {}
    gate.set()
    assert deps.library().space.free_bytes == 7


def test_library_refresh_does_not_hold_agent_lock(deps: Deps):
    seen: list[bool] = []

    def scan(cfg, statvfs, is_mount):
        seen.append(deps.lock.locked())
        return lib_marker(1)

    deps.library_scan = scan
    deps.library()
    assert seen == [False]


def test_library_scan_failure_keeps_previous_value(deps: Deps):
    results: list = [lib_marker(1), RuntimeError("disco scollegato")]

    def scan(cfg, statvfs, is_mount):
        r = results.pop(0)
        if isinstance(r, Exception):
            raise r
        return r

    deps.library_scan = scan
    assert deps.library().space.free_bytes == 1
    deps.clock = lambda: NOW + LIBRARY_TTL_S + 1
    again = deps.library()
    assert again.space.free_bytes == 1 and again.computed_at == NOW


def test_unmounted_media_mount_reports_error(tmp_path: Path, example_config_path: Path):
    cfg = make_cfg(tmp_path, example_config_path)
    mount = tmp_path / "usb"
    cfg = cfg.model_copy(
        update={
            "media_mount": str(mount),
            "library": {
                "film": LibrarySection(path=mount / "movies", qbit_category="film"),
                "serie": LibrarySection(path=mount / "tv", qbit_category="serie"),
            },
            "downloads_path": mount / "download",
        }
    )
    write(mount / "movies" / "F" / "f.mkv", 100)  # cartella sul disco di sistema
    lib = library.scan(cfg, fake_statvfs, lambda p: False)
    assert lib.errors == {
        "film": f"disco non montato: {mount}",
        "serie": f"disco non montato: {mount}",
    }
    assert lib.sections == {"film": [], "serie": []}
    assert lib.space.sections == {} and lib.space.downloads_bytes is None
    assert lib.space.free_bytes == 0 and lib.space.total_bytes == 0
    mounted = library.scan(cfg, fake_statvfs, lambda p: True)
    assert [i.name for i in mounted.sections["film"]] == ["F"]
    assert mounted.space.total_bytes == 1000 * 4096


def test_failed_scan_is_reported(deps: Deps):
    def scan(cfg, statvfs, is_mount):
        raise RuntimeError("disco scollegato")

    deps.library_scan = scan
    first = deps.library()
    assert first.refreshing is False
    assert first.errors == {"_scan": "scansione della libreria non riuscita"}
    results: list = [lib_marker(1), RuntimeError("x")]

    def scan2(cfg, statvfs, is_mount):
        r = results.pop(0)
        if isinstance(r, Exception):
            raise r
        return r

    deps.library_scan = scan2
    assert deps.library(force=True).errors == {}
    deps.clock = lambda: NOW + LIBRARY_TTL_S + 1
    again = deps.library()  # dato precedente più l'errore
    assert again.space.free_bytes == 1 and again.refreshing is False
    assert again.errors == {"_scan": "scansione della libreria non riuscita"}


def test_failed_scan_backs_off(deps: Deps):
    calls: list[int] = []

    def scan(cfg, statvfs, is_mount):
        calls.append(1)
        raise RuntimeError("disco scollegato")

    deps.library_scan = scan
    deps.library()
    deps.clock = lambda: NOW + LIBRARY_RETRY_S - 1
    deps.library()
    assert len(calls) == 1
    deps.clock = lambda: NOW + LIBRARY_RETRY_S
    assert "_scan" in deps.library().errors
    assert len(calls) == 2


# --- risoluzione sicura del bersaglio -------------------------------------


def target(section: str = "film", name: str = "X", season: str | None = None):
    # model_construct: i controlli di resolve_target valgono anche senza il modello
    return library.LibraryTarget.model_construct(section=section, name=name, season=season)


@pytest.fixture
def tcfg(tmp_path: Path, example_config_path: Path) -> Config:
    (tmp_path / "movies").mkdir()
    (tmp_path / "tv").mkdir()
    return make_cfg(tmp_path, example_config_path)


@pytest.mark.parametrize("name", ["..", ".", "", "a/b", "x\x00y", "é" * 200, "../movies"])
def test_resolve_rejects_bad_names(tcfg: Config, name: str) -> None:
    with pytest.raises(ActionError) as e:
        library.resolve_target(tcfg, target(name=name))
    assert e.value.status == 400


@pytest.mark.parametrize("season", ["..", ".", "", "a/b", "x\x00y", "é" * 200])
def test_resolve_rejects_bad_season_names(tcfg: Config, tmp_path: Path, season: str) -> None:
    (tmp_path / "tv" / "Serie").mkdir()
    with pytest.raises(ActionError) as e:
        library.resolve_target(tcfg, target("serie", "Serie", season))
    assert e.value.status == 400


def test_resolve_accepts_255_byte_name(tcfg: Config, tmp_path: Path) -> None:
    name = "a" * 255
    write(tmp_path / "movies" / name, 1)
    assert library.resolve_target(tcfg, target(name=name)) == tmp_path / "movies" / name


def test_resolve_rejects_unknown_section(tcfg: Config) -> None:
    with pytest.raises(ActionError, match="sezione sconosciuta") as e:
        library.resolve_target(tcfg, target(section="altro"))
    assert e.value.status == 400


def test_target_model_validates_shape() -> None:
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        library.LibraryTarget(section="a/b", name="X")
    with pytest.raises(ValidationError):
        library.LibraryTarget(section="film", name="X", extra="y")  # type: ignore[call-arg]
    assert library.LibraryTarget(section="film", name="X").season is None


def test_resolve_missing_is_404(tcfg: Config) -> None:
    with pytest.raises(ActionError) as e:
        library.resolve_target(tcfg, target(name="Non c'è"))
    assert e.value.status == 404


def test_resolve_returns_unresolved_path(tcfg: Config, tmp_path: Path) -> None:
    write(tmp_path / "movies" / "Film (2020)" / "f.mkv", 10)
    assert library.resolve_target(tcfg, target(name="Film (2020)")) == (
        tmp_path / "movies" / "Film (2020)"
    )


def test_resolve_rejects_symlink_child(tcfg: Config, tmp_path: Path) -> None:
    (tmp_path / "altro").mkdir()
    (tmp_path / "movies" / "Link").symlink_to(tmp_path / "altro")
    with pytest.raises(ActionError) as e:
        library.resolve_target(tcfg, target(name="Link"))
    assert e.value.status == 409
    assert "collegamento simbolico" in e.value.args[0]


def test_resolve_rejects_dangling_symlink_child(tcfg: Config, tmp_path: Path) -> None:
    (tmp_path / "movies" / "Rotto").symlink_to(tmp_path / "non-esiste")
    with pytest.raises(ActionError) as e:
        library.resolve_target(tcfg, target(name="Rotto"))
    assert e.value.status == 409


def test_resolve_rejects_realpath_outside_parent(
    tcfg: Config, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Il bersaglio non è un collegamento ma il suo realpath esce dalla radice (ad esempio
    un componente cambiato fra lstat e realpath): 409."""
    write(tmp_path / "movies" / "Film" / "f.mkv", 1)
    real = os.path.realpath

    def fake_realpath(p, *a, **kw):
        if Path(p) == tmp_path / "movies" / "Film":
            return str(tmp_path / "fuori" / "Film")
        return real(p, *a, **kw)

    monkeypatch.setattr(library.os.path, "realpath", fake_realpath)
    with pytest.raises(ActionError, match="percorso fuori dalla cartella prevista") as e:
        library.resolve_target(tcfg, target(name="Film"))
    assert e.value.status == 409


def test_resolve_symlinked_root_is_fine(tcfg: Config, tmp_path: Path) -> None:
    real = tmp_path / "reale"
    write(real / "Film" / "f.mkv", 1)
    (tmp_path / "movies").rmdir()
    (tmp_path / "movies").symlink_to(real)
    assert library.resolve_target(tcfg, target(name="Film")) == tmp_path / "movies" / "Film"


def test_resolve_season_inside_series(tcfg: Config, tmp_path: Path) -> None:
    write(tmp_path / "tv" / "Serie" / "S01" / "e.mkv", 1)
    got = library.resolve_target(tcfg, target("serie", "Serie", "S01"))
    assert got == tmp_path / "tv" / "Serie" / "S01"


def test_resolve_season_symlink_escape_is_409(tcfg: Config, tmp_path: Path) -> None:
    (tmp_path / "fuori").mkdir()
    (tmp_path / "tv" / "Serie").mkdir()
    (tmp_path / "tv" / "Serie" / "S01").symlink_to(tmp_path / "fuori")
    with pytest.raises(ActionError) as e:
        library.resolve_target(tcfg, target("serie", "Serie", "S01"))
    assert e.value.status == 409


def test_resolve_season_of_symlinked_series_is_409(tcfg: Config, tmp_path: Path) -> None:
    write(tmp_path / "fuori" / "S01" / "e.mkv", 1)
    (tmp_path / "tv" / "Serie").symlink_to(tmp_path / "fuori")
    with pytest.raises(ActionError) as e:
        library.resolve_target(tcfg, target("serie", "Serie", "S01"))
    assert e.value.status == 409


def test_resolve_missing_season_is_404(tcfg: Config, tmp_path: Path) -> None:
    (tmp_path / "tv" / "Serie").mkdir()
    with pytest.raises(ActionError) as e:
        library.resolve_target(tcfg, target("serie", "Serie", "S09"))
    assert e.value.status == 404


def test_resolve_season_of_a_file_is_400(tcfg: Config, tmp_path: Path) -> None:
    write(tmp_path / "movies" / "film.mkv", 1)
    with pytest.raises(ActionError, match="la stagione si indica solo per una cartella") as e:
        library.resolve_target(tcfg, target(name="film.mkv", season="S01"))
    assert e.value.status == 400


def test_resolve_series_vanishing_between_checks_is_404(
    tcfg: Config, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # la serie sparisce fra il primo controllo e quello "stagione di un file"
    monkeypatch.setattr(library, "_checked_child", lambda parent, name, what: parent / "sparita")
    with pytest.raises(ActionError) as e:
        library.resolve_target(tcfg, target("serie", "Serie", "S01"))
    assert e.value.status == 404


def test_failed_forced_scan_is_reported_on_cache_hits(deps: Deps):
    results: list = [lib_marker(1), RuntimeError("disco scollegato")]

    def scan(cfg, statvfs, is_mount):
        r = results.pop(0)
        if isinstance(r, Exception):
            raise r
        return r

    deps.library_scan = scan
    assert deps.library().errors == {}
    forced = deps.library(force=True)  # fallisce col dato ancora entro il TTL
    assert forced.errors == {"_scan": "scansione della libreria non riuscita"}
    cached = deps.library()
    assert cached.space.free_bytes == 1
    assert cached.errors == {"_scan": "scansione della libreria non riuscita"}


# --- is_inside e nomi nuovi ------------------------------------------------------------


def test_is_inside(tmp_path: Path):
    root = tmp_path / "tv"
    (root / "S").mkdir(parents=True)
    (tmp_path / "tv2").mkdir()
    outside = tmp_path / "out"
    outside.mkdir()
    (root / "link").symlink_to(outside)
    (root / "okfile").write_text("x")
    assert library.is_inside(root, root / "S")
    assert library.is_inside(root, root / "okfile")
    assert library.is_inside(root, root / "S" / "nuovo.mkv")  # anche se non esiste ancora
    assert not library.is_inside(root, root)  # la radice stessa no
    assert not library.is_inside(root, tmp_path / "tv2")  # prefisso di testo ma non sotto
    assert not library.is_inside(root, root / "link")  # il collegamento esce
    assert not library.is_inside(root, root / "link" / "x.mkv")
    assert not library.is_inside(root, root / ".." / "out")


def named_lib(film: list[str], serie: list[str]) -> Library:
    def items(names):
        return [LibraryItem(name=n, is_dir=True, size_bytes=1, mtime=1) for n in names]

    lib = lib_marker(1)
    return lib.model_copy(update={"sections": {"film": items(film), "serie": items(serie)}})


def test_library_requests_recode_only_for_new_names(deps: Deps):
    requested: list[int] = []
    deps.on_new_library_items = lambda: requested.append(1)
    scans = iter(
        [
            named_lib(["A"], ["S"]),  # prima scansione dopo l'avvio: nessuna richiesta
            named_lib(["A"], ["S"]),  # uguale
            named_lib([], ["S"]),  # un nome in meno (cancellazione)
            named_lib(["B"], ["S"]),  # B è nuovo
            named_lib(["B", "C"], ["S"]),  # C è nuovo
        ]
    )
    deps.library_scan = lambda cfg, statvfs, is_mount: next(scans)
    counts = []
    for _ in range(5):
        deps.library(force=True)
        counts.append(len(requested))
    assert counts == [0, 0, 0, 1, 2]


def test_library_scan_failure_does_not_request_recode(deps: Deps):
    requested: list[int] = []
    deps.on_new_library_items = lambda: requested.append(1)

    def scan(cfg, statvfs, is_mount):
        raise OSError("disco")

    deps.library_scan = scan
    deps.library(force=True)
    assert requested == []


def test_library_survives_failing_recode_hook(deps: Deps):
    def boom():
        raise RuntimeError("no")

    deps.on_new_library_items = boom
    deps.library_scan = lambda cfg, statvfs, is_mount: named_lib(["A"], [])
    deps.library(force=True)
    deps.library_scan = lambda cfg, statvfs, is_mount: named_lib(["A", "B"], [])
    assert deps.library(force=True).sections["film"][1].name == "B"
