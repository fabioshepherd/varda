"""Elenco chiuso delle rotte inoltrate all'agente e inoltro sul socket Unix."""

import re

import httpx
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

MAX_BODY = 16 * 1024
GET_TIMEOUT = 15.0
# Le azioni con il lucchetto dell'agente possono attendere fino a 90 s.
POST_TIMEOUT = 100.0
PARAM_RE = re.compile(r"[a-z0-9:_-]{1,64}")

# Coppie metodo + percorso dell'agente (Task 11). Una rotta nuova va aggiunta qui e all'agente.
ROUTES: frozenset[tuple[str, str]] = frozenset(
    {
        ("GET", "/overview"),
        ("GET", "/history"),
        ("GET", "/audit"),
        ("POST", "/actions/magnet"),
        ("POST", "/actions/apt-upgrade"),
        ("POST", "/actions/images-update"),
        ("POST", "/actions/container-restart"),
        ("POST", "/actions/container"),
        ("POST", "/actions/project"),
        ("GET", "/containers/logs"),
        ("GET", "/library"),
        ("GET", "/library/recode"),
        ("POST", "/actions/library/preview"),
        ("POST", "/actions/library/delete"),
        ("POST", "/actions/reboot"),
        ("POST", "/actions/firewall/preview"),
        ("POST", "/actions/firewall/apply"),
        ("POST", "/actions/firewall/confirm"),
        ("POST", "/actions/firewall/revert"),
        ("POST", "/actions/firewall/ack-error"),
    }
)
# Rotte con un parametro di percorso, validato con PARAM_RE.
PARAM_ROUTES: frozenset[tuple[str, str]] = frozenset({("GET", "/history/"), ("GET", "/jobs/")})
# Uniche intestazioni del browser inoltrate all'agente.
FORWARDED_HEADERS = ("content-type", "accept")

AGENT_DOWN = "agente non raggiungibile"
AGENT_SLOW = "l'agente non ha risposto in tempo"
TOO_LARGE = "corpo della richiesta troppo grande"


def agent_path(method: str, path: str) -> str | None:
    """Percorso dell'agente per metodo + percorso (già senza `/api`), o None se non ammesso."""
    if (method, path) in ROUTES:
        return path
    for m, prefix in PARAM_ROUTES:
        if method == m and path.startswith(prefix):
            param = path[len(prefix) :]
            if PARAM_RE.fullmatch(param):
                return prefix + param
    return None


class BodyTooLarge(Exception):
    pass


async def read_body(request: Request) -> bytes:
    length = request.headers.get("content-length")
    if length is not None and (not length.isdigit() or int(length) > MAX_BODY):
        raise BodyTooLarge
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_BODY:
            raise BodyTooLarge
    return bytes(body)


def error(status: int, detail: str) -> JSONResponse:
    return JSONResponse(
        {"detail": detail}, status_code=status, headers={"Cache-Control": "no-store"}
    )


async def forward(client: httpx.AsyncClient, request: Request, path: str) -> Response:
    """Inoltra la richiesta all'agente; stato e corpo tornano invariati."""
    try:
        body = await read_body(request) if request.method != "GET" else b""
    except BodyTooLarge:
        return error(413, TOO_LARGE)
    headers = {k: v for k in FORWARDED_HEADERS if (v := request.headers.get(k)) is not None}
    query: bytes = request.scope.get("query_string", b"")
    url = httpx.URL(path=path, query=query) if query else httpx.URL(path=path)
    timeout = GET_TIMEOUT if request.method == "GET" else POST_TIMEOUT
    try:
        resp = await client.request(
            request.method, url, content=body or None, headers=headers, timeout=timeout
        )
    except httpx.TimeoutException:
        return error(504, AGENT_SLOW)
    except httpx.TransportError:
        return error(502, AGENT_DOWN)
    out = {"Cache-Control": "no-store"}
    if ctype := resp.headers.get("content-type"):
        out["Content-Type"] = ctype
    return Response(resp.content, status_code=resp.status_code, headers=out)
