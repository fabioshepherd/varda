import json
from pathlib import Path

import pytest

from varda_azioni.config import Config, LockedRule
from varda_azioni.containers import (
    DOCKER_PS,
    LOGS_TIMEOUT_S,
    MAX_LOG_BYTES,
    Container,
    compose_projects,
    list_containers,
    parse_labels,
    parse_ports,
    read_logs,
    update_targets,
)
from varda_azioni.models import ActionError
from varda_azioni.registry import ImageStatus
from varda_azioni.runner import CommandTimeout, FakeRunner, RunResult, ToolMissing

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture
def cfg() -> Config:
    return Config(allowed_login="fabio@example.com", locked_rules=[LockedRule(port="22")])


@pytest.fixture
def containers(cfg):
    out = (FIXTURES / "docker_ps.jsonl").read_text()
    runner = FakeRunner({tuple(DOCKER_PS): RunResult(0, out, "")})
    return {c.name: c for c in list_containers(runner, cfg)}


def test_parses_state_and_health(containers):
    assert containers["dockge"].state == "running"
    assert containers["dockge"].health == "healthy"
    assert containers["qbittorrent"].health == "unhealthy"
    assert containers["plex"].health == "starting"
    assert containers["emby"].health is None
    assert containers["filebrowser"].state == "exited"
    assert containers["adhoc"].state == "created"
    assert containers["adhoc"].project is None
    assert containers["dockge"].project == "dockge"
    assert containers["dockge"].project_dir == "/home/pi/docker/dockge"
    assert containers["dockge"].status_text == "Up 3 days (healthy)"


def test_published_ports_all_interfaces(containers):
    ports = containers["dockge"].published
    assert [(p.host_ip, p.host_port, p.all_interfaces) for p in ports] == [
        ("0.0.0.0", 5001, True),
        ("::", 5001, True),
    ]
    (p,) = containers["varda"].published
    assert (p.host_ip, p.host_port, p.container_port, p.proto) == ("127.0.0.1", 8088, 8080, "tcp")
    assert p.all_interfaces is False


def test_host_network_has_no_ports(containers):
    assert containers["emby"].published == []


def test_port_ranges_expand_and_loopback(containers):
    ports = containers["qbittorrent"].published
    tcp = [p for p in ports if p.proto == "tcp" and p.host_ip == "0.0.0.0"]
    assert [(p.host_port, p.container_port) for p in tcp] == [(6881, 6881), (6882, 6882)]
    assert any(p.proto == "udp" for p in ports)
    assert any(p.host_ip == "127.0.0.1" and not p.all_interfaces for p in ports)


def test_port_range_capped_and_exposed_only_ignored():
    ports = parse_ports("0.0.0.0:1000-5000->1000-5000/tcp, 9000/tcp")
    assert len(ports) == 100
    assert parse_ports("8080/tcp") == []


def test_varda_not_restartable(containers):
    assert containers["varda"].restartable is False
    assert containers["dockge"].restartable is True


def test_compose_projects_excludes_varda(containers, cfg):
    projects = compose_projects(list(containers.values()), cfg)
    assert "varda" not in projects
    assert projects["emby"] == "/home/pi/docker/emby"
    assert len(projects) == 6


def test_labels_with_commas_in_value():
    labels = parse_labels("a=1,desc=un testo, con virgola,b=2")
    assert labels == {"a": "1", "desc": "un testo, con virgola", "b": "2"}


def test_nonzero_returncode_raises(cfg):
    runner = FakeRunner({tuple(DOCKER_PS): RunResult(1, "", "Cannot connect\n")})
    with pytest.raises(RuntimeError, match="docker ps fallito: Cannot connect"):
        list_containers(runner, cfg)


@pytest.mark.parametrize("exc", [ToolMissing("docker"), CommandTimeout("docker")])
def test_runner_errors_propagate(cfg, exc):
    runner = FakeRunner({tuple(DOCKER_PS): exc})
    with pytest.raises(type(exc)):
        list_containers(runner, cfg)


def _run(cfg, lines):
    runner = FakeRunner({tuple(DOCKER_PS): RunResult(0, "\n".join(lines) + "\n", "")})
    return {c.name: c for c in list_containers(runner, cfg)}


def _row(name, **kw):
    base = {"Names": name, "Image": "x:1", "State": "running", "Status": "Up", "Ports": ""}
    base.update(kw)
    return json.dumps(base)


def test_unknown_and_removing_states(cfg):
    out = _run(cfg, [_row("a", State="removing"), _row("b", State="weird", Status="Weird 1s")])
    assert out["a"].state == "removing"
    assert out["b"].state == "unknown"
    assert out["b"].raw_state == "weird"
    assert out["a"].raw_state == "removing"
    assert out["b"].status_text == "Weird 1s"


def test_malformed_rows_skipped_and_logged(cfg, caplog):
    no_state = json.dumps({"Names": "bad", "Image": "x"})
    with caplog.at_level("WARNING", logger="varda_azioni.containers"):
        out = _run(
            cfg,
            [
                _row("ok1"),
                "non json {",
                no_state,
                "null",
                "[]",
                "42",
                _row("badtype", Names=123),
                _row("ok2"),
            ],
        )
    assert list(out) == ["ok1", "ok2"]
    assert len(caplog.records) == 6


def test_old_ipv6_form():
    (p,) = parse_ports(":::5001->5001/tcp")
    assert (p.host_ip, p.host_port, p.all_interfaces) == ("::", 5001, True)


def test_restartable_respects_excluded_project(cfg):
    labels = "com.docker.compose.project=varda"
    out = _run(cfg, [_row("sidecar", Labels=labels), _row("other")])
    assert out["sidecar"].restartable is False
    assert out["other"].restartable is True


def _img(image: str, update: bool = True, error: str | None = None) -> ImageStatus:
    return ImageStatus(
        image=image, local_digest=None, remote_digest=None,
        update_available=update, error=error, checked_at=0,
    )  # fmt: skip


def test_update_targets_only_running_projects_with_updates(containers, cfg):
    cfg = cfg.model_copy(update={"excluded_projects": ["varda"]})
    images = [
        _img("lscr.io/linuxserver/emby:latest"),
        _img("filebrowser/filebrowser:latest"),  # progetto fermo: non si riaccende
        _img("louislam/dockge:latest", update=False),
        _img("lscr.io/linuxserver/plex:latest", error="registro non raggiungibile"),
        _img("ghcr.io/example/varda:latest"),  # escluso
        _img("alpine:3.20"),  # fuori da compose
    ]
    targets = update_targets(list(containers.values()), images, cfg)
    assert targets == {"emby": "/home/pi/docker/emby"}


def test_update_targets_project_running_through_another_container(cfg):
    def c(name: str, image: str, state: str) -> Container:
        return Container(
            name=name, image=image, state=state, raw_state=state, health=None,
            status_text="", project="media", project_dir="/srv/media", published=[],
            restartable=True,
        )  # fmt: skip

    stopped_db = c("db", "postgres:16", "exited")
    app = c("app", "example/app:1", "running")
    assert update_targets([stopped_db, app], [_img("postgres:16")], cfg) == {"media": "/srv/media"}
    assert update_targets([stopped_db], [_img("postgres:16")], cfg) == {}


def _logs_runner(name: str, lines: int, out: str, err: str = "", rc: int = 0) -> FakeRunner:
    argv = ("docker", "logs", "--tail", str(lines), "--timestamps", name)
    return FakeRunner({argv: RunResult(rc, out, err)})


def test_read_logs_concatenates_stdout_then_stderr(containers):
    runner = _logs_runner("emby", 100, "a\n", "b\n")
    logs = read_logs(runner, list(containers.values()), "emby", 100)
    assert (logs.name, logs.lines, logs.text, logs.truncated) == ("emby", 100, "a\nb\n", False)


def test_read_logs_keeps_tail_when_truncated(containers):
    text = "".join(f"{i:07d} riga\n" for i in range(300 * 1024 // 13))  # 13 byte a riga
    assert len(text) > 300 * 1000
    runner = _logs_runner("emby", 500, text)
    logs = read_logs(runner, list(containers.values()), "emby", 500)
    assert logs.truncated and len(logs.text.encode()) == MAX_LOG_BYTES
    assert text.endswith(logs.text) and logs.text.endswith("riga\n")


def test_read_logs_unknown_container_404_runs_nothing(containers):
    runner = FakeRunner({})
    with pytest.raises(ActionError) as e:
        read_logs(runner, list(containers.values()), "nope", 100)
    assert e.value.status == 404 and runner.calls == []


def test_read_logs_docker_failure_is_502(containers):
    runner = _logs_runner("emby", 100, "", "boom", rc=1)
    with pytest.raises(ActionError) as e:
        read_logs(runner, list(containers.values()), "emby", 100)
    assert e.value.status == 502


def test_read_logs_timeout_is_below_web_proxy(containers):
    """Il proxy web aspetta 15 s una GET: `docker logs` deve rinunciare prima (10 s)."""
    seen: list[float] = []

    class Recording:
        def run(self, argv: list[str], timeout: float = 30) -> RunResult:
            seen.append(timeout)
            return RunResult(0, "a\n", "")

    read_logs(Recording(), list(containers.values()), "emby", 100)
    assert LOGS_TIMEOUT_S == 10 and seen == [10]
