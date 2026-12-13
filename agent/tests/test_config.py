from pathlib import Path

import pytest
from pydantic import ValidationError

from varda_azioni.config import AGENT_BIN, Config, LockedRule, load_config, load_secrets
from varda_azioni.models import ServiceLink


def test_load_config_defaults_and_locked_rules(example_config_path: Path):
    cfg = load_config(example_config_path)
    assert cfg.allowed_login == "fabio@example.com"
    assert cfg.disk_warn_pct == 85
    assert cfg.fw_rollback_seconds == 120
    assert cfg.mem_warn_pct == 90
    assert [r.port for r in cfg.locked_rules] == ["22", "22", "443"]
    assert cfg.locked_rules[2].proto == "tcp"
    assert cfg.locked_rules[2].interface == "tailscale0"
    assert cfg.qbit_categories == {"film": "/movies", "serie": "/tv"}
    assert cfg.state_dir == Path("/var/lib/varda-agent")
    assert "docker-ce" in cfg.docker_packages


def test_agent_bin_constant():
    assert AGENT_BIN == "/opt/varda-agent/bin/varda-agent"


def test_load_secrets_ignores_comments_and_quotes(tmp_path: Path):
    env = tmp_path / "env"
    env.write_text("# commento\n\nQBIT_USER=admin\nQBIT_PASS=\"a=b\"\nOTHER='x'\n")
    s = load_secrets(env)
    assert s.qbit_user == "admin"
    assert s.qbit_pass == "a=b"


def test_missing_locked_rules_fails(tmp_path: Path):
    cfg = tmp_path / "c.toml"
    cfg.write_text('allowed_login = "fabio@example.com"\n')
    with pytest.raises(ValidationError):
        load_config(cfg)
    cfg.write_text('allowed_login = "fabio@example.com"\nlocked_rules = []\n')
    with pytest.raises(ValidationError):
        load_config(cfg)


def test_unknown_key_fails(example_config_path: Path, tmp_path: Path):
    cfg = tmp_path / "c.toml"
    cfg.write_text(example_config_path.read_text() + "disk_warn_pc = 80\n")
    with pytest.raises(ValidationError):
        load_config(cfg)


def test_docker_packages_default_is_non_empty(tmp_path: Path):
    cfg = tmp_path / "c.toml"
    cfg.write_text('allowed_login = "x"\n[[locked_rules]]\nport = "22"\n')
    assert "docker-ce" in load_config(cfg).docker_packages


def test_load_secrets_missing_key_raises(tmp_path: Path):
    env = tmp_path / "env"
    env.write_text("QBIT_USER=admin\n")
    with pytest.raises(ValueError, match="QBIT_PASS"):
        load_secrets(env)


def minimal(tmp_path: Path, extra: str = "") -> Path:
    cfg = tmp_path / "c.toml"
    cfg.write_text(
        'allowed_login = "fabio@example.com"\n' + extra + '[[locked_rules]]\nport = "22"\n'
    )
    return cfg


def test_new_settings_defaults(tmp_path: Path):
    cfg = load_config(minimal(tmp_path))
    assert cfg.soc_temp_warn_c == 65.0
    assert cfg.qbit_container == "qbittorrent"
    assert cfg.qbit_category_labels == {}


def test_soc_warn_must_be_below_max(tmp_path: Path):
    with pytest.raises(ValidationError, match="soc_temp_warn_c"):
        load_config(minimal(tmp_path, "soc_temp_warn_c = 75.0\nsoc_temp_max_c = 75.0\n"))
    assert load_config(minimal(tmp_path, "soc_temp_warn_c = 60.0\n")).soc_temp_warn_c == 60.0


def test_disk_warn_must_be_below_crit(tmp_path: Path):
    for text in ("disk_warn_pct = 95\ndisk_crit_pct = 95\n", "disk_warn_pct = 96\n"):
        with pytest.raises(ValidationError, match="disk_warn_pct deve essere minore"):
            load_config(minimal(tmp_path, text))
    assert load_config(minimal(tmp_path, "disk_warn_pct = 90\n")).disk_warn_pct == 90


def test_mem_warn_pct_default_and_bounds(tmp_path: Path):
    assert load_config(minimal(tmp_path, "")).mem_warn_pct == 90
    assert load_config(minimal(tmp_path, "mem_warn_pct = 80\n")).mem_warn_pct == 80
    for pct in (49, 100):
        with pytest.raises(ValidationError, match="mem_warn_pct"):
            load_config(minimal(tmp_path, f"mem_warn_pct = {pct}\n"))


@pytest.mark.parametrize("seconds", [0, 29, 601, 3600])
def test_fw_rollback_seconds_bounded(tmp_path: Path, seconds: int):
    with pytest.raises(ValidationError, match="fw_rollback_seconds"):
        load_config(minimal(tmp_path, f"fw_rollback_seconds = {seconds}\n"))


@pytest.mark.parametrize("seconds", [30, 120, 600])
def test_fw_rollback_seconds_ok(tmp_path: Path, seconds: int):
    assert (
        load_config(minimal(tmp_path, f"fw_rollback_seconds = {seconds}\n")).fw_rollback_seconds
        == seconds
    )


@pytest.mark.parametrize("name", ["-x", "a b", "qbit;rm", "", "q/b", "ä"])
def test_qbit_container_name_validated(tmp_path: Path, name: str):
    with pytest.raises(ValidationError):
        load_config(minimal(tmp_path, f'qbit_container = "{name}"\n'))


def test_qbit_container_name_ok(tmp_path: Path):
    cfg = load_config(minimal(tmp_path, 'qbit_container = "qbit_torrent-1.2"\n'))
    assert cfg.qbit_container == "qbit_torrent-1.2"


def test_category_labels_only_for_known_categories(tmp_path: Path):
    extra = '[qbit_category_labels]\nmusica = "Musica"\n'
    with pytest.raises(ValidationError, match="musica"):
        load_config(minimal(tmp_path, extra))


@pytest.mark.parametrize("key", ["film hd", "", "a/b"])
def test_category_keys_validated(tmp_path: Path, key: str):
    with pytest.raises(ValidationError):
        load_config(minimal(tmp_path, f'[qbit_categories]\n"{key}" = "/x"\n'))


def make_cfg(**kw) -> Config:
    return Config(allowed_login="fabio@example.com", locked_rules=[LockedRule(port="22")], **kw)


def test_library_defaults_map_to_qbit_categories():
    cfg = make_cfg()
    assert cfg.library["film"].path == Path("/mnt/badhd/movies")
    assert cfg.library["serie"].path == Path("/mnt/badhd/tv")
    assert cfg.library["serie"].qbit_category == "serie"
    assert cfg.downloads_path == Path("/mnt/badhd/download")
    assert cfg.services == []
    assert (cfg.recode_reduction, cfg.recode_floor_1080p_mbps, cfg.recode_min_saving) == (
        0.65,
        2.0,
        0.10,
    )


def test_library_rejects_unknown_qbit_category():
    with pytest.raises(ValueError, match="library.film: categoria qBittorrent sconosciuta"):
        make_cfg(library={"film": {"path": "/mnt/badhd/movies", "qbit_category": "boh"}})


def test_library_rejects_relative_path():
    with pytest.raises(ValueError, match="deve essere assoluto"):
        make_cfg(library={"film": {"path": "movies"}})


def test_library_rejects_nested_sections():
    with pytest.raises(ValueError, match="sezioni annidate"):
        make_cfg(library={"a": {"path": "/mnt/x"}, "b": {"path": "/mnt/x/sub"}})
    with pytest.raises(ValueError, match="sezioni annidate"):
        make_cfg(library={"a": {"path": "/mnt/x"}, "b": {"path": "/mnt/x/"}})


def test_library_rejects_bad_key():
    with pytest.raises(ValueError, match="chiavi non ammesse"):
        make_cfg(library={"a/b": {"path": "/mnt/x"}})


def test_service_url_must_be_http():
    with pytest.raises(ValueError):
        ServiceLink(name="x", url="file:///etc/passwd")
    with pytest.raises(ValueError):
        ServiceLink(name="x", url="javascript:alert(1)")
    assert ServiceLink(name="x", url="http://badpi.example:8096").url == "http://badpi.example:8096"


def test_service_container_and_name_validated():
    with pytest.raises(ValueError):
        ServiceLink(name="x", url="http://badpi.example", container="-rm")
    with pytest.raises(ValueError):
        ServiceLink(name="", url="http://badpi.example")
    with pytest.raises(ValueError):
        ServiceLink(name="x" * 41, url="http://badpi.example")


@pytest.mark.parametrize(
    "field,value",
    [
        ("recode_reduction", 1.0),
        ("recode_reduction", 0),
        ("recode_floor_1080p_mbps", 0),
        ("recode_min_saving", 1.0),
        ("recode_min_saving", -0.1),
    ],
)
def test_recode_bounds(field, value):
    with pytest.raises(ValueError):
        make_cfg(**{field: value})
