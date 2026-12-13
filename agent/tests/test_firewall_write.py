import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from varda_agent.db import Db
from varda_azioni import firewall as fw
from varda_azioni.config import AGENT_BIN, Config, LockedRule
from varda_azioni.containers import Container, PublishedPort
from varda_azioni.firewall import RuleSpec, UfwRule
from varda_azioni.models import ActionError
from varda_azioni.runner import CommandTimeout, FakeRunner, RunResult, ToolMissing

FIXTURES = Path(__file__).parent / "fixtures"
NOW = 1_700_000_000
OK = RunResult(0, "", "")
STATUS = ("ufw", "status", "numbered")
RESET = ("systemctl", "reset-failed", "varda-fw-rollback.timer", "varda-fw-rollback.service")
TIMER = (
    "systemd-run",
    "--unit=varda-fw-rollback",
    "--on-active=120",
    "--timer-property=AccuracySec=1s",
    AGENT_BIN,
    "fw-revert",
)
STOP = ("systemctl", "stop", "varda-fw-rollback.timer")
IS_ACTIVE = ("systemctl", "is-active", "varda-fw-rollback.timer")
RELOAD = ("ufw", "reload")
LAN_8080 = ("ufw", "allow", "proto", "tcp", "from", "192.168.1.0/24", "to", "any", "port", "8080")

SHIFTED = """Status: active

     To                         Action      From
     --                         ------      ----
[ 1] 22                         ALLOW IN    192.168.1.0/24
[ 2] 22                         ALLOW IN    100.64.0.0/10
[ 3] 9999/tcp                   ALLOW IN    192.168.1.0/24
[ 4] 32400/tcp                  ALLOW IN    Anywhere
[ 5] 8082 on tailscale0         ALLOW IN    Anywhere
[ 6] 8082                       ALLOW IN    192.168.1.0/24
[ 7] 445/tcp                    ALLOW IN    192.168.1.0/24
[ 8] 32400/tcp (v6)             ALLOW IN    Anywhere (v6)
[ 9] 8082 (v6) on tailscale0    ALLOW IN    Anywhere (v6)
"""


V4 = "*filter\n# ORIGINAL v4\nCOMMIT\n"
V6 = "*filter\n# ORIGINAL v6\nCOMMIT\n"


class Auto(dict):
    """Risponde OK ai comandi non elencati; registra comunque le chiamate (via FakeRunner)."""

    def __missing__(self, key):
        return OK


@pytest.fixture
def cfg(tmp_path: Path) -> Config:
    return Config(
        allowed_login="fabio@example.com",
        locked_rules=[
            LockedRule(port="22", source="192.168.1.0/24"),
            LockedRule(port="22", source="100.64.0.0/10"),
            LockedRule(port="443", proto="tcp", interface="tailscale0"),
        ],
        state_dir=tmp_path / "state",
    )


@pytest.fixture
def ufw_dir(tmp_path: Path) -> Path:
    d = tmp_path / "ufw"
    d.mkdir()
    (d / "user.rules").write_text(V4)
    (d / "user6.rules").write_text(V6)
    return d


@pytest.fixture
def db(tmp_path: Path) -> Db:
    return Db(tmp_path / "h.db", clock=lambda: NOW)


def make_runner(responses: dict | None = None) -> FakeRunner:
    r = FakeRunner({})
    r.responses = Auto(responses or {})
    return r


def add(**kw) -> RuleSpec:
    base = {"op": "add", "action": "allow", "port": "8080", "proto": "tcp", "source": "lan"}
    return RuleSpec(**{**base, **kw})


def fixture_rule(number: int) -> UfwRule:
    _, rules = fw.parse_ufw_status((FIXTURES / "ufw_status.txt").read_text(), _plain_cfg())
    return next(r for r in rules if r.number == number)


def _plain_cfg() -> Config:
    return Config(
        allowed_login="fabio@example.com",
        locked_rules=[
            LockedRule(port="22", source="192.168.1.0/24"),
            LockedRule(port="22", source="100.64.0.0/10"),
            LockedRule(port="443", proto="tcp", interface="tailscale0"),
        ],
    )


def delete(number: int) -> RuleSpec:
    return RuleSpec(op="delete", rule=fixture_rule(number))


def pending_file(cfg: Config) -> Path:
    return cfg.state_dir / "fw-pending.json"


def snapshot_dir(cfg: Config) -> Path:
    return cfg.state_dir / "fw-snapshot"


# --- spec e argv ---------------------------------------------------------------------


def test_add_lan_rule_argv(cfg):
    assert fw.to_ufw_argv(add(), cfg) == list(LAN_8080)


def test_add_tailscale_rule_argv(cfg):
    spec = add(port="9000", source="tailscale")
    assert fw.to_ufw_argv(spec, cfg) == [
        "ufw", "allow", "in", "on", "tailscale0", "to", "any", "port", "9000", "proto", "tcp",
    ]  # fmt: skip


def test_add_any_and_cidr_argv(cfg):
    assert fw.to_ufw_argv(add(source="any", proto=None, action="deny"), cfg) == [
        "ufw", "deny", "from", "any", "to", "any", "port", "8080",
    ]  # fmt: skip
    spec = add(source="cidr", cidr="10.1.2.3/8", port="6881:6891", proto="udp")
    assert spec.cidr == "10.0.0.0/8"
    assert fw.to_ufw_argv(spec, cfg) == [
        "ufw", "allow", "proto", "udp", "from", "10.0.0.0/8", "to", "any", "port", "6881:6891",
    ]  # fmt: skip
    assert add(source="cidr", cidr="2001:db8::1/32").cidr == "2001:db8::/32"


@pytest.mark.parametrize(
    "kw",
    [
        {"source": "cidr", "cidr": "10.0.0.300/8"},
        {"source": "cidr", "cidr": "not-a-net"},
        {"source": "cidr"},
        {"source": "lan", "cidr": "10.0.0.0/8"},
        {"port": "0"},
        {"port": "65536"},
        {"port": "80; rm -rf /"},
        {"port": "6000:6001", "proto": None},
        {"port": "7000:6000"},
        {"action": "reject"},
        {"proto": "icmp"},
    ],
)
def test_invalid_spec_rejected(kw):
    with pytest.raises(ValidationError):
        add(**kw)


def test_invalid_cidr_400():
    with pytest.raises(ActionError) as e:
        fw.parse_spec({"op": "add", "action": "allow", "port": "80", "proto": "tcp",
                       "source": "cidr", "cidr": "999.1.1.1/8"})  # fmt: skip
    assert e.value.status == 400


def test_delete_spec_needs_rule_and_add_needs_fields():
    with pytest.raises(ValidationError):
        RuleSpec(op="delete")
    with pytest.raises(ValidationError):
        RuleSpec(op="add", port="80", source="lan")
    with pytest.raises(ValidationError):
        RuleSpec(op="delete", rule=fixture_rule(6), port="80")


# --- rifiuti -------------------------------------------------------------------------


@pytest.mark.parametrize(
    "kw",
    [
        {"port": "22"},
        {"port": "22", "source": "any", "action": "deny"},
        {"port": "20:30", "proto": "tcp"},
        {"port": "443", "source": "tailscale"},
        {"port": "400:500", "proto": "udp", "source": "cidr", "cidr": "10.0.0.0/8"},
    ],
)
def test_port_22_refused(cfg, ufw_dir, db, kw):
    runner = make_runner()
    with pytest.raises(ActionError) as e:
        fw.apply(runner, db, cfg, add(**kw), NOW, ufw_dir=ufw_dir)
    assert e.value.status == 409
    with pytest.raises(ActionError) as e2:
        fw.preview(runner, cfg, add(**kw))
    assert e2.value.status == 409
    assert runner.calls == []
    assert not pending_file(cfg).exists()


def test_delete_locked_refused(cfg, ufw_dir, db):
    runner = make_runner()
    for n in (1, 2):
        with pytest.raises(ActionError) as e:
            fw.apply(runner, db, cfg, delete(n), NOW, ufw_dir=ufw_dir)
        assert e.value.status == 409
    # porta 22 anche se non è una regola bloccata; il flag "locked" del client è ignorato
    rule = fixture_rule(5).model_copy(update={"port": "22", "locked": False})
    with pytest.raises(ActionError) as e:
        fw.apply(runner, db, cfg, RuleSpec(op="delete", rule=rule), NOW, ufw_dir=ufw_dir)
    assert e.value.status == 409
    locked443 = fixture_rule(4).model_copy(update={"port": "443", "proto": "tcp", "locked": False})
    with pytest.raises(ActionError):
        fw.preview(runner, cfg, RuleSpec(op="delete", rule=locked443))
    # profili applicazione / "Anywhere": porta non numerica → non gestibile
    anyport = fixture_rule(5).model_copy(update={"port": "OpenSSH"})
    with pytest.raises(ActionError) as e:
        fw.preview(runner, cfg, RuleSpec(op="delete", rule=anyport))
    assert e.value.status == 409
    assert runner.calls == []


# --- anteprima -----------------------------------------------------------------------


def test_preview_add_dry_run(cfg):
    dry = ("ufw", "--dry-run", *LAN_8080[1:])
    runner = make_runner({dry: RunResult(0, "*filter\n-A ufw-user-input ...\n", "")})
    p = fw.preview(runner, cfg, add())
    assert p.argv == list(LAN_8080)
    assert "ufw-user-input" in p.dry_run_output
    assert runner.calls == [list(dry)]
    assert not cfg.state_dir.exists()


def test_preview_delete_resolves_by_content(cfg):
    runner = make_runner({STATUS: RunResult(0, SHIFTED, "")})
    p = fw.preview(runner, cfg, delete(6))
    # senza --force ufw chiede (y|n) anche in simulazione: con stdin vuoto stampa "Aborted".
    # --dry-run deve venire prima di --force: ufw legge i due flag solo in quest'ordine.
    assert runner.calls == [list(STATUS), ["ufw", "--dry-run", "--force", "delete", "7"]]
    assert p.argv == ["ufw", "--force", "delete", "7"]


def test_preview_delete_shows_real_dry_run_output(cfg):
    # stato e simulazione reali della Pi (13/12/2026); la simulazione era di `delete 1`,
    # qui la si usa come risposta all'eliminazione della 4 (8082 dalla LAN, non bloccata)
    status = (FIXTURES / "ufw_status_pi.txt").read_text()
    dry_out = (FIXTURES / "ufw_dry_run_delete_1_pi.txt").read_text()
    _, rules = fw.parse_ufw_status(status, _plain_cfg())
    target = next(r for r in rules if r.number == 4)
    dry = ("ufw", "--dry-run", "--force", "delete", "4")
    runner = make_runner({STATUS: RunResult(0, status, ""), dry: RunResult(0, dry_out, "")})
    p = fw.preview(runner, cfg, RuleSpec(op="delete", rule=target))
    assert p.argv == ["ufw", "--force", "delete", "4"]
    assert p.dry_run_output.startswith("*filter") and "COMMIT" in p.dry_run_output
    assert not cfg.state_dir.exists()


def test_preview_ufw_error_is_400(cfg):
    dry = ("ufw", "--dry-run", *LAN_8080[1:])
    runner = make_runner({dry: RunResult(1, "", "ERROR: bad port")})
    with pytest.raises(ActionError) as e:
        fw.preview(runner, cfg, add())
    assert e.value.status == 400


# --- applicazione --------------------------------------------------------------------


def test_apply_order_snapshot_then_timer_then_rule(cfg, ufw_dir, db, monkeypatch):
    seen: list[str] = []
    runner = make_runner()
    orig_run = runner.run

    def spy(argv, timeout=30):
        # al momento del timer e della regola, snapshot e pending devono già esistere
        seen.append(
            f"{argv[0]}:{(snapshot_dir(cfg) / 'user.rules').exists()}"
            f":{(snapshot_dir(cfg) / 'user6.rules').exists()}:{pending_file(cfg).exists()}"
        )
        return orig_run(argv, timeout)

    monkeypatch.setattr(runner, "run", spy)
    p = fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    assert runner.calls == [list(RESET), list(TIMER), list(LAN_8080)]
    assert seen == ["systemctl:True:True:True", "systemd-run:True:True:True", "ufw:True:True:True"]
    assert p.deadline == NOW + 120 and p.seconds_left == 120
    data = json.loads(pending_file(cfg).read_text())
    assert data["deadline"] == NOW + 120 and data["audit_id"] == p.audit_id
    assert data["spec"]["port"] == "8080" and data["description"] == p.description
    assert (snapshot_dir(cfg) / "user.rules").read_text() == V4
    assert (snapshot_dir(cfg) / "user6.rules").read_text() == V6
    entry = db.audit_list()[0]
    assert entry.action == "firewall" and entry.outcome == "in_corso"
    assert entry.params["port"] == "8080"
    assert fw.pending(cfg, NOW + 30).seconds_left == 90


@pytest.mark.parametrize("failure", [RunResult(1, "", "Unit already exists"), ToolMissing("x")])
def test_apply_aborts_if_timer_creation_fails(cfg, ufw_dir, db, failure):
    runner = make_runner({TIMER: failure})
    with pytest.raises(ActionError) as e:
        fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    assert e.value.status == 500
    assert not any(c[0] == "ufw" for c in runner.calls)
    assert not pending_file(cfg).exists()
    assert not snapshot_dir(cfg).exists()
    assert db.audit_list()[0].outcome == "errore"


def test_apply_reset_failed_error_is_ignored(cfg, ufw_dir, db):
    runner = make_runner({RESET: ToolMissing("systemctl")})
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    assert runner.calls[-1] == list(LAN_8080)


def test_apply_aborts_if_snapshot_missing(cfg, ufw_dir, db):
    (ufw_dir / "user6.rules").unlink()
    runner = make_runner()
    with pytest.raises(ActionError) as e:
        fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    assert e.value.status == 500
    assert runner.calls == []
    assert not pending_file(cfg).exists()


def test_apply_rule_failure_reverts_immediately(cfg, ufw_dir, db):
    runner = make_runner({LAN_8080: RunResult(1, "", "ERROR")})
    with pytest.raises(ActionError) as e:
        fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    assert e.value.status == 500
    assert runner.calls[-2:] == [list(RELOAD), list(STOP)]
    assert not pending_file(cfg).exists()
    entry = db.audit_list()[0]
    assert entry.outcome == "annullato" and "regola non applicata" in entry.log


def test_delete_resolves_number_by_content(cfg, ufw_dir, db):
    runner = make_runner({STATUS: RunResult(0, SHIFTED, "")})
    fw.apply(runner, db, cfg, delete(6), NOW, ufw_dir=ufw_dir)  # era la 6, ora è la 7
    assert runner.calls == [
        list(RESET),
        list(TIMER),
        list(STATUS),
        ["ufw", "--force", "delete", "7"],
    ]
    assert ["ufw", "--force", "delete", "6"] not in runner.calls


def test_delete_v6_twin_resolved_separately(cfg, ufw_dir, db):
    runner = make_runner({STATUS: RunResult(0, SHIFTED, "")})
    fw.apply(runner, db, cfg, delete(7), NOW, ufw_dir=ufw_dir)  # 32400/tcp (v6)
    assert runner.calls[-1] == ["ufw", "--force", "delete", "8"]


def test_delete_missing_rule_409_and_cleans_pending(cfg, ufw_dir, db):
    gone = SHIFTED.replace("[ 7] 445/tcp                    ALLOW IN    192.168.1.0/24\n", "")
    runner = make_runner({STATUS: RunResult(0, gone, "")})
    with pytest.raises(ActionError) as e:
        fw.apply(runner, db, cfg, delete(6), NOW, ufw_dir=ufw_dir)
    assert e.value.status == 409
    assert not any(c[:3] == ["ufw", "--force", "delete"] for c in runner.calls)
    assert list(STOP) in runner.calls
    assert not pending_file(cfg).exists()
    assert not snapshot_dir(cfg).exists()
    assert db.audit_list()[0].outcome == "annullato"
    assert fw.pending(cfg, NOW) is None


def test_delete_ambiguous_rule_409(cfg, ufw_dir, db):
    dup = SHIFTED + "[10] 445/tcp                    ALLOW IN    192.168.1.0/24\n"
    runner = make_runner({STATUS: RunResult(0, dup, "")})
    with pytest.raises(ActionError) as e:
        fw.apply(runner, db, cfg, delete(6), NOW, ufw_dir=ufw_dir)
    assert e.value.status == 409
    assert not any(c[:3] == ["ufw", "--force", "delete"] for c in runner.calls)


def test_second_apply_while_pending_is_409(cfg, ufw_dir, db):
    runner = make_runner()
    first = fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    calls = len(runner.calls)
    (ufw_dir / "user.rules").write_text("CHANGED\n")
    with pytest.raises(ActionError) as e:
        fw.apply(runner, db, cfg, add(port="9000"), NOW + 5, ufw_dir=ufw_dir)
    assert e.value.status == 409
    assert len(runner.calls) == calls  # nessun comando
    assert (snapshot_dir(cfg) / "user.rules").read_text() == V4
    assert fw.pending(cfg, NOW + 5).audit_id == first.audit_id
    assert len(db.audit_list()) == 1


# --- conferma ------------------------------------------------------------------------


def test_confirm_stops_timer_and_clears(cfg, ufw_dir, db):
    runner = make_runner()
    p = fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    res = fw.confirm(runner, db, cfg, NOW + 10)
    assert runner.calls[-1] == list(STOP)
    assert res.ok and res.audit_id == p.audit_id
    assert not pending_file(cfg).exists() and not snapshot_dir(cfg).exists()
    assert db.audit_list()[0].outcome == "ok"
    with pytest.raises(ActionError) as e:
        fw.confirm(runner, db, cfg, NOW + 10)
    assert e.value.status == 409


def test_confirm_keeps_pending_if_timer_stop_fails(cfg, ufw_dir, db):
    runner = make_runner({STOP: RunResult(1, "", "boom")})
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    with pytest.raises(ActionError) as e:
        fw.confirm(runner, db, cfg, NOW + 10)
    assert e.value.status == 500
    assert "annullata automaticamente" in str(e.value)
    assert pending_file(cfg).exists()
    assert db.audit_list()[0].outcome == "in_corso"


# --- annullamento --------------------------------------------------------------------


def test_revert_restores_snapshot_and_reloads(cfg, ufw_dir, db):
    runner = make_runner()
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    (ufw_dir / "user.rules").write_text("CHANGED v4\n")
    (ufw_dir / "user6.rules").write_text("CHANGED v6\n")
    n = len(runner.calls)
    fw.revert(runner, db, cfg, reason="tempo scaduto", ufw_dir=ufw_dir)
    assert runner.calls[n:] == [list(RELOAD), list(STOP)]
    assert (ufw_dir / "user.rules").read_text() == V4
    assert (ufw_dir / "user6.rules").read_text() == V6
    assert not pending_file(cfg).exists() and not snapshot_dir(cfg).exists()
    entry = db.audit_list()[0]
    assert entry.outcome == "annullato" and "tempo scaduto" in entry.log
    # idempotente
    fw.revert(runner, db, cfg, reason="ancora", ufw_dir=ufw_dir)
    assert len(runner.calls) == n + 2
    assert db.audit_list()[0].log == entry.log


def test_revert_keeps_pending_if_reload_fails(cfg, ufw_dir, db):
    runner = make_runner({RELOAD: RunResult(1, "", "reload failed")})
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    (ufw_dir / "user.rules").write_text("CHANGED v4\n")
    with pytest.raises(ActionError):
        fw.revert(runner, db, cfg, reason="tempo scaduto", ufw_dir=ufw_dir)
    assert (ufw_dir / "user.rules").read_text() == V4
    assert pending_file(cfg).exists()
    assert list(STOP) not in runner.calls  # il timer resta: riproverà
    runner.responses[RELOAD] = OK
    fw.revert(runner, db, cfg, reason="riprova", ufw_dir=ufw_dir)
    assert not pending_file(cfg).exists()
    assert db.audit_list()[0].outcome == "annullato"


def test_revert_without_pending_is_noop(cfg, ufw_dir, db):
    runner = make_runner()
    fw.revert(runner, db, cfg, reason="x", ufw_dir=ufw_dir)
    assert runner.calls == []


# --- recupero all'avvio --------------------------------------------------------------


def test_startup_recovery_reverts_when_timer_missing(cfg, ufw_dir, db):
    runner = make_runner()
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    (ufw_dir / "user.rules").write_text("CHANGED v4\n")
    # nuovo processo dopo il riavvio: il timer transitorio non c'è più
    runner2 = make_runner({IS_ACTIVE: RunResult(3, "inactive\n", "")})
    fw.recover_on_startup(runner2, db, cfg, NOW + 60, ufw_dir=ufw_dir)
    assert runner2.calls[0] == list(IS_ACTIVE)
    assert list(RELOAD) in runner2.calls
    assert (ufw_dir / "user.rules").read_text() == V4
    assert not pending_file(cfg).exists()
    entry = db.audit_list()[0]
    assert entry.outcome == "annullato" and "riavvio durante la finestra" in entry.log


def test_startup_recovery_keeps_active_timer(cfg, ufw_dir, db):
    runner = make_runner()
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    (ufw_dir / "user.rules").write_text("CHANGED v4\n")
    runner2 = make_runner({IS_ACTIVE: RunResult(0, "active\n", "")})
    fw.recover_on_startup(runner2, db, cfg, NOW + 500, ufw_dir=ufw_dir)
    assert runner2.calls == [list(IS_ACTIVE)]
    assert pending_file(cfg).exists()
    assert (ufw_dir / "user.rules").read_text() == "CHANGED v4\n"


def test_startup_recovery_without_pending_does_nothing(cfg, ufw_dir, db):
    runner = make_runner()
    fw.recover_on_startup(runner, db, cfg, NOW, ufw_dir=ufw_dir)
    assert runner.calls == []


# --- stato ---------------------------------------------------------------------------


def test_read_firewall_status(cfg, ufw_dir, db):
    port = PublishedPort(
        host_ip="0.0.0.0", host_port=32400, container_port=32400, proto="tcp",
        all_interfaces=True,
    )  # fmt: skip
    local = port.model_copy(update={"host_ip": "127.0.0.1", "all_interfaces": False})
    c = Container(
        name="plex", image="i", state="running", raw_state="running", health=None,
        status_text="Up", project=None, project_dir=None, published=[port, local],
        restartable=True,
    )  # fmt: skip
    runner = make_runner({STATUS: RunResult(0, (FIXTURES / "ufw_status.txt").read_text(), "")})
    st = fw.read_firewall(runner, cfg, [c], NOW)
    assert st.active and len(st.rules) == 8 and st.pending is None
    assert [(b.container, b.port.host_port) for b in st.docker_bypass] == [("plex", 32400)]
    fw.apply(make_runner(), db, cfg, add(), NOW, ufw_dir=ufw_dir)
    assert fw.read_firewall(runner, cfg, [], NOW + 10).pending.seconds_left == 110


def test_apply_aborts_on_timer_timeout(cfg, ufw_dir, db):
    runner = make_runner({TIMER: CommandTimeout("systemd-run")})
    with pytest.raises(ActionError):
        fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    assert not any(c[0] == "ufw" for c in runner.calls)
    assert not pending_file(cfg).exists()


# --- fix round 1 ---------------------------------------------------------------------


@pytest.mark.parametrize("port", ["٢٢", "２２", "٤٤٣", "2٢", "٢٠:٣٠"])
def test_unicode_digit_ports_never_reach_ufw(cfg, ufw_dir, db, port):
    with pytest.raises(ActionError) as e:
        fw.parse_spec({"op": "add", "action": "allow", "port": port, "proto": "tcp",
                       "source": "any"})  # fmt: skip
    assert e.value.status in (400, 409)
    # anche aggirando la validazione del modello, il controllo fallisce chiuso
    spec = add().model_copy(update={"port": port})
    runner = make_runner()
    for call in (lambda: fw.preview(runner, cfg, spec),
                 lambda: fw.apply(runner, db, cfg, spec, NOW, ufw_dir=ufw_dir)):  # fmt: skip
        with pytest.raises(ActionError) as e2:
            call()
        assert e2.value.status in (400, 409)
    assert runner.calls == []


def test_unicode_digit_rule_number_ignored(cfg):
    text = "Status: active\n[٣] 8080/tcp                  ALLOW IN    Anywhere\n"
    assert fw.parse_ufw_status(text, cfg) == (True, [])


def test_confirm_after_deadline_is_409(cfg, ufw_dir, db):
    runner = make_runner()
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    n = len(runner.calls)
    with pytest.raises(ActionError) as e:
        fw.confirm(runner, db, cfg, NOW + 120)
    assert e.value.status == 409 and "tempo scaduto" in str(e.value)
    assert len(runner.calls) == n
    assert pending_file(cfg).exists()


def test_reconcile_reverts_overdue_pending_without_timer(cfg, ufw_dir, db):
    runner = make_runner({IS_ACTIVE: RunResult(3, "inactive\n", "")})
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    (ufw_dir / "user.rules").write_text("CHANGED\n")
    n = len(runner.calls)
    # entro deadline + 5: non si tocca nulla (il timer potrebbe stare per scattare)
    assert fw.reconcile_firewall(runner, db, cfg, NOW + 124, ufw_dir=ufw_dir) is False
    assert len(runner.calls) == n
    assert fw.reconcile_firewall(runner, db, cfg, NOW + 125, ufw_dir=ufw_dir) is True
    assert (ufw_dir / "user.rules").read_text() == V4
    assert not pending_file(cfg).exists()
    entry = db.audit_list()[0]
    assert entry.outcome == "annullato" and "annullamento automatico (ripreso)" in entry.log
    assert fw.reconcile_firewall(runner, db, cfg, NOW + 200, ufw_dir=ufw_dir) is False


def test_reconcile_leaves_active_timer(cfg, ufw_dir, db):
    runner = make_runner({IS_ACTIVE: RunResult(0, "active\n", "")})
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    assert fw.reconcile_firewall(runner, db, cfg, NOW + 500, ufw_dir=ufw_dir) is False
    assert pending_file(cfg).exists()


def test_reconcile_retries_after_failed_revert(cfg, ufw_dir, db):
    runner = make_runner({RELOAD: RunResult(1, "", "boom"),
                          IS_ACTIVE: RunResult(3, "inactive\n", "")})  # fmt: skip
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    with pytest.raises(ActionError):
        fw.revert(runner, db, cfg, reason="tempo scaduto", ufw_dir=ufw_dir)
    assert fw.reconcile_firewall(runner, db, cfg, NOW + 200, ufw_dir=ufw_dir) is False
    assert pending_file(cfg).exists()
    runner.responses[RELOAD] = OK
    assert fw.reconcile_firewall(runner, db, cfg, NOW + 260, ufw_dir=ufw_dir) is True
    assert not pending_file(cfg).exists()


@pytest.mark.parametrize("content", ["", "garbage\n", "*filter\nno commit\n"])
def test_revert_refuses_invalid_snapshot(cfg, ufw_dir, db, content):
    runner = make_runner()
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    (snapshot_dir(cfg) / "user6.rules").write_text(content)
    (ufw_dir / "user.rules").write_text("CHANGED v4\n")
    n = len(runner.calls)
    with pytest.raises(ActionError) as e:
        fw.revert(runner, db, cfg, reason="tempo scaduto", ufw_dir=ufw_dir)
    assert e.value.status == 500 and "intervento manuale" in str(e.value)
    assert (ufw_dir / "user.rules").read_text() == "CHANGED v4\n"  # nulla sovrascritto
    assert (ufw_dir / "user6.rules").read_text() == V6
    assert pending_file(cfg).exists()
    assert len(runner.calls) == n


def test_lock_wait_is_bounded(cfg, ufw_dir, db, monkeypatch):
    import fcntl

    monkeypatch.setattr(fw, "LOCK_WAIT_S", 0.3)
    cfg.state_dir.mkdir(parents=True)
    with open(cfg.state_dir / "fw.lock", "w") as other:
        fcntl.flock(other, fcntl.LOCK_EX)  # un altro processo tiene il lock
        runner = make_runner()
        with pytest.raises(ActionError) as e:
            fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
        assert e.value.status == 503 and "occupato" in str(e.value)
        assert runner.calls == []


def test_apply_refuses_unusable_snapshot(cfg, ufw_dir, db):
    (ufw_dir / "user.rules").write_text("")
    runner = make_runner()
    with pytest.raises(ActionError) as e:
        fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    assert e.value.status == 500
    assert runner.calls == []
    assert not pending_file(cfg).exists() and not snapshot_dir(cfg).exists()


# --- annullamento a mano ed esito dell'ultima modifica --------------------------------


def last_file(cfg: Config) -> Path:
    return cfg.state_dir / "fw-last.json"


def test_revert_now_restores_snapshot_and_records_manual(cfg, ufw_dir, db):
    runner = make_runner()
    p = fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    (ufw_dir / "user.rules").write_text("CHANGED v4\n")
    (ufw_dir / "user6.rules").write_text("CHANGED v6\n")
    n = len(runner.calls)
    res = fw.revert_now(runner, db, cfg, NOW + 30, ufw_dir=ufw_dir)
    assert res.ok and res.audit_id == p.audit_id
    assert res.message == "Modifica del firewall annullata"
    assert runner.calls[n:] == [list(RELOAD), list(STOP)]
    assert (ufw_dir / "user.rules").read_text() == V4
    assert (ufw_dir / "user6.rules").read_text() == V6
    assert not pending_file(cfg).exists() and not snapshot_dir(cfg).exists()
    entry = db.audit_list()[0]
    assert entry.outcome == "annullato" and "annullata a mano" in entry.log
    assert fw.last_change(cfg) == fw.LastChange(
        description=p.description, outcome="annullata_a_mano", at=NOW + 30
    )


def test_revert_now_without_pending_is_409(cfg, ufw_dir, db):
    runner = make_runner()
    with pytest.raises(ActionError) as e:
        fw.revert_now(runner, db, cfg, NOW, ufw_dir=ufw_dir)
    assert e.value.status == 409
    assert str(e.value) == "nessuna modifica del firewall in attesa"
    assert runner.calls == []
    assert fw.last_change(cfg) is None


def test_revert_now_after_timer_already_reverted_is_409(cfg, ufw_dir, db):
    """Il timer e il pulsante insieme: fw.lock li mette in fila, il secondo trova niente."""
    runner = make_runner()
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    fw.revert(runner, db, cfg, reason="nessuna conferma", ufw_dir=ufw_dir, now=NOW + 120)
    with pytest.raises(ActionError) as e:
        fw.revert_now(runner, db, cfg, NOW + 121, ufw_dir=ufw_dir)
    assert e.value.status == 409
    assert runner.calls.count(list(RELOAD)) == 1  # nessun secondo reload
    last = fw.last_change(cfg)
    assert last is not None and last.outcome == "annullata_auto" and last.at == NOW + 120


def test_revert_now_waits_for_fw_lock(cfg, ufw_dir, db, monkeypatch):
    import fcntl

    runner = make_runner()
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    monkeypatch.setattr(fw, "LOCK_WAIT_S", 0.3)
    n = len(runner.calls)
    with open(cfg.state_dir / "fw.lock", "w") as other:
        fcntl.flock(other, fcntl.LOCK_EX)  # `fw-revert` del timer sta lavorando
        with pytest.raises(ActionError) as e:
            fw.revert_now(runner, db, cfg, NOW + 30, ufw_dir=ufw_dir)
    assert e.value.status == 503
    assert len(runner.calls) == n
    assert pending_file(cfg).exists()


def test_revert_now_keeps_pending_if_reload_fails(cfg, ufw_dir, db):
    runner = make_runner({RELOAD: RunResult(1, "", "reload failed")})
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    with pytest.raises(ActionError) as e:
        fw.revert_now(runner, db, cfg, NOW + 30, ufw_dir=ufw_dir)
    assert e.value.status == 500
    assert pending_file(cfg).exists()
    assert list(STOP) not in runner.calls  # il timer resta: annullerà lui
    assert fw.last_change(cfg) is None


def test_last_change_confirmed(cfg, ufw_dir, db):
    runner = make_runner()
    p = fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    fw.confirm(runner, db, cfg, NOW + 10)
    assert fw.last_change(cfg) == fw.LastChange(
        description=p.description, outcome="confermata", at=NOW + 10
    )


def test_last_change_timer_revert_is_auto(cfg, ufw_dir, db, monkeypatch):
    runner = make_runner()
    p = fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    monkeypatch.setattr(fw.time, "time", lambda: NOW + 120.7)
    fw.revert(runner, db, cfg, reason="nessuna conferma", ufw_dir=ufw_dir)  # come `fw-revert`
    assert fw.last_change(cfg) == fw.LastChange(
        description=p.description, outcome="annullata_auto", at=NOW + 120
    )


def test_last_change_reconcile_is_auto(cfg, ufw_dir, db):
    runner = make_runner({IS_ACTIVE: RunResult(3, "inactive\n", "")})
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    assert fw.reconcile_firewall(runner, db, cfg, NOW + 125, ufw_dir=ufw_dir) is True
    last = fw.last_change(cfg)
    assert last is not None and last.outcome == "annullata_auto" and last.at == NOW + 125


def test_last_change_startup_recovery_is_auto(cfg, ufw_dir, db):
    runner = make_runner()
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    runner2 = make_runner({IS_ACTIVE: RunResult(3, "inactive\n", "")})
    fw.recover_on_startup(runner2, db, cfg, NOW + 60, ufw_dir=ufw_dir)
    last = fw.last_change(cfg)
    assert last is not None and last.outcome == "annullata_auto" and last.at == NOW + 60


def test_last_change_keeps_previous_when_apply_rule_fails(cfg, ufw_dir, db):
    """Una regola mai applicata non è un esito da mostrare: resta quello di prima."""
    runner = make_runner()
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    fw.confirm(runner, db, cfg, NOW + 10)
    before = fw.last_change(cfg)
    runner.responses[LAN_8080] = RunResult(1, "", "ERROR")
    with pytest.raises(ActionError):
        fw.apply(runner, db, cfg, add(), NOW + 20, ufw_dir=ufw_dir)
    assert fw.last_change(cfg) == before


@pytest.mark.parametrize(
    "content",
    [
        "",
        "garbage",
        "[]",
        '{"description": "x", "outcome": "boh", "at": 1}',
        '{"description": "x", "outcome": "confermata"}',
        '{"description": "x", "outcome": "confermata", "at": "ieri"}',
    ],
)
def test_last_change_corrupt_file_is_none(cfg, content):
    cfg.state_dir.mkdir(parents=True)
    last_file(cfg).write_text(content)
    assert fw.last_change(cfg) is None


def test_last_change_missing_file_is_none(cfg):
    assert fw.last_change(cfg) is None


def test_last_change_write_failure_does_not_break_confirm(cfg, ufw_dir, db, monkeypatch):
    runner = make_runner()
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    real = fw._atomic_write

    def flaky(path, data, mode=None):
        if path.name == "fw-last.json":
            raise OSError("disco pieno")
        real(path, data, mode)

    monkeypatch.setattr(fw, "_atomic_write", flaky)
    assert fw.confirm(runner, db, cfg, NOW + 10).ok
    assert not pending_file(cfg).exists()
    assert fw.last_change(cfg) is None


def test_read_firewall_includes_last_change(cfg, ufw_dir, db):
    runner = make_runner({STATUS: RunResult(0, (FIXTURES / "ufw_status.txt").read_text(), "")})
    assert fw.read_firewall(runner, cfg, [], NOW).last_change is None
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    fw.revert_now(runner, db, cfg, NOW + 5, ufw_dir=ufw_dir)
    status = fw.read_firewall(runner, cfg, [], NOW + 6)
    assert status.pending is None
    assert status.last_change is not None and status.last_change.outcome == "annullata_a_mano"


# --- R26: ripristino impossibile → esito "errore" ---------------------------------------


def _drop_snapshot(cfg: Config) -> None:
    import shutil

    shutil.rmtree(snapshot_dir(cfg))


def _assert_error_outcome(cfg: Config, description: str, at: int, why: str) -> None:
    last = fw.last_change(cfg)
    assert last is not None and last.outcome == "errore" and last.at == at
    assert why in last.description and description in last.description
    assert "controllare ufw" in last.description


def test_timer_revert_without_snapshot_records_error(cfg, ufw_dir, db, monkeypatch):
    runner = make_runner()
    p = fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    _drop_snapshot(cfg)
    monkeypatch.setattr(fw.time, "time", lambda: NOW + 120.2)
    fw.revert(runner, db, cfg, reason="nessuna conferma", ufw_dir=ufw_dir)  # come `fw-revert`
    _assert_error_outcome(cfg, p.description, NOW + 120, "copia delle regole mancante")
    assert list(RELOAD) not in runner.calls


def test_reconcile_without_snapshot_records_error(cfg, ufw_dir, db):
    runner = make_runner({IS_ACTIVE: RunResult(3, "inactive\n", "")})
    p = fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    _drop_snapshot(cfg)
    fw.reconcile_firewall(runner, db, cfg, NOW + 125, ufw_dir=ufw_dir)
    _assert_error_outcome(cfg, p.description, NOW + 125, "copia delle regole mancante")


def test_startup_recovery_without_snapshot_records_error(cfg, ufw_dir, db):
    runner = make_runner()
    p = fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    _drop_snapshot(cfg)
    runner2 = make_runner({IS_ACTIVE: RunResult(3, "inactive\n", "")})
    fw.recover_on_startup(runner2, db, cfg, NOW + 60, ufw_dir=ufw_dir)
    _assert_error_outcome(cfg, p.description, NOW + 60, "copia delle regole mancante")


def test_revert_now_without_snapshot_is_500_and_records_error(cfg, ufw_dir, db):
    runner = make_runner()
    p = fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    _drop_snapshot(cfg)
    with pytest.raises(ActionError) as e:
        fw.revert_now(runner, db, cfg, NOW + 30, ufw_dir=ufw_dir)
    assert e.value.status == 500
    assert "copia delle regole mancante" in str(e.value) and "controllare ufw" in str(e.value)
    assert list(RELOAD) not in runner.calls
    _assert_error_outcome(cfg, p.description, NOW + 30, "copia delle regole mancante")
    assert db.audit_list()[0].outcome == "errore"


@pytest.mark.parametrize("path", ["timer", "manual"])
def test_invalid_snapshot_records_error_and_keeps_pending(cfg, ufw_dir, db, path):
    runner = make_runner()
    p = fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    (snapshot_dir(cfg) / "user6.rules").write_text("garbage\n")
    with pytest.raises(ActionError) as e:
        if path == "timer":
            fw.revert(runner, db, cfg, reason="tempo scaduto", ufw_dir=ufw_dir, now=NOW + 120)
        else:
            fw.revert_now(runner, db, cfg, NOW + 120, ufw_dir=ufw_dir)
    assert e.value.status == 500
    assert pending_file(cfg).exists()
    _assert_error_outcome(cfg, p.description, NOW + 120, "copia delle regole non valida")


def test_error_outcome_replaced_by_newer_change(cfg, ufw_dir, db):
    runner = make_runner()
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    _drop_snapshot(cfg)
    fw.revert(runner, db, cfg, reason="nessuna conferma", ufw_dir=ufw_dir, now=NOW + 120)
    assert fw.last_change(cfg).outcome == "errore"
    fw.apply(runner, db, cfg, add(), NOW + 200, ufw_dir=ufw_dir)
    fw.confirm(runner, db, cfg, NOW + 210)
    assert fw.last_change(cfg).outcome == "confermata"


def test_invalid_snapshot_text_does_not_claim_change_is_active():
    assert (
        fw.SNAPSHOT_INVALID
        == "copia delle regole non valida: la modifica potrebbe essere ancora attiva"
    )


def test_apply_rule_failure_with_missing_snapshot_does_not_claim_reverted(cfg, ufw_dir, db):
    """Revert interno ad apply senza copia: il messaggio non dice "modifica annullata"."""

    class Runner(FakeRunner):
        def run(self, argv, timeout=30):
            if tuple(argv) == LAN_8080:
                _drop_snapshot(cfg)
                self.calls.append(list(argv))
                return RunResult(1, "", "ERROR")
            return super().run(argv, timeout)

    runner = Runner({})
    runner.responses = Auto({})
    with pytest.raises(ActionError) as e:
        fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    assert e.value.status == 500
    assert "annullata" not in str(e.value) and "nessuna modifica applicata" not in str(e.value)
    assert "controllare ufw" in str(e.value)
    assert fw.last_change(cfg).outcome == "errore"


def test_revert_reports_whether_rules_were_restored(cfg, ufw_dir, db):
    runner = make_runner()
    assert (
        fw.revert(runner, db, cfg, reason="x", ufw_dir=ufw_dir, now=NOW) is True
    )  # niente da fare
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    assert fw.revert(runner, db, cfg, reason="x", ufw_dir=ufw_dir, now=NOW + 120) is True
    fw.apply(runner, db, cfg, add(), NOW + 200, ufw_dir=ufw_dir)
    _drop_snapshot(cfg)
    assert fw.revert(runner, db, cfg, reason="x", ufw_dir=ufw_dir, now=NOW + 320) is False


# --- "Ho controllato ufw": chiusura dell'avviso di errore ------------------------------


def _error_state(cfg, ufw_dir, db) -> FakeRunner:
    runner = make_runner()
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    _drop_snapshot(cfg)
    fw.revert(runner, db, cfg, reason="nessuna conferma", ufw_dir=ufw_dir, now=NOW + 120)
    assert fw.last_change(cfg).outcome == "errore"
    return runner


def test_ack_error_records_manual_check_without_touching_rules(cfg, ufw_dir, db):
    _error_state(cfg, ufw_dir, db)
    before = [(ufw_dir / n).read_text() for n in ("user.rules", "user6.rules")]
    runner = make_runner()
    r = fw.ack_error(db, cfg, NOW + 500)
    assert r.ok and r.message == "Avviso del firewall chiuso"
    assert runner.calls == []
    assert [(ufw_dir / n).read_text() for n in ("user.rules", "user6.rules")] == before
    last = fw.last_change(cfg)
    assert last == fw.LastChange(
        description="controllo manuale di ufw dichiarato dalla dashboard",
        outcome="verificata_a_mano",
        at=NOW + 500,
    )
    entry = db.audit_list()[0]
    assert entry.id == r.audit_id and entry.action == "firewall_ack_error"
    assert entry.outcome == "ok" and "copia delle regole mancante" in entry.log


@pytest.mark.parametrize("outcome", [None, "confermata", "annullata_auto", "verificata_a_mano"])
def test_ack_error_without_error_is_409(cfg, db, outcome):
    if outcome:
        fw._record_last(cfg, "d", outcome, NOW)
    with pytest.raises(ActionError) as e:
        fw.ack_error(db, cfg, NOW)
    assert e.value.status == 409 and str(e.value) == "nessun errore del firewall da chiudere"
    assert db.audit_list() == []


def test_ack_error_refused_while_change_pending(cfg, ufw_dir, db):
    """Copia non valida: pending resta e il ripristino riprova; l'avviso tornerebbe subito."""
    runner = make_runner()
    fw.apply(runner, db, cfg, add(), NOW, ufw_dir=ufw_dir)
    (snapshot_dir(cfg) / "user6.rules").write_text("garbage\n")
    with pytest.raises(ActionError):
        fw.revert(runner, db, cfg, reason="tempo scaduto", ufw_dir=ufw_dir, now=NOW + 120)
    with pytest.raises(ActionError) as e:
        fw.ack_error(db, cfg, NOW + 200)
    assert e.value.status == 409 and "in attesa" in str(e.value)
    assert fw.last_change(cfg).outcome == "errore"


def test_ack_error_waits_for_fw_lock(cfg, ufw_dir, db, monkeypatch):
    import fcntl

    _error_state(cfg, ufw_dir, db)
    monkeypatch.setattr(fw, "LOCK_WAIT_S", 0.3)
    with open(cfg.state_dir / "fw.lock", "w") as other:
        fcntl.flock(other, fcntl.LOCK_EX)
        with pytest.raises(ActionError) as e:
            fw.ack_error(db, cfg, NOW + 500)
    assert e.value.status == 503
    assert fw.last_change(cfg).outcome == "errore"


def test_ack_error_write_failure_is_500_and_keeps_error(cfg, ufw_dir, db, monkeypatch):
    _error_state(cfg, ufw_dir, db)

    def fail(*a, **k):
        raise OSError("disco pieno")

    monkeypatch.setattr(fw, "_atomic_write", fail)
    with pytest.raises(ActionError) as e:
        fw.ack_error(db, cfg, NOW + 500)
    assert e.value.status == 500
    assert fw.last_change(cfg).outcome == "errore"
    assert db.audit_list()[0].outcome == "errore"


@pytest.mark.parametrize(
    ("host_ip", "bypass"),
    [
        ("0.0.0.0", True),
        ("::", True),
        ("192.168.1.10", True),  # solo LAN, ma Docker scavalca comunque ufw
        ("100.101.102.103", True),
        ("fd7a:115c:a1e0::1", True),
        ("127.0.0.1", False),
        ("127.0.0.53", False),
        ("::1", False),
    ],
)
def test_docker_bypass_any_non_loopback_host_ip(cfg, host_ip: str, bypass: bool):
    port = PublishedPort(
        host_ip=host_ip, host_port=8096, container_port=8096, proto="tcp",
        all_interfaces=host_ip in ("0.0.0.0", "::"),
    )  # fmt: skip
    c = Container(
        name="emby", image="i", state="running", raw_state="running", health=None,
        status_text="Up", project=None, project_dir=None, published=[port], restartable=True,
    )  # fmt: skip
    runner = make_runner({STATUS: RunResult(0, (FIXTURES / "ufw_status.txt").read_text(), "")})
    st = fw.read_firewall(runner, cfg, [c], NOW)
    assert bool(st.docker_bypass) is bypass
