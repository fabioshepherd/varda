"""Campioni per lo storico: temperatura SoC, spazio libero, temperatura dei dischi."""

import json
import logging
import re
from collections.abc import Callable

from pokedex_agent.db import Db
from pokedex_azioni.config import Config
from pokedex_azioni.runner import CommandTimeout, Runner, ToolMissing
from pokedex_azioni.system import SystemStatus

logger = logging.getLogger(__name__)

SOC_TEMP = "soc_temp"
DISK_FREE = "disk_free_bytes"
DISK_TEMP_PREFIX = "disk_temp:"
LSBLK = ["lsblk", "-J", "-d", "-o", "NAME,TYPE"]
SMART_TIMEOUT_S = 30
SMARTCTL = ["smartctl", "-A", "-j", "-n", "standby"]  # non sveglia un disco fermo
STANDBY_RC = 2  # bit 1: dispositivo in basso consumo (con -n standby)


class Standby:
    pass


STANDBY = Standby()
_DEV_RE = re.compile(r"^[a-z][a-z0-9]{0,31}$")  # il nome finisce in argv


def sample_soc_temp(db: Db, read_system: Callable[[], SystemStatus], now: int) -> bool:
    temp = read_system().soc_temp_c
    if temp is None:
        return False
    db.add_sample(SOC_TEMP, now, temp)
    return True


def sample_disk_free(db: Db, read_system: Callable[[], SystemStatus], now: int) -> bool:
    disk = read_system().disk
    if disk is None:
        return False
    db.add_sample(DISK_FREE, now, disk.free_bytes)
    return True


def list_disks(runner: Runner) -> list[str]:
    res = runner.run(LSBLK, timeout=10)
    if res.returncode != 0:
        return []
    devices = json.loads(res.stdout).get("blockdevices", [])
    return [
        d["name"]
        for d in devices
        if isinstance(d, dict)
        and d.get("type") == "disk"
        and isinstance(d.get("name"), str)
        and _DEV_RE.fullmatch(d["name"])
    ]


def is_standby(returncode: int, stdout: str) -> bool:
    """Con `-n standby` smartctl non legge un disco fermo ed esce con 2."""
    if returncode == STANDBY_RC:
        return True
    try:
        messages = json.loads(stdout)["smartctl"]["messages"]
        return any("standby" in str(m.get("string", "")).lower() for m in messages)
    except (ValueError, KeyError, TypeError, AttributeError):
        return False


def _smart_temp(runner: Runner, argv: list[str]) -> float | None | Standby:
    # smartctl usa l'exit code come maschera di bit: conta il JSON (o lo stato standby)
    res = runner.run(argv, timeout=SMART_TIMEOUT_S)
    if is_standby(res.returncode, res.stdout):
        return STANDBY
    try:
        value = json.loads(res.stdout)["temperature"]["current"]
    except (ValueError, KeyError, TypeError):
        return None
    return float(value) if isinstance(value, int | float) else None


def disk_temp(runner: Runner, name: str) -> float | None:
    """Temperatura del disco, o None (nessun dato, o disco fermo: non lo si sveglia)."""
    dev = f"/dev/{name}"
    temp = _smart_temp(runner, [*SMARTCTL, dev])
    if temp is None:  # ponti USB-SATA: serve `-d sat`
        temp = _smart_temp(runner, [*SMARTCTL, "-d", "sat", dev])
    if temp is STANDBY:
        logger.debug("disco %s in standby: nessuna lettura", name)
        return None
    return temp  # type: ignore[return-value]


def sample_disk_temps(db: Db, runner: Runner, now: int) -> int:
    """Registra la temperatura di ogni disco che la espone; senza smartctl non fa nulla."""
    try:
        disks = list_disks(runner)
    except (ToolMissing, CommandTimeout, ValueError, AttributeError) as e:
        logger.info("lsblk non disponibile: %s", e)
        return 0
    recorded = 0
    for name in disks:
        try:
            temp = disk_temp(runner, name)
        except ToolMissing:
            logger.info("smartctl assente: nessuna temperatura dei dischi")
            return recorded
        except CommandTimeout:
            logger.warning("smartctl su %s non ha risposto in tempo", name)
            continue
        if temp is not None:
            db.add_sample(DISK_TEMP_PREFIX + name, now, temp)
            recorded += 1
    return recorded


def prune(db: Db, cfg: Config, now: int) -> int:
    return db.prune(now, cfg.retention_days)
