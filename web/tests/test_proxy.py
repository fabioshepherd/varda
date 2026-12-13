import shutil
import tempfile
import threading
import time
from pathlib import Path

import httpx
import pytest
import uvicorn
from fastapi.testclient import TestClient
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from tests.conftest import AUTH, LOGIN, POST_OK, SOCKET, FakeAgent
from varda_web.app import create_app
from varda_web.proxy import GET_TIMEOUT, MAX_BODY, POST_TIMEOUT, agent_path

NOT_FOUND = {"detail": "non trovato"}
JOB_ID = "varda-job-1765540000-ab12"

GETS = ["/overview", "/history", "/history/disk:/mnt/badhd", "/audit", f"/jobs/{JOB_ID}"]
POSTS = [
    "/actions/magnet",
    "/actions/apt-upgrade",
    "/actions/images-update",
    "/actions/container-restart",
    "/actions/container",
    "/actions/project",
    "/actions/reboot",
    "/actions/firewall/preview",
    "/actions/firewall/apply",
    "/actions/firewall/confirm",
    "/actions/firewall/revert",
    "/actions/firewall/ack-error",
    "/actions/library/preview",
    "/actions/library/delete",
]


def test_route_table() -> None:
    for path in ["/overview", "/history", "/audit", f"/jobs/{JOB_ID}", "/history/cpu_temp"]:
        assert agent_path("GET", path) == path
    for path in POSTS:
        assert agent_path("POST", path) == path
        assert agent_path("GET", path) is None
    for path in ["/overview", "/history", "/audit"]:
        assert agent_path("POST", path) is None
        assert agent_path("DELETE", path) is None
    assert agent_path("GET", "/history/") is None
    assert agent_path("GET", "/jobs/" + "a" * 65) is None
    assert agent_path("GET", "/jobs/abc\n") is None
    assert agent_path("GET", "/overview/") is None


def test_library_recode_is_forwarded_only_as_get() -> None:
    assert agent_path("GET", "/library/recode") == "/library/recode"
    assert agent_path("POST", "/library/recode") is None
    assert agent_path("GET", "/library/recode/") is None
    assert agent_path("GET", "/library") == "/library"


def test_firewall_revert_is_forwarded_only_as_post(client: TestClient, agent: FakeAgent) -> None:
    assert agent_path("POST", "/actions/firewall/revert") == "/actions/firewall/revert"
    assert agent_path("GET", "/actions/firewall/revert") is None
    assert agent_path("POST", "/actions/firewall/revert/") is None
    r = client.post("/api/actions/firewall/revert", headers=POST_OK, json={})
    assert r.status_code == 200
    assert agent.requests[-1].url.path == "/actions/firewall/revert"
    r = client.get("/api/actions/firewall/revert", headers=AUTH)
    assert r.status_code == 404
    assert len(agent.requests) == 1


def test_firewall_ack_error_is_forwarded_only_as_post(client: TestClient, agent: FakeAgent) -> None:
    assert agent_path("POST", "/actions/firewall/ack-error") == "/actions/firewall/ack-error"
    assert agent_path("GET", "/actions/firewall/ack-error") is None
    assert agent_path("POST", "/actions/firewall/ack-error/") is None
    assert agent_path("POST", "/actions/firewall/ack") is None
    r = client.post("/api/actions/firewall/ack-error", headers=POST_OK, json={})
    assert r.status_code == 200
    assert agent.requests[-1].url.path == "/actions/firewall/ack-error"
    r = client.post("/api/actions/firewall/ack-error", headers=AUTH, json={})  # senza same-origin
    assert r.status_code == 403
    r = client.get("/api/actions/firewall/ack-error", headers=AUTH)
    assert r.status_code == 404
    assert len(agent.requests) == 1


def test_every_listed_get_is_forwarded(client: TestClient, agent: FakeAgent) -> None:
    for path in ["/overview", "/history", "/history/cpu_temp", "/audit", f"/jobs/{JOB_ID}"]:
        r = client.get("/api" + path, headers=AUTH)
        assert r.status_code == 200, path
        assert agent.requests[-1].method == "GET"
        assert agent.requests[-1].url.path == path
    assert len(agent.requests) == 5


def test_every_listed_post_is_forwarded(client: TestClient, agent: FakeAgent) -> None:
    for path in POSTS:
        r = client.post("/api" + path, headers=POST_OK, json={})
        assert r.status_code == 200, path
        assert agent.requests[-1].method == "POST"
        assert agent.requests[-1].url.path == path
        assert agent.requests[-1].content == b"{}"
    assert len(agent.requests) == len(POSTS)


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/api"),
        ("GET", "/api/"),
        ("GET", "/api/docs"),
        ("GET", "/api/openapi.json"),
        ("GET", "/api/actions/reboot"),
        ("GET", "/api/overview/"),
        ("GET", "/api/jobs"),
        ("POST", "/api/overview"),
        ("POST", "/api/actions/shutdown"),
        ("DELETE", "/api/audit"),
        ("PUT", "/api/actions/reboot"),
        ("PATCH", "/api/actions/reboot"),
        ("PROPFIND", "/api/overview"),
    ],
)
def test_unlisted_route_404_without_agent_call(
    client: TestClient, agent: FakeAgent, method: str, path: str
) -> None:
    headers = AUTH if method == "GET" else POST_OK
    r = client.request(method, path, headers=headers, content=b"{}" if method != "GET" else None)
    assert r.status_code == 404
    assert r.json() == NOT_FOUND
    assert "text/html" not in r.headers["content-type"]
    assert agent.requests == []


@pytest.mark.parametrize(
    "path",
    [
        "/api/jobs/..%2Fx",
        "/api/jobs/..%2F..%2Foverview",
        "/api/history/..%2Faudit",
        "/api/jobs/%2E%2E",
        "/api/jobs/ABC",
        "/api/jobs/abc%0A",
        "/api/jobs/a%20b",
        "/api/history/" + "a" * 65,
    ],
)
def test_path_param_regex_rejects_traversal(
    client: TestClient, agent: FakeAgent, path: str
) -> None:
    r = client.get(path, headers=AUTH)
    assert r.status_code == 404
    assert r.json() == NOT_FOUND
    assert agent.requests == []


def test_query_string_forwarded_as_is(client: TestClient, agent: FakeAgent) -> None:
    client.get("/api/history/cpu_temp?range=7d", headers=AUTH)
    client.get("/api/audit?limit=20", headers=AUTH)
    client.get("/api/history/cpu_temp?range=7d%26x&a=%2F", headers=AUTH)
    assert [r.url.query for r in agent.requests] == [
        b"range=7d",
        b"limit=20",
        b"range=7d%26x&a=%2F",
    ]


def test_new_container_routes_are_forwarded_with_exact_methods(
    client: TestClient, agent: FakeAgent
) -> None:
    for path in ("/actions/container", "/actions/project"):
        assert agent_path("POST", path) == path
        assert agent_path("GET", path) is None
    assert agent_path("GET", "/containers/logs") == "/containers/logs"
    assert agent_path("POST", "/containers/logs") is None


def test_logs_query_is_forwarded(client: TestClient, agent: FakeAgent) -> None:
    client.get("/api/containers/logs?name=emby&lines=100", headers=AUTH)
    assert agent.requests[-1].url.path == "/containers/logs"
    assert agent.requests[-1].url.query == b"name=emby&lines=100"


def test_tailscale_headers_not_forwarded(client: TestClient, agent: FakeAgent) -> None:
    headers = {
        **POST_OK,
        "Tailscale-User-Profile-Pic": "https://example.com/p.png",
        "Cookie": "sessione=1",
        "Authorization": "Bearer abc",
        "Origin": "https://testserver",
        "Accept": "application/json",
        "Connection": "keep-alive, X-Segreto",
        "X-Segreto": "1",
        "X-Forwarded-For": "100.64.0.2",
    }
    client.post("/api/actions/reboot", headers=headers, json={})
    client.get("/api/overview", headers={k: v for k, v in headers.items() if k != "Content-Type"})
    for req in agent.requests:
        names = {k.lower() for k in req.headers}
        assert not {n for n in names if n.startswith("tailscale-")}
        assert not names & {"cookie", "authorization", "origin", "sec-fetch-site", "x-segreto"}
        assert "x-forwarded-for" not in names
        assert req.headers.get("connection") == "keep-alive"  # di httpx, non del browser
        assert req.url.raw_path in (b"/actions/reboot", b"/overview")
        assert req.headers["accept"] == "application/json"
    assert agent.requests[0].headers["content-type"] == "application/json"


def test_agent_status_and_body_pass_through(client: TestClient, agent: FakeAgent) -> None:
    agent.handler = lambda req: httpx.Response(
        409,
        json={"detail": "c'è già una modifica del firewall in attesa"},
        headers={"Set-Cookie": "x=1", "Connection": "close", "X-Interno": "1"},
    )
    r = client.post("/api/actions/firewall/apply", headers=POST_OK, json={"action": "allow"})
    assert r.status_code == 409
    assert r.json() == {"detail": "c'è già una modifica del firewall in attesa"}
    assert r.headers["content-type"] == "application/json"
    assert r.headers["cache-control"] == "no-store"
    assert "set-cookie" not in r.headers
    assert "x-interno" not in r.headers


@pytest.mark.parametrize("status", [400, 404, 503])
def test_agent_errors_pass_through(client: TestClient, agent: FakeAgent, status: int) -> None:
    agent.handler = lambda req: httpx.Response(status, json={"detail": "errore dell'agente"})
    r = client.get("/api/audit?limit=0", headers=AUTH)
    assert r.status_code == status
    assert r.json() == {"detail": "errore dell'agente"}


def test_body_too_large_413(client: TestClient, agent: FakeAgent) -> None:
    big = b'{"x":"' + b"a" * MAX_BODY + b'"}'
    r = client.post("/api/actions/magnet", headers=POST_OK, content=big)
    assert r.status_code == 413
    assert r.json() == {"detail": "corpo della richiesta troppo grande"}

    def chunks():
        yield big

    r = client.post("/api/actions/magnet", headers=POST_OK, content=chunks())
    assert r.status_code == 413
    assert agent.requests == []


def test_body_at_limit_is_forwarded(client: TestClient, agent: FakeAgent) -> None:
    body = b'{"x":"' + b"a" * (MAX_BODY - 8) + b'"}'
    assert len(body) == MAX_BODY
    r = client.post("/api/actions/magnet", headers=POST_OK, content=body)
    assert r.status_code == 200
    assert agent.requests[0].content == body


def test_timeouts(client: TestClient, agent: FakeAgent) -> None:
    client.get("/api/overview", headers=AUTH)
    client.post("/api/actions/reboot", headers=POST_OK, json={})
    get_t, post_t = (r.extensions["timeout"] for r in agent.requests)
    assert get_t["read"] == GET_TIMEOUT == 15
    assert post_t["read"] == POST_TIMEOUT == 100


def _raising(exc: Exception):
    def handler(req: httpx.Request) -> httpx.Response:
        raise exc

    return handler


def test_agent_down_502(client: TestClient, agent: FakeAgent) -> None:
    agent.handler = _raising(httpx.ConnectError("socket assente"))
    r = client.get("/api/overview", headers=AUTH)
    assert r.status_code == 502
    assert r.json() == {"detail": "agente non raggiungibile"}
    agent.handler = _raising(httpx.RemoteProtocolError("connessione chiusa"))
    r = client.post("/api/actions/reboot", headers=POST_OK, json={})
    assert r.status_code == 502
    assert r.json() == {"detail": "agente non raggiungibile"}


def test_agent_timeout_504(client: TestClient, agent: FakeAgent) -> None:
    agent.handler = _raising(httpx.ReadTimeout("lento"))
    r = client.post("/api/actions/apt-upgrade", headers=POST_OK, json={})
    assert r.status_code == 504
    assert r.json() == {"detail": "l'agente non ha risposto in tempo"}


def test_static_fallback_to_index(client: TestClient, agent: FakeAgent) -> None:
    for path in ("/", "/firewall", "/storico/cpu", "/index.html", "/assets/manca.js"):
        r = client.get(path, headers=AUTH)
        assert r.status_code == 200, path
        assert r.text == "<!doctype html><title>BadServer</title>"
        assert r.headers["cache-control"] == "no-store"
        assert r.headers["content-type"].startswith("text/html")
    r = client.get("/assets/app.js", headers=AUTH)
    assert r.status_code == 200
    assert r.text == "console.log('ok')"
    assert "no-store" not in r.headers.get("cache-control", "")
    assert agent.requests == []


def test_static_never_escapes_dir(client: TestClient) -> None:
    for path in ("/..%2Fsegreto.txt", "/assets/..%2F..%2Fsegreto.txt", "/%2E%2E/segreto.txt"):
        r = client.get(path, headers=AUTH)
        assert "fuori dalla cartella" not in r.text, path


def test_static_null_byte_is_404(client: TestClient) -> None:
    """Path con un byte nullo: `resolve()` solleva ValueError; risposta 404, mai 500."""
    for path in ("/%00", "/assets/app.js%00.txt", "/a%00b/c"):
        r = client.get(path, headers=AUTH)
        assert r.status_code == 404, path
        assert r.json() == NOT_FOUND


def test_static_only_get(client: TestClient) -> None:
    r = client.post("/firewall", headers=POST_OK, json={})
    assert r.status_code == 404
    assert r.json() == NOT_FOUND


def test_head_on_static(client: TestClient) -> None:
    r = client.head("/", headers=AUTH)
    assert r.status_code == 200
    assert r.content == b""


def test_without_static_dir_404(agent: FakeAgent) -> None:
    app = create_app(LOGIN, SOCKET, None, transport=httpx.MockTransport(agent))
    with TestClient(app) as c:
        for path in ("/", "/docs", "/openapi.json", "/redoc"):
            r = c.get(path, headers=AUTH)
            assert r.status_code == 404, path
            assert r.json() == NOT_FOUND


def test_missing_index_404(agent: FakeAgent, tmp_path: Path) -> None:
    app = create_app(LOGIN, SOCKET, tmp_path, transport=httpx.MockTransport(agent))
    with TestClient(app) as c:
        r = c.get("/firewall", headers=AUTH)
    assert r.status_code == 404
    assert r.json() == NOT_FOUND


def test_forwards_over_real_unix_socket() -> None:
    """Inoltro vero sul socket Unix (trasporto predefinito) verso un piccolo server uvicorn."""

    async def echo(request: Request) -> JSONResponse:
        return JSONResponse(
            {
                "path": request.url.path,
                "query": request.url.query,
                "body": (await request.body()).decode(),
            },
            status_code=409,
        )

    sock_dir = tempfile.mkdtemp(prefix="pkw")  # percorso corto: limite dei socket Unix
    sock = f"{sock_dir}/agent.sock"
    server = uvicorn.Server(
        uvicorn.Config(
            Starlette(routes=[Route("/{p:path}", echo, methods=["GET", "POST"])]),
            uds=sock,
            log_level="warning",
        )
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    try:
        for _ in range(200):
            if server.started:
                break
            time.sleep(0.01)
        assert server.started
        with TestClient(create_app(LOGIN, sock, None)) as c:
            r = c.get(f"/api/jobs/{JOB_ID}?x=1", headers=AUTH)
            assert r.status_code == 409
            assert r.json() == {"path": f"/jobs/{JOB_ID}", "query": "x=1", "body": ""}
            r = c.post("/api/actions/firewall/preview", headers=POST_OK, json={"port": "80"})
            assert r.json()["body"] == '{"port":"80"}'
    finally:
        server.should_exit = True
        thread.join(5)
        shutil.rmtree(sock_dir, ignore_errors=True)
