"""Passo 10 di install.sh (tailscale serve) con un `tailscale` finto nel PATH.

install.sh incluso con `source` non esegue nulla: si chiama solo `step_10`."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

INSTALL = Path(__file__).resolve().parents[1] / "install.sh"
OURS = "http://127.0.0.1:8088"
STATUS = json.dumps({"CertDomains": ["badserver.example.ts.net"]})

FAKE_TAILSCALE = """#!/usr/bin/env bash
echo "$*" >> "$TS_LOG"
case "$1 $2" in
  "serve status") cat "$TS_SERVE"; exit 0 ;;
  "status --json") cat "$TS_STATUS"; exit "${TS_STATUS_RC:-0}" ;;
esac
exit 0
"""


def run_step_10(tmp_path: Path, serve_json: str, status_rc: int = 0):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    ts = bin_dir / "tailscale"
    ts.write_text(FAKE_TAILSCALE)
    ts.chmod(0o755)
    prefix = tmp_path / "prefix"
    (prefix / "bin").mkdir(parents=True)
    (prefix / "bin" / "python").symlink_to(sys.executable)
    (tmp_path / "serve.json").write_text(serve_json)
    (tmp_path / "status.json").write_text(STATUS)
    log = tmp_path / "ts.log"
    log.touch()
    env = {
        **os.environ,
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "TS_LOG": str(log),
        "TS_SERVE": str(tmp_path / "serve.json"),
        "TS_STATUS": str(tmp_path / "status.json"),
        "TS_STATUS_RC": str(status_rc),
    }
    script = f'source "{INSTALL}"; PREFIX="{prefix}"; step_10'
    res = subprocess.run(
        ["bash", "-c", script], env=env, capture_output=True, text=True, timeout=30,
        stdin=subprocess.DEVNULL,
    )  # fmt: skip
    served = f"serve --bg --https=443 {OURS}" in log.read_text().splitlines()
    return res, served


def web(handlers: dict) -> dict:
    return {"badserver.example.ts.net:443": {"Handlers": handlers}}


# Stessa forma di `tailscale serve status --json` reale sulla Pi (13/12/2026), nome a parte.
OUR_CONFIG = {"TCP": {"443": {"HTTPS": True}}, "Web": web({"/": {"Proxy": OURS}})}


@pytest.mark.parametrize("serve_json", ["null", "null\n", "{}", ""])
def test_empty_serve_config_is_free(tmp_path: Path, serve_json: str) -> None:
    res, served = run_step_10(tmp_path, serve_json)
    assert res.returncode == 0, res.stderr
    assert served


def test_our_config_is_kept(tmp_path: Path) -> None:
    res, served = run_step_10(tmp_path, json.dumps(OUR_CONFIG))
    assert res.returncode == 0, res.stderr
    assert not served and "già attivo: https://badserver.example.ts.net" in res.stdout


def test_other_proxy_on_443_stops(tmp_path: Path) -> None:
    other = {"TCP": {"443": {"HTTPS": True}}, "Web": web({"/": {"Proxy": "http://127.0.0.1:3000"}})}
    res, served = run_step_10(tmp_path, json.dumps(other))
    assert res.returncode == 1 and not served
    assert "già usata per altro" in res.stderr


def test_foreground_session_on_443_is_in_use(tmp_path: Path) -> None:
    fg = {
        "Foreground": {
            "sess1": {"TCP": {"443": {"HTTPS": True}}, "Web": web({"/": {"Proxy": OURS}})}
        }
    }
    res, served = run_step_10(tmp_path, json.dumps(fg))
    assert res.returncode == 1 and not served
    assert "già usata per altro" in res.stderr and "Foreground" in res.stderr


def test_foreground_session_on_another_port_is_free(tmp_path: Path) -> None:
    fg = {"Foreground": {"sess1": {"TCP": {"8443": {"HTTPS": True}}}}}
    res, served = run_step_10(tmp_path, json.dumps(fg))
    assert res.returncode == 0, res.stderr
    assert served


def test_tailscale_status_failure_stops_before_serving(tmp_path: Path) -> None:
    res, served = run_step_10(tmp_path, "{}", status_rc=1)
    assert res.returncode == 1 and not served
    assert "tailscale status --json non riuscito" in res.stderr
