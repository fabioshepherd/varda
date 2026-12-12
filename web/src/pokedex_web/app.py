"""App del container: autentica, controlla CSRF, inoltra all'agente, serve il frontend."""

from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from fastapi import FastAPI
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, PlainTextResponse, Response
from starlette.types import Receive, Scope, Send

from pokedex_web import auth, proxy

DENIED = "accesso non consentito"
NOT_JSON = "il corpo deve essere application/json"
NOT_FOUND = "non trovato"
HEALTHZ = "/healthz"


def create_app(
    allowed_login: str,
    agent_socket: str,
    static_dir: Path | None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> FastAPI:
    if not allowed_login.strip():
        raise ValueError("POKEDEX_ALLOWED_LOGIN vuoto: nessun utente ammesso")
    static_root = static_dir.resolve() if static_dir is not None else None

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        agent_transport = transport or httpx.AsyncHTTPTransport(uds=agent_socket)
        async with httpx.AsyncClient(transport=agent_transport, base_url="http://agent") as client:
            app.state.agent = client
            yield

    app = FastAPI(
        title="pokedex-web",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=lifespan,
    )

    @app.middleware("http")
    async def guard(request: Request, call_next: Callable[[Request], Awaitable[Response]]):
        # Unica rotta senza login (controllo di salute): risponde solo "ok", nessun dato.
        if request.scope["path"] == HEALTHZ and request.method in auth.SAFE_METHODS:
            return PlainTextResponse("ok", headers={"Cache-Control": "no-store"})
        if auth.request_login(request.headers, allowed_login) is None:
            return proxy.error(403, DENIED)
        if request.method not in auth.SAFE_METHODS:
            if not auth.same_origin(request.headers):
                return proxy.error(403, DENIED)
            if not auth.is_json(request.headers):
                return proxy.error(415, NOT_JSON)
        return await call_next(request)

    def static(path: str) -> Response:
        if static_root is None:
            return proxy.error(404, NOT_FOUND)
        index = static_root / "index.html"
        try:
            candidate = (static_root / path.lstrip("/")).resolve()
            found = candidate.is_relative_to(static_root) and candidate.is_file()
        except ValueError:  # byte nullo nel percorso: nessun file ha questo nome
            return proxy.error(404, NOT_FOUND)
        if candidate != index and found:
            return FileResponse(candidate)
        if not index.is_file():
            return proxy.error(404, NOT_FOUND)
        return FileResponse(index, headers={"Cache-Control": "no-store"})

    async def dispatch(request: Request) -> Response:
        path: str = request.scope["path"]
        method = request.method
        if path == "/api" or path.startswith("/api/"):
            sub = path[len("/api") :]
            if sub == "/me" and method == "GET":
                return JSONResponse(
                    {
                        "login": request.headers[auth.LOGIN_HEADER],
                        "name": auth.display_name(request.headers),
                    },
                    headers={"Cache-Control": "no-store"},
                )
            target = proxy.agent_path(method, sub)
            if target is None:
                return proxy.error(404, NOT_FOUND)
            return await proxy.forward(request.app.state.agent, request, target)
        if method in auth.SAFE_METHODS:
            return static(path)
        return proxy.error(404, NOT_FOUND)

    # Un solo punto d'ingresso per ogni metodo e percorso: l'elenco chiuso sta in `proxy`.
    # Un'app ASGI (non una funzione) fa accettare a Starlette ogni metodo, anche quelli ignoti.
    app.router.add_route("/{path:path}", _AsgiEndpoint(dispatch), include_in_schema=False)
    return app


class _AsgiEndpoint:
    def __init__(self, handler: Callable[[Request], Awaitable[Response]]) -> None:
        self.handler = handler

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        response = await self.handler(Request(scope, receive))
        await response(scope, receive, send)
