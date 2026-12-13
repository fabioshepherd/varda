from pathlib import Path

import pytest

from varda_azioni.config import Config, LockedRule
from varda_azioni.firewall import UfwRule, is_locked, parse_ufw_status

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture
def cfg(example_config_path) -> Config:
    from varda_azioni.config import load_config

    return load_config(example_config_path)


@pytest.fixture
def parsed(cfg):
    return parse_ufw_status((FIXTURES / "ufw_status.txt").read_text(), cfg)


def test_parse_real_ufw_status(parsed):
    active, rules = parsed
    assert active is True
    assert [r.number for r in rules] == [1, 2, 3, 4, 5, 6, 7, 8]
    r = {x.number: x for x in rules}
    assert (r[1].port, r[1].proto, r[1].source, r[1].action, r[1].direction) == (
        "22",
        None,
        "192.168.1.0/24",
        "ALLOW",
        "IN",
    )
    assert r[3].port == "32400" and r[3].proto == "tcp" and r[3].source == "Anywhere"
    assert r[4].interface == "tailscale0" and r[4].port == "8082" and not r[4].v6
    assert r[4].to == "8082 on tailscale0"
    assert r[7].v6 and r[7].port == "32400" and r[7].source == "Anywhere (v6)"
    assert r[8].v6 and r[8].interface == "tailscale0" and r[8].port == "8082"
    assert not r[1].v6 and r[1].interface is None


def test_locked_rules_match_by_content(parsed):
    _, rules = parsed
    assert [r.number for r in rules if r.locked] == [1, 2]


def test_inactive_status(cfg):
    assert parse_ufw_status("Status: inactive\n", cfg) == (False, [])


def test_port_range_and_unparseable_line(cfg, caplog):
    text = (
        "Status: active\n\n     To      Action      From\n     --      ------      ----\n"
        "[ 1] 6881:6891/udp            ALLOW IN    Anywhere\n"
        "[ 2] garbage line\n"
        "[ 3] 53                       DENY OUT    10.0.0.0/8\n"
    )
    active, rules = parse_ufw_status(text, cfg)
    assert active
    assert [r.number for r in rules] == [1, 3]
    assert rules[0].port == "6881:6891" and rules[0].proto == "udp"
    assert rules[1].action == "DENY" and rules[1].direction == "OUT"
    assert "garbage" in caplog.text


def _rule(**kw) -> UfwRule:
    base = dict(
        number=1,
        to="x",
        action="ALLOW",
        direction="IN",
        source="Anywhere",
        interface=None,
        v6=False,
        port="443",
        proto="tcp",
        locked=False,
    )
    return UfwRule(**{**base, **kw})


def test_is_locked_matching_details():
    cfg = Config(
        allowed_login="fabio@example.com",
        locked_rules=[
            LockedRule(port="443", proto="tcp", interface="tailscale0"),
            LockedRule(port="22", source="192.168.1.0/24"),
        ],
    )
    assert is_locked(_rule(interface="tailscale0"), cfg)
    assert is_locked(_rule(interface="tailscale0", source="Anywhere (v6)", v6=True), cfg)
    assert not is_locked(_rule(interface="eth0"), cfg)
    assert not is_locked(_rule(interface=None), cfg)
    assert not is_locked(_rule(interface="tailscale0", proto="udp"), cfg)
    assert not is_locked(_rule(interface="tailscale0", source="192.168.1.0/24"), cfg)
    assert is_locked(_rule(port="22", proto=None, source="192.168.1.0/24"), cfg)
    assert is_locked(_rule(port="22", proto="tcp", source="192.168.1.0/24"), cfg)
    assert not is_locked(_rule(port="22", proto=None, source="Anywhere"), cfg)
    assert not is_locked(_rule(port="22", proto=None, source="10.0.0.0/8"), cfg)


def test_long_to_column_has_one_or_zero_spaces_before_action(cfg):
    text = (
        "Status: active\n\n"
        "[ 9] 443/tcp (v6) on tailscale0 ALLOW IN    Anywhere (v6)\n"
        "[10] 32400/tcp (v6) on tailscale0ALLOW IN    Anywhere (v6)\n"
        "[11] Anywhere on tailscale0       ALLOW IN    Anywhere\n"
    )
    _, rules = parse_ufw_status(text, cfg)
    r = {x.number: x for x in rules}
    assert sorted(r) == [9, 10, 11]
    assert (r[9].port, r[9].proto, r[9].interface, r[9].v6) == ("443", "tcp", "tailscale0", True)
    assert r[9].source == "Anywhere (v6)" and r[9].action == "ALLOW" and r[9].direction == "IN"
    assert r[9].locked
    assert (r[10].port, r[10].proto, r[10].interface, r[10].v6) == (
        "32400",
        "tcp",
        "tailscale0",
        True,
    )
    assert not r[10].locked
    assert r[11].port == "Anywhere" and r[11].interface == "tailscale0" and not r[11].v6


def test_comments_are_not_part_of_source(cfg):
    text = (
        "Status: active\n\n"
        "[ 1] 22                         ALLOW IN    192.168.1.0/24            # ssh lan\n"
        "[ 2] 22                         ALLOW IN    100.64.0.0/10             # ssh tailnet\n"
        "[ 3] 32400/tcp (v6)             ALLOW IN    Anywhere (v6)   # x\n"
        "[ 4] 8082 on tailscale0         ALLOW IN    Anywhere   # web ui\n"
        "[ 5] 25                         ALLOW IN    Anywhere\n"
    )
    _, rules = parse_ufw_status(text, cfg)
    r = {x.number: x for x in rules}
    assert r[1].locked and r[1].source == "192.168.1.0/24" and r[1].comment == "ssh lan"
    assert r[2].locked and r[2].source == "100.64.0.0/10"
    assert r[3].v6 and r[3].source == "Anywhere (v6)" and r[3].comment == "x"
    assert r[4].source == "Anywhere" and r[4].comment == "web ui"
    assert r[5].comment is None


def test_real_pi_status_locks_ssh_and_dashboard(cfg):
    """`ufw status numbered` sulla Pi dopo l'installazione e la rimozione di Plex (13/12/2026)."""
    active, rules = parse_ufw_status((FIXTURES / "ufw_status_pi.txt").read_text(), cfg)
    assert active is True
    assert [r.number for r in rules] == [1, 2, 3, 4, 5, 6, 7, 8]
    assert {r.number for r in rules if r.locked} == {1, 2, 6, 8}
    r = {x.number: x for x in rules}
    assert (r[6].port, r[6].proto, r[6].interface, r[6].v6) == ("443", "tcp", "tailscale0", False)
    assert (r[8].port, r[8].interface, r[8].v6) == ("443", "tailscale0", True)
