import json
import re
from typing import Literal

from pydantic import BaseModel

from pokedex_azioni.config import Config
from pokedex_azioni.runner import Runner

DOCKER_PS = ["docker", "ps", "-a", "--no-trunc", "--format", "{{json .}}"]
MAX_RANGE = 100
PROJECT_LABEL = "com.docker.compose.project"
WORKDIR_LABEL = "com.docker.compose.project.working_dir"

_HEALTH_RE = re.compile(r"\((healthy|unhealthy|health: starting)\)")
_PORT_RE = re.compile(
    r"^(?P<ip>\[[^\]]+\]|[^:\s]+):(?P<hp>\d+(?:-\d+)?)->(?P<cp>\d+(?:-\d+)?)/(?P<proto>\w+)$"
)

State = Literal["running", "exited", "restarting", "paused", "created", "dead"]
Health = Literal["healthy", "unhealthy", "starting"]


class PublishedPort(BaseModel):
    host_ip: str
    host_port: int
    container_port: int
    proto: str
    all_interfaces: bool


class Container(BaseModel):
    name: str
    image: str
    state: State
    health: Health | None
    status_text: str
    project: str | None
    project_dir: str | None
    published: list[PublishedPort]
    restartable: bool


def parse_labels(raw: str) -> dict[str, str]:
    """Etichette "k=v,k=v"; un pezzo senza "=" continua il valore precedente."""
    labels: dict[str, str] = {}
    last: str | None = None
    for chunk in raw.split(","):
        if "=" in chunk:
            key, _, value = chunk.partition("=")
            labels[key] = value
            last = key
        elif last is not None:
            labels[last] += "," + chunk
    return labels


def _span(text: str) -> range:
    lo, _, hi = text.partition("-")
    start = int(lo)
    end = int(hi) if hi else start
    return range(start, min(end, start + MAX_RANGE - 1) + 1)


def parse_ports(raw: str) -> list[PublishedPort]:
    ports: list[PublishedPort] = []
    for item in raw.split(","):
        m = _PORT_RE.match(item.strip())
        if not m:
            continue  # porta solo esposta (es. "8080/tcp"): non pubblicata
        ip = m["ip"].strip("[]")
        host = _span(m["hp"])
        cont = _span(m["cp"])
        for i, hp in enumerate(host):
            cp = cont[i] if len(cont) == len(host) else cont[0]
            ports.append(
                PublishedPort(
                    host_ip=ip,
                    host_port=hp,
                    container_port=cp,
                    proto=m["proto"],
                    all_interfaces=ip in ("0.0.0.0", "::"),
                )
            )
    return ports


def _health(status: str) -> Health | None:
    m = _HEALTH_RE.search(status)
    if not m:
        return None
    return "starting" if m[1] == "health: starting" else m[1]  # type: ignore[return-value]


def list_containers(runner: Runner, cfg: Config) -> list[Container]:
    res = runner.run(DOCKER_PS)
    if res.returncode != 0:
        raise RuntimeError(f"docker ps fallito: {res.stderr.strip()}")
    out: list[Container] = []
    for line in res.stdout.splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        labels = parse_labels(row.get("Labels", ""))
        status = row.get("Status", "")
        out.append(
            Container(
                name=row["Names"],
                image=row["Image"],
                state=row["State"],
                health=_health(status),
                status_text=status,
                project=labels.get(PROJECT_LABEL),
                project_dir=labels.get(WORKDIR_LABEL),
                published=parse_ports(row.get("Ports", "")),
                restartable=row["Names"] not in cfg.excluded_containers,
            )
        )
    return out


def compose_projects(containers: list[Container], cfg: Config) -> dict[str, str]:
    projects: dict[str, str] = {}
    for c in containers:
        if c.project and c.project_dir and c.project not in cfg.excluded_projects:
            projects.setdefault(c.project, c.project_dir)
    return projects
