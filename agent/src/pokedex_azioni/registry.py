import json
import re
import time
from collections.abc import Callable
from dataclasses import dataclass

import httpx
from pydantic import BaseModel

from pokedex_azioni.containers import Container
from pokedex_azioni.runner import CommandTimeout, Runner, ToolMissing

DOCKER_HUB_HOST = "registry-1.docker.io"
_DOCKER_HUB_ALIASES = {
    "docker.io",
    "index.docker.io",
    "registry-1.docker.io",
    "registry.hub.docker.com",
}
TIMEOUT = 10.0
MANIFEST_ACCEPT = ", ".join(
    [
        "application/vnd.oci.image.index.v1+json",
        "application/vnd.docker.distribution.manifest.list.v2+json",
        "application/vnd.oci.image.manifest.v1+json",
        "application/vnd.docker.distribution.manifest.v2+json",
    ]
)
_CHALLENGE_PARAM_RE = re.compile(r'(\w+)="([^"]*)"')
_DIGEST_RE = re.compile(r"^sha256:[0-9a-f]{64}$")


@dataclass(frozen=True)
class ImageRef:
    host: str
    repo: str
    tag: str
    digest: str | None


class ImageStatus(BaseModel):
    image: str
    local_digest: str | None
    remote_digest: str | None
    update_available: bool
    error: str | None
    checked_at: int


def parse_image(ref: str) -> ImageRef:
    """`[registro/]repo[:tag][@sha256:…]`, con le abbreviazioni di Docker Hub."""
    rest, _, digest = ref.partition("@")
    first, sep, tail = rest.partition("/")
    if sep and ("." in first or ":" in first or first == "localhost"):
        host, path = first, tail
    else:
        host, path = "", rest
    last = path.rsplit("/", 1)[-1]
    if ":" in last:
        path, _, tag = path.rpartition(":")
    else:
        tag = "latest"
    if host == "" or host in _DOCKER_HUB_ALIASES:
        host = DOCKER_HUB_HOST
        if "/" not in path:
            path = f"library/{path}"
    if not path or not tag:
        raise ValueError(f"riferimento immagine non valido: {ref!r}")
    return ImageRef(host=host, repo=path, tag=tag, digest=digest or None)


def _repo_key(ref: ImageRef) -> tuple[str, str]:
    return (ref.host, ref.repo)


def _bearer_token(challenge: str, repo: str, client: httpx.Client) -> str:
    scheme, _, params_text = challenge.partition(" ")
    if scheme.lower() != "bearer":
        raise ValueError(f"autenticazione non supportata: {scheme or 'assente'}")
    params = dict(_CHALLENGE_PARAM_RE.findall(params_text))
    realm = params.get("realm", "")
    if not realm.startswith("https://"):
        raise ValueError("realm del registro non valido (serve https)")
    query = {"scope": f"repository:{repo}:pull"}
    if "service" in params:
        query["service"] = params["service"]
    # Token anonimo: nessuna credenziale viene mai inviata.
    resp = client.get(realm, params=query, timeout=TIMEOUT, follow_redirects=True)
    resp.raise_for_status()
    body = resp.json()
    token = body.get("token") or body.get("access_token") if isinstance(body, dict) else None
    if not isinstance(token, str) or not token:
        raise ValueError("token anonimo assente nella risposta del registro")
    return token


def remote_digest(ref: str, client: httpx.Client) -> str:
    p = parse_image(ref)
    ping = client.get(f"https://{p.host}/v2/", timeout=TIMEOUT, follow_redirects=True)
    # Alcuni registri (es. lscr.io) reindirizzano: da qui in poi si usa l'host finale.
    base = f"{ping.url.scheme}://{ping.url.netloc.decode()}"
    headers = {"Accept": MANIFEST_ACCEPT}
    if ping.status_code == 401:
        token = _bearer_token(ping.headers.get("WWW-Authenticate", ""), p.repo, client)
        headers["Authorization"] = f"Bearer {token}"
    elif ping.status_code != 200:
        raise ValueError(f"il registro ha risposto {ping.status_code} a /v2/")
    head = client.head(
        f"{base}/v2/{p.repo}/manifests/{p.tag}",
        headers=headers,
        timeout=TIMEOUT,
        follow_redirects=True,
    )
    head.raise_for_status()
    digest = head.headers.get("Docker-Content-Digest")
    if not digest:
        raise ValueError("il registro non ha restituito Docker-Content-Digest")
    return digest


def _local_digest(runner: Runner, image: str, ref: ImageRef) -> str | None:
    res = runner.run(["docker", "image", "inspect", "--format", "{{json .RepoDigests}}", image])
    if res.returncode != 0:
        raise RuntimeError(f"docker image inspect fallito: {res.stderr.strip()[:200]}")
    entries = json.loads(res.stdout)
    if not isinstance(entries, list):
        raise ValueError("RepoDigests non è una lista")
    for entry in entries:
        repo_part, _, digest = str(entry).partition("@")
        if not _DIGEST_RE.match(digest):
            continue
        try:
            if _repo_key(parse_image(repo_part)) == _repo_key(ref):
                return digest
        except ValueError:
            continue
    return None


def _check_one(
    runner: Runner, image: str, client: httpx.Client, now: Callable[[], float]
) -> ImageStatus:
    checked_at = int(now())
    local: str | None = None
    remote: str | None = None
    error: str | None = None
    try:
        ref = parse_image(image)
        local = _local_digest(runner, image, ref)
        # Immagine fissata per digest o costruita in locale: niente da confrontare.
        if local is not None and ref.digest is None:
            remote = remote_digest(image, client)
    except (httpx.HTTPError, ValueError, RuntimeError, ToolMissing, CommandTimeout) as e:
        error = f"{type(e).__name__}: {e}"[:300]
    return ImageStatus(
        image=image,
        local_digest=local,
        remote_digest=remote,
        update_available=bool(local and remote and local != remote),
        error=error,
        checked_at=checked_at,
    )


def check_images(
    runner: Runner,
    containers: list[Container],
    client: httpx.Client,
    now: Callable[[], float] = time.time,
) -> list[ImageStatus]:
    images = list(dict.fromkeys(c.image for c in containers))
    return [_check_one(runner, image, client, now) for image in images]
