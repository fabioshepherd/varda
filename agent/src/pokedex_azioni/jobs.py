"""Job lunghi: unità transitorie di systemd, con stato ed esito persistiti su disco."""

import json
import logging
import os
import re
import secrets
import time
from collections.abc import Callable
from pathlib import Path
from typing import Literal

from pydantic import BaseModel

from pokedex_azioni.models import ActionError, AuditLog
from pokedex_azioni.runner import CommandTimeout, Runner, ToolMissing

LOG_MAX_BYTES = 64 * 1024
JOURNAL_LINES = "2000"
_ID_RE = re.compile(r"^pokedex-job-[0-9]+-[0-9a-f]{4}$")
_RUNNING = {"active", "activating", "reloading"}
INTERRUPTED = "job interrotto senza esito"
DAY_S = 86400

logger = logging.getLogger(__name__)

State = Literal["in_corso", "ok", "errore"]


class Job(BaseModel):
    id: str
    action: str
    state: State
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


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data))
    os.replace(tmp, path)


def write_job_result(state_dir: Path, job_id: str, returncode: int) -> None:
    """Chiamata dal comando eseguito dentro il job, a fine lavoro."""
    if not _ID_RE.fullmatch(job_id):
        raise ValueError("id del job non valido")
    _write_json(
        state_dir / "jobs" / f"{job_id}.result.json",
        {"rc": returncode, "finished_at": int(time.time())},
    )


class JobRunner:
    def __init__(
        self,
        runner: Runner,
        db: AuditLog,
        state_dir: Path,
        clock: Callable[[], int] = lambda: int(time.time()),
    ) -> None:
        self._runner = runner
        self._db = db
        self._dir = Path(state_dir) / "jobs"
        self._clock = clock

    def _meta_path(self, job_id: str) -> Path:
        return self._dir / f"{job_id}.json"

    def _result_path(self, job_id: str) -> Path:
        return self._dir / f"{job_id}.result.json"

    def _all_ids(self) -> list[str]:
        if not self._dir.is_dir():
            return []
        ids = [p.name[: -len(".json")] for p in self._dir.glob("pokedex-job-*.json")]
        return sorted(i for i in ids if _ID_RE.fullmatch(i))

    def start(self, action: str, params: dict, argv: list[str]) -> Job:
        started = self._clock()
        job_id = f"pokedex-job-{started}-{secrets.token_hex(2)}"
        audit_id = self._db.audit(action, params, "in_corso")
        meta = {
            "id": job_id,
            "action": action,
            "params": params,
            "audit_id": audit_id,
            "started_at": started,
            "closed": False,
        }
        unit_argv = [
            "systemd-run",
            f"--unit={job_id}",
            "--collect",
            # senza --no-block systemd-run aspetta la fine dell'unità oneshot
            "--no-block",
            "--property=Type=oneshot",
            "--setenv=DEBIAN_FRONTEND=noninteractive",
            f"--setenv=POKEDEX_JOB_ID={job_id}",
            "--",
            *argv,
        ]
        error = ""
        try:
            _write_json(self._meta_path(job_id), meta)
            res = self._runner.run(unit_argv)
            if res.returncode != 0:
                error = res.stderr.strip() or "systemd-run fallito"
        except CommandTimeout:
            # l'unità può essere partita: si tiene lo stato, decide la riconciliazione
            logger.warning("systemd-run lento per %s: esito dalla riconciliazione", job_id)
        except ToolMissing as e:
            error = f"systemd-run non disponibile: {e}"
        except OSError as e:
            error = f"stato dei job non scrivibile: {e}"
        if error:
            self._meta_path(job_id).unlink(missing_ok=True)
            self._db.update_audit(audit_id, "errore", error)
            raise ActionError(500, "Impossibile avviare il lavoro")
        return Job(
            id=job_id,
            action=action,
            state="in_corso",
            started_at=started,
            log="",
            audit_id=audit_id,
        )

    def running(self, *actions: str) -> bool:
        """Esiste un job in corso (delle azioni indicate, o di qualsiasi azione)?

        Salta i job già chiusi e non legge il journal (solo per chiudere un job finito)."""
        found = False
        for job_id in self._all_ids():
            meta = self._load(job_id)
            if meta is None or meta.get("closed"):
                continue
            if actions and meta["action"] not in actions:
                continue
            state = self._outcome(job_id, f"{job_id}.service")
            if state == "in_corso":
                found = True
            else:
                self._close(job_id, meta, state)
        return found

    def _load(self, job_id: str) -> dict | None:
        try:
            return json.loads(self._meta_path(job_id).read_text())
        except (OSError, ValueError):
            return None

    def get(self, job_id: str) -> Job:
        if not _ID_RE.fullmatch(job_id):
            raise ActionError(404, "lavoro sconosciuto")
        meta = self._load(job_id)
        if meta is None:
            raise ActionError(404, "lavoro sconosciuto")
        unit = f"{job_id}.service"
        state = self._outcome(job_id, unit)
        log = self._full_log(job_id, unit, state)
        if state != "in_corso" and not meta.get("closed"):
            self._close(job_id, meta, state, log)
        return Job(
            id=job_id,
            action=meta["action"],
            state=state,
            started_at=meta["started_at"],
            log=log,
            audit_id=meta["audit_id"],
        )

    def _full_log(self, job_id: str, unit: str, state: State) -> str:
        log = self._read_log(unit)
        if state == "errore" and not self._result_path(job_id).exists():
            log = (log + "\n" if log else "") + INTERRUPTED
        return log

    def _close(self, job_id: str, meta: dict, state: State, log: str | None = None) -> None:
        if log is None:
            log = self._full_log(job_id, f"{job_id}.service", state)
        self._db.update_audit(meta["audit_id"], state, log)
        _write_json(self._meta_path(job_id), {**meta, "closed": True})

    def prune(self, now: int, retention_days: int) -> int:
        """Toglie stato ed esito dei job chiusi più vecchi della conservazione.

        Un job ancora aperto non si tocca mai. Restituisce i job tolti."""
        cutoff = now - retention_days * DAY_S
        removed = 0
        for job_id in self._all_ids():
            meta = self._load(job_id)
            if meta is None or not meta.get("closed"):
                continue
            if int(meta.get("started_at", now)) >= cutoff:
                continue
            self._result_path(job_id).unlink(missing_ok=True)
            self._meta_path(job_id).unlink(missing_ok=True)
            removed += 1
        return removed

    def reconcile(self) -> int:
        closed = 0
        for job_id in self._all_ids():
            meta = self._load(job_id)
            if meta is None or meta.get("closed"):
                continue
            if self.get(job_id).state != "in_corso":
                closed += 1
        return closed

    def _outcome(self, job_id: str, unit: str) -> State:
        try:
            data = json.loads(self._result_path(job_id).read_text())
            return "ok" if data["rc"] == 0 else "errore"
        except (OSError, ValueError, KeyError, TypeError):
            pass
        try:
            res = self._runner.run(
                ["systemctl", "show", unit, "--property=LoadState,ActiveState,SubState"]
            )
        except (ToolMissing, CommandTimeout):
            return "in_corso"  # non so: riprovo al prossimo giro, non chiudo
        if res.returncode != 0:
            return "in_corso"
        if _parse_show(res.stdout).get("ActiveState", "") in _RUNNING:
            return "in_corso"
        return "errore"

    def _read_log(self, unit: str) -> str:
        argv = ["journalctl", "-u", unit, "-o", "cat", "--no-pager", "-n", JOURNAL_LINES]
        try:
            res = self._runner.run(argv)
        except (ToolMissing, CommandTimeout):
            return ""
        return _tail(res.stdout) if res.returncode == 0 else ""
