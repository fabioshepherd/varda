"""Impostazioni dell'unità systemd che contano per la sicurezza e la memoria."""

import configparser
import os
import stat
from pathlib import Path

from pokedex_agent.cli import bind_unix_socket

UNIT = Path(__file__).resolve().parents[1] / "systemd" / "pokedex-agent.service"


def service() -> configparser.SectionProxy:
    parser = configparser.ConfigParser(strict=False, interpolation=None)
    parser.optionxform = str  # type: ignore[assignment,method-assign]
    parser.read(UNIT)
    return parser["Service"]


def test_memory_limits_leave_room_for_children() -> None:
    """docker, ufw, journalctl… stanno nel cgroup dell'agente: MemoryHigh frena,
    MemoryMax (più largo) è solo l'ultima rete prima dell'OOM killer."""
    svc = service()
    assert svc["MemoryHigh"] == "80M"
    assert svc["MemoryMax"] == "192M"


def test_umask_denies_group_write() -> None:
    assert service()["UMask"] == "0027"


def test_socket_is_0660_even_with_the_unit_umask(tmp_path: Path) -> None:
    old = os.umask(int(service()["UMask"], 8))
    try:
        sock = bind_unix_socket(tmp_path / "agent.sock")
    finally:
        os.umask(old)
    try:
        assert stat.S_IMODE((tmp_path / "agent.sock").stat().st_mode) == 0o660
    finally:
        sock.close()
