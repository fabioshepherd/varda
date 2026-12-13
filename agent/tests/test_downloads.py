import json
import logging
from pathlib import Path
from urllib.parse import parse_qs

import httpx
import pytest
from pydantic import ValidationError

from varda_azioni.config import Config, LockedRule
from varda_azioni.downloads import (
    MagnetRequest,
    QbitAuthError,
    QbitClient,
    QbitRejected,
    TorrentLocation,
    missing_mounts,
    qbit_inspect_argv,
    setup_problems,
)
from varda_azioni.runner import FakeRunner, RunResult, ToolMissing

BASE = "http://qbit.test:8080"
HEX40 = "a" * 40
BASE32 = "A" * 32
HEX64 = "b" * 64
NOW = 1_800_000_000


@pytest.fixture
def cfg() -> Config:
    return Config(allowed_login="fabio@example.com", locked_rules=[LockedRule(port="22")])


class FakeQbit:
    """Server qBittorrent minimo: registra le richieste e tiene lo stato."""

    def __init__(self, torrents=None, categories=None, prefs=None, login_ok=True):
        self.torrents = torrents or []
        self.categories = categories if categories is not None else {}
        self.prefs = prefs if prefs is not None else {}
        self.login_ok = login_ok
        self.requests: list[httpx.Request] = []
        self.forbidden_next = 0
        self.logins = 0

    def paths(self) -> list[str]:
        return [r.url.path for r in self.requests]

    def form(self, req: httpx.Request) -> dict[str, str]:
        body = req.content.decode(errors="replace")
        return {k: v[0] for k, v in parse_qs(body).items()}

    def __call__(self, req: httpx.Request) -> httpx.Response:
        self.requests.append(req)
        path = req.url.path
        if path == "/api/v2/auth/login":
            self.logins += 1
            return httpx.Response(200, text="Ok." if self.login_ok else "Fails.")
        if self.forbidden_next:
            self.forbidden_next -= 1
            return httpx.Response(403, text="Forbidden")
        if path == "/api/v2/torrents/info":
            return httpx.Response(200, json=self.torrents)
        if path == "/api/v2/torrents/categories":
            return httpx.Response(200, json=self.categories)
        if path == "/api/v2/app/preferences":
            return httpx.Response(200, json=self.prefs)
        if path in ("/api/v2/torrents/createCategory", "/api/v2/torrents/editCategory"):
            f = self.form(req)
            self.categories[f["category"]] = {"name": f["category"], "savePath": f["savePath"]}
            return httpx.Response(200)
        if path == "/api/v2/app/setPreferences":
            self.prefs.update(json.loads(self.form(req)["json"]))
            return httpx.Response(200)
        return httpx.Response(200)


def client(fake: FakeQbit) -> QbitClient:
    return QbitClient(BASE, "u", "secret", transport=httpx.MockTransport(fake))


def row(**kw):
    base = {
        "hash": "h1",
        "name": "Film",
        "category": "film",
        "progress": 0.5,
        "dlspeed": 100,
        "upspeed": 5,
        "state": "downloading",
        "eta": 60,
        "last_activity": NOW,
    }
    return base | kw


def test_login_is_lazy_and_sends_referer():
    fake = FakeQbit(torrents=[row()])
    c = client(fake)
    assert fake.requests == []
    c.torrents(now=NOW)
    assert fake.paths() == ["/api/v2/auth/login", "/api/v2/torrents/info"]
    assert fake.requests[0].headers["Referer"] == BASE
    assert fake.form(fake.requests[0]) == {"username": "u", "password": "secret"}


def test_login_failure_raises_auth_error():
    c = client(FakeQbit(login_ok=False))
    with pytest.raises(QbitAuthError) as exc:
        c.torrents(now=NOW)
    assert "secret" not in str(exc.value)


def test_http_errors_propagate():
    def handler(req):
        if req.url.path == "/api/v2/auth/login":
            return httpx.Response(200, text="Ok.")
        return httpx.Response(500)

    c = QbitClient(BASE, "u", "p", transport=httpx.MockTransport(handler))
    with pytest.raises(httpx.HTTPStatusError):
        c.torrents(now=NOW)


def test_add_magnet_sends_category_and_autotmm():
    fake = FakeQbit()
    uri = f"magnet:?xt=urn:btih:{HEX40}&dn=x"
    client(fake).add_magnet(uri, "film")
    req = fake.requests[-1]
    assert req.url.path == "/api/v2/torrents/add"
    assert req.headers["content-type"].startswith("multipart/form-data")
    body = req.content.decode()
    for needle in (
        'name="urls"',
        uri,
        'name="category"',
        "film",
        'name="autoTMM"',
        "true",
    ):
        assert needle in body


@pytest.mark.parametrize(("status", "text"), [(200, "Fails."), (409, "Fails."), (415, "x")])
def test_add_magnet_rejection_raises(status: int, text: str):
    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/api/v2/auth/login":
            return httpx.Response(200, text="Ok.")
        return httpx.Response(status, text=text)

    c = QbitClient(BASE, "u", "secret", transport=httpx.MockTransport(handler))
    with pytest.raises(QbitRejected):
        c.add_magnet(f"magnet:?xt=urn:btih:{HEX40}", "film")


def test_add_magnet_does_not_log_uri(caplog):
    fake = FakeQbit()
    uri = f"magnet:?xt=urn:btih:{HEX40}&dn=segreto"
    with caplog.at_level(logging.DEBUG):
        client(fake).add_magnet(uri, "serie")
    assert "segreto" not in caplog.text
    assert uri not in caplog.text


def test_relogin_once_on_403():
    fake = FakeQbit(torrents=[row()])
    c = client(fake)
    c.torrents(now=NOW)
    fake.forbidden_next = 1
    assert len(c.torrents(now=NOW)) == 1
    assert fake.logins == 2


def test_persistent_403_raises_after_one_retry():
    fake = FakeQbit()
    c = client(fake)
    c.torrents(now=NOW)
    fake.forbidden_next = 5
    with pytest.raises(httpx.HTTPStatusError):
        c.torrents(now=NOW)
    assert fake.logins == 2


def test_torrent_fields_and_eta():
    fake = FakeQbit(torrents=[row(), row(hash="h2", eta=8640000)])
    t1, t2 = client(fake).torrents(now=NOW)
    assert (t1.hash, t1.name, t1.category, t1.progress) == ("h1", "Film", "film", 0.5)
    assert (t1.dlspeed, t1.upspeed, t1.state, t1.eta_s, t1.problem) == (
        100,
        5,
        "downloading",
        60,
        None,
    )
    assert t2.eta_s is None


def test_stalled_after_6h_is_bloccato(cfg):
    old = NOW - 6 * 3600 - 1
    recent = NOW - 6 * 3600 + 60
    fake = FakeQbit(
        torrents=[
            row(hash="a", state="stalledDL", last_activity=old),
            row(hash="b", state="metaDL", last_activity=old),
            row(hash="c", state="stalledDL", last_activity=recent),
            row(hash="d", state="downloading", last_activity=old),
        ]
    )
    got = {t.hash: t.problem for t in client(fake).torrents(now=NOW, stalled_hours=6)}
    assert got == {"a": "bloccato", "b": "bloccato", "c": None, "d": None}


def test_stalled_hours_follows_config(cfg):
    fake = FakeQbit(torrents=[row(state="stalledDL", last_activity=NOW - 3 * 3600)])
    c = client(fake)
    assert c.torrents(now=NOW, stalled_hours=2)[0].problem == "bloccato"
    assert c.torrents(now=NOW, stalled_hours=cfg.qbit_stalled_hours)[0].problem is None


def test_missing_files_is_errore():
    fake = FakeQbit(torrents=[row(hash="a", state="error"), row(hash="b", state="missingFiles")])
    assert [t.problem for t in client(fake).torrents(now=NOW)] == ["errore", "errore"]


def test_malformed_rows_are_skipped_and_logged(caplog):
    fake = FakeQbit(torrents=[row(hash="ok"), {"hash": "x"}, "boh", row(progress="abc")])
    with caplog.at_level(logging.WARNING):
        got = client(fake).torrents(now=NOW)
    assert [t.hash for t in got] == ["ok"]
    assert "ignorat" in caplog.text


def test_non_list_torrents_is_error():
    fake = FakeQbit(torrents={"a": 1})
    with pytest.raises(RuntimeError):
        client(fake).torrents(now=NOW)


@pytest.mark.parametrize(
    "uri",
    [
        f"magnet:?xt=urn:btih:{HEX40}",
        f"magnet:?dn=x&xt=urn:btih:{HEX40.upper()}&tr=udp%3A%2F%2Fx",
        f"magnet:?xt=urn:btih:{BASE32}",
        f"magnet:?xt=urn:btmh:1220{HEX64}",
    ],
)
def test_magnet_valid(uri):
    assert MagnetRequest(uri=uri, kind="film").uri == uri


def test_magnet_valid_encoded_space_in_name():
    uri = f"magnet:?xt=urn:btih:{HEX40}&dn=Film%20X&tr=udp%3A%2F%2Fx%2Fa%20b"
    assert MagnetRequest(uri=uri, kind="film").uri == uri


def test_magnet_valid_plus_and_utf8_in_name():
    uri = f"magnet:?xt=urn:btih:{HEX40}&dn=Un+Film%C3%A9&xt=urn:btih:{BASE32}"
    assert MagnetRequest(uri=uri, kind="film").uri == uri


@pytest.mark.parametrize(
    "uri",
    [
        f"http://example.com/?xt=urn:btih:{HEX40}",
        "magnet:?dn=x",
        "magnet:?xt=urn:btih:abc",
        f"magnet:?xt=urn:btih:{'g' * 40}",
        f"magnet:?xt=urn:btmh:1220{'b' * 63}",
        f"magnet:?xt=urn:btmh:1221{HEX64}",
        "magnet:?xt=urn:btih:" + HEX40 + "&dn=" + "x" * 8200,
        "",
        f"magnet:?dn=a\nhttp://evil.test/x.torrent&xt=urn:btih:{HEX40}",
        f"magnet:?dn=a\r\nhttp://evil.test/x.torrent&xt=urn:btih:{HEX40}",
        f"magnet:?xt=urn:btih:{HEX40}\n",
        f"magnet:?xt=urn:btih:{HEX40} ",
        f"magnet:?xt=urn:btih:{HEX40}&dn=a b",
        f"magnet:?xt=urn:btih:{HEX40}%0A",
        f"magnet:?xt=urn:btih:{HEX40}&dn=a%0Ahttp://evil.test/x",
        f"magnet:?xt=urn:btih:{HEX40}&dn=a%0Dx",
        f"magnet:?xt=urn:btih:{HEX40}&dn=a%09b",
        f"magnet:?xt=urn:btih:{HEX40}&dn=a%00b",
        f"magnet:?xt=urn:btih:{HEX40}&dn=a%7Fb",
        f"magnet:?xt=urn:btih:{HEX40}%20",
        f"magnet:?xt=urn:btih:{HEX40.replace('a', '%20', 1)}",
        f"magnet:?xt=urn:btih:{HEX40}&dn=caf\u00e9",
        f"magnet:?xt=urn:btih:{HEX40}&xt=garbage",
        f"magnet:?xt=garbage&xt=urn:btih:{HEX40}",
    ],
)
def test_magnet_invalid(uri):
    with pytest.raises(ValidationError):
        MagnetRequest(uri=uri, kind="film")


def test_magnet_length_limit_boundary():
    prefix = f"magnet:?xt=urn:btih:{HEX40}&dn="
    ok = prefix + "x" * (8192 - len(prefix))
    assert MagnetRequest(uri=ok, kind="serie").uri == ok
    with pytest.raises(ValidationError):
        MagnetRequest(uri=ok + "x", kind="serie")


@pytest.mark.parametrize("kind", ["", "a b", "film\n", "x" * 65, "../film"])
def test_magnet_kind_shape_restricted(kind: str):
    """La forma qui; l'appartenenza all'elenco configurato la controlla `add_magnet`."""
    with pytest.raises(ValidationError):
        MagnetRequest(uri=f"magnet:?xt=urn:btih:{HEX40}", kind=kind)


def test_categories_maps_name_to_save_path():
    fake = FakeQbit(categories={"film": {"name": "film", "savePath": "/movies"}})
    assert client(fake).categories() == {"film": "/movies"}


def test_setup_problems_reports_missing_category_and_temp_path(cfg):
    fake = FakeQbit(
        categories={"film": {"name": "film", "savePath": "/movies"}},
        prefs={"temp_path_enabled": False, "temp_path": "", "auto_tmm_enabled": False},
    )
    problems = setup_problems(client(fake), cfg)
    assert "categoria 'serie' assente" in problems
    assert "cartella temporanea non attiva" in problems
    assert "gestione automatica dei torrent non attiva" in problems
    assert not any("film" in p for p in problems)
    assert not any(p.startswith("modifica") for p in problems)
    assert all("Category" not in r.url.path for r in fake.requests)
    assert "/api/v2/app/setPreferences" not in fake.paths()


def test_setup_problems_wrong_save_path_and_temp_path(cfg):
    fake = FakeQbit(
        categories={
            "film": {"name": "film", "savePath": "/altro"},
            "serie": {"name": "serie", "savePath": "/tv"},
        },
        prefs={"temp_path_enabled": True, "temp_path": "/x", "auto_tmm_enabled": True},
    )
    problems = setup_problems(client(fake), cfg)
    assert "categoria 'film' con percorso '/altro' invece di '/movies'" in problems
    assert "cartella temporanea '/x' invece di '/downloads/incomplete'" in problems
    assert len(problems) == 2


def test_setup_ok_has_no_problems(cfg):
    fake = FakeQbit(
        categories={
            "film": {"name": "film", "savePath": "/movies"},
            "serie": {"name": "serie", "savePath": "/tv"},
        },
        prefs={
            "temp_path_enabled": True,
            "temp_path": "/downloads/incomplete",
            "auto_tmm_enabled": True,
        },
    )
    assert setup_problems(client(fake), cfg) == []


def test_ensure_setup_creates_missing_and_never_edits_existing(cfg):
    fake = FakeQbit(
        categories={"film": {"name": "film", "savePath": "/old"}},
        prefs={"temp_path_enabled": False, "temp_path": "", "auto_tmm_enabled": False},
    )
    c = client(fake)
    assert c.ensure_setup(cfg)
    assert "/api/v2/torrents/createCategory" in fake.paths()  # serie
    assert "/api/v2/torrents/editCategory" not in fake.paths()
    assert fake.categories["film"]["savePath"] == "/old"
    assert fake.categories["serie"]["savePath"] == "/tv"
    assert fake.prefs["temp_path_enabled"] is True
    assert fake.prefs["temp_path"] == "/downloads/incomplete"
    assert fake.prefs["auto_tmm_enabled"] is True
    assert setup_problems(c, cfg) == ["categoria 'film' con percorso '/old' invece di '/movies'"]
    fake.requests.clear()
    assert c.ensure_setup(cfg) == []
    assert not any(
        p.endswith(("createCategory", "editCategory", "setPreferences")) for p in fake.paths()
    )


# --- mount del container di qBittorrent ----------------------------------------------

FIXTURES = Path(__file__).parent / "fixtures"


def inspect_runner(result) -> FakeRunner:
    return FakeRunner({tuple(qbit_inspect_argv("qbittorrent")): result})


def mounts(name: str) -> RunResult:
    return RunResult(0, (FIXTURES / name).read_text(), "")


def test_qbit_inspect_argv_is_fixed():
    assert qbit_inspect_argv("qbittorrent") == [
        "docker", "inspect", "--type", "container", "--format", "{{json .Mounts}}", "qbittorrent",
    ]  # fmt: skip


def test_all_category_folders_mounted(cfg: Config):
    assert missing_mounts(inspect_runner(mounts("qbit_mounts_all.json")), cfg) == []


def test_movies_folder_not_mounted(cfg: Config):
    assert missing_mounts(inspect_runner(mounts("qbit_mounts_no_movies.json")), cfg) == ["/movies"]


def test_pi_today_only_downloads_mounted(cfg: Config):
    """Oggi sulla Pi: solo /downloads (con la cartella temporanea sotto) e /config."""
    assert missing_mounts(inspect_runner(mounts("qbit_mounts_pi.json")), cfg) == ["/movies", "/tv"]


def test_temp_path_outside_mounts_is_reported(cfg: Config):
    cfg = cfg.model_copy(update={"qbit_temp_path": "/incomplete/qbit"})
    runner = inspect_runner(mounts("qbit_mounts_all.json"))
    assert missing_mounts(runner, cfg) == ["/incomplete/qbit"]


def test_prefix_is_not_a_parent(cfg: Config):
    """/tvshows non sta sotto /tv; /movies/ e /movies/a sì."""
    cfg = cfg.model_copy(
        update={"qbit_categories": {"a": "/tvshows", "b": "/movies/", "c": "/movies/a"}}
    )
    runner = inspect_runner(mounts("qbit_mounts_all.json"))
    assert missing_mounts(runner, cfg) == ["/tvshows"]


def test_container_absent_raises(cfg: Config):
    runner = inspect_runner(RunResult(1, "", (FIXTURES / "qbit_inspect_absent.txt").read_text()))
    with pytest.raises(RuntimeError, match="container qbittorrent non trovato"):
        missing_mounts(runner, cfg)


def test_docker_down_raises(cfg: Config):
    err = "failed to connect to the docker API at unix:///var/run/docker.sock"
    with pytest.raises(RuntimeError, match="docker inspect fallito"):
        missing_mounts(inspect_runner(RunResult(1, "", err)), cfg)
    with pytest.raises(ToolMissing):
        missing_mounts(inspect_runner(ToolMissing("docker")), cfg)


@pytest.mark.parametrize("out", ["", "null", "{}", "[1]", "nonjson"])
def test_unexpected_inspect_output_raises(cfg: Config, out: str):
    with pytest.raises(RuntimeError):
        missing_mounts(inspect_runner(RunResult(0, out, "")), cfg)


def test_configured_container_name_used(cfg: Config):
    cfg = cfg.model_copy(update={"qbit_container": "qbit"})
    runner = FakeRunner({tuple(qbit_inspect_argv("qbit")): mounts("qbit_mounts_all.json")})
    assert missing_mounts(runner, cfg) == []


# Risposta reale di qBittorrent 5.x sulla Pi (13/12/2026): login riuscito = 204 senza corpo,
# cookie di sessione QBT_SID_<porta> al posto di SID.
def _qbit5(req: httpx.Request) -> httpx.Response:
    if req.url.path == "/api/v2/auth/login":
        return httpx.Response(
            204,
            headers={"set-cookie": "QBT_SID_8080=abc123; HttpOnly; SameSite=Lax; path=/"},
        )
    if "QBT_SID_8080=abc123" not in req.headers.get("cookie", ""):
        return httpx.Response(403, text="Forbidden")
    return httpx.Response(200, json=[])


def test_login_accepts_qbittorrent5_204_and_keeps_its_cookie():
    client = QbitClient(BASE, "u", "pw", transport=httpx.MockTransport(_qbit5))
    assert client.torrents(now=NOW) == []


@pytest.mark.parametrize(
    ("status", "text"), [(200, "Fails."), (401, ""), (403, "Your IP address has been banned")]
)
def test_login_rejections_raise_auth_error(status, text):
    def handler(req: httpx.Request) -> httpx.Response:
        return httpx.Response(status, text=text)

    client = QbitClient(BASE, "u", "p", transport=httpx.MockTransport(handler))
    with pytest.raises(QbitAuthError):
        client.torrents(now=NOW)


# --- posizioni e rimozione dei torrent (libreria) --------------------------------------


def test_locations_reads_content_path():
    fake = FakeQbit(torrents=[row(hash=HEX40, name="Film", content_path="/movies/Film")])
    got = client(fake).locations()
    assert got == [TorrentLocation(hash=HEX40, name="Film", content_path="/movies/Film")]


@pytest.mark.parametrize(
    "bad", [{"hash": HEX40, "name": "x"}, {"hash": 1, "name": "x", "content_path": "/m"}, "x"]
)
def test_locations_malformed_row_fails_whole_call(bad):
    # una riga illeggibile non si salta: si cancellerebbe una cartella ancora condivisa
    with pytest.raises(RuntimeError):
        client(FakeQbit(torrents=[bad])).locations()


def test_delete_torrents_sends_hashes_without_files():
    fake = FakeQbit()
    client(fake).delete_torrents([HEX40, "B" * 40])
    req = fake.requests[-1]
    assert req.url.path == "/api/v2/torrents/delete" and req.method == "POST"
    assert fake.form(req) == {"hashes": f"{HEX40}|{'B' * 40}", "deleteFiles": "false"}


@pytest.mark.parametrize("bad", [["all"], [HEX40 + "|" + HEX40], ["a" * 39], [HEX64], [""]])
def test_delete_torrents_rejects_bad_hashes(bad):
    fake = FakeQbit()
    with pytest.raises(ValueError):
        client(fake).delete_torrents(bad)
    assert fake.requests == []


def test_delete_torrents_empty_list_sends_nothing():
    fake = FakeQbit()
    client(fake).delete_torrents([])
    assert fake.requests == []
