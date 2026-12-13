"""Passi 5 (ffmpeg, `apt-get` finto) e 11 (tailscale serve, `tailscale` finto) di install.sh.

install.sh incluso con `source` non esegue nulla: si chiama solo `step_N`."""

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

BASH = shutil.which("bash") or "/bin/bash"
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


def run_step_11(tmp_path: Path, serve_json: str, status_rc: int = 0):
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
    script = f'source "{INSTALL}"; PREFIX="{prefix}"; step_11'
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
    res, served = run_step_11(tmp_path, serve_json)
    assert res.returncode == 0, res.stderr
    assert served


def test_our_config_is_kept(tmp_path: Path) -> None:
    res, served = run_step_11(tmp_path, json.dumps(OUR_CONFIG))
    assert res.returncode == 0, res.stderr
    assert not served and "già attivo: https://badserver.example.ts.net" in res.stdout


def test_other_proxy_on_443_stops(tmp_path: Path) -> None:
    other = {"TCP": {"443": {"HTTPS": True}}, "Web": web({"/": {"Proxy": "http://127.0.0.1:3000"}})}
    res, served = run_step_11(tmp_path, json.dumps(other))
    assert res.returncode == 1 and not served
    assert "già usata per altro" in res.stderr


def test_foreground_session_on_443_is_in_use(tmp_path: Path) -> None:
    fg = {
        "Foreground": {
            "sess1": {"TCP": {"443": {"HTTPS": True}}, "Web": web({"/": {"Proxy": OURS}})}
        }
    }
    res, served = run_step_11(tmp_path, json.dumps(fg))
    assert res.returncode == 1 and not served
    assert "già usata per altro" in res.stderr and "Foreground" in res.stderr


def test_foreground_session_on_another_port_is_free(tmp_path: Path) -> None:
    fg = {"Foreground": {"sess1": {"TCP": {"8443": {"HTTPS": True}}}}}
    res, served = run_step_11(tmp_path, json.dumps(fg))
    assert res.returncode == 0, res.stderr
    assert served


def test_tailscale_status_failure_stops_before_serving(tmp_path: Path) -> None:
    res, served = run_step_11(tmp_path, "{}", status_rc=1)
    assert res.returncode == 1 and not served
    assert "tailscale status --json non riuscito" in res.stderr


FAKE_APT = """#!%BASH%
echo "$DEBIAN_FRONTEND $*" >> "$APT_LOG"
exit "${APT_RC:-0}"
"""


def run_step_5(tmp_path: Path, *, with_ffprobe: bool, apt_rc: int = 0):
    """Passo 5 con PATH ristretto: solo i finti `apt-get` e (se serve) `ffprobe`."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    apt = bin_dir / "apt-get"
    apt.write_text(FAKE_APT.replace("%BASH%", BASH))
    apt.chmod(0o755)
    (bin_dir / "dirname").symlink_to(shutil.which("dirname"))  # lo usa l'intestazione di install.sh
    if with_ffprobe:
        ff = bin_dir / "ffprobe"
        ff.write_text(f"#!{BASH}\nexit 0\n")
        ff.chmod(0o755)
    log = tmp_path / "apt.log"
    log.touch()
    env = {
        **os.environ,
        "PATH": str(bin_dir),  # niente /usr/bin: un ffprobe vero non deve contare
        "APT_LOG": str(log),
        "APT_RC": str(apt_rc),
    }
    res = subprocess.run(
        [BASH, "-c", f'source "{INSTALL}"; step_5'],
        env=env, capture_output=True, text=True, timeout=30, stdin=subprocess.DEVNULL,
    )  # fmt: skip
    return res, log.read_text().splitlines()


def test_ffmpeg_step_skips_when_ffprobe_present(tmp_path: Path) -> None:
    res, apt_calls = run_step_5(tmp_path, with_ffprobe=True)
    assert res.returncode == 0, res.stderr
    assert apt_calls == []


def test_ffmpeg_step_installs_when_missing(tmp_path: Path) -> None:
    res, apt_calls = run_step_5(tmp_path, with_ffprobe=False)
    assert res.returncode == 0, res.stderr
    assert apt_calls == [
        "noninteractive install -y --no-install-recommends -o DPkg::Lock::Timeout=300 ffmpeg"
    ]


def test_ffmpeg_step_failure_suggests_apt_update(tmp_path: Path) -> None:
    res, _ = run_step_5(tmp_path, with_ffprobe=False, apt_rc=100)
    assert res.returncode != 0
    assert "apt-get update" in res.stderr
