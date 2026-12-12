import json

import httpx
import pytest

from pokedex_azioni.containers import Container
from pokedex_azioni.registry import (
    ImageRef,
    check_images,
    parse_image,
    remote_digest,
)
from pokedex_azioni.runner import CommandTimeout, FakeRunner, RunResult

NOW = 1_800_000_000
D1 = "sha256:" + "1" * 64
D2 = "sha256:" + "2" * 64


def inspect_argv(image: str) -> tuple[str, ...]:
    return ("docker", "image", "inspect", "--format", "{{json .RepoDigests}}", image)


def container(image: str, name: str | None = None) -> Container:
    return Container(
        name=name or image,
        image=image,
        state="running",
        raw_state="running",
        health=None,
        status_text="Up",
        project=None,
        project_dir=None,
        published=[],
        restartable=True,
    )


class FakeRegistry:
    """Registro con autenticazione Bearer anonima; registra le richieste."""

    def __init__(self, host: str, digest: str = D1, auth: bool = True, redirect_to: str = ""):
        self.host = host
        self.digest = digest
        self.auth = auth
        self.requests: list[httpx.Request] = []

    def __call__(self, req: httpx.Request) -> httpx.Response:
        self.requests.append(req)
        if req.url.host == "auth.test":
            return httpx.Response(200, json={"token": "tok123"})
        assert req.url.host == self.host, req.url
        if req.url.path == "/v2/":
            if not self.auth:
                return httpx.Response(200)
            return httpx.Response(
                401,
                headers={
                    "WWW-Authenticate": 'Bearer realm="https://auth.test/token",service="reg.test"'
                },
            )
        if self.auth and req.headers.get("Authorization") != "Bearer tok123":
            return httpx.Response(401)
        if req.method == "HEAD" and "/manifests/" in req.url.path:
            return httpx.Response(200, headers={"Docker-Content-Digest": self.digest})
        return httpx.Response(404)


def client(handler) -> httpx.Client:
    return httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=True)


@pytest.mark.parametrize(
    ("ref", "expected"),
    [
        ("nginx", ("registry-1.docker.io", "library/nginx", "latest", None)),
        ("nginx:1.27", ("registry-1.docker.io", "library/nginx", "1.27", None)),
        ("docker.io/nginx", ("registry-1.docker.io", "library/nginx", "latest", None)),
        ("index.docker.io/user/app:v2", ("registry-1.docker.io", "user/app", "v2", None)),
        ("user/app", ("registry-1.docker.io", "user/app", "latest", None)),
        ("ghcr.io/o/r:main", ("ghcr.io", "o/r", "main", None)),
        ("lscr.io/linuxserver/emby", ("lscr.io", "linuxserver/emby", "latest", None)),
        ("localhost:5000/app", ("localhost:5000", "app", "latest", None)),
        (
            "nginx@sha256:" + "a" * 64,
            ("registry-1.docker.io", "library/nginx", "latest", "sha256:" + "a" * 64),
        ),
    ],
)
def test_parse_image(ref, expected):
    p = parse_image(ref)
    assert (p.host, p.repo, p.tag, p.digest) == expected


def test_docker_hub_library_prefix():
    reg = FakeRegistry("registry-1.docker.io")
    assert remote_digest("nginx:1.27", client(reg)) == D1
    paths = [r.url.path for r in reg.requests]
    assert "/v2/library/nginx/manifests/1.27" in paths
    token_req = next(r for r in reg.requests if r.url.host == "auth.test")
    assert token_req.url.params["scope"] == "repository:library/nginx:pull"
    assert token_req.url.params["service"] == "reg.test"


def test_bearer_challenge_flow():
    reg = FakeRegistry("ghcr.io")
    assert remote_digest("ghcr.io/o/r:main", client(reg)) == D1
    head = reg.requests[-1]
    assert head.method == "HEAD"
    assert head.headers["Authorization"] == "Bearer tok123"
    accept = head.headers["Accept"]
    for mt in (
        "application/vnd.oci.image.index.v1+json",
        "application/vnd.docker.distribution.manifest.list.v2+json",
        "application/vnd.oci.image.manifest.v1+json",
        "application/vnd.docker.distribution.manifest.v2+json",
    ):
        assert mt in accept
    # il token anonimo si chiede senza credenziali
    token_req = next(r for r in reg.requests if r.url.host == "auth.test")
    assert "Authorization" not in token_req.headers


def test_access_token_field_and_no_auth_registry():
    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.host == "auth.test":
            return httpx.Response(200, json={"access_token": "alt"})
        if req.url.path == "/v2/":
            return httpx.Response(
                401, headers={"WWW-Authenticate": 'Bearer realm="https://auth.test/t",service="s"'}
            )
        assert req.headers["Authorization"] == "Bearer alt"
        return httpx.Response(200, headers={"Docker-Content-Digest": D2})

    assert remote_digest("ghcr.io/o/r", client(handler)) == D2

    open_reg = FakeRegistry("reg.test", auth=False)
    assert remote_digest("reg.test/o/r:1", client(open_reg)) == D1
    assert all("Authorization" not in r.headers for r in open_reg.requests)
    assert [r.url.host for r in open_reg.requests] == ["reg.test", "reg.test"]


def test_lscr_resolves_via_challenge():
    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.host == "lscr.io":
            return httpx.Response(
                302, headers={"Location": "https://ghcr.io" + req.url.raw_path.decode()}
            )
        if req.url.host == "auth.test":
            return httpx.Response(200, json={"token": "t"})
        assert req.url.host == "ghcr.io"
        if req.url.path == "/v2/":
            return httpx.Response(
                401,
                headers={
                    "WWW-Authenticate": 'Bearer realm="https://auth.test/token",service="ghcr.io"'
                },
            )
        assert req.headers["Authorization"] == "Bearer t"
        return httpx.Response(200, headers={"Docker-Content-Digest": D1})

    assert remote_digest("lscr.io/linuxserver/emby:latest", client(handler)) == D1


def test_missing_digest_header_is_error():
    def handler(req: httpx.Request) -> httpx.Response:
        return httpx.Response(200)

    with pytest.raises(ValueError, match="Docker-Content-Digest"):
        remote_digest("reg.test/o/r", client(handler))


def test_non_https_realm_refused():
    def handler(req: httpx.Request) -> httpx.Response:
        return httpx.Response(
            401, headers={"WWW-Authenticate": 'Bearer realm="http://evil.test/t",service="s"'}
        )

    with pytest.raises(ValueError, match="realm"):
        remote_digest("reg.test/o/r", client(handler))


def test_digest_pinned_makes_no_remote_call():
    pinned = "nginx@sha256:" + "a" * 64
    runner = FakeRunner(
        {inspect_argv(pinned): RunResult(0, json.dumps(["nginx@sha256:" + "a" * 64]), "")}
    )

    def handler(req):
        raise AssertionError("nessuna chiamata remota")

    [st] = check_images(runner, [container(pinned)], client(handler), lambda: NOW)
    assert st.update_available is False
    assert st.remote_digest is None
    assert st.error is None


def test_same_digest_no_update():
    reg = FakeRegistry("registry-1.docker.io")
    runner = FakeRunner({inspect_argv("nginx:1.27"): RunResult(0, json.dumps([f"nginx@{D1}"]), "")})
    [st] = check_images(runner, [container("nginx:1.27")], client(reg), lambda: NOW)
    assert (st.local_digest, st.remote_digest) == (D1, D1)
    assert st.update_available is False
    assert st.error is None
    assert st.checked_at == NOW


def test_different_digest_is_update_and_matches_repo():
    reg = FakeRegistry("lscr.io", digest=D2)
    entries = [f"ghcr.io/linuxserver/emby@{'sha256:' + '9' * 64}", f"lscr.io/linuxserver/emby@{D1}"]
    img = "lscr.io/linuxserver/emby"
    runner = FakeRunner({inspect_argv(img): RunResult(0, json.dumps(entries), "")})
    [st] = check_images(runner, [container(img)], client(reg), lambda: NOW)
    assert st.local_digest == D1
    assert st.remote_digest == D2
    assert st.update_available is True


def test_docker_io_forms_normalised():
    reg = FakeRegistry("registry-1.docker.io")
    runner = FakeRunner({inspect_argv("nginx"): RunResult(0, json.dumps([f"nginx@{D1}"]), "")})
    [st] = check_images(runner, [container("nginx")], client(reg), lambda: NOW)
    assert st.local_digest == D1


def test_locally_built_image_no_update_no_error():
    runner = FakeRunner({inspect_argv("mine:dev"): RunResult(0, "[]", "")})

    def handler(req):
        raise AssertionError("nessuna chiamata remota")

    [st] = check_images(runner, [container("mine:dev")], client(handler), lambda: NOW)
    assert st.local_digest is None
    assert st.update_available is False
    assert st.error is None


def test_images_are_deduplicated():
    reg = FakeRegistry("registry-1.docker.io")
    runner = FakeRunner({inspect_argv("nginx"): RunResult(0, json.dumps([f"nginx@{D1}"]), "")})
    out = check_images(
        runner, [container("nginx", "a"), container("nginx", "b")], client(reg), lambda: NOW
    )
    assert [s.image for s in out] == ["nginx"]
    assert len(runner.calls) == 1


def test_registry_error_on_one_image_keeps_others():
    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.host == "bad.test":
            return httpx.Response(429)
        if req.url.host == "boom.test":
            raise httpx.ConnectError("giù")
        return FakeRegistry("registry-1.docker.io", digest=D2)(req)

    runner = FakeRunner(
        {
            inspect_argv("bad.test/a/b"): RunResult(0, json.dumps([f"bad.test/a/b@{D1}"]), ""),
            inspect_argv("boom.test/a/b"): RunResult(0, json.dumps([f"boom.test/a/b@{D1}"]), ""),
            inspect_argv("nginx"): RunResult(0, json.dumps([f"nginx@{D1}"]), ""),
            inspect_argv("gone"): RunResult(1, "", "Error: No such image"),
            inspect_argv("slow"): CommandTimeout("docker"),
        }
    )
    imgs = [container(i) for i in ("bad.test/a/b", "boom.test/a/b", "nginx", "gone", "slow")]
    out = {s.image: s for s in check_images(runner, imgs, client(handler), lambda: NOW)}
    assert out["bad.test/a/b"].error and out["bad.test/a/b"].update_available is False
    assert out["boom.test/a/b"].error
    assert out["gone"].error
    assert out["slow"].error
    assert out["nginx"].error is None
    assert out["nginx"].update_available is True


def test_imageref_is_value_object():
    assert parse_image("nginx") == ImageRef("registry-1.docker.io", "library/nginx", "latest", None)
