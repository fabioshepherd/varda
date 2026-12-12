from pathlib import Path

import pytest
from pydantic import ValidationError

from pokedex_azioni.config import AGENT_BIN, load_config, load_secrets


def test_load_config_defaults_and_locked_rules(example_config_path: Path):
    cfg = load_config(example_config_path)
    assert cfg.allowed_login == "fabio@example.com"
    assert cfg.disk_warn_pct == 85
    assert cfg.fw_rollback_seconds == 120
    assert [r.port for r in cfg.locked_rules] == ["22", "22", "443"]
    assert cfg.locked_rules[2].proto == "tcp"
    assert cfg.locked_rules[2].interface == "tailscale0"
    assert cfg.qbit_categories == {"film": "/movies", "serie": "/tv"}
    assert cfg.state_dir == Path("/var/lib/pokedex-agent")
    assert "docker-ce" in cfg.docker_packages


def test_agent_bin_constant():
    assert AGENT_BIN == "/opt/pokedex-agent/bin/pokedex-agent"


def test_load_secrets_ignores_comments_and_quotes(tmp_path: Path):
    env = tmp_path / "env"
    env.write_text('# commento\n\nQBIT_USER=admin\nQBIT_PASS="a=b"\nOTHER=\'x\'\n')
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
