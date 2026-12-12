from pathlib import Path

import pytest

from pokedex_agent.db import Db
from pokedex_azioni.jobs import INTERRUPTED, JobRunner, write_job_result
from pokedex_azioni.models import ActionError
from pokedex_azioni.runner import CommandTimeout, FakeRunner, RunResult

OK = RunResult(0, "", "")


class Auto(dict):
    """systemd-run riesce; il resto va configurato nel test."""

    def __missing__(self, key):
        if key[0] == "systemd-run":
            return OK
        raise KeyError(key)


def make(tmp_path: Path):
    db = Db(tmp_path / "h.db", clock=lambda: 1_700_000_000)
    runner = FakeRunner({})
    runner.responses = Auto()
    return JobRunner(runner, db, tmp_path / "state", clock=lambda: 1_700_000_000), runner, db


def show(job_id: str) -> tuple[str, ...]:
    return ("systemctl", "show", f"{job_id}.service", "--property=LoadState,ActiveState,SubState")


def journal(job_id: str) -> tuple[str, ...]:
    return ("journalctl", "-u", f"{job_id}.service", "-o", "cat", "--no-pager", "-n", "2000")


def set_unit(runner, job_id: str, active: str, load: str = "loaded", log: str = "") -> None:
    runner.responses[show(job_id)] = RunResult(
        0, f"LoadState={load}\nActiveState={active}\nSubState=x\n", ""
    )
    runner.responses[journal(job_id)] = RunResult(0, log, "")


def test_job_start_uses_systemd_run_with_list_argv(tmp_path: Path) -> None:
    jobs, runner, db = make(tmp_path)
    job = jobs.start("apt_upgrade", {}, ["/bin/x", "a"])
    assert job.state == "in_corso" and job.id.startswith("pokedex-job-1700000000-")
    assert runner.calls == [
        [
            "systemd-run",
            f"--unit={job.id}",
            "--collect",
            "--no-block",
            "--property=Type=oneshot",
            "--setenv=DEBIAN_FRONTEND=noninteractive",
            f"--setenv=POKEDEX_JOB_ID={job.id}",
            "--",
            "/bin/x",
            "a",
        ]
    ]
    assert (tmp_path / "state" / "jobs" / f"{job.id}.json").exists()
    entries = db.audit_list()
    assert len(entries) == 1 and entries[0].outcome == "in_corso"


def test_running_unit_stays_in_corso(tmp_path: Path) -> None:
    jobs, runner, db = make(tmp_path)
    job = jobs.start("apt_upgrade", {}, ["/bin/x"])
    set_unit(runner, job.id, "active", log="in corso")
    got = jobs.get(job.id)
    assert got.state == "in_corso" and got.log == "in corso"
    assert db.audit_list()[0].outcome == "in_corso"


def test_result_rc0_is_ok_and_audit_closed_once(tmp_path: Path) -> None:
    jobs, runner, db = make(tmp_path)
    job = jobs.start("apt_upgrade", {}, ["/bin/x"])
    write_job_result(tmp_path / "state", job.id, 0)
    set_unit(runner, job.id, "inactive", "not-found", "fatto\n")
    assert jobs.get(job.id).state == "ok"
    db.update_audit(job.audit_id, "annullato", "toccato")  # se fosse riscritto lo vedremmo
    assert jobs.get(job.id).state == "ok"
    assert db.audit_list()[0].outcome == "annullato"


def test_result_rc1_is_errore(tmp_path: Path) -> None:
    jobs, runner, db = make(tmp_path)
    job = jobs.start("apt_upgrade", {}, ["/bin/x"])
    write_job_result(tmp_path / "state", job.id, 1)
    set_unit(runner, job.id, "inactive", "not-found", "boom")
    assert jobs.get(job.id).state == "errore"
    assert db.audit_list()[0].outcome == "errore"


def test_collected_unit_without_result_is_errore(tmp_path: Path) -> None:
    jobs, runner, db = make(tmp_path)
    job = jobs.start("apt_upgrade", {}, ["/bin/x"])
    set_unit(runner, job.id, "inactive", "not-found")
    got = jobs.get(job.id)
    assert got.state == "errore" and INTERRUPTED in got.log
    assert db.audit_list()[0].outcome == "errore"


def test_systemctl_failure_does_not_close(tmp_path: Path) -> None:
    jobs, runner, db = make(tmp_path)
    job = jobs.start("apt_upgrade", {}, ["/bin/x"])
    runner.responses[show(job.id)] = RunResult(1, "", "boh")
    runner.responses[journal(job.id)] = RunResult(0, "", "")
    assert jobs.get(job.id).state == "in_corso"
    assert db.audit_list()[0].outcome == "in_corso"


def test_job_log_keeps_last_64k(tmp_path: Path) -> None:
    jobs, runner, _ = make(tmp_path)
    job = jobs.start("apt_upgrade", {}, ["/bin/x"])
    set_unit(runner, job.id, "active", log="a" * 70000 + "FINE")
    log = jobs.get(job.id).log
    assert len(log.encode()) <= 65536 and log.endswith("FINE")


def test_restart_get_works_and_reconcile_closes_once(tmp_path: Path) -> None:
    jobs, runner, db = make(tmp_path)
    job = jobs.start("images_update", {"project": None}, ["/bin/x"])
    write_job_result(tmp_path / "state", job.id, 0)
    set_unit(runner, job.id, "inactive", "not-found")
    # "riavvio" dell'agente: nuovo JobRunner sulla stessa cartella
    jobs2 = JobRunner(runner, db, tmp_path / "state")
    assert jobs2.get(job.id).action == "images_update"
    assert jobs2.reconcile() == 0  # get() ha già chiuso la voce
    job2 = jobs2.start("apt_upgrade", {}, ["/bin/y"])
    write_job_result(tmp_path / "state", job2.id, 0)
    set_unit(runner, job2.id, "inactive", "not-found")
    jobs3 = JobRunner(runner, db, tmp_path / "state")
    assert jobs3.reconcile() == 1
    assert jobs3.reconcile() == 0
    assert {e.outcome for e in db.audit_list()} == {"ok"}


@pytest.mark.parametrize(
    "bad", ["x", "pokedex-job-1-ABCD", "pokedex-job-1-abc", "pokedex-job-1-abcd; rm", "../x"]
)
def test_get_rejects_invalid_id(tmp_path: Path, bad: str) -> None:
    jobs, runner, _ = make(tmp_path)
    with pytest.raises(ActionError) as e:
        jobs.get(bad)
    assert e.value.status == 404 and runner.calls == []


def test_get_unknown_valid_id_404(tmp_path: Path) -> None:
    jobs, runner, _ = make(tmp_path)
    with pytest.raises(ActionError) as e:
        jobs.get("pokedex-job-1700000000-abcd")
    assert e.value.status == 404 and runner.calls == []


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
    assert jobs.reconcile() == 0


def test_start_does_not_wait_for_the_oneshot_unit(tmp_path: Path) -> None:
    """Senza --no-block systemd-run aspetta la fine dell'unità oneshot (minuti per apt)."""
    jobs, runner, _ = make(tmp_path)
    jobs.start("apt_upgrade", {}, ["/bin/x"])
    argv = runner.calls[0]
    assert "--no-block" in argv and argv.index("--no-block") < argv.index("--")


def test_slow_systemd_run_keeps_the_job_open(tmp_path: Path) -> None:
    """Un systemd-run lento non cancella lo stato: il job può essere partito davvero."""
    jobs, runner, db = make(tmp_path)

    class Slow(dict):
        def __missing__(self, key):
            if key[0] == "systemd-run":
                return CommandTimeout("systemd-run")
            raise KeyError(key)

    runner.responses = Slow()
    job = jobs.start("apt_upgrade", {}, ["/bin/x"])
    assert job.state == "in_corso"
    assert (tmp_path / "state" / "jobs" / f"{job.id}.json").exists()
    assert db.audit_list()[0].outcome == "in_corso"
    set_unit(runner, job.id, "active")
    assert jobs.running("apt_upgrade")
    # l'unità non è mai partita: la riconciliazione chiude il job come errore
    set_unit(runner, job.id, "inactive", "not-found")
    assert jobs.reconcile() == 1
    assert db.audit_list()[0].outcome == "errore"


def test_running_skips_closed_jobs_without_commands(tmp_path: Path) -> None:
    jobs, runner, _ = make(tmp_path)
    job = jobs.start("apt_upgrade", {}, ["/bin/x"])
    write_job_result(tmp_path / "state", job.id, 0)
    set_unit(runner, job.id, "inactive", "not-found")
    assert jobs.get(job.id).state == "ok"
    runner.calls.clear()
    assert not jobs.running()
    assert runner.calls == []


def test_running_does_not_read_the_journal(tmp_path: Path) -> None:
    jobs, runner, _ = make(tmp_path)
    job = jobs.start("apt_upgrade", {}, ["/bin/x"])
    set_unit(runner, job.id, "active")
    runner.calls.clear()
    assert jobs.running("apt_upgrade")
    assert [c[0] for c in runner.calls] == ["systemctl"]


def test_running_closes_a_finished_job_once(tmp_path: Path) -> None:
    jobs, runner, db = make(tmp_path)
    job = jobs.start("apt_upgrade", {}, ["/bin/x"])
    write_job_result(tmp_path / "state", job.id, 0)
    set_unit(runner, job.id, "inactive", "not-found", "fatto")
    assert not jobs.running()
    assert db.audit_list()[0].outcome == "ok"
    runner.calls.clear()
    assert not jobs.running()
    assert runner.calls == []


def test_prune_removes_old_closed_jobs_only(tmp_path: Path) -> None:
    day = 86400
    state = tmp_path / "state"
    db = Db(tmp_path / "h.db", clock=lambda: 1_700_000_000)
    runner = FakeRunner({})
    runner.responses = Auto()
    old = JobRunner(runner, db, state, clock=lambda: 1_700_000_000 - 91 * day)
    closed_old = old.start("apt_upgrade", {}, ["/bin/x"])
    open_old = old.start("apt_upgrade", {}, ["/bin/x"])
    write_job_result(state, closed_old.id, 0)
    set_unit(runner, closed_old.id, "inactive", "not-found")
    set_unit(runner, open_old.id, "active")
    assert old.get(closed_old.id).state == "ok"
    jobs = JobRunner(runner, db, state, clock=lambda: 1_700_000_000)
    recent = jobs.start("apt_upgrade", {}, ["/bin/x"])
    write_job_result(state, recent.id, 0)
    set_unit(runner, recent.id, "inactive", "not-found")
    assert jobs.get(recent.id).state == "ok"

    assert jobs.prune(1_700_000_000, retention_days=90) == 1
    names = sorted(p.name for p in (state / "jobs").iterdir())
    assert f"{closed_old.id}.json" not in names
    assert f"{closed_old.id}.result.json" not in names
    assert f"{open_old.id}.json" in names  # aperto: mai cancellato
    assert f"{recent.id}.json" in names and f"{recent.id}.result.json" in names
    assert jobs.prune(1_700_000_000, retention_days=90) == 0
