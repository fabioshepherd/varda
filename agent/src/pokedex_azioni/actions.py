"""Azioni da elenco chiuso: validano, scrivono il registro, restituiscono Job o ActionResult."""

import re

import httpx

from pokedex_azioni.config import AGENT_BIN, Config
from pokedex_azioni.containers import Container
from pokedex_azioni.downloads import MagnetRequest, QbitAuthError, QbitClient, QbitRejected
from pokedex_azioni.jobs import Job, JobRunner
from pokedex_azioni.models import ActionError, ActionResult, AuditLog
from pokedex_azioni.runner import CommandTimeout, Runner, ToolMissing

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


def restart_container(
    runner: Runner, db: AuditLog, containers: list[Container], name: str
) -> ActionResult:
    target = next((c for c in containers if c.name == name), None)
    if target is None:
        raise ActionError(404, "container sconosciuto")
    if not target.restartable:
        raise ActionError(409, "questo container non si può riavviare da qui")
    params = {"container": name}
    try:
        res = runner.run(["docker", "restart", name], timeout=120)
        ok, log = res.returncode == 0, (res.stderr or res.stdout).strip()
    except (ToolMissing, CommandTimeout) as e:
        ok, log = False, f"docker non disponibile: {e}"
    audit_id = db.audit("restart_container", params, "ok" if ok else "errore", log)
    message = f"Container {name} riavviato" if ok else f"Riavvio di {name} non riuscito"
    return ActionResult(ok=ok, message=message, audit_id=audit_id)


def reboot(runner: Runner, db: AuditLog, jobs: JobRunner) -> ActionResult:
    if jobs.running():
        raise ActionError(409, "un job è in corso")
    argv = ["systemd-run", "--on-active=5", "--unit=pokedex-reboot", "systemctl", "reboot"]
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
