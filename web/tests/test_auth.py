import httpx
import pytest
from fastapi.testclient import TestClient

from pokedex_web.app import create_app
from pokedex_web.auth import login_allowed
from tests.conftest import AUTH, LOGIN, POST_OK, SOCKET, FakeAgent

DENIED = {"detail": "accesso non consentito"}


def test_missing_header_403(client: TestClient, agent: FakeAgent) -> None:
    for path in ("/api/overview", "/api/me", "/", "/assets/app.js"):
        r = client.get(path)
        assert r.status_code == 403, path
        assert r.json() == DENIED
    assert agent.requests == []


def test_wrong_login_403(client: TestClient, agent: FakeAgent) -> None:
    for login in ("mario@example.com", "Fabio@example.com", "fabio@example.com.evil", "", "fabio"):
        r = client.get("/api/overview", headers={"Tailscale-User-Login": login})
        assert r.status_code == 403, login
        assert r.json() == DENIED
    assert agent.requests == []


def test_duplicate_login_header_403(client: TestClient, agent: FakeAgent) -> None:
    headers = [("Tailscale-User-Login", LOGIN), ("Tailscale-User-Login", "mario@example.com")]
    r = client.get("/api/overview", headers=headers)
    assert r.status_code == 403
    assert agent.requests == []


def test_login_domain_case_insensitive() -> None:
    assert login_allowed("fabio@EXAMPLE.com", LOGIN)
    assert login_allowed("fabio@example.com", "fabio@Example.COM")
    assert not login_allowed("FABIO@example.com", LOGIN)
    assert not login_allowed("fabio@example.org", LOGIN)
    assert not login_allowed("fabio@example.com@example.com", LOGIN)


def test_allowed_login_passes(client: TestClient, agent: FakeAgent) -> None:
    r = client.get("/api/overview", headers={"Tailscale-User-Login": "fabio@EXAMPLE.COM"})
    assert r.status_code == 200
    assert r.json() == {"ok": True}
    assert len(agent.requests) == 1


def test_me(client: TestClient, agent: FakeAgent) -> None:
    r = client.get("/api/me", headers=AUTH)
    assert r.status_code == 200
    assert r.json() == {"login": LOGIN, "name": "Fabio"}
    assert agent.requests == []


def test_me_decodes_encoded_name_and_allows_missing(client: TestClient) -> None:
    r = client.get(
        "/api/me",
        headers={"Tailscale-User-Login": LOGIN, "Tailscale-User-Name": "=?utf-8?q?Fabio_N=C3=A8?="},
    )
    assert r.json() == {"login": LOGIN, "name": "Fabio Nè"}
    r = client.get("/api/me", headers={"Tailscale-User-Login": LOGIN})
    assert r.json() == {"login": LOGIN, "name": None}


@pytest.mark.parametrize("site", ["cross-site", "same-site", "none"])
def test_post_cross_site_403(client: TestClient, agent: FakeAgent, site: str) -> None:
    headers = {**POST_OK, "Sec-Fetch-Site": site, "Origin": "https://testserver"}
    r = client.post("/api/actions/reboot", headers=headers, json={})
    assert r.status_code == 403
    assert r.json() == DENIED
    assert agent.requests == []


def test_post_without_sec_fetch_and_origin_403(client: TestClient, agent: FakeAgent) -> None:
    headers = {k: v for k, v in POST_OK.items() if k != "Sec-Fetch-Site"}
    r = client.post("/api/actions/reboot", headers=headers, json={})
    assert r.status_code == 403
    assert agent.requests == []


@pytest.mark.parametrize(
    "origin", ["https://evil.example.com", "http://testserver", "https://testserver:8443", "null"]
)
def test_post_wrong_origin_403(client: TestClient, agent: FakeAgent, origin: str) -> None:
    headers = {k: v for k, v in POST_OK.items() if k != "Sec-Fetch-Site"}
    r = client.post("/api/actions/reboot", headers={**headers, "Origin": origin}, json={})
    assert r.status_code == 403
    assert agent.requests == []


def test_post_origin_equal_to_host_ok(client: TestClient, agent: FakeAgent) -> None:
    headers = {k: v for k, v in POST_OK.items() if k != "Sec-Fetch-Site"}
    r = client.post("/api/actions/reboot", headers={**headers, "Origin": "https://testserver"})
    assert r.status_code == 200
    assert len(agent.requests) == 1


def test_post_origin_equal_to_forwarded_host_ok(client: TestClient, agent: FakeAgent) -> None:
    headers = {k: v for k, v in POST_OK.items() if k != "Sec-Fetch-Site"}
    headers |= {"X-Forwarded-Host": "badserver.tail1234.ts.net"}
    r = client.post(
        "/api/actions/reboot", headers={**headers, "Origin": "https://badserver.tail1234.ts.net"}
    )
    assert r.status_code == 200
    assert len(agent.requests) == 1


@pytest.mark.parametrize("ctype", [None, "text/plain", "application/x-www-form-urlencoded"])
def test_post_without_json_415(client: TestClient, agent: FakeAgent, ctype: str | None) -> None:
    headers = {k: v for k, v in POST_OK.items() if k != "Content-Type"}
    if ctype:
        headers["Content-Type"] = ctype
    r = client.post("/api/actions/reboot", headers=headers, content=b"{}")
    assert r.status_code == 415
    assert r.json() == {"detail": "il corpo deve essere application/json"}
    assert agent.requests == []


def test_post_json_with_charset_ok(client: TestClient, agent: FakeAgent) -> None:
    headers = {**POST_OK, "Content-Type": "application/json; charset=utf-8"}
    r = client.post("/api/actions/reboot", headers=headers, content=b"{}")
    assert r.status_code == 200
    assert len(agent.requests) == 1


def test_post_same_origin_ok(client: TestClient, agent: FakeAgent) -> None:
    body = {"magnet": "magnet:?xt=urn:btih:0123", "category": "film"}
    r = client.post("/api/actions/magnet", headers=POST_OK, json=body)
    assert r.status_code == 200
    [req] = agent.requests
    assert req.method == "POST"
    assert req.url.path == "/actions/magnet"
    assert req.headers["content-type"] == "application/json"
    assert req.content == r.request.content


def test_create_app_rejects_empty_login(tmp_path) -> None:
    with pytest.raises(ValueError):
        create_app("", SOCKET, None)
    with pytest.raises(ValueError):
        create_app("   ", SOCKET, None)


def test_real_transport_default_is_unix_socket(tmp_path) -> None:
    app = create_app(LOGIN, str(tmp_path / "manca.sock"), None)
    with TestClient(app) as c:
        r = c.get("/api/overview", headers=AUTH)
    assert r.status_code == 502
    assert r.json() == {"detail": "agente non raggiungibile"}


def test_agent_never_sees_unauthenticated_post(agent: FakeAgent) -> None:
    app = create_app(LOGIN, SOCKET, None, transport=httpx.MockTransport(agent))
    with TestClient(app) as c:
        r = c.post("/api/actions/reboot", headers={"Content-Type": "application/json"}, json={})
    assert r.status_code == 403
    assert agent.requests == []


def test_healthz_needs_no_auth_and_leaks_nothing(client: TestClient, agent: FakeAgent) -> None:
    for method in ("GET", "HEAD"):
        r = client.request(method, "/healthz")
        assert r.status_code == 200, method
        assert r.headers["content-type"].startswith("text/plain")
        assert r.headers["cache-control"] == "no-store"
    r = client.get("/healthz")
    assert r.text == "ok"
    assert agent.requests == []
    # solo GET/HEAD esatti: il resto resta dietro l'autenticazione
    assert client.post("/healthz", json={}).status_code == 403
    for path in ("/healthz/", "/healthz/x", "/api/healthz", "/healthzx"):
        assert client.get(path).status_code == 403, path
