from pathlib import Path

import pytest

from pokedex_azioni.config import Config, LockedRule
from pokedex_azioni.runner import FakeRunner, RunResult
from pokedex_azioni.updates import APT_SIM, APT_UPDATE, refresh_apt

FIXTURES = Path(__file__).parent / "fixtures"
NOW = 1_800_000_000


@pytest.fixture
def cfg() -> Config:
    return Config(allowed_login="fabio@example.com", locked_rules=[LockedRule(port="22")])


def _runner(sim: str, update_rc: int = 0) -> FakeRunner:
    return FakeRunner(
        {
            tuple(APT_UPDATE): RunResult(update_rc, "", "E: boom" if update_rc else ""),
            tuple(APT_SIM): RunResult(0, sim, ""),
        }
    )


def test_parse_apt_sim_and_flag_docker(cfg):
    runner = _runner((FIXTURES / "apt_sim.txt").read_text())
    status = refresh_apt(runner, cfg, lambda: NOW)
    assert status.checked_at == NOW
    by_name = {p.name: p for p in status.packages}
    assert list(by_name) == ["libc6", "docker-ce", "newpkg", "raspi-firmware"]
    assert by_name["libc6"].current == "2.36-9"
    assert by_name["libc6"].candidate == "2.36-9+deb12u1"
    assert by_name["newpkg"].current is None
    assert by_name["newpkg"].candidate == "1.0"
    assert by_name["raspi-firmware"].candidate == "1:1.20230405-2"
    assert status.touches_docker == ["docker-ce"]
    assert runner.calls == [APT_UPDATE, APT_SIM]


def test_no_updates(cfg):
    status = refresh_apt(_runner("0 upgraded, 0 newly installed, 0 to remove.\n"), cfg, lambda: NOW)
    assert status.packages == []
    assert status.touches_docker == []


def test_apt_update_failure_raises(cfg):
    with pytest.raises(RuntimeError, match="apt-get update"):
        refresh_apt(_runner("", update_rc=100), cfg, lambda: NOW)


def test_apt_simulation_failure_raises(cfg):
    runner = FakeRunner(
        {
            tuple(APT_UPDATE): RunResult(0, "", ""),
            tuple(APT_SIM): RunResult(100, "", "E: lock"),
        }
    )
    with pytest.raises(RuntimeError, match="apt-get -s"):
        refresh_apt(runner, cfg, lambda: NOW)


def test_apt_waits_for_dpkg_lock():
    lock = ["-o", "DPkg::Lock::Timeout=300"]
    for argv in (APT_UPDATE, APT_SIM):
        assert any(argv[i : i + 2] == lock for i in range(len(argv) - 1)), argv
    assert APT_UPDATE[:2] == ["apt-get", "update"] and APT_SIM[-1] == "upgrade"
