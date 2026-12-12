import json
import re
from pathlib import Path

import pytest

from pokedex_agent.db import Db
from pokedex_azioni.config import Config, LockedRule
from pokedex_azioni.runner import CommandTimeout, FakeRunner, RunResult, ToolMissing
from pokedex_azioni.security import (
    IP_ADDR,
    JOURNAL_SSH,
    SS,
    TAILSCALE,
    WHO,
    parse_ss,
    read_security,
)

FIXTURES = Path(__file__).parent / "fixtures"
NOW = 1797069600  # 2026-12-12T10:00:00Z
IP_OUT = (
    "lo               UNKNOWN        127.0.0.1/8\n"
    "eth0             UP             192.168.1.10/24\n"
    "tailscale0       UNKNOWN        100.64.0.5/32\n"
)


def _fx(name: str) -> str:
    return (FIXTURES / name).read_text()


@pytest.fixture
def cfg() -> Config:
    return Config(allowed_login="fabio@example.com", locked_rules=[LockedRule(port="22")])


@pytest.fixture
def etc(tmp_path: Path) -> Path:
    (tmp_path / "etc").mkdir()
    (tmp_path / "etc" / "passwd").write_text(_fx("passwd"))
    (tmp_path / "etc" / "group").write_text(_fx("group"))
    return tmp_path


def responses() -> dict:
    return {
        tuple(SS): RunResult(0, _fx("ss.txt"), ""),
        tuple(TAILSCALE): RunResult(0, _fx("tailscale_status.json"), ""),
        tuple(WHO): RunResult(0, _fx("who.txt"), ""),
        tuple(JOURNAL_SSH): RunResult(0, _fx("journal_ssh.json"), ""),
        tuple(IP_ADDR): RunResult(0, IP_OUT, ""),
    }


@pytest.fixture
def db(tmp_path: Path) -> Db:
    return Db(tmp_path / "s" / "h.db")


def test_ss_parse_with_process():
    ls = parse_ss(_fx("ss.txt"))
    by = {(x.proto, x.address, x.port): x for x in ls}
    assert by[("tcp", "0.0.0.0", 22)].process == "sshd"
    assert by[("tcp", "::", 22)].process == "sshd"
    assert by[("tcp", "127.0.0.1", 8088)].process == "docker-proxy"
    assert by[("tcp", "*", 445)].process is None
    assert by[("udp", "127.0.0.53", 53)].process == "systemd-resolve"
    assert by[("udp", "0.0.0.0", 41641)].process == "tailscaled"
    assert len(ls) == 7


def test_ss_ignores_malformed_rows(caplog):
    assert parse_ss("tcp LISTEN\nnonsense\n") == []
    assert "ignorata" in caplog.text


def test_tailnet_from_status_json(db, cfg, etc):
    s = read_security(FakeRunner(responses()), db, cfg, NOW, etc)
    by = {p.name: p for p in s.tailnet}
    assert set(by) == {"badpi", "macbook-air", "phone"}
    assert by["macbook-air"].online and by["macbook-air"].os == "macOS"
    assert by["macbook-air"].ip == "100.64.0.7"
    assert by["macbook-air"].last_seen == "2026-12-12T09:58:00Z"
    assert by["phone"].online is False
    assert by["badpi"].last_seen is None
    assert s.lan_ip == "192.168.1.10" and s.tailscale_ip == "100.64.0.5"
    assert s.errors == []
    assert [x.user for x in s.sessions] == ["pi", "pi"]
    assert s.sessions[0].tty == "pts/0" and s.sessions[0].source == "192.168.1.20"
    assert s.sessions[0].since == "2026-12-12 10:00"
    assert s.sessions[1].source is None


def test_ssh_failed_count_and_new_ip(db, cfg, etc):
    db.mark_ips_initialised()
    db.seen_ip("192.168.1.20")
    s = read_security(FakeRunner(responses()), db, cfg, NOW, etc)
    # 30 h fa ignorato; "Invalid user admin" + "Failed password invalid user admin" = 1
    assert s.ssh_failed_24h == 3
    assert s.ssh_new_ips == ["198.51.100.7"]
    ok = [e for e in s.ssh_recent if e.ok]
    assert [(e.source_ip, e.method) for e in ok] == [
        ("192.168.1.20", "publickey"),
        ("198.51.100.7", "password"),
        ("192.168.1.20", "publickey"),
    ]
    assert s.ssh_recent[0].ts > s.ssh_recent[-1].ts  # più recenti per primi
    assert all(e.ts > NOW - 86400 for e in s.ssh_recent)
    # il secondo giro non segnala più l'IP
    s2 = read_security(FakeRunner(responses()), db, cfg, NOW, etc)
    assert s2.ssh_new_ips == []


def test_first_run_does_not_flag_ips(db, cfg, etc):
    s = read_security(FakeRunner(responses()), db, cfg, NOW, etc)
    assert s.ssh_new_ips == []
    assert db.seen_ip("198.51.100.7") is True and db.seen_ip("192.168.1.20") is True


def test_privileged_users_uid0_and_sudo(db, cfg, etc):
    s = read_security(FakeRunner(responses()), db, cfg, NOW, etc)
    assert s.privileged_users == ["backup", "deploy", "pi", "root"]


@pytest.mark.parametrize(
    "exc", [ToolMissing("tailscale"), CommandTimeout("tailscale"), RunResult(1, "", "boom")]
)
def test_failing_tailscale_does_not_fail(db, cfg, etc, exc, caplog):
    r = responses()
    r[tuple(TAILSCALE)] = exc
    s = read_security(FakeRunner(r), db, cfg, NOW, etc)
    assert s.tailnet == []
    assert s.errors == ["tailscale non disponibile"]
    assert s.listening and s.sessions  # altre fonti intatte
    assert "tailscale" in caplog.text


def test_bad_json_tailscale(db, cfg, etc):
    r = responses()
    r[tuple(TAILSCALE)] = RunResult(0, "{oops", "")
    s = read_security(FakeRunner(r), db, cfg, NOW, etc)
    assert s.tailnet == [] and s.errors == ["tailscale non disponibile"]


def test_every_source_failing(db, cfg, tmp_path):
    r = {k: ToolMissing(k[0]) for k in responses()}
    s = read_security(FakeRunner(r), db, cfg, NOW, tmp_path)  # niente /etc
    assert s.listening == [] and s.tailnet == [] and s.sessions == []
    assert s.ssh_recent == [] and s.ssh_failed_24h == 0 and s.privileged_users == []
    assert s.lan_ip is None and s.tailscale_ip is None
    assert len(s.errors) == 6
    assert "tailscale non disponibile" in s.errors
    json.dumps(s.model_dump())


def test_first_run_without_logins_still_initialises(db, cfg, etc):
    r = responses()
    r[tuple(JOURNAL_SSH)] = RunResult(0, "", "")
    read_security(FakeRunner(r), db, cfg, NOW, etc)
    assert db.ips_initialised()
    s = read_security(FakeRunner(responses()), db, cfg, NOW, etc)
    assert s.ssh_new_ips == ["192.168.1.20", "198.51.100.7"]


def test_azioni_does_not_import_agent():
    src = Path(__file__).parent.parent / "src" / "pokedex_azioni"
    for f in src.glob("*.py"):
        text = f.read_text()
        assert not re.search(r"^\s*(from|import)\s+pokedex_agent", text, re.M), f.name


def test_first_run_with_failed_journal_does_not_initialise(db, cfg, etc):
    r = responses()
    r[tuple(JOURNAL_SSH)] = ToolMissing("journalctl")
    s = read_security(FakeRunner(r), db, cfg, NOW, etc)
    assert not db.ips_initialised() and s.ssh_new_ips == []
    s2 = read_security(FakeRunner(responses()), db, cfg, NOW, etc)
    assert s2.ssh_new_ips == [] and db.ips_initialised()
