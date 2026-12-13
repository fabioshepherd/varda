import json
import logging
import re
from typing import TYPE_CHECKING, Literal, get_args

from pydantic import BaseModel

from varda_azioni.config import Config
from varda_azioni.models import ActionError
from varda_azioni.runner import Runner

if TYPE_CHECKING:  # registry importa containers
    from varda_azioni.registry import ImageStatus

DOCKER_PS = ["docker", "ps", "-a", "--no-trunc", "--format", "{{json .}}"]
logger = logging.getLogger(__name__)
MAX_RANGE = 100
PROJECT_LABEL = "com.docker.compose.project"
WORKDIR_LABEL = "com.docker.compose.project.working_dir"

_HEALTH_RE = re.compile(r"\((healthy|unhealthy|health: starting)\)")
_PORT_RE = re.compile(
    r"^(?P<ip>\[[^\]]+\]|::|[^:\s]+):(?P<hp>\d+(?:-\d+)?)->(?P<cp>\d+(?:-\d+)?)/(?P<proto>\w+)$"
)

State = Literal[
    "running", "exited", "restarting", "paused", "created", "dead", "removing", "unknown"
]
Health = Literal["healthy", "unhealthy", "starting"]
_STATES = set(get_args(State))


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
    raw_state: str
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
        try:
            out.append(_parse_row(line, cfg))
        except (ValueError, KeyError, TypeError) as e:  # ValidationError e JSONDecodeError
            logger.warning("riga di docker ps ignorata (%s): %.200s", e, line)
    return out


def _parse_row(line: str, cfg: Config) -> Container:
    row = json.loads(line)
    if not isinstance(row, dict):
        raise ValueError("la riga non è un oggetto JSON")
    labels = parse_labels(row.get("Labels", ""))
    status = row.get("Status", "")
    name = row["Names"]
    project = labels.get(PROJECT_LABEL)
    state = row["State"]
    return Container(
        name=name,
        image=row["Image"],
        state=state if state in _STATES else "unknown",
        raw_state=state,
        health=_health(status),
        status_text=status,
        project=project,
        project_dir=labels.get(WORKDIR_LABEL),
        published=parse_ports(row.get("Ports", "")),
        restartable=name not in cfg.excluded_containers and project not in cfg.excluded_projects,
    )


def compose_projects(containers: list[Container], cfg: Config) -> dict[str, str]:
    projects: dict[str, str] = {}
    for c in containers:
        if c.project and c.project_dir and c.project not in cfg.excluded_projects:
            projects.setdefault(c.project, c.project_dir)
    return projects


def update_targets(
    containers: list[Container], images: "list[ImageStatus]", cfg: Config
) -> dict[str, str]:
    """Progetti di "Aggiorna tutte": un'immagine aggiornabile e almeno un container acceso.

    Un progetto fermo apposta non si riaccende con `up -d`. Stessa regola del frontend
    (`updatableProjects` in `UpdatesCard.tsx`)."""
    updatable = {i.image for i in images if i.update_available and not i.error}
    running = {c.project for c in containers if c.project and c.state == "running"}
    targets: dict[str, str] = {}
    for c in containers:
        if (
            c.image in updatable
            and c.restartable
            and c.project
            and c.project_dir
            and c.project not in cfg.excluded_projects
            and c.project in running
        ):
            targets.setdefault(c.project, c.project_dir)
    return dict(sorted(targets.items()))


MAX_LOG_BYTES = 256 * 1024
# sotto il GET_TIMEOUT del proxy web (15 s): CommandTimeout diventa 503, non un 504 del proxy
LOGS_TIMEOUT_S = 10
LogLines = Literal[100, 500]


class ContainerLogs(BaseModel):
    name: str
    lines: LogLines
    text: str
    truncated: bool


def read_logs(
    runner: Runner, containers: list[Container], name: str, lines: LogLines
) -> ContainerLogs:
    """Ultime `lines` righe con timestamp. Il runner restituisce stdout e stderr separati
    (nessun `2>&1`, niente shell): si concatena stdout poi stderr, quindi l'ordine fra i due
    flussi non è quello di arrivo. Oltre 256 KiB si tiene la coda."""
    if not any(c.name == name for c in containers):
        raise ActionError(404, "container sconosciuto")
    res = runner.run(
        ["docker", "logs", "--tail", str(lines), "--timestamps", name], timeout=LOGS_TIMEOUT_S
    )
    if res.returncode != 0:
        raise ActionError(502, "docker logs non riuscito: " + res.stderr.strip()[:200])
    raw = (res.stdout + res.stderr).encode()
    truncated = len(raw) > MAX_LOG_BYTES
    if truncated:
        raw = raw[-MAX_LOG_BYTES:]
    return ContainerLogs(
        name=name, lines=lines, text=raw.decode(errors="replace"), truncated=truncated
    )
