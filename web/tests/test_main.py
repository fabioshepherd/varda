from pathlib import Path

import pytest

from pokedex_web import __main__ as entry
from tests.conftest import LOGIN


def test_refuses_to_start_without_login(monkeypatch: pytest.MonkeyPatch) -> None:
    for env in ({}, {"POKEDEX_ALLOWED_LOGIN": ""}, {"POKEDEX_ALLOWED_LOGIN": "  "}):
        with pytest.raises(SystemExit) as exc:
            entry.settings_from_env(env)
        assert "POKEDEX_ALLOWED_LOGIN" in str(exc.value)


def test_defaults() -> None:
    s = entry.settings_from_env({"POKEDEX_ALLOWED_LOGIN": LOGIN})
    assert s == entry.Settings(
        allowed_login=LOGIN,
        agent_socket="/run/pokedex-agent/agent.sock",
        static_dir=None,
        host="127.0.0.1",
        port=8088,
    )


def test_overrides(tmp_path: Path) -> None:
    s = entry.settings_from_env(
        {
            "POKEDEX_ALLOWED_LOGIN": LOGIN,
            "POKEDEX_AGENT_SOCKET": str(tmp_path / "a.sock"),
            "POKEDEX_STATIC_DIR": str(tmp_path),
            "POKEDEX_HOST": "0.0.0.0",
            "POKEDEX_PORT": "8080",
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
        entry.settings_from_env({"POKEDEX_ALLOWED_LOGIN": LOGIN, "POKEDEX_PORT": "ottanta"})


def test_main_runs_uvicorn(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = []
    monkeypatch.setenv("POKEDEX_ALLOWED_LOGIN", LOGIN)
    monkeypatch.setattr(entry.uvicorn, "run", lambda app, **kw: calls.append((app, kw)))
    entry.main()
    [(app, kw)] = calls
    assert kw["host"] == "127.0.0.1"
    assert kw["port"] == 8088
    assert kw["server_header"] is False
