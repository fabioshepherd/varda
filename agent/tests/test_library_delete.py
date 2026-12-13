import os
from pathlib import Path
from urllib.parse import parse_qs

import httpx
import pytest

from varda_agent.db import Db
from varda_azioni import library_delete
from varda_azioni.config import Config, LibrarySection, load_config
from varda_azioni.downloads import QbitClient, TorrentLocation
from varda_azioni.library import LibraryTarget
from varda_azioni.models import ActionError

H1 = "1" * 40
H2 = "2" * 40
H3 = "3" * 40


def write(path: Path, size: int = 10) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size)


@pytest.fixture
def cfg(tmp_path: Path, example_config_path: Path) -> Config:
    for d in ("movies", "tv", "altro"):
        (tmp_path / d).mkdir()
    base = load_config(example_config_path)  # film → /movies, serie → /tv
    return base.model_copy(
        update={
            "library": {
                "film": LibrarySection(path=tmp_path / "movies", qbit_category="film"),
                "serie": LibrarySection(path=tmp_path / "tv", qbit_category="serie"),
                "altro": LibrarySection(path=tmp_path / "altro"),
            }
        }
    )


def loc(h: str, content_path: str, name: str = "T") -> TorrentLocation:
    return TorrentLocation(hash=h, name=name, content_path=content_path)


# --- corrispondenza dei percorsi -------------------------------------------------------


def test_involved_maps_container_to_host_paths(cfg: Config, tmp_path: Path) -> None:
    target = tmp_path / "movies" / "Film (2019)"
    locations = [
        loc(H1, "/movies/Film (2019)", "Film (2019)"),
        loc(H2, "/movies/Film (2019)/Film (2019).mkv", "file singolo"),
        loc(H3, "/movies/Altro film"),
    ]
    got = library_delete.involved(cfg, target, locations)
    assert got == [
        library_delete.InvolvedTorrent(hash=H1, name="Film (2019)", covers_more=False),
        library_delete.InvolvedTorrent(hash=H2, name="file singolo", covers_more=False),
    ]


def test_involved_marks_series_pack_as_covers_more(cfg: Config, tmp_path: Path) -> None:
    season = tmp_path / "tv" / "Serie" / "Season 1"
    locations = [
        loc(H1, "/tv/Serie", "Serie pack"),
        loc(H2, "/tv/Serie/Season 1", "Stagione 1"),
        loc(H3, "/tv/Serie/Season 2"),
    ]
    got = library_delete.involved(cfg, season, locations)
    assert {(t.hash, t.covers_more) for t in got} == {(H1, True), (H2, False)}


def test_involved_ignores_other_sections(cfg: Config, tmp_path: Path) -> None:
    target = tmp_path / "movies" / "Film"
    locations = [
        loc(H1, "/tv/Film"),  # stesso nome, altra sezione
        loc(H2, "/movies2/Film"),  # prefisso di testo, non di percorso
        loc(H3, "/downloads/incomplete/Film"),
        loc("4" * 40, ""),  # torrent ancora senza metadati
        loc("5" * 40, "/movies/../tv/Film"),
    ]
    assert library_delete.involved(cfg, target, locations) == []


def test_involved_section_without_category_is_empty(cfg: Config, tmp_path: Path) -> None:
    target = tmp_path / "altro" / "X"
    assert library_delete.involved(cfg, target, [loc(H1, "/movies/X")]) == []


# --- qBittorrent finto -----------------------------------------------------------------


class FakeQbit:
    def __init__(self, cfg_root: Path, torrents: list[dict], fail: bool = False) -> None:
        self.torrents = torrents
        self.fail = fail
        self.deleted: list[dict[str, list[str]]] = []
        self.target_existed_on_delete: list[bool] = []
        self.watch: Path | None = None

    def __call__(self, req: httpx.Request) -> httpx.Response:
        if self.fail:
            raise httpx.ConnectError("connessione rifiutata", request=req)
        path = req.url.path
        if path == "/api/v2/auth/login":
            return httpx.Response(200, text="Ok.")
        if path == "/api/v2/torrents/info":
            return httpx.Response(200, json=self.torrents)
        if path == "/api/v2/torrents/delete":
            self.deleted.append(parse_qs(req.content.decode()))
            if self.watch is not None:
                self.target_existed_on_delete.append(self.watch.exists())
            return httpx.Response(200)
        return httpx.Response(404)


def qrow(h: str, content_path: str, name: str = "T") -> dict:
    return {"hash": h, "name": name, "content_path": content_path, "state": "uploading"}


class Opened:
    """Fabbrica di client che ricorda se è stata usata."""

    def __init__(self, fake: FakeQbit) -> None:
        self.fake = fake
        self.calls = 0

    def client(self) -> QbitClient:
        self.calls += 1
        return QbitClient("http://qbit.test", "u", "p", transport=httpx.MockTransport(self.fake))


@pytest.fixture
def db(tmp_path: Path) -> Db:
    return Db(tmp_path / "state.db", clock=lambda: 1_800_000_000)


def T(section: str, name: str, season: str | None = None) -> LibraryTarget:
    return LibraryTarget(section=section, name=name, season=season)


# --- anteprima ---------------------------------------------------------------------------


def test_preview_lists_size_and_torrents(cfg: Config, tmp_path: Path) -> None:
    write(tmp_path / "tv" / "Serie" / "Season 1" / "e1.mkv", 5000)
    write(tmp_path / "tv" / "Serie" / "Season 2" / "e1.mkv", 5000)
    fake = FakeQbit(tmp_path, [qrow(H1, "/tv/Serie", "Serie pack"), qrow(H2, "/tv/Altra")])
    c = Opened(fake).client()
    p = library_delete.preview(cfg, c, T("serie", "Serie", "Season 1"))
    assert p.section == "serie" and p.name == "Serie" and p.season == "Season 1"
    assert p.size_bytes >= 5000
    assert p.torrents == [
        library_delete.InvolvedTorrent(hash=H1, name="Serie pack", covers_more=True)
    ]
    assert fake.deleted == []


def test_preview_qbit_down_is_502(cfg: Config, tmp_path: Path) -> None:
    write(tmp_path / "movies" / "Film" / "f.mkv")
    c = Opened(FakeQbit(tmp_path, [], fail=True)).client()
    with pytest.raises(ActionError, match="qBittorrent non raggiungibile") as e:
        library_delete.preview(cfg, c, T("film", "Film"))
    assert e.value.status == 502


def test_preview_without_qbit_category_needs_no_client(cfg: Config, tmp_path: Path) -> None:
    write(tmp_path / "altro" / "X" / "f.bin")
    p = library_delete.preview(cfg, None, T("altro", "X"))
    assert p.torrents == []
    assert library_delete.uses_qbit(cfg, "altro") is False
    assert library_delete.uses_qbit(cfg, "film") is True
    assert library_delete.uses_qbit(cfg, "sconosciuta") is False


# --- cancellazione ---------------------------------------------------------------------


def test_delete_removes_torrents_then_folder(cfg: Config, tmp_path: Path, db: Db) -> None:
    folder = tmp_path / "movies" / "Film (2019)"
    write(folder / "Film (2019).mkv", 4096)
    write(folder / "sub" / "extra.srt", 100)
    fake = FakeQbit(tmp_path, [qrow(H1, "/movies/Film (2019)", "Film (2019)")])
    fake.watch = folder
    res = library_delete.delete(cfg, Opened(fake).client(), db, T("film", "Film (2019)"), [H1])
    assert res.ok is True
    assert fake.deleted == [{"hashes": [H1], "deleteFiles": ["false"]}]
    assert fake.target_existed_on_delete == [True]  # prima i torrent, poi la cartella
    assert not folder.exists()
    assert (tmp_path / "movies").is_dir()
    entry = db.audit_list(1)[0]
    assert entry.action == "library_delete" and entry.outcome == "ok"
    assert entry.params["section"] == "film" and entry.params["name"] == "Film (2019)"
    assert entry.params["season"] is None and entry.params["torrents"] == [H1]
    assert entry.params["size_bytes"] > 0


def test_delete_season_keeps_series(cfg: Config, tmp_path: Path, db: Db) -> None:
    write(tmp_path / "tv" / "Serie" / "Season 1" / "e.mkv")
    write(tmp_path / "tv" / "Serie" / "Season 2" / "e.mkv")
    fake = FakeQbit(tmp_path, [qrow(H1, "/tv/Serie")])
    res = library_delete.delete(
        cfg, Opened(fake).client(), db, T("serie", "Serie", "Season 1"), [H1.upper()]
    )
    assert res.ok is True
    assert not (tmp_path / "tv" / "Serie" / "Season 1").exists()
    assert (tmp_path / "tv" / "Serie" / "Season 2" / "e.mkv").exists()


def test_delete_single_file(cfg: Config, tmp_path: Path, db: Db) -> None:
    write(tmp_path / "movies" / "film.mkv")
    fake = FakeQbit(tmp_path, [])
    res = library_delete.delete(cfg, Opened(fake).client(), db, T("film", "film.mkv"), [])
    assert res.ok is True and not (tmp_path / "movies" / "film.mkv").exists()
    assert fake.deleted == []  # nessun torrent: nessuna chiamata a torrents/delete


@pytest.mark.parametrize("expected", [[], [H1, H2], [H2]])
def test_delete_with_changed_torrents_is_409(
    cfg: Config, tmp_path: Path, db: Db, expected: list[str]
) -> None:
    folder = tmp_path / "movies" / "Film"
    write(folder / "f.mkv")
    fake = FakeQbit(tmp_path, [qrow(H1, "/movies/Film")])
    with pytest.raises(ActionError, match="i torrent coinvolti sono cambiati") as e:
        library_delete.delete(cfg, Opened(fake).client(), db, T("film", "Film"), expected)
    assert e.value.status == 409
    assert fake.deleted == [] and folder.is_dir()


def test_delete_qbit_down_deletes_nothing(cfg: Config, tmp_path: Path, db: Db) -> None:
    folder = tmp_path / "movies" / "Film"
    write(folder / "f.mkv")
    c = Opened(FakeQbit(tmp_path, [], fail=True)).client()
    with pytest.raises(ActionError, match="qBittorrent non raggiungibile") as e:
        library_delete.delete(cfg, c, db, T("film", "Film"), [H1])
    assert e.value.status == 502
    assert (folder / "f.mkv").exists()
    entry = db.audit_list(1)[0]
    assert entry.action == "library_delete" and entry.outcome == "errore"


def test_delete_qbit_down_while_removing_torrents(cfg: Config, tmp_path: Path, db: Db) -> None:
    folder = tmp_path / "movies" / "Film"
    write(folder / "f.mkv")

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/api/v2/torrents/delete":
            raise httpx.ReadTimeout("tempo scaduto", request=req)
        if req.url.path == "/api/v2/torrents/info":
            return httpx.Response(200, json=[qrow(H1, "/movies/Film")])
        return httpx.Response(200, text="Ok.")

    c = QbitClient("http://q", "u", "p", transport=httpx.MockTransport(handler))
    with pytest.raises(ActionError) as e:
        library_delete.delete(cfg, c, db, T("film", "Film"), [H1])
    assert e.value.status == 502 and folder.is_dir()
    assert db.audit_list(1)[0].outcome == "errore"


def test_delete_qbit_bad_password_deletes_nothing(cfg: Config, tmp_path: Path, db: Db) -> None:
    folder = tmp_path / "movies" / "Film"
    write(folder / "f.mkv")

    def handler(req: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="Fails.")

    c = QbitClient("http://q", "u", "p", transport=httpx.MockTransport(handler))
    with pytest.raises(ActionError, match="autenticazione") as e:
        library_delete.delete(cfg, c, db, T("film", "Film"), [])
    assert e.value.status == 502 and folder.is_dir()


def test_delete_rechecks_symlink_at_delete_time(cfg: Config, tmp_path: Path, db: Db) -> None:
    folder = tmp_path / "movies" / "Film"
    write(folder / "f.mkv")
    fake = FakeQbit(tmp_path, [])
    preview = library_delete.preview(cfg, Opened(fake).client(), T("film", "Film"))
    assert preview.torrents == []
    # fra anteprima e conferma la cartella diventa un collegamento a una cartella preziosa
    precious = tmp_path / "prezioso"
    write(precious / "non-toccare.txt")
    os.rename(folder, tmp_path / "spostata")
    folder.symlink_to(precious)
    with pytest.raises(ActionError) as e:
        library_delete.delete(cfg, Opened(fake).client(), db, T("film", "Film"), [])
    assert e.value.status == 409
    assert (precious / "non-toccare.txt").exists() and folder.is_symlink()


def test_delete_refuses_symlink_swapped_after_torrent_removal(
    cfg: Config, tmp_path: Path, db: Db
) -> None:
    """La cartella è sostituita da un collegamento mentre si tolgono i torrent."""
    folder = tmp_path / "movies" / "Film"
    write(folder / "f.mkv")
    precious = tmp_path / "prezioso"
    write(precious / "non-toccare.txt")

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/api/v2/torrents/info":
            return httpx.Response(200, json=[qrow(H1, "/movies/Film")])
        if req.url.path == "/api/v2/torrents/delete":
            os.rename(folder, tmp_path / "spostata")
            folder.symlink_to(precious)
        return httpx.Response(200, text="Ok.")

    c = QbitClient("http://q", "u", "p", transport=httpx.MockTransport(handler))
    with pytest.raises(ActionError) as e:
        library_delete.delete(cfg, c, db, T("film", "Film"), [H1])
    assert e.value.status == 409
    assert (precious / "non-toccare.txt").exists()
    entry = db.audit_list(1)[0]
    assert entry.outcome == "errore" and entry.params["torrents"] == [H1]


def test_delete_season_refuses_series_swapped_for_symlink(
    cfg: Config, tmp_path: Path, db: Db
) -> None:
    write(tmp_path / "tv" / "Serie" / "Season 1" / "e.mkv")
    precious = tmp_path / "prezioso"
    write(precious / "Season 1" / "non-toccare.txt")

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/api/v2/torrents/info":
            return httpx.Response(200, json=[qrow(H1, "/tv/Serie")])
        if req.url.path == "/api/v2/torrents/delete":
            os.rename(tmp_path / "tv" / "Serie", tmp_path / "spostata")
            (tmp_path / "tv" / "Serie").symlink_to(precious)
        return httpx.Response(200, text="Ok.")

    c = QbitClient("http://q", "u", "p", transport=httpx.MockTransport(handler))
    with pytest.raises(ActionError) as e:
        library_delete.delete(cfg, c, db, T("serie", "Serie", "Season 1"), [H1])
    assert e.value.status == 409
    assert (precious / "Season 1" / "non-toccare.txt").exists()


def test_delete_without_qbit_category_skips_qbit(cfg: Config, tmp_path: Path, db: Db) -> None:
    write(tmp_path / "altro" / "X" / "f.bin")
    res = library_delete.delete(cfg, None, db, T("altro", "X"), [])
    assert res.ok is True and not (tmp_path / "altro" / "X").exists()
    assert db.audit_list(1)[0].params["torrents"] == []


def test_delete_without_qbit_category_rejects_expected_torrents(
    cfg: Config, tmp_path: Path, db: Db
) -> None:
    write(tmp_path / "altro" / "X" / "f.bin")
    with pytest.raises(ActionError) as e:
        library_delete.delete(cfg, None, db, T("altro", "X"), [H1])
    assert e.value.status == 409 and (tmp_path / "altro" / "X").is_dir()


def test_delete_never_removes_the_section_root(cfg: Config, tmp_path: Path, db: Db) -> None:
    write(tmp_path / "movies" / "Film" / "f.mkv")
    for name in (".", "..", ""):
        bad = LibraryTarget.model_construct(section="film", name=name, season=None)
        with pytest.raises(ActionError) as e:
            library_delete.delete(cfg, None, db, bad, [])
        assert e.value.status == 400
    assert (tmp_path / "movies" / "Film" / "f.mkv").exists()


def test_delete_rmtree_failure_is_ok_false(
    cfg: Config, tmp_path: Path, db: Db, monkeypatch: pytest.MonkeyPatch
) -> None:
    write(tmp_path / "movies" / "Film" / "f.mkv")

    def boom(*_a, **_kw):
        raise PermissionError(13, "Permesso negato")

    monkeypatch.setattr(library_delete.shutil, "rmtree", boom)
    fake = FakeQbit(tmp_path, [qrow(H1, "/movies/Film")])
    res = library_delete.delete(cfg, Opened(fake).client(), db, T("film", "Film"), [H1])
    assert res.ok is False
    assert fake.deleted  # i torrent erano già stati tolti: il registro lo dice
    entry = db.audit_list(1)[0]
    assert entry.outcome == "errore" and "Permesso negato" in entry.log


def swap_after_last_check(monkeypatch: pytest.MonkeyPatch, swap) -> None:
    """`resolve_target` vero, ma subito dopo il controllo dentro `_remove` (la seconda
    chiamata di `delete`) il disco cambia: restano solo le difese per descrittori."""
    real = library_delete.resolve_target
    calls: list[int] = []

    def wrapper(cfg: Config, target: LibraryTarget) -> Path:
        path = real(cfg, target)
        calls.append(1)
        if len(calls) == 2:
            swap()
        return path

    monkeypatch.setattr(library_delete, "resolve_target", wrapper)


def test_remove_season_refuses_series_swapped_after_last_check(
    cfg: Config, tmp_path: Path, db: Db, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Difesa: `O_NOFOLLOW` sulla serie."""
    write(tmp_path / "altro" / "Serie" / "Season 1" / "e.mkv")
    precious = tmp_path / "prezioso"
    write(precious / "Season 1" / "non-toccare.txt")

    def swap() -> None:
        os.rename(tmp_path / "altro" / "Serie", tmp_path / "spostata")
        (tmp_path / "altro" / "Serie").symlink_to(precious)

    swap_after_last_check(monkeypatch, swap)
    with pytest.raises(ActionError) as e:
        library_delete.delete(cfg, None, db, T("altro", "Serie", "Season 1"), [])
    assert e.value.status == 409
    assert (precious / "Season 1" / "non-toccare.txt").exists()
    assert db.audit_list(1)[0].outcome == "errore"


def test_remove_item_refuses_target_swapped_after_last_check(
    cfg: Config, tmp_path: Path, db: Db, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Difesa: `lstat` del bersaglio (collegamento → 409, non si tocca)."""
    folder = tmp_path / "altro" / "X"
    write(folder / "f.bin")
    precious = tmp_path / "prezioso"
    write(precious / "non-toccare.txt")

    def swap() -> None:
        os.rename(folder, tmp_path / "spostata")
        folder.symlink_to(precious)

    swap_after_last_check(monkeypatch, swap)
    with pytest.raises(ActionError) as e:
        library_delete.delete(cfg, None, db, T("altro", "X"), [])
    assert e.value.status == 409
    assert (precious / "non-toccare.txt").exists() and folder.is_symlink()
    assert db.audit_list(1)[0].outcome == "errore"


def test_delete_calls_on_removed_only_after_success(cfg: Config, tmp_path: Path, db: Db) -> None:
    write(tmp_path / "altro" / "X" / "f.bin")
    seen: list[Path] = []
    with pytest.raises(ActionError):
        library_delete.delete(cfg, None, db, T("altro", "X"), [H1], on_removed=seen.append)
    assert seen == []
    res = library_delete.delete(cfg, None, db, T("altro", "X"), [], on_removed=seen.append)
    assert res.ok is True and seen == [tmp_path / "altro" / "X"]


def test_delete_on_removed_failure_keeps_ok(cfg: Config, tmp_path: Path, db: Db) -> None:
    write(tmp_path / "altro" / "X" / "f.bin")

    def boom(_path: Path) -> None:
        raise RuntimeError("database bloccato")

    res = library_delete.delete(cfg, None, db, T("altro", "X"), [], on_removed=boom)
    assert res.ok is True and db.audit_list(1)[0].outcome == "ok"
