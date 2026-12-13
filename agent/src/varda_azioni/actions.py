"""Azioni da elenco chiuso: validano, scrivono il registro, restituiscono Job o ActionResult."""

import re
from typing import Literal

import httpx

from varda_azioni.config import AGENT_BIN, Config
from varda_azioni.containers import Container, compose_projects
from varda_azioni.downloads import MagnetRequest, QbitAuthError, QbitClient, QbitRejected
from varda_azioni.jobs import Job, JobRunner
from varda_azioni.models import ActionError, ActionResult, AuditLog
from varda_azioni.runner import CommandTimeout, Runner, ToolMissing

_HASH_RE = re.compile(r"urn:btih:([0-9a-fA-F]{40}|[A-Za-z2-7]{32})|urn:btmh:([0-9a-fA-F]{68})")


def apt_upgrade(jobs: JobRunner) -> Job:
    _refuse_if_updating(jobs)
    return jobs.start("apt_upgrade", {}, [AGENT_BIN, "run-apt-upgrade"])


def _refuse_if_updating(jobs: JobRunner) -> None:
    if jobs.running("apt_upgrade", "images_update"):
        raise ActionError(409, "un aggiornamento è già in corso")


def images_update(
    jobs: JobRunner, cfg: Config, projects: dict[str, str], project: str | None
) -> Job:
    """`projects`: per un progetto, tutti quelli compose noti; per "tutte" (`project=None`)
    solo i bersagli di `containers.update_targets` (aggiornabili e accesi)."""
    if project is not None and project in cfg.excluded_projects:
        raise ActionError(409, "questo progetto è escluso dagli aggiornamenti")
    _refuse_if_updating(jobs)
    params: dict = {"project": project}
    if project is None:
        chosen = {p: d for p, d in projects.items() if p not in cfg.excluded_projects}
        if not chosen:
            raise ActionError(404, "nessun progetto da aggiornare")
        dirs = list(chosen.values())
        params["projects"] = list(chosen)
    else:
        if project not in projects:
            raise ActionError(404, "progetto sconosciuto o escluso")
        dirs = [projects[project]]
    return jobs.start("images_update", params, [AGENT_BIN, "run-compose-update", *dirs])


ContainerOp = Literal["start", "stop", "restart"]
_OP_AUDIT = {"start": "start_container", "stop": "stop_container", "restart": "restart_container"}
_OP_DONE = {"start": "avviato", "stop": "fermato", "restart": "riavviato"}
_OP_FAIL = {"start": "Avvio", "stop": "Arresto", "restart": "Riavvio"}
_UP_STATES = ("running", "restarting")
_DOWN_STATES = ("exited", "created", "dead")


def _run_docker(runner: Runner, argv: list[str], timeout: float) -> tuple[bool, str]:
    try:
        res = runner.run(argv, timeout=timeout)
        return res.returncode == 0, (res.stderr or res.stdout).strip()
    except (ToolMissing, CommandTimeout) as e:
        return False, f"docker non disponibile: {e}"


def container_op(
    runner: Runner, db: AuditLog, containers: list[Container], name: str, op: ContainerOp
) -> ActionResult:
    """Avvia, ferma o riavvia un container (mai quelli esclusi). Avvio di uno acceso e
    arresto di uno fermo sono 409 senza lanciare nulla (il popover può essere rimasto aperto)."""
    target = next((c for c in containers if c.name == name), None)
    if target is None:
        raise ActionError(404, "container sconosciuto")
    if not target.restartable:
        raise ActionError(409, "questo container non si può riavviare da qui")
    if op == "start" and target.state in _UP_STATES:
        raise ActionError(409, "il container è già acceso")
    if op == "stop" and target.state in _DOWN_STATES:
        raise ActionError(409, "il container è già fermo")
    ok, log = _run_docker(runner, ["docker", op, name], 120)
    audit_id = db.audit(_OP_AUDIT[op], {"container": name}, "ok" if ok else "errore", log)
    if ok:
        message = f"Container {name} {_OP_DONE[op]}"
    else:
        message = f"{_OP_FAIL[op]} di {name} non riuscito"
    return ActionResult(ok=ok, message=message, audit_id=audit_id)


def restart_container(
    runner: Runner, db: AuditLog, containers: list[Container], name: str
) -> ActionResult:
    return container_op(runner, db, containers, name, "restart")


def project_op(
    runner: Runner,
    db: AuditLog,
    containers: list[Container],
    cfg: Config,
    project: str,
    op: ContainerOp,
) -> ActionResult:
    """`docker compose <op>` nella cartella del progetto; i progetti esclusi o senza
    `working_dir` non compaiono in `compose_projects` e danno 404. Un progetto con un
    container escluso (non `restartable`) → 409: `compose` lo toccherebbe."""
    directory = compose_projects(containers, cfg).get(project)
    if directory is None:
        raise ActionError(404, "progetto sconosciuto o escluso")
    if any(c.project == project and not c.restartable for c in containers):
        raise ActionError(409, "questo progetto contiene un container escluso")
    argv = ["docker", "compose", "--project-directory", directory, op]
    ok, log = _run_docker(runner, argv, 180)
    audit_id = db.audit(f"project_{op}", {"project": project}, "ok" if ok else "errore", log)
    if ok:
        message = f"Progetto {project} {_OP_DONE[op]}"
    else:
        message = f"{_OP_FAIL[op]} del progetto {project} non riuscito"
    return ActionResult(ok=ok, message=message, audit_id=audit_id)


def reboot(runner: Runner, db: AuditLog, jobs: JobRunner) -> ActionResult:
    if jobs.running():
        raise ActionError(409, "un job è in corso")
    argv = ["systemd-run", "--on-active=5", "--unit=varda-reboot", "systemctl", "reboot"]
    try:
        res = runner.run(argv)
        ok, log = res.returncode == 0, res.stderr.strip()
    except (ToolMissing, CommandTimeout) as e:
        ok, log = False, f"systemd-run non disponibile: {e}"
    audit_id = db.audit("reboot", {}, "ok" if ok else "errore", log)
    message = "Riavvio tra 5 secondi" if ok else "Riavvio non programmato"
    return ActionResult(ok=ok, message=message, audit_id=audit_id)


def _magnet_hash(uri: str) -> str:
    m = _HASH_RE.search(uri)
    return (m[1] or m[2]) if m else ""


def add_magnet(client: QbitClient, db: AuditLog, req: MagnetRequest, cfg: Config) -> ActionResult:
    # solo una categoria dell'elenco configurato arriva a qBittorrent, mai testo libero
    if req.kind not in cfg.qbit_categories:
        raise ActionError(400, "categoria non configurata")
    # nel registro solo tipo e hash: mai l'URI intero (può contenere nomi e tracker)
    params = {"kind": req.kind, "hash": _magnet_hash(req.uri)}
    try:
        client.add_magnet(req.uri, req.kind)
    except QbitRejected as e:
        audit_id = db.audit("add_magnet", params, "errore", f"qBittorrent ha rifiutato: {e}")
        return ActionResult(
            ok=False,
            message="qBittorrent ha rifiutato il magnet (non valido o già presente)",
            audit_id=audit_id,
        )
    except QbitAuthError as e:
        db.audit("add_magnet", params, "errore", "qBittorrent: autenticazione fallita")
        raise ActionError(502, "qBittorrent: autenticazione fallita") from e
    except httpx.HTTPError as e:
        db.audit(
            "add_magnet", params, "errore", f"qBittorrent non raggiungibile: {type(e).__name__}"
        )
        raise ActionError(502, "qBittorrent non raggiungibile") from e
    audit_id = db.audit("add_magnet", params, "ok")
    return ActionResult(ok=True, message="Magnet aggiunto", audit_id=audit_id)
