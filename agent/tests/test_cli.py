import argparse
import json
import signal
import socket
import stat
import subprocess
import sys
import time
from pathlib import Path

import pytest

from varda_agent import cli
from varda_agent import fake as fake_mod

JOB = "varda-job-1797069600-ab12"


def result(state_dir: Path) -> dict:
    return json.loads((state_dir / "jobs" / f"{JOB}.result.json").read_text())


def recorder(rcs: dict | None = None):
    calls: list[list[str]] = []

    def run(argv: list[str]) -> int:
        calls.append(argv)
        return (rcs or {}).get(tuple(argv), 0)

    return calls, run


def test_run_apt_upgrade_writes_result(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("VARDA_JOB_ID", JOB)
    calls, run = recorder()
    assert cli.run_apt_upgrade(tmp_path, run) == 0
    assert calls == [cli.APT_UPDATE, cli.APT_UPGRADE]
    assert "--force-confold" in " ".join(cli.APT_UPGRADE)
    assert result(tmp_path)["rc"] == 0


def test_run_apt_upgrade_stops_when_update_fails(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("VARDA_JOB_ID", JOB)
    calls, run = recorder({tuple(cli.APT_UPDATE): 100})
    assert cli.run_apt_upgrade(tmp_path, run) == 100
    assert calls == [cli.APT_UPDATE]
    assert result(tmp_path)["rc"] == 100


def test_run_apt_upgrade_without_job_id(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("VARDA_JOB_ID", raising=False)
    _, run = recorder()
    assert cli.run_apt_upgrade(tmp_path, run) == 0
    assert not (tmp_path / "jobs").exists()


def test_run_compose_update_pull_then_up_and_stop_at_failure(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("VARDA_JOB_ID", JOB)
    a, b = tmp_path / "a", tmp_path / "b"
    a.mkdir()
    b.mkdir()
    fail = ("docker", "compose", "--project-directory", str(a), "up", "-d")
    calls, run = recorder({fail: 1})
    assert cli.run_compose_update(tmp_path, [str(a), str(b)], run) == 1
    assert calls == [
        ["docker", "compose", "--project-directory", str(a), "pull"],
        list(fail),
    ]
    assert result(tmp_path)["rc"] == 1


@pytest.mark.parametrize("bad", ["relativa", "/non/esiste"])
def test_run_compose_update_rejects_bad_dirs(tmp_path: Path, monkeypatch, bad: str) -> None:
    monkeypatch.setenv("VARDA_JOB_ID", JOB)
    calls, run = recorder()
    assert cli.run_compose_update(tmp_path, [str(tmp_path), bad], run) == 2
    assert calls == []
    assert result(tmp_path)["rc"] == 2


def test_fw_revert_exit_code(tmp_path: Path, monkeypatch, example_config_path: Path) -> None:
    from varda_azioni import firewall
    from varda_azioni.models import ActionError

    cfg_path = tmp_path / "c.toml"
    cfg_path.write_text(
        example_config_path.read_text().replace("/var/lib/varda-agent", str(tmp_path))
    )
    reasons: list[str] = []
    monkeypatch.setattr(
        firewall, "revert", lambda r, db, cfg, reason: reasons.append(reason) or True
    )
    assert cli.main(["fw-revert", "--config", str(cfg_path)]) == 0
    assert reasons == [cli.FW_TIMEOUT_REASON]

    # copia delle regole mancante: niente eccezione ma regole non ripristinate → rc≠0
    monkeypatch.setattr(firewall, "revert", lambda *a, **k: False)
    assert cli.main(["fw-revert", "--config", str(cfg_path)]) == 1

    def boom(*a, **k):
        raise ActionError(500, "ripristino incompleto")

    monkeypatch.setattr(firewall, "revert", boom)
    assert cli.main(["fw-revert", "--config", str(cfg_path)]) == 1


def test_openapi_command_prints_schema(capsys) -> None:
    assert cli.main(["openapi"]) == 0
    schema = json.loads(capsys.readouterr().out)
    assert "/overview" in schema["paths"]


def test_job_body_exception_still_writes_result(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("VARDA_JOB_ID", JOB)

    def denied(argv: list[str]) -> int:
        raise PermissionError("permesso negato")

    assert cli.run_apt_upgrade(tmp_path, denied) == 1
    assert result(tmp_path)["rc"] == 1
    (tmp_path / "jobs" / f"{JOB}.result.json").unlink()
    assert cli.run_compose_update(tmp_path, [str(tmp_path)], denied) == 1
    assert result(tmp_path)["rc"] == 1


def test_cli_apt_argvs_wait_for_dpkg_lock() -> None:
    for argv in (cli.APT_UPDATE, cli.APT_UPGRADE):
        assert "DPkg::Lock::Timeout=300" in argv
        assert argv[argv.index("DPkg::Lock::Timeout=300") - 1] == "-o"


@pytest.mark.parametrize("fake", [False, True])
def test_serve_seeds_demo_data_only_in_fake_mode(
    tmp_path: Path, monkeypatch, example_config_path: Path, fake: bool
) -> None:
    seeded: list[Path] = []
    monkeypatch.setattr(fake_mod, "seed_demo", lambda path, cfg, now: seeded.append(path))
    monkeypatch.setattr(cli.tempfile, "mkdtemp", lambda prefix: str(tmp_path / "fake"))
    built: list[str] = []

    def real_deps(cfg, secrets):
        built.append("real")
        return fake_mod.build_fake_deps(cfg, tmp_path / "real")

    monkeypatch.setattr(cli, "build_real_deps", real_deps)

    class Server:
        def run(self, sockets) -> None:
            pass

    monkeypatch.setattr(cli, "make_server", lambda app, p: (Server(), cli.bind_unix_socket(p)))
    args = argparse.Namespace(
        config=example_config_path, fake=fake, secrets=None, socket=tmp_path / "s"
    )
    assert cli.cmd_serve(args) == 0
    assert built == ([] if fake else ["real"])
    assert len(seeded) == (1 if fake else 0)


def test_check_config_ok(example_config_path: Path, capsys) -> None:
    assert cli.main(["check-config", "--config", str(example_config_path)]) == 0
    assert capsys.readouterr().out.strip() == "config ok"


@pytest.mark.parametrize(
    ("old", "new", "expected"),
    [
        (
            "soc_temp_warn_c = 65.0",
            "soc_temp_warn_c = 80.0",
            "soc_temp_warn_c deve essere minore di soc_temp_max_c",
        ),
        ('film = "/movies"', '"film 4k" = "/movies"', "qbit_categories: chiavi non ammesse"),
        ("disk_warn_pct = 85", 'disk_warn_pct = "tanto"', "disk_warn_pct: "),
        (
            "disk_warn_pct = 85",
            "disk_warn_pct = 95",
            "disk_warn_pct deve essere minore di disk_crit_pct",
        ),
        (
            "fw_rollback_seconds = 120",
            "fw_rollback_seconds = 10",
            "fw_rollback_seconds: deve essere almeno 30",
        ),
        (
            "fw_rollback_seconds = 120",
            "fw_rollback_seconds = 900",
            "fw_rollback_seconds: deve essere al massimo 600",
        ),
        (
            "mem_warn_pct = 90",
            "mem_warn_pct = 40",
            "mem_warn_pct: deve essere almeno 50",
        ),
        (
            "# recode_reduction = 0.65",
            "recode_reduction = 1.0",
            "recode_reduction: deve essere minore di 1.0",
        ),
        (
            "# recode_floor_1080p_mbps = 2.0",
            "recode_floor_1080p_mbps = 0",
            "recode_floor_1080p_mbps: deve essere maggiore di 0.0",
        ),
        (
            "# recode_min_saving = 0.10",
            "recode_min_saving = 1.0",
            "recode_min_saving: deve essere minore di 1.0",
        ),
        (
            'url = "http://badpi.example:8096"',
            'url = "ftp://badpi.example:8096"',
            "services.0.url: deve iniziare con http:// o https://",
        ),
        (
            "retention_days = 90",
            "retention_days = 90\nporta_strana = 1",
            "porta_strana: campo sconosciuto",
        ),
    ],
)
def test_check_config_reports_errors_in_italian(
    tmp_path: Path, example_config_path: Path, capsys, old: str, new: str, expected: str
) -> None:
    text = example_config_path.read_text()
    assert old in text
    cfg = tmp_path / "config.toml"
    cfg.write_text(text.replace(old, new, 1))
    assert cli.main(["check-config", "--config", str(cfg)]) == 1
    out = capsys.readouterr()
    assert out.out == ""
    assert out.err.startswith("configurazione non valida")
    assert expected in out.err
    assert "Value error" not in out.err


def test_check_config_missing_field(tmp_path: Path, capsys) -> None:
    cfg = tmp_path / "config.toml"
    cfg.write_text('[[locked_rules]]\nport = "22"\n')
    assert cli.main(["check-config", "--config", str(cfg)]) == 1
    assert "allowed_login: campo obbligatorio mancante" in capsys.readouterr().err


@pytest.mark.parametrize("content", [None, "allowed_login = ", b"\xff\xfe"])
def test_check_config_unreadable(tmp_path: Path, capsys, content) -> None:
    cfg = tmp_path / "config.toml"
    if isinstance(content, str):
        cfg.write_text(content)
    elif isinstance(content, bytes):
        cfg.write_bytes(content)
    assert cli.main(["check-config", "--config", str(cfg)]) == 1
    err = capsys.readouterr().err
    assert err.startswith("configurazione non leggibile") or err.startswith(
        "configurazione non valida"
    )


def _serve_with(tmp_path: Path, monkeypatch, example_config_path: Path, run) -> Path:
    """cmd_serve con il vero socket Unix e un server finto che esegue `run(path)`."""
    path = tmp_path / "agent.sock"
    monkeypatch.setattr(
        cli, "build_real_deps", lambda cfg, secrets: fake_mod.build_fake_deps(cfg, tmp_path / "d")
    )

    class Server:
        def run(self, sockets) -> None:
            assert stat.S_ISSOCK(path.lstat().st_mode)
            run(path)

    monkeypatch.setattr(cli, "make_server", lambda app, p: (Server(), cli.bind_unix_socket(p)))
    args = argparse.Namespace(config=example_config_path, fake=False, secrets=None, socket=path)
    try:
        cli.cmd_serve(args)
    except RuntimeError:
        pass
    return path


def test_serve_removes_its_socket_on_exit(tmp_path: Path, monkeypatch, example_config_path):
    path = _serve_with(tmp_path, monkeypatch, example_config_path, lambda p: None)
    assert not path.exists()


def test_serve_removes_its_socket_even_if_server_fails(
    tmp_path: Path, monkeypatch, example_config_path
):
    def boom(p: Path) -> None:
        raise RuntimeError("avvio fallito")

    path = _serve_with(tmp_path, monkeypatch, example_config_path, boom)
    assert not path.exists()


def test_serve_leaves_a_socket_that_is_not_ours(tmp_path: Path, monkeypatch, example_config_path):
    other: list[socket.socket] = []

    def replaced(p: Path) -> None:
        # un altro agente ha preso il percorso mentre questo si fermava
        p.unlink()
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.bind(str(p))
        other.append(s)

    path = _serve_with(tmp_path, monkeypatch, example_config_path, replaced)
    try:
        assert stat.S_ISSOCK(path.lstat().st_mode)
    finally:
        other[0].close()


def test_serve_process_removes_socket_on_sigterm(tmp_path: Path, example_config_path) -> None:
    # uvicorn, finito lo spegnimento, rilancia il SIGTERM ricevuto: il socket va tolto lo stesso
    path = tmp_path / "agent.sock"
    proc = subprocess.Popen(
        [sys.executable, "-m", "varda_agent.cli", "serve", "--fake"]
        + ["--config", str(example_config_path), "--socket", str(path)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        for _ in range(200):
            if path.exists():
                break
            time.sleep(0.05)
        assert stat.S_ISSOCK(path.lstat().st_mode)
        proc.send_signal(signal.SIGTERM)
        assert proc.wait(timeout=15) == 0
    finally:
        proc.kill()
    assert not path.exists()


def test_check_config_reports_library_error(
    tmp_path: Path, example_config_path: Path, capsys
) -> None:
    cfg = tmp_path / "config.toml"
    cfg.write_text(
        example_config_path.read_text().replace(
            'path = "/mnt/badhd/movies"\nqbit_category = "film"',
            'path = "/mnt/badhd/movies"\nqbit_category = "boh"',
            1,
        )
    )
    assert cli.main(["check-config", "--config", str(cfg)]) == 1
    err = capsys.readouterr().err
    assert "library.film: categoria qBittorrent sconosciuta" in err
    assert "Value error" not in err
