from pathlib import Path

import pytest

from pokedex_azioni.config import Config, LockedRule
from pokedex_azioni.runner import CommandTimeout, FakeRunner, RunResult, ToolMissing
from pokedex_azioni.system import read_system

FIXTURES = Path(__file__).parent / "fixtures"
VCGEN = ("vcgencmd", "get_throttled")


@pytest.fixture
def cfg() -> Config:
    return Config(allowed_login="fabio@example.com", locked_rules=[LockedRule(port="22")])


@pytest.fixture
def sys_root(tmp_path: Path) -> Path:
    thermal = tmp_path / "sys/class/thermal/thermal_zone0"
    thermal.mkdir(parents=True)
    (thermal / "temp").write_text("52312\n")
    proc = tmp_path / "proc"
    proc.mkdir()
    (proc / "uptime").write_text("12345.67 49000.12\n")
    (proc / "loadavg").write_text("0.15 0.30 0.45 1/200 12345\n")
    (tmp_path / "mnt/badhd").mkdir(parents=True)
    return tmp_path


def runner_with(fixture: str) -> FakeRunner:
    return FakeRunner({VCGEN: RunResult(0, (FIXTURES / fixture).read_text(), "")})


def mounted(_: Path) -> bool:
    return True


def test_decode_throttled_0x50000(cfg, sys_root):
    st = read_system(runner_with("throttled_0x50000.txt"), cfg, sys_root, is_mount=mounted)
    t = st.throttled
    assert t is not None and t.raw == "0x50000"
    assert t.undervoltage_since_boot and t.throttled_since_boot
    assert not t.freq_capped_since_boot and not t.soft_temp_limit_since_boot
    assert not (t.undervoltage_now or t.freq_capped_now or t.throttled_now or t.soft_temp_limit_now)


def test_decode_throttled_zero_all_false(cfg, sys_root):
    st = read_system(runner_with("throttled_0x0.txt"), cfg, sys_root, is_mount=mounted)
    t = st.throttled
    assert t is not None and t.raw == "0x0"
    assert not any(v for k, v in t.model_dump().items() if k != "raw")


def test_decode_throttled_now_bits(cfg, sys_root):
    r = FakeRunner({VCGEN: RunResult(0, "throttled=0x8005\n", "")})
    t = read_system(r, cfg, sys_root, is_mount=mounted).throttled
    assert t is not None
    assert t.undervoltage_now and t.throttled_now
    assert not t.freq_capped_now and not t.soft_temp_limit_now
    assert not t.undervoltage_since_boot


def test_soc_temp_from_millidegrees(cfg, sys_root):
    st = read_system(runner_with("throttled_0x0.txt"), cfg, sys_root, is_mount=mounted)
    assert st.soc_temp_c == 52.312


def test_uptime_load_hostname(cfg, sys_root, monkeypatch):
    monkeypatch.setattr("socket.gethostname", lambda: "badserver")
    st = read_system(runner_with("throttled_0x0.txt"), cfg, sys_root, is_mount=mounted)
    assert st.uptime_s == 12345
    assert st.load == (0.15, 0.30, 0.45)
    assert st.hostname == "badserver"


@pytest.mark.parametrize(
    "response",
    [ToolMissing("vcgencmd"), CommandTimeout("vcgencmd"), RunResult(1, "", "boom")],
)
def test_vcgencmd_failure_gives_none(cfg, sys_root, response):
    st = read_system(FakeRunner({VCGEN: response}), cfg, sys_root, is_mount=mounted)
    assert st.throttled is None


def test_vcgencmd_garbage_gives_none(cfg, sys_root):
    r = FakeRunner({VCGEN: RunResult(0, "boh\n", "")})
    assert read_system(r, cfg, sys_root, is_mount=mounted).throttled is None


def test_missing_thermal_gives_none(cfg, sys_root):
    (sys_root / "sys/class/thermal/thermal_zone0/temp").unlink()
    st = read_system(runner_with("throttled_0x0.txt"), cfg, sys_root, is_mount=mounted)
    assert st.soc_temp_c is None


def test_disk_usage_reported(cfg, sys_root):
    d = read_system(runner_with("throttled_0x0.txt"), cfg, sys_root, is_mount=mounted).disk
    assert d is not None
    assert d.path == "/mnt/badhd"
    assert d.total_bytes >= d.used_bytes > 0
    assert 0 <= d.used_pct <= 100


def test_disk_missing_mount_gives_none(cfg, sys_root):
    (sys_root / "mnt/badhd").rmdir()
    st = read_system(runner_with("throttled_0x0.txt"), cfg, sys_root, is_mount=mounted)
    assert st.disk is None


def test_unmounted_dir_gives_none(cfg, sys_root):
    st = read_system(runner_with("throttled_0x0.txt"), cfg, sys_root, is_mount=lambda p: False)
    assert st.disk is None


def test_used_pct_matches_df_with_reserved_blocks(cfg, sys_root):
    class Fake:
        f_blocks = 1000
        f_bfree = 100
        f_bavail = 50
        f_frsize = 4096

    d = read_system(
        runner_with("throttled_0x0.txt"), cfg, sys_root, is_mount=mounted, statvfs=lambda p: Fake()
    ).disk
    assert d is not None
    assert d.used_pct == 94.7
    assert d.free_bytes == 50 * 4096
    assert d.used_bytes == 900 * 4096
    assert d.total_bytes == 1000 * 4096
