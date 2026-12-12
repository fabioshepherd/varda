import tomllib
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field

AGENT_BIN = "/opt/pokedex-agent/bin/pokedex-agent"


class LockedRule(BaseModel):
    model_config = ConfigDict(extra="forbid")

    port: str
    proto: str | None = None
    source: str | None = None
    interface: str | None = None


class Config(BaseModel):
    model_config = ConfigDict(extra="forbid")

    allowed_login: str
    lan_cidr: str = "192.168.1.0/24"
    media_mount: str = "/mnt/badhd"
    disk_warn_pct: int = 85
    disk_crit_pct: int = 95
    soc_temp_max_c: float = 75.0
    fw_rollback_seconds: int = 120
    retention_days: int = 90
    qbit_url: str = "http://127.0.0.1:8080"
    qbit_categories: dict[str, str] = Field(
        default_factory=lambda: {"film": "/movies", "serie": "/tv"}
    )
    qbit_temp_path: str = "/downloads/incomplete"
    qbit_stalled_hours: int = 6
    excluded_projects: list[str] = Field(default_factory=lambda: ["pokedex"])
    excluded_containers: list[str] = Field(default_factory=lambda: ["pokedex"])
    locked_rules: list[LockedRule] = Field(min_length=1)
    state_dir: Path = Path("/var/lib/pokedex-agent")
    docker_packages: list[str] = Field(
        default_factory=lambda: [
            "docker-ce",
            "docker-ce-cli",
            "containerd.io",
            "docker-compose-plugin",
            "docker-buildx-plugin",
            "docker.io",
            "containerd",
            "runc",
        ]
    )


class Secrets(BaseModel):
    qbit_user: str
    qbit_pass: str


def load_config(path: Path) -> Config:
    with open(path, "rb") as f:
        return Config.model_validate(tomllib.load(f))


def _parse_env(text: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        values[key.strip()] = value
    return values


def load_secrets(path: Path) -> Secrets:
    env = _parse_env(path.read_text())
    for key in ("QBIT_USER", "QBIT_PASS"):
        if key not in env:
            raise ValueError(f"Chiave mancante nel file dei segreti: {key}")
    return Secrets(qbit_user=env["QBIT_USER"], qbit_pass=env["QBIT_PASS"])
