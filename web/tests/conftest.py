from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from pokedex_web.app import create_app

LOGIN = "fabio@example.com"
SOCKET = "/run/pokedex-agent/agent.sock"
AUTH = {"Tailscale-User-Login": LOGIN, "Tailscale-User-Name": "Fabio"}
# Intestazioni di una richiesta POST fatta dal frontend servito da questa origine.
POST_OK = {**AUTH, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json"}

Handler = Callable[[httpx.Request], httpx.Response]


@dataclass
class FakeAgent:
    """Agente finto: registra le richieste ricevute e risponde con `handler`."""

    handler: Handler = lambda req: httpx.Response(200, json={"ok": True})  # noqa: E731
    requests: list[httpx.Request] = field(default_factory=list)

    def __call__(self, request: httpx.Request) -> httpx.Response:
        request.read()
        self.requests.append(request)
        return self.handler(request)


@pytest.fixture
def agent() -> FakeAgent:
    return FakeAgent()


@pytest.fixture
def static_dir(tmp_path: Path) -> Path:
    root = tmp_path / "static"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text("<!doctype html><title>BadServer</title>")
    (root / "assets" / "app.js").write_text("console.log('ok')")
    (tmp_path / "segreto.txt").write_text("fuori dalla cartella")
    return root


@pytest.fixture
def client(agent: FakeAgent, static_dir: Path) -> Iterator[TestClient]:
    app = create_app(LOGIN, SOCKET, static_dir, transport=httpx.MockTransport(agent))
    with TestClient(app) as c:
        yield c
