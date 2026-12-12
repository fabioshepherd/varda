import re
import time
from collections.abc import Callable

from pydantic import BaseModel

from pokedex_azioni.config import Config
from pokedex_azioni.runner import Runner

# apt attende fino a 5 minuti il lock di dpkg (es. un upgrade in corso) invece di fallire
DPKG_LOCK_WAIT = ["-o", "DPkg::Lock::Timeout=300"]
APT_UPDATE = ["apt-get", "update", "-q", *DPKG_LOCK_WAIT]
APT_SIM = ["apt-get", "-s", "-q", *DPKG_LOCK_WAIT, "upgrade"]

# Inst libc6 [2.36-9] (2.36-9+deb12u1 Debian:12.1/stable [arm64])
# Inst newpkg (1.0 Debian:12.1/stable [arm64])   (nessuna versione installata)
_INST_RE = re.compile(r"^Inst (?P<name>\S+)(?: \[(?P<current>[^\]]+)\])? \((?P<candidate>\S+) ")


class AptPackage(BaseModel):
    name: str
    current: str | None
    candidate: str


class AptStatus(BaseModel):
    checked_at: int
    packages: list[AptPackage]
    touches_docker: list[str]


def parse_apt_simulation(text: str) -> list[AptPackage]:
    packages: list[AptPackage] = []
    for line in text.splitlines():
        m = _INST_RE.match(line)
        if m:
            packages.append(
                AptPackage(name=m["name"], current=m["current"], candidate=m["candidate"])
            )
    return packages


def refresh_apt(runner: Runner, cfg: Config, now: Callable[[], float] = time.time) -> AptStatus:
    """Aggiorna gli indici e simula l'upgrade (la stessa `upgrade` che poi si applica)."""
    upd = runner.run(APT_UPDATE, timeout=600)  # attesa del lock + download
    if upd.returncode != 0:
        raise RuntimeError(f"apt-get update fallito: {upd.stderr.strip()[:200]}")
    sim = runner.run(APT_SIM, timeout=420)
    if sim.returncode != 0:
        raise RuntimeError(f"apt-get -s upgrade fallito: {sim.stderr.strip()[:200]}")
    packages = parse_apt_simulation(sim.stdout)
    docker = set(cfg.docker_packages)
    return AptStatus(
        checked_at=int(now()),
        packages=packages,
        touches_docker=[p.name for p in packages if p.name in docker],
    )
