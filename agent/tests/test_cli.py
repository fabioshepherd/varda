import argparse
import json
from pathlib import Path

import pytest

from pokedex_agent import cli
from pokedex_agent import fake as fake_mod

JOB = "pokedex-job-1797069600-ab12"


def result(state_dir: Path) -> dict:
    return json.loads((state_dir / "jobs" / f"{JOB}.result.json").read_text())


def recorder(rcs: dict | None = None):
    calls: list[list[str]] = []

    def run(argv: list[str]) -> int:
        calls.append(argv)
        return (rcs or {}).get(tuple(argv), 0)

    return calls, run


def test_run_apt_upgrade_writes_result(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("POKEDEX_JOB_ID", JOB)
    calls, run = recorder()
    assert cli.run_apt_upgrade(tmp_path, run) == 0
    assert calls == [cli.APT_UPDATE, cli.APT_UPGRADE]
    assert "--force-confold" in " ".join(cli.APT_UPGRADE)
    assert result(tmp_path)["rc"] == 0


def test_run_apt_upgrade_stops_when_update_fails(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("POKEDEX_JOB_ID", JOB)
    calls, run = recorder({tuple(cli.APT_UPDATE): 100})
    assert cli.run_apt_upgrade(tmp_path, run) == 100
    assert calls == [cli.APT_UPDATE]
    assert result(tmp_path)["rc"] == 100


def test_run_apt_upgrade_without_job_id(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("POKEDEX_JOB_ID", raising=False)
    _, run = recorder()
    assert cli.run_apt_upgrade(tmp_path, run) == 0
    assert not (tmp_path / "jobs").exists()


def test_run_compose_update_pull_then_up_and_stop_at_failure(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("POKEDEX_JOB_ID", JOB)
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
    monkeypatch.setenv("POKEDEX_JOB_ID", JOB)
    calls, run = recorder()
    assert cli.run_compose_update(tmp_path, [str(tmp_path), bad], run) == 2
    assert calls == []
    assert result(tmp_path)["rc"] == 2


def test_fw_revert_exit_code(tmp_path: Path, monkeypatch, example_config_path: Path) -> None:
    from pokedex_azioni import firewall
    from pokedex_azioni.models import ActionError

    cfg_path = tmp_path / "c.toml"
    cfg_path.write_text(
        example_config_path.read_text().replace("/var/lib/pokedex-agent", str(tmp_path))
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
    monkeypatch.setenv("POKEDEX_JOB_ID", JOB)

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

    class Sock:
        def close(self) -> None:
            pass

    monkeypatch.setattr(cli, "make_server", lambda app, path: (Server(), Sock()))
    args = argparse.Namespace(
        config=example_config_path, fake=fake, secrets=None, socket=str(tmp_path / "s")
    )
    assert cli.cmd_serve(args) == 0
    assert built == ([] if fake else ["real"])
    assert len(seeded) == (1 if fake else 0)
