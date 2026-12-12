import json
from pathlib import Path

import httpx
import pytest

from pokedex_agent.db import Db
from pokedex_azioni import actions
from pokedex_azioni.config import AGENT_BIN
from pokedex_azioni.containers import Container
from pokedex_azioni.downloads import MagnetRequest, QbitClient
from pokedex_azioni.jobs import JobRunner
from pokedex_azioni.models import ActionError
from pokedex_azioni.runner import FakeRunner, RunResult

HASH = "a" * 40
URI = f"magnet:?xt=urn:btih:{HASH}&dn=Segreto"


class Auto(dict):
    def __init__(self, rc: int = 0):
        super().__init__()
        self.rc = rc

    def __missing__(self, key):
        return RunResult(self.rc, "", "err" if self.rc else "")


def db_of(tmp_path: Path) -> Db:
    return Db(tmp_path / "h.db", clock=lambda: 1_700_000_000)


def ctr(name: str, restartable: bool = True) -> Container:
    return Container(
        name=name, image="i", state="running", raw_state="running", health=None,
        status_text="Up", project=None, project_dir=None, published=[], restartable=restartable,
    )  # fmt: skip


def jobs_of(tmp_path: Path):
    runner = FakeRunner({})
    runner.responses = Auto()
    db = db_of(tmp_path)
    return JobRunner(runner, db), runner, db


def test_apt_upgrade_argv(tmp_path: Path) -> None:
    jobs, runner, db = jobs_of(tmp_path)
    job = actions.apt_upgrade(jobs)
    assert runner.calls[0][-2:] == [AGENT_BIN, "run-apt-upgrade"]
    assert job.action == "apt_upgrade" and len(db.audit_list()) == 1


def test_images_update_all_and_one(tmp_path: Path) -> None:
    jobs, runner, db = jobs_of(tmp_path)
    projects = {"a": "/srv/a", "b": "/srv/b"}
    actions.images_update(jobs, projects, None)
    assert runner.calls[0][-4:] == [AGENT_BIN, "run-compose-update", "/srv/a", "/srv/b"]
    actions.images_update(jobs, projects, "b")
    assert runner.calls[1][-3:] == [AGENT_BIN, "run-compose-update", "/srv/b"]
    assert db.audit_list()[0].params == {"project": "b"}


def test_images_update_excluded_project_refused(tmp_path: Path) -> None:
    jobs, runner, db = jobs_of(tmp_path)
    with pytest.raises(ActionError) as e:
        actions.images_update(jobs, {"a": "/srv/a"}, "pokedex")
    assert e.value.status == 404
    assert runner.calls == [] and db.audit_list() == []


def test_restart_unknown_container_404(tmp_path: Path) -> None:
    runner = FakeRunner({})
    with pytest.raises(ActionError) as e:
        actions.restart_container(runner, db_of(tmp_path), [ctr("x")], "nope")
    assert e.value.status == 404 and "sconosciuto" in str(e.value)
    assert runner.calls == []


def test_restart_pokedex_refused_409(tmp_path: Path) -> None:
    runner = FakeRunner({})
    with pytest.raises(ActionError) as e:
        actions.restart_container(runner, db_of(tmp_path), [ctr("pokedex", False)], "pokedex")
    assert e.value.status == 409 and runner.calls == []


def test_restart_ok_and_failure(tmp_path: Path) -> None:
    db = db_of(tmp_path)
    runner = FakeRunner({})
    runner.responses = Auto()
    r = actions.restart_container(runner, db, [ctr("web")], "web")
    assert r.ok and runner.calls == [["docker", "restart", "web"]]
    runner.responses = Auto(1)
    r2 = actions.restart_container(runner, db, [ctr("web")], "web")
    assert not r2.ok
    outs = [e.outcome for e in db.audit_list()]
    assert outs == ["errore", "ok"]


def test_reboot_scheduled_with_delay(tmp_path: Path) -> None:
    runner = FakeRunner({})
    runner.responses = Auto()
    db = db_of(tmp_path)
    r = actions.reboot(runner, db)
    assert r.ok
    assert runner.calls == [
        ["systemd-run", "--on-active=5", "--unit=pokedex-reboot", "systemctl", "reboot"]
    ]
    assert db.audit_list()[0].action == "reboot"


def qbit(status: int = 200, raise_conn: bool = False) -> QbitClient:
    def handler(req: httpx.Request) -> httpx.Response:
        if raise_conn:
            raise httpx.ConnectError("giù")
        if req.url.path.endswith("/auth/login"):
            return httpx.Response(200, text="Ok.")
        return httpx.Response(status, text="Ok.")

    return QbitClient("http://q", "u", "p", transport=httpx.MockTransport(handler))


def test_add_magnet_ok_audits_hash_not_uri(tmp_path: Path) -> None:
    db = db_of(tmp_path)
    r = actions.add_magnet(qbit(), db, MagnetRequest(uri=URI, kind="film"))
    assert r.ok
    e = db.audit_list()[0]
    assert e.params == {"kind": "film", "hash": HASH}
    assert "Segreto" not in json.dumps(e.model_dump()) and "magnet" not in json.dumps(e.params)


def test_add_magnet_btmh_hash(tmp_path: Path) -> None:
    db = db_of(tmp_path)
    h = "1220" + "b" * 64
    actions.add_magnet(qbit(), db, MagnetRequest(uri=f"magnet:?xt=urn:btmh:{h}", kind="serie"))
    assert db.audit_list()[0].params == {"kind": "serie", "hash": h}


@pytest.mark.parametrize("kw", [{"status": 500}, {"raise_conn": True}])
def test_add_magnet_qbit_error_502(tmp_path: Path, kw) -> None:
    db = db_of(tmp_path)
    with pytest.raises(ActionError) as e:
        actions.add_magnet(qbit(**kw), db, MagnetRequest(uri=URI, kind="film"))
    assert e.value.status == 502 and "qBittorrent non raggiungibile" in str(e.value)
    entries = db.audit_list()
    assert len(entries) == 1 and entries[0].outcome == "errore"
    assert "Segreto" not in entries[0].log and "magnet:" not in entries[0].log


def test_every_action_writes_audit(tmp_path: Path) -> None:
    jobs, runner, db = jobs_of(tmp_path)
    actions.apt_upgrade(jobs)
    actions.images_update(jobs, {"a": "/a"}, None)
    actions.restart_container(runner, db, [ctr("web")], "web")
    actions.reboot(runner, db)
    actions.add_magnet(qbit(), db, MagnetRequest(uri=URI, kind="film"))
    assert [e.action for e in db.audit_list()][::-1] == [
        "apt_upgrade", "images_update", "restart_container", "reboot", "add_magnet",
    ]  # fmt: skip
