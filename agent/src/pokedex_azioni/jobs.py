"""Job lunghi: lanciati come unità transitorie di systemd, seguiti per id."""

import re
import secrets
import time
from collections.abc import Callable
from typing import Literal

from pydantic import BaseModel

from pokedex_azioni.models import ActionError, AuditLog
from pokedex_azioni.runner import CommandTimeout, Runner, ToolMissing

LOG_MAX_BYTES = 64 * 1024
_ID_RE = re.compile(r"^pokedex-job-\d+-[0-9a-f]{4}$")
_RUNNING = {"active", "activating", "deactivating", "reloading"}


class Job(BaseModel):
    id: str
    action: str
    state: Literal["in_corso", "ok", "errore"]
    started_at: int
    log: str
    audit_id: int


def _tail(text: str, limit: int = LOG_MAX_BYTES) -> str:
    data = text.encode("utf-8")
    if len(data) <= limit:
        return text
    return data[-limit:].decode("utf-8", errors="ignore")


def _parse_show(out: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in out.splitlines():
        key, sep, value = line.partition("=")
        if sep:
            values[key.strip()] = value.strip()
    return values


class JobRunner:
    def __init__(
        self,
        runner: Runner,
        db: AuditLog,
        clock: Callable[[], int] = lambda: int(time.time()),
    ) -> None:
        self._runner = runner
        self._db = db
        self._clock = clock
        self._jobs: dict[str, Job] = {}

    def start(self, action: str, params: dict, argv: list[str]) -> Job:
        started = self._clock()
        job_id = f"pokedex-job-{started}-{secrets.token_hex(2)}"
        audit_id = self._db.audit(action, params, "in_corso")
        unit_argv = [
            "systemd-run",
            f"--unit={job_id}",
            "--collect",
            "--property=Type=oneshot",
            "--setenv=DEBIAN_FRONTEND=noninteractive",
            "--",
            *argv,
        ]
        try:
            res = self._runner.run(unit_argv)
            error = "" if res.returncode == 0 else (res.stderr.strip() or "systemd-run fallito")
        except (ToolMissing, CommandTimeout) as e:
            error = f"systemd-run non disponibile: {e}"
        if error:
            self._db.update_audit(audit_id, "errore", error)
            raise ActionError(500, "Impossibile avviare il lavoro")
        job = Job(
            id=job_id,
            action=action,
            state="in_corso",
            started_at=started,
            log="",
            audit_id=audit_id,
        )
        self._jobs[job_id] = job
        return job

    def get(self, job_id: str) -> Job:
        if not _ID_RE.fullmatch(job_id) or job_id not in self._jobs:
            raise ActionError(404, "lavoro sconosciuto")
        job = self._jobs[job_id]
        if job.state != "in_corso":
            return job
        unit = f"{job_id}.service"
        state = self._read_state(unit)
        log = self._read_log(unit) or job.log
        job = job.model_copy(update={"state": state, "log": log})
        self._jobs[job_id] = job
        if state != "in_corso":
            self._db.update_audit(job.audit_id, state, log)
        return job

    def _read_state(self, unit: str) -> Literal["in_corso", "ok", "errore"]:
        try:
            res = self._runner.run(["systemctl", "show", unit, "--property=ActiveState,Result"])
        except (ToolMissing, CommandTimeout):
            return "in_corso"
        if res.returncode != 0:
            return "in_corso"
        values = _parse_show(res.stdout)
        if values.get("ActiveState", "") in _RUNNING:
            return "in_corso"
        # un'unità già raccolta (--collect) dopo il successo risulta inactive / success
        return (
            "ok"
            if values.get("Result", "success") == "success"
            and (values.get("ActiveState") != "failed")
            else "errore"
        )

    def _read_log(self, unit: str) -> str:
        try:
            res = self._runner.run(["journalctl", "-u", unit, "-o", "cat", "--no-pager"])
        except (ToolMissing, CommandTimeout):
            return ""
        return _tail(res.stdout) if res.returncode == 0 else ""
