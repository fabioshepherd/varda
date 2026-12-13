import json
from pathlib import Path

import httpx
import pytest

from varda_agent.db import Db
from varda_azioni import actions
from varda_azioni.config import AGENT_BIN, Config, LockedRule
from varda_azioni.containers import Container
from varda_azioni.downloads import MagnetRequest, QbitClient
from varda_azioni.jobs import JobRunner, write_job_result
from varda_azioni.models import ActionError
from varda_azioni.runner import FakeRunner, RunResult, ToolMissing

HASH = "a" * 40
URI = f"magnet:?xt=urn:btih:{HASH}&dn=Segreto"


OKR = RunResult(0, "", "")


class Auto(dict):
    def __init__(self, rc: int = 0):
        super().__init__()
        self.rc = rc

    def __missing__(self, key):
        return RunResult(self.rc, "", "err" if self.rc else "")


CFG = Config(allowed_login="fabio@example.com", locked_rules=[LockedRule(port="22")])


def db_of(tmp_path: Path) -> Db:
    return Db(tmp_path / "h.db", clock=lambda: 1_700_000_000)


def ctr(
    name: str,
    restartable: bool = True,
    state: str = "running",
    project: str | None = None,
    project_dir: str | None = None,
) -> Container:
    return Container(
        name=name, image="i", state=state, raw_state=state, health=None,
        status_text="Up", project=project, project_dir=project_dir, published=[],
        restartable=restartable,
    )  # fmt: skip


def jobs_of(tmp_path: Path):
    runner = FakeRunner({})
    runner.responses = Auto()
    db = db_of(tmp_path)
    return JobRunner(runner, db, tmp_path / "state"), runner, db


def test_apt_upgrade_argv(tmp_path: Path) -> None:
    jobs, runner, db = jobs_of(tmp_path)
    job = actions.apt_upgrade(jobs)
    assert runner.calls[0][-2:] == [AGENT_BIN, "run-apt-upgrade"]
    assert job.action == "apt_upgrade" and len(db.audit_list()) == 1


def test_images_update_all_and_one(tmp_path: Path) -> None:
    jobs, runner, db = jobs_of(tmp_path)
    projects = {"a": "/srv/a", "b": "/srv/b"}
    actions.images_update(jobs, CFG, projects, None)
    assert runner.calls[0][-4:] == [AGENT_BIN, "run-compose-update", "/srv/a", "/srv/b"]
    actions.images_update(jobs, CFG, projects, "b")
    starts = [c for c in runner.calls if c[0] == "systemd-run"]
    assert starts[1][-3:] == [AGENT_BIN, "run-compose-update", "/srv/b"]
    assert db.audit_list()[0].params == {"project": "b"}


def test_images_update_excluded_project_refused(tmp_path: Path) -> None:
    jobs, runner, db = jobs_of(tmp_path)
    with pytest.raises(ActionError) as e:
        actions.images_update(jobs, CFG, {"a": "/srv/a"}, "nope")
    assert e.value.status == 404
    assert runner.calls == [] and db.audit_list() == []


def test_images_update_excluded_present_in_dict_409(tmp_path: Path) -> None:
    jobs, runner, db = jobs_of(tmp_path)
    with pytest.raises(ActionError) as e:
        actions.images_update(jobs, CFG, {"varda": "/srv/p"}, "varda")
    assert e.value.status == 409 and runner.calls == []


def test_images_update_all_skips_excluded(tmp_path: Path) -> None:
    jobs, runner, _ = jobs_of(tmp_path)
    actions.images_update(jobs, CFG, {"varda": "/srv/p", "a": "/srv/a"}, None)
    assert runner.calls[0][-3:] == [AGENT_BIN, "run-compose-update", "/srv/a"]


def test_concurrent_updates_409_and_reboot_409(tmp_path: Path) -> None:
    jobs, runner, db = jobs_of(tmp_path)
    runner.responses = Auto()
    job = actions.apt_upgrade(jobs)
    unit = ("systemctl", "show", f"{job.id}.service", "--property=LoadState,ActiveState,SubState")
    runner.responses[unit] = RunResult(0, "LoadState=loaded\nActiveState=active\n", "")
    runner.responses[
        ("journalctl", "-u", f"{job.id}.service", "-o", "cat", "--no-pager", "-n", "2000")
    ] = OKR
    with pytest.raises(ActionError) as e:
        actions.apt_upgrade(jobs)
    assert e.value.status == 409 and "già in corso" in str(e.value)
    with pytest.raises(ActionError) as e:
        actions.images_update(jobs, CFG, {"a": "/a"}, None)
    assert e.value.status == 409
    with pytest.raises(ActionError) as e:
        actions.reboot(runner, db, jobs)
    assert e.value.status == 409
    write_job_result(tmp_path / "state", job.id, 0)
    assert actions.reboot(runner, db, jobs).ok


def test_restart_unknown_container_404(tmp_path: Path) -> None:
    runner = FakeRunner({})
    with pytest.raises(ActionError) as e:
        actions.restart_container(runner, db_of(tmp_path), [ctr("x")], "nope")
    assert e.value.status == 404 and "sconosciuto" in str(e.value)
    assert runner.calls == []


def test_restart_varda_refused_409(tmp_path: Path) -> None:
    runner = FakeRunner({})
    with pytest.raises(ActionError) as e:
        actions.restart_container(runner, db_of(tmp_path), [ctr("varda", False)], "varda")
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


def test_start_runs_docker_start_and_audits(tmp_path: Path) -> None:
    db = db_of(tmp_path)
    runner = FakeRunner({})
    runner.responses = Auto()
    r = actions.container_op(runner, db, [ctr("emby", state="exited")], "emby", "start")
    assert r.ok and runner.calls == [["docker", "start", "emby"]]
    entry = db.audit_list()[0]
    assert entry.action == "start_container" and entry.outcome == "ok"


def test_stop_runs_docker_stop_and_audits(tmp_path: Path) -> None:
    db = db_of(tmp_path)
    runner = FakeRunner({})
    runner.responses = Auto()
    assert actions.container_op(runner, db, [ctr("emby")], "emby", "stop").ok
    assert runner.calls == [["docker", "stop", "emby"]]
    assert db.audit_list()[0].action == "stop_container"


def test_stop_already_stopped_is_409(tmp_path: Path) -> None:
    runner = FakeRunner({})
    with pytest.raises(ActionError) as e:
        actions.container_op(runner, db_of(tmp_path), [ctr("a", state="exited")], "a", "stop")
    assert e.value.status == 409 and "già fermo" in str(e.value) and runner.calls == []


def test_start_already_running_is_409(tmp_path: Path) -> None:
    runner = FakeRunner({})
    with pytest.raises(ActionError) as e:
        actions.container_op(runner, db_of(tmp_path), [ctr("a")], "a", "start")
    assert e.value.status == 409 and "già acceso" in str(e.value) and runner.calls == []


@pytest.mark.parametrize("op", ["start", "stop", "restart"])
def test_op_on_excluded_container_is_409(tmp_path: Path, op) -> None:
    runner = FakeRunner({})
    with pytest.raises(ActionError) as e:
        actions.container_op(runner, db_of(tmp_path), [ctr("varda", False)], "varda", op)
    assert e.value.status == 409 and runner.calls == []


def test_op_failure_and_missing_docker_are_audited_as_errors(tmp_path: Path) -> None:
    db = db_of(tmp_path)
    runner = FakeRunner({})
    runner.responses = Auto(1)
    assert not actions.container_op(runner, db, [ctr("a")], "a", "stop").ok
    runner2 = FakeRunner({("docker", "stop", "a"): ToolMissing("docker")})
    assert not actions.container_op(runner2, db, [ctr("a")], "a", "stop").ok
    assert [e.outcome for e in db.audit_list()] == ["errore", "errore"]


def test_project_op_uses_project_directory(tmp_path: Path) -> None:
    db = db_of(tmp_path)
    runner = FakeRunner({})
    runner.responses = Auto()
    cs = [ctr("emby", project="emby", project_dir="/home/x/docker/emby")]
    r = actions.project_op(runner, db, cs, CFG, "emby", "stop")
    assert r.ok
    assert runner.calls == [
        ["docker", "compose", "--project-directory", "/home/x/docker/emby", "stop"]
    ]
    entry = db.audit_list()[0]
    assert entry.action == "project_stop" and entry.params == {"project": "emby"}


def test_project_without_dir_is_404(tmp_path: Path) -> None:
    runner = FakeRunner({})
    with pytest.raises(ActionError) as e:
        actions.project_op(runner, db_of(tmp_path), [ctr("a", project="p")], CFG, "p", "start")
    assert e.value.status == 404 and "sconosciuto o escluso" in str(e.value)
    assert runner.calls == []


def test_project_excluded_is_404(tmp_path: Path) -> None:
    runner = FakeRunner({})
    cs = [ctr("varda", project="varda", project_dir="/x")]
    with pytest.raises(ActionError) as e:
        actions.project_op(runner, db_of(tmp_path), cs, CFG, "varda", "stop")
    assert e.value.status == 404 and runner.calls == []


def test_project_with_excluded_container_is_409(tmp_path: Path) -> None:
    runner = FakeRunner({})
    db = db_of(tmp_path)
    cs = [
        ctr("app", project="p", project_dir="/x"),
        ctr("db", project="p", project_dir="/x", restartable=False),  # escluso
        ctr("altro", project="q", project_dir="/y"),
    ]
    with pytest.raises(ActionError) as e:
        actions.project_op(runner, db, cs, CFG, "p", "restart")
    assert e.value.status == 409
    assert str(e.value) == "questo progetto contiene un container escluso"
    assert runner.calls == [] and db.audit_list() == []


def test_reboot_scheduled_with_delay(tmp_path: Path) -> None:
    runner = FakeRunner({})
    runner.responses = Auto()
    db = db_of(tmp_path)
    r = actions.reboot(runner, db, JobRunner(runner, db, tmp_path / "state"))
    assert r.ok
    assert runner.calls == [
        ["systemd-run", "--on-active=5", "--unit=varda-reboot", "systemctl", "reboot"]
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
    r = actions.add_magnet(qbit(), db, MagnetRequest(uri=URI, kind="film"), CFG)
    assert r.ok
    e = db.audit_list()[0]
    assert e.params == {"kind": "film", "hash": HASH}
    assert "Segreto" not in json.dumps(e.model_dump()) and "magnet" not in json.dumps(e.params)


def test_add_magnet_any_configured_category(tmp_path: Path) -> None:
    db = db_of(tmp_path)
    cfg = CFG.model_copy(
        update={"qbit_categories": {**CFG.qbit_categories, "documentari": "/docs"}}
    )
    sent: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path.endswith("/torrents/add"):
            sent.append(req.content.decode())
        return httpx.Response(200, text="Ok.")

    client = QbitClient("http://q", "u", "p", transport=httpx.MockTransport(handler))
    actions.add_magnet(client, db, MagnetRequest(uri=URI, kind="documentari"), cfg)
    assert 'name="category"\r\n\r\ndocumentari' in sent[0]


def test_add_magnet_unknown_category_400_without_calling_qbit(tmp_path: Path) -> None:
    db = db_of(tmp_path)
    with pytest.raises(ActionError) as e:
        actions.add_magnet(qbit(raise_conn=True), db, MagnetRequest(uri=URI, kind="musica"), CFG)
    assert e.value.status == 400 and str(e.value) == "categoria non configurata"
    assert db.audit_list() == []


def test_add_magnet_btmh_hash(tmp_path: Path) -> None:
    db = db_of(tmp_path)
    h = "1220" + "b" * 64
    actions.add_magnet(qbit(), db, MagnetRequest(uri=f"magnet:?xt=urn:btmh:{h}", kind="serie"), CFG)
    assert db.audit_list()[0].params == {"kind": "serie", "hash": h}


def test_add_magnet_auth_error_502(tmp_path: Path) -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="Fails.")

    client = QbitClient("http://q", "u", "p", transport=httpx.MockTransport(handler))
    db = db_of(tmp_path)
    with pytest.raises(ActionError) as e:
        actions.add_magnet(client, db, MagnetRequest(uri=URI, kind="film"), CFG)
    assert e.value.status == 502 and "autenticazione" in str(e.value)
    assert "autenticazione" in db.audit_list()[0].log


def qbit_add_answers(status: int, text: str) -> QbitClient:
    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path.endswith("/auth/login"):
            return httpx.Response(200, text="Ok.")
        return httpx.Response(status, text=text)

    return QbitClient("http://q", "u", "p", transport=httpx.MockTransport(handler))


@pytest.mark.parametrize(
    ("status", "text"),
    [
        (200, "Fails."),  # qBittorrent 4.x: magnet non valido o già presente
        (200, "Fails.\n"),
        (409, "Fails."),  # versioni più nuove: nessun torrent aggiunto
        (415, "Torrent file is not valid"),
    ],
)
def test_add_magnet_rejected_by_qbit_is_a_failure(tmp_path: Path, status: int, text: str) -> None:
    db = db_of(tmp_path)
    r = actions.add_magnet(
        qbit_add_answers(status, text), db, MagnetRequest(uri=URI, kind="film"), CFG
    )
    assert (
        not r.ok and r.message == "qBittorrent ha rifiutato il magnet (non valido o già presente)"
    )
    entry = db.audit_list()[0]
    assert entry.outcome == "errore" and r.audit_id == entry.id
    assert "Segreto" not in entry.log and "magnet:" not in entry.log


@pytest.mark.parametrize("kw", [{"status": 500}, {"raise_conn": True}])
def test_add_magnet_qbit_error_502(tmp_path: Path, kw) -> None:
    db = db_of(tmp_path)
    with pytest.raises(ActionError) as e:
        actions.add_magnet(qbit(**kw), db, MagnetRequest(uri=URI, kind="film"), CFG)
    assert e.value.status == 502 and "qBittorrent non raggiungibile" in str(e.value)
    entries = db.audit_list()
    assert len(entries) == 1 and entries[0].outcome == "errore"
    assert "Segreto" not in entries[0].log and "magnet:" not in entries[0].log


def test_every_action_writes_audit(tmp_path: Path) -> None:
    jobs, runner, db = jobs_of(tmp_path)
    actions.apt_upgrade(jobs)
    actions.images_update(jobs, CFG, {"a": "/a"}, None)
    actions.restart_container(runner, db, [ctr("web")], "web")
    actions.reboot(runner, db, JobRunner(runner, db, tmp_path / "state"))
    actions.add_magnet(qbit(), db, MagnetRequest(uri=URI, kind="film"), CFG)
    assert [e.action for e in db.audit_list()][::-1] == [
        "apt_upgrade", "images_update", "restart_container", "reboot", "add_magnet",
    ]  # fmt: skip
