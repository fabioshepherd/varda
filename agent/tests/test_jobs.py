from pathlib import Path

import pytest

from pokedex_agent.db import Db
from pokedex_azioni.jobs import JobRunner
from pokedex_azioni.models import ActionError
from pokedex_azioni.runner import FakeRunner, RunResult

OK = RunResult(0, "", "")


def make(tmp_path: Path, responses=None) -> tuple[JobRunner, FakeRunner, Db]:
    db = Db(tmp_path / "h.db", clock=lambda: 1_700_000_000)
    runner = FakeRunner(responses or {})
    return JobRunner(runner, db, clock=lambda: 1_700_000_000), runner, db


def show_argv(job_id: str) -> tuple[str, ...]:
    return ("systemctl", "show", f"{job_id}.service", "--property=ActiveState,Result")


def log_argv(job_id: str) -> tuple[str, ...]:
    return ("journalctl", "-u", f"{job_id}.service", "-o", "cat", "--no-pager")


def start(tmp_path: Path, responses=None):
    jobs, runner, db = make(tmp_path, responses)
    # l'id è casuale: la risposta di systemd-run si registra dopo aver visto l'argv
    runner.responses = _Catch(runner.responses)
    job = jobs.start("apt_upgrade", {}, ["/bin/x", "a"])
    return jobs, runner, db, job


class _Catch(dict):
    def __missing__(self, key):
        if key and key[0] == "systemd-run":
            return OK
        raise KeyError(key)


def test_job_start_uses_systemd_run_with_list_argv(tmp_path: Path) -> None:
    jobs, runner, db, job = start(tmp_path)
    assert job.state == "in_corso"
    assert job.id.startswith("pokedex-job-1700000000-")
    assert runner.calls == [
        [
            "systemd-run",
            f"--unit={job.id}",
            "--collect",
            "--property=Type=oneshot",
            "--setenv=DEBIAN_FRONTEND=noninteractive",
            "--",
            "/bin/x",
            "a",
        ]
    ]
    entries = db.audit_list()
    assert len(entries) == 1
    assert entries[0].outcome == "in_corso" and entries[0].id == job.audit_id


def test_job_state_ok_updates_audit(tmp_path: Path) -> None:
    jobs, runner, db, job = start(tmp_path)
    runner.responses[show_argv(job.id)] = RunResult(0, "ActiveState=inactive\nResult=success\n", "")
    runner.responses[log_argv(job.id)] = RunResult(0, "fatto\n", "")
    got = jobs.get(job.id)
    assert got.state == "ok" and got.log == "fatto\n"
    entries = db.audit_list()
    assert len(entries) == 1 and entries[0].outcome == "ok" and entries[0].log == "fatto\n"
    n = len(runner.calls)
    assert jobs.get(job.id).state == "ok"  # stato finale: nessuna nuova query
    assert len(runner.calls) == n


def test_job_state_failed(tmp_path: Path) -> None:
    jobs, runner, db, job = start(tmp_path)
    runner.responses[show_argv(job.id)] = RunResult(0, "ActiveState=failed\nResult=exit-code\n", "")
    runner.responses[log_argv(job.id)] = RunResult(0, "boom", "")
    assert jobs.get(job.id).state == "errore"
    assert db.audit_list()[0].outcome == "errore"


def test_job_running_has_no_final_audit(tmp_path: Path) -> None:
    jobs, runner, db, job = start(tmp_path)
    runner.responses[show_argv(job.id)] = RunResult(0, "ActiveState=active\nResult=success\n", "")
    runner.responses[log_argv(job.id)] = RunResult(0, "in corso", "")
    got = jobs.get(job.id)
    assert got.state == "in_corso" and got.log == "in corso"
    assert db.audit_list()[0].outcome == "in_corso"


def test_job_log_keeps_last_64k(tmp_path: Path) -> None:
    jobs, runner, db, job = start(tmp_path)
    runner.responses[show_argv(job.id)] = RunResult(0, "ActiveState=active\nResult=success\n", "")
    runner.responses[log_argv(job.id)] = RunResult(0, "a" * 70000 + "FINE", "")
    log = jobs.get(job.id).log
    assert len(log.encode()) <= 65536 and log.endswith("FINE")


@pytest.mark.parametrize(
    "bad", ["x", "pokedex-job-1-ABCD", "pokedex-job-1-abc", "pokedex-job-1-abcd; rm"]
)
def test_get_rejects_invalid_id(tmp_path: Path, bad: str) -> None:
    jobs, runner, _ = make(tmp_path)
    with pytest.raises(ActionError) as e:
        jobs.get(bad)
    assert e.value.status == 404 and runner.calls == []


def test_get_unknown_valid_id_404(tmp_path: Path) -> None:
    jobs, _, _ = make(tmp_path)
    with pytest.raises(ActionError) as e:
        jobs.get("pokedex-job-1700000000-abcd")
    assert e.value.status == 404


def test_start_failure_audited_and_raised(tmp_path: Path) -> None:
    jobs, runner, db = make(tmp_path)

    class Fail(dict):
        def __missing__(self, key):
            return RunResult(1, "", "Failed to start")

    runner.responses = Fail()
    with pytest.raises(ActionError) as e:
        jobs.start("apt_upgrade", {}, ["/bin/x"])
    assert e.value.status == 500
    entries = db.audit_list()
    assert len(entries) == 1 and entries[0].outcome == "errore"
