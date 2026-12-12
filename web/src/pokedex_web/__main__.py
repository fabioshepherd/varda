"""Avvio: `python -m pokedex_web` o `pokedex-web`. Configurazione solo da variabili d'ambiente."""

import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

import uvicorn

from pokedex_web.app import create_app

DEFAULT_SOCKET = "/run/pokedex-agent/agent.sock"


@dataclass(frozen=True)
class Settings:
    allowed_login: str
    agent_socket: str
    static_dir: Path | None
    host: str
    port: int


def settings_from_env(env: Mapping[str, str]) -> Settings:
    login = env.get("POKEDEX_ALLOWED_LOGIN", "").strip()
    if not login:
        raise SystemExit("POKEDEX_ALLOWED_LOGIN non impostato: avvio rifiutato")
    port = env.get("POKEDEX_PORT", "8088")
    if not (port.isascii() and port.isdigit() and 0 < int(port) < 65536):
        raise SystemExit(f"POKEDEX_PORT non valida: {port!r}")
    static = env.get("POKEDEX_STATIC_DIR", "")
    return Settings(
        allowed_login=login,
        agent_socket=env.get("POKEDEX_AGENT_SOCKET") or DEFAULT_SOCKET,
        static_dir=Path(static) if static else None,
        host=env.get("POKEDEX_HOST") or "127.0.0.1",
        port=int(port),
    )


def main() -> None:
    s = settings_from_env(os.environ)
    app = create_app(s.allowed_login, s.agent_socket, s.static_dir)
    uvicorn.run(app, host=s.host, port=s.port, server_header=False, proxy_headers=False)


if __name__ == "__main__":
    main()
