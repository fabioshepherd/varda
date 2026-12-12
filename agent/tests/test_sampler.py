from pathlib import Path

import pytest

from pokedex_agent import sampler
from pokedex_agent.db import Db
from pokedex_azioni.runner import FakeRunner, RunResult, ToolMissing
from pokedex_azioni.system import DiskUsage, SystemStatus

FIXTURES = Path(__file__).parent / "fixtures"
NOW = 1797069600
SMART = ["smartctl", "-A", "-j", "-n", "standby"]
SDA = [*SMART, "/dev/sda"]
SDA_SAT = [*SMART, "-d", "sat", "/dev/sda"]
MMC = [*SMART, "/dev/mmcblk0"]
MMC_SAT = [*SMART, "-d", "sat", "/dev/mmcblk0"]
ZRAM = [*SMART, "/dev/zram0"]
ZRAM_SAT = [*SMART, "-d", "sat", "/dev/zram0"]
ONLY_SDA = '{"blockdevices": [{"name": "sda", "type": "disk"}]}'


def _fx(name: str) -> str:
    return (FIXTURES / name).read_text()


@pytest.fixture
def db(tmp_path: Path) -> Db:
    return Db(tmp_path / "h.db")


def status(temp: float | None, free: int | None = 10) -> SystemStatus:
    disk = None
    if free is not None:
        disk = DiskUsage(path="/mnt/badhd", total_bytes=100, used_bytes=90, free_bytes=free,
                         used_pct=90.0)  # fmt: skip
    return SystemStatus(soc_temp_c=temp, throttled=None, uptime_s=1, load=(0, 0, 0), disk=disk,
                        hostname="badpi")  # fmt: skip


def test_sampler_records_soc_temp(db: Db) -> None:
    assert sampler.sample_soc_temp(db, lambda: status(51.5), NOW)
    assert not sampler.sample_soc_temp(db, lambda: status(None), NOW + 60)
    assert db.series("soc_temp", 0, NOW + 100, 60) == [(NOW, 51.5)]


def test_sampler_records_disk_free(db: Db) -> None:
    assert sampler.sample_disk_free(db, lambda: status(40, free=123), NOW)
    assert not sampler.sample_disk_free(db, lambda: status(40, free=None), NOW)
    assert db.series("disk_free_bytes", 0, NOW, 3600) == [(NOW // 3600 * 3600, 123.0)]


def test_sampler_skips_missing_smartctl(db: Db) -> None:
    runner = FakeRunner({
        tuple(sampler.LSBLK): RunResult(0, _fx("lsblk.json"), ""),
        tuple(SDA): ToolMissing("smartctl"),
    })  # fmt: skip
    assert sampler.sample_disk_temps(db, runner, NOW) == 0
    assert db.metrics() == []
    runner = FakeRunner({tuple(sampler.LSBLK): ToolMissing("lsblk")})
    assert sampler.sample_disk_temps(db, runner, NOW) == 0


def test_sampler_disk_temp_falls_back_to_sat(db: Db) -> None:
    unknown = RunResult(1, _fx("smartctl_mmcblk0.json"), "")
    runner = FakeRunner({
        tuple(sampler.LSBLK): RunResult(0, _fx("lsblk.json"), ""),
        tuple(SDA): RunResult(1, _fx("smartctl_sda_unknown.json"), ""),
        tuple(SDA_SAT): RunResult(0, _fx("smartctl_sda_sat.json"), ""),
        tuple(MMC): unknown, tuple(MMC_SAT): unknown,
        tuple(ZRAM): unknown, tuple(ZRAM_SAT): RunResult(2, "", ""),
    })  # fmt: skip
    assert sampler.sample_disk_temps(db, runner, NOW) == 1
    assert db.metrics() == ["disk_temp:sda"]
    assert db.series("disk_temp:sda", 0, NOW, 600)[0][1] == 37.0


def test_disk_names_validated_before_argv() -> None:
    out = '{"blockdevices": [{"name": "sda; rm", "type": "disk"}, {"name": "sr0", "type": "rom"}]}'
    runner = FakeRunner({tuple(sampler.LSBLK): RunResult(0, out, "")})
    assert sampler.list_disks(runner) == []


def test_prune_uses_retention(db: Db, example_config_path: Path) -> None:
    from pokedex_azioni.config import load_config

    db.add_sample("soc_temp", NOW - 91 * 86400, 1.0)
    db.add_sample("soc_temp", NOW, 2.0)
    assert sampler.prune(db, load_config(example_config_path), NOW) == 1


@pytest.mark.parametrize("first_rc", [1, 2])
def test_sampler_disk_in_standby_records_nothing(db: Db, caplog, first_rc: int) -> None:
    standby = RunResult(2, _fx("smartctl_sda_standby.json"), "")
    first = standby if first_rc == 2 else RunResult(1, _fx("smartctl_sda_unknown.json"), "")
    runner = FakeRunner({
        tuple(sampler.LSBLK): RunResult(0, ONLY_SDA, ""),
        tuple(SDA): first,
        tuple(SDA_SAT): standby,
    })  # fmt: skip
    with caplog.at_level("INFO"):
        assert sampler.sample_disk_temps(db, runner, NOW) == 0
    assert db.metrics() == []
    assert not [r for r in caplog.records if r.levelname in ("WARNING", "ERROR")]
    # in standby non si riprova: nessuna altra lettura che possa svegliare il disco
    smart_calls = [c for c in runner.calls if c[0] == "smartctl"]
    assert smart_calls == ([SDA] if first_rc == 2 else [SDA, SDA_SAT])


def test_standby_status_alone_counts_as_standby() -> None:
    assert sampler.is_standby(2, "") and sampler.is_standby(0, _fx("smartctl_sda_standby.json"))
    assert not sampler.is_standby(1, _fx("smartctl_sda_unknown.json"))
    assert not sampler.is_standby(0, _fx("smartctl_sda_sat.json"))
