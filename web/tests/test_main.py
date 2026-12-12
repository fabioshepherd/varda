from pathlib import Path

import pytest

from tests.conftest import LOGIN
from varda_web import __main__ as entry


def test_refuses_to_start_without_login(monkeypatch: pytest.MonkeyPatch) -> None:
    for env in ({}, {"VARDA_ALLOWED_LOGIN": ""}, {"VARDA_ALLOWED_LOGIN": "  "}):
        with pytest.raises(SystemExit) as exc:
            entry.settings_from_env(env)
        assert "VARDA_ALLOWED_LOGIN" in str(exc.value)


def test_defaults() -> None:
    s = entry.settings_from_env({"VARDA_ALLOWED_LOGIN": LOGIN})
    assert s == entry.Settings(
        allowed_login=LOGIN,
        agent_socket="/run/varda-agent/agent.sock",
        static_dir=None,
        host="127.0.0.1",
        port=8088,
    )


def test_overrides(tmp_path: Path) -> None:
    s = entry.settings_from_env(
        {
            "VARDA_ALLOWED_LOGIN": LOGIN,
            "VARDA_AGENT_SOCKET": str(tmp_path / "a.sock"),
            "VARDA_STATIC_DIR": str(tmp_path),
            "VARDA_HOST": "0.0.0.0",
            "VARDA_PORT": "8080",
        }
    )
    assert (s.agent_socket, s.static_dir, s.host, s.port) == (
        str(tmp_path / "a.sock"),
        tmp_path,
        "0.0.0.0",
        8080,
    )


def test_bad_port_refused() -> None:
    with pytest.raises(SystemExit):
        entry.settings_from_env({"VARDA_ALLOWED_LOGIN": LOGIN, "VARDA_PORT": "ottanta"})


def test_main_runs_uvicorn(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = []
    monkeypatch.setenv("VARDA_ALLOWED_LOGIN", LOGIN)
    monkeypatch.setattr(entry.uvicorn, "run", lambda app, **kw: calls.append((app, kw)))
    entry.main()
    [(app, kw)] = calls
    assert kw["host"] == "127.0.0.1"
    assert kw["port"] == 8088
    assert kw["server_header"] is False
