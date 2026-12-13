"""Rotte HTTP dell'agente (solo socket Unix). Errori sempre come {"detail": str}."""

import asyncio
import logging
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Annotated, Literal, TypeVar, cast, get_args

from fastapi import Body, FastAPI, Path, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from starlette.exceptions import HTTPException as StarletteHTTPException

from varda_agent import loops
from varda_agent.deps import QBIT_MISSING, Deps, QbitCredentialsMissing
from varda_agent.overview import Overview, build_overview
from varda_azioni import actions, firewall, library_delete
from varda_azioni.containers import (
    Container,
    ContainerLogs,
    LogLines,
    compose_projects,
    list_containers,
    read_logs,
    update_targets,
)
from varda_azioni.downloads import TORRENT_HASH_PATTERN, MagnetRequest, QbitClient
from varda_azioni.firewall import Pending, Preview
from varda_azioni.jobs import Job
from varda_azioni.library import Library, LibraryTarget
from varda_azioni.library_delete import DeletePreview
from varda_azioni.models import CONTAINER_NAME_PATTERN, ActionError, ActionResult, AuditEntry
from varda_azioni.recode import RecodeReport, RecodeScan, build_report
from varda_azioni.runner import CommandTimeout, ToolMissing

logger = logging.getLogger(__name__)

T = TypeVar("T")
RANGES: dict[str, tuple[int, int]] = {  # finestra, secchio (s)
    "24h": (24 * 3600, 300),
    "7d": (7 * 24 * 3600, 1800),
    "30d": (30 * 24 * 3600, 3600),
}
PROJECT_NAME_PATTERN = r"^[a-z0-9][a-z0-9_-]{0,63}$"  # nomi di progetto compose
METRIC_PATTERN = r"^[a-z0-9:_-]{1,64}$"
_HTTP_IT = {404: "non trovato", 405: "metodo non consentito"}


class ImagesUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    project: str | None = None


class RestartRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str


class ContainerOpRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(pattern=CONTAINER_NAME_PATTERN)
    op: actions.ContainerOp


class ProjectOpRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    project: str = Field(pattern=PROJECT_NAME_PATTERN)
    op: actions.ContainerOp


class LibraryDeleteRequest(LibraryTarget):
    """Bersaglio più i torrent mostrati nella conferma (`extra="forbid"` ereditato)."""

    torrents: list[Annotated[str, Field(pattern=TORRENT_HASH_PATTERN)]] = Field(max_length=500)


def _validation_detail(exc: RequestValidationError) -> str:
    msgs: list[str] = []
    for err in exc.errors():
        loc = ".".join(str(p) for p in err.get("loc", ()) if p not in ("body", "query", "path"))
        kind = err.get("type", "")
        if kind == "missing":
            msgs.append(f"campo '{loc}' mancante" if loc else "corpo della richiesta mancante")
        elif kind == "value_error":  # i validatori del progetto scrivono in italiano
            msgs.append(str(err.get("ctx", {}).get("error", "valore non valido")))
        elif kind == "json_invalid":
            msgs.append("JSON non valido")
        elif kind == "extra_forbidden":
            msgs.append(f"campo '{loc}' non ammesso")
        else:
            msgs.append(f"campo '{loc}' non valido" if loc else "valore non valido")
    return "richiesta non valida: " + "; ".join(msgs)


def _recode_report(deps: Deps) -> RecodeReport:
    st = deps.recode
    scan = RecodeScan(running=st.running, done=st.done, total=st.total, finished_at=st.finished_at)
    return build_report(deps.cfg, deps.db.list_probes(), scan)


def create_app(deps: Deps) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        tasks: list[asyncio.Task] = []
        if deps.background:
            try:
                await asyncio.to_thread(loops.startup, deps)
            except Exception:
                logger.exception("riconciliazione all'avvio non riuscita")
            await asyncio.to_thread(loops.check_qbit_setup, deps)
            await asyncio.to_thread(loops.check_qbit_mounts, deps)
            tasks = loops.start(deps)
        try:
            yield
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    app = FastAPI(title="varda-agent", version="0.1.0", lifespan=lifespan)

    @app.exception_handler(ActionError)
    async def _action_error(_req: Request, exc: ActionError) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=exc.status)

    @app.exception_handler(RequestValidationError)
    async def _invalid(_req: Request, exc: RequestValidationError) -> JSONResponse:
        return JSONResponse({"detail": _validation_detail(exc)}, status_code=400)

    @app.exception_handler(StarletteHTTPException)
    async def _http(_req: Request, exc: StarletteHTTPException) -> JSONResponse:
        detail = _HTTP_IT.get(exc.status_code, str(exc.detail))
        return JSONResponse({"detail": detail}, status_code=exc.status_code)

    @app.exception_handler(Exception)
    async def _unexpected(_req: Request, exc: Exception) -> JSONResponse:
        logger.exception("errore interno", exc_info=exc)
        return JSONResponse({"detail": "errore interno dell'agente"}, status_code=500)

    async def locked(fn: Callable[[], T]) -> T:
        def run() -> T:
            with deps.locked():
                return fn()

        return await asyncio.to_thread(run)

    def containers_or_503() -> list[Container]:
        try:
            return list_containers(deps.runner, deps.cfg)
        except (ToolMissing, CommandTimeout, RuntimeError) as e:
            raise ActionError(503, "Docker non raggiungibile") from e

    # --- lettura -----------------------------------------------------------------------

    @app.get("/containers/logs")
    async def container_logs(
        name: Annotated[str, Query(pattern=CONTAINER_NAME_PATTERN)],
        lines: Annotated[int, Query(json_schema_extra={"enum": [100, 500]})],
    ) -> ContainerLogs:
        # i parametri di query arrivano come testo: Literal[100, 500] non li accetta
        if lines not in get_args(LogLines):
            raise ActionError(400, "richiesta non valida: 'lines' deve essere 100 o 500")

        def run() -> ContainerLogs:
            containers = containers_or_503()
            try:
                return read_logs(deps.runner, containers, name, cast(LogLines, lines))
            except (ToolMissing, CommandTimeout) as e:
                raise ActionError(503, "Docker non raggiungibile") from e

        return await asyncio.to_thread(run)

    @app.get("/overview")
    async def overview() -> Overview:
        return await build_overview(deps)

    @app.get("/library")
    async def library() -> Library:
        return await asyncio.to_thread(deps.library)

    @app.get("/library/recode")
    async def library_recode() -> RecodeReport:
        """Solo dalla cache SQLite: nessun ffprobe nella richiesta."""
        return await asyncio.to_thread(_recode_report, deps)

    @app.get("/history")
    async def history_metrics() -> list[str]:
        return await asyncio.to_thread(deps.db.metrics)

    @app.get("/history/{metric}")
    async def history(
        metric: Annotated[str, Path(pattern=METRIC_PATTERN)],
        range_: Annotated[Literal["24h", "7d", "30d"], Query(alias="range")] = "24h",
    ) -> list[tuple[int, float]]:
        window, bucket = RANGES[range_]
        now = deps.clock()
        return await asyncio.to_thread(deps.db.series, metric, now - window, now, bucket)

    @app.get("/audit")
    async def audit(limit: Annotated[int, Query(ge=1, le=500)] = 100) -> list[AuditEntry]:
        return await asyncio.to_thread(deps.db.audit_list, limit)

    @app.get("/jobs/{job_id}")
    async def job(job_id: str) -> Job:
        result = await asyncio.to_thread(deps.jobs.get, job_id)
        if result.state != "in_corso" and deps.background:
            loops.job_finished(deps, result.id, result.action)
        return result

    # --- azioni ------------------------------------------------------------------------

    @app.post("/actions/magnet")
    async def magnet(req: MagnetRequest) -> ActionResult:
        def run() -> ActionResult:
            try:
                client = deps.qbit()
            except QbitCredentialsMissing as e:
                raise ActionError(503, QBIT_MISSING) from e
            try:
                return actions.add_magnet(client, deps.db, req, deps.cfg)
            finally:
                client.close()

        return await locked(run)

    def qbit_for(section: str) -> QbitClient | None:
        """Client solo se la sezione ha una categoria di qBittorrent (altrimenti None)."""
        if not library_delete.uses_qbit(deps.cfg, section):
            return None
        try:
            return deps.qbit()
        except QbitCredentialsMissing as e:
            raise ActionError(503, QBIT_MISSING) from e

    @app.post("/actions/library/preview")
    async def library_preview(req: LibraryTarget) -> DeletePreview:
        """Lettura: niente lucchetto né registro."""

        def run() -> DeletePreview:
            client = qbit_for(req.section)
            try:
                return library_delete.preview(deps.cfg, client, req)
            finally:
                if client is not None:
                    client.close()

        return await asyncio.to_thread(run)

    @app.post("/actions/library/delete")
    async def library_delete_route(req: LibraryDeleteRequest) -> ActionResult:
        target = LibraryTarget(section=req.section, name=req.name, season=req.season)

        def run() -> ActionResult:
            client = qbit_for(req.section)
            try:
                return library_delete.delete(
                    deps.cfg,
                    client,
                    deps.db,
                    target,
                    req.torrents,
                    on_removed=deps.db.forget_probes_under,
                )
            finally:
                if client is not None:
                    client.close()

        result = await locked(run)
        deps.refresh_library_soon()
        return result

    @app.post("/actions/apt-upgrade")
    async def apt_upgrade() -> Job:
        return await locked(lambda: actions.apt_upgrade(deps.jobs))

    @app.post("/actions/images-update")
    async def images_update(
        req: Annotated[ImagesUpdateRequest | None, Body()] = None,
    ) -> Job:
        project = req.project if req else None

        def run() -> Job:
            containers = containers_or_503()
            if project is not None:
                projects = compose_projects(containers, deps.cfg)
            else:
                images = deps.cache.images
                if not isinstance(images, list):
                    raise ActionError(409, "immagini non ancora controllate: riprova più tardi")
                projects = update_targets(containers, images, deps.cfg)
            return actions.images_update(deps.jobs, deps.cfg, projects, project)

        return await locked(run)

    @app.post("/actions/container-restart")
    async def container_restart(req: RestartRequest) -> ActionResult:
        return await locked(
            lambda: actions.restart_container(deps.runner, deps.db, containers_or_503(), req.name)
        )

    @app.post("/actions/container")
    async def container_action(req: ContainerOpRequest) -> ActionResult:
        return await locked(
            lambda: actions.container_op(
                deps.runner, deps.db, containers_or_503(), req.name, req.op
            )
        )

    @app.post("/actions/project")
    async def project_action(req: ProjectOpRequest) -> ActionResult:
        return await locked(
            lambda: actions.project_op(
                deps.runner, deps.db, containers_or_503(), deps.cfg, req.project, req.op
            )
        )

    @app.post("/actions/reboot")
    async def reboot() -> ActionResult:
        return await locked(lambda: actions.reboot(deps.runner, deps.db, deps.jobs))

    async def rule_spec(request: Request) -> firewall.RuleSpec:
        try:
            data = await request.json()
        except ValueError as e:
            raise ActionError(400, "regola non valida: JSON non valido") from e
        if not isinstance(data, dict):
            raise ActionError(400, "regola non valida: serve un oggetto JSON")
        return firewall.parse_spec(data)

    # Il corpo è letto a mano (parse_spec → 400); lo schema resta documentato.
    rule_body = {
        "requestBody": {
            "required": True,
            "content": {"application/json": {"schema": {"$ref": "#/components/schemas/RuleSpec"}}},
        }
    }

    @app.post("/actions/firewall/preview", openapi_extra=rule_body)
    async def firewall_preview(request: Request) -> Preview:
        spec = await rule_spec(request)
        return await asyncio.to_thread(firewall.preview, deps.runner, deps.cfg, spec)

    @app.post("/actions/firewall/apply", openapi_extra=rule_body)
    async def firewall_apply(request: Request) -> Pending:
        spec = await rule_spec(request)
        return await locked(
            lambda: firewall.apply(
                deps.runner, deps.db, deps.cfg, spec, deps.clock(), ufw_dir=deps.ufw_dir
            )
        )

    @app.post("/actions/firewall/confirm")
    async def firewall_confirm() -> ActionResult:
        return await locked(lambda: firewall.confirm(deps.runner, deps.db, deps.cfg, deps.clock()))

    @app.post("/actions/firewall/revert")
    async def firewall_revert() -> ActionResult:
        return await locked(
            lambda: firewall.revert_now(
                deps.runner, deps.db, deps.cfg, deps.clock(), ufw_dir=deps.ufw_dir
            )
        )

    @app.post("/actions/firewall/ack-error")
    async def firewall_ack_error() -> ActionResult:
        """ "Ho controllato ufw": chiude l'avviso dell'esito "errore". Non tocca le regole."""
        return await locked(lambda: firewall.ack_error(deps.db, deps.cfg, deps.clock()))

    _add_rule_schema(app)
    return app


def _add_rule_schema(app: FastAPI) -> None:
    """Registra `RuleSpec` (e i modelli che usa) fra gli schemi OpenAPI."""
    original = app.openapi

    def openapi() -> dict:
        if app.openapi_schema:
            return app.openapi_schema
        schema = original()
        defs = firewall.RuleSpec.model_json_schema(ref_template="#/components/schemas/{model}")
        components = schema.setdefault("components", {}).setdefault("schemas", {})
        for name, sub in defs.pop("$defs", {}).items():
            components.setdefault(name, sub)
        components["RuleSpec"] = defs
        app.openapi_schema = schema
        return schema

    app.openapi = openapi  # type: ignore[method-assign]
