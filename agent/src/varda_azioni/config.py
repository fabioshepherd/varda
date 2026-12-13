import os
import re
import tomllib
from pathlib import Path, PurePosixPath

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from varda_azioni.models import CONTAINER_NAME_PATTERN, ServiceLink

__all__ = ["CONTAINER_NAME_PATTERN", "ServiceLink"]

AGENT_BIN = "/opt/varda-agent/bin/varda-agent"
# chiavi delle categorie di qBittorrent: arrivano dal browser come `kind` del magnet
CATEGORY_KEY_PATTERN = r"^[A-Za-z0-9_-]{1,64}$"


class LockedRule(BaseModel):
    model_config = ConfigDict(extra="forbid")

    port: str
    proto: str | None = None
    source: str | None = None
    interface: str | None = None


class LibrarySection(BaseModel):
    """Sezione della libreria: cartella sull'host e categoria qBittorrent collegata."""

    model_config = ConfigDict(extra="forbid")

    path: Path
    qbit_category: str | None = None  # chiave di `Config.qbit_categories`
    label: str | None = None

    @field_validator("path")
    @classmethod
    def _absolute(cls, v: Path) -> Path:
        if not v.is_absolute():
            raise ValueError("deve essere assoluto")
        return v


def _default_library() -> dict[str, LibrarySection]:
    return {
        "film": LibrarySection(path=Path("/mnt/badhd/movies"), qbit_category="film"),
        "serie": LibrarySection(path=Path("/mnt/badhd/tv"), qbit_category="serie"),
    }


class Config(BaseModel):
    model_config = ConfigDict(extra="forbid")

    allowed_login: str
    lan_cidr: str = "192.168.1.0/24"
    media_mount: str = "/mnt/badhd"
    disk_warn_pct: int = 85
    disk_crit_pct: int = 95
    soc_temp_max_c: float = 75.0
    soc_temp_warn_c: float = 65.0  # solo per colorare: la voce "Da fare" parte da max
    mem_warn_pct: int = Field(default=90, ge=50, le=99)  # RAM usata (senza cache) per "Da fare"
    # finestra per confermare una modifica del firewall: abbastanza per verificare l'accesso,
    # non così lunga da lasciare a lungo una regola sbagliata
    fw_rollback_seconds: int = Field(default=120, ge=30, le=600)
    retention_days: int = 90
    qbit_url: str = "http://127.0.0.1:8080"
    qbit_categories: dict[str, str] = Field(
        default_factory=lambda: {"film": "/movies", "serie": "/tv"}
    )
    qbit_category_labels: dict[str, str] = Field(default_factory=dict)
    qbit_temp_path: str = "/downloads/incomplete"
    qbit_container: str = Field(default="qbittorrent", pattern=CONTAINER_NAME_PATTERN)
    qbit_stalled_hours: int = 6
    excluded_projects: list[str] = Field(default_factory=lambda: ["varda"])
    excluded_containers: list[str] = Field(default_factory=lambda: ["varda"])
    services: list[ServiceLink] = Field(default_factory=list)
    library: dict[str, LibrarySection] = Field(default_factory=_default_library)
    downloads_path: Path = Path("/mnt/badhd/download")
    # ricodifica H.265: stima = max(bitrate * recode_reduction, soglia 1080p scalata)
    recode_reduction: float = Field(default=0.65, gt=0, lt=1)
    recode_floor_1080p_mbps: float = Field(default=2.0, gt=0)
    recode_min_saving: float = Field(default=0.10, ge=0, lt=1)
    locked_rules: list[LockedRule] = Field(min_length=1)
    state_dir: Path = Path("/var/lib/varda-agent")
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

    @model_validator(mode="after")
    def _check(self) -> "Config":
        if self.soc_temp_warn_c >= self.soc_temp_max_c:
            raise ValueError("soc_temp_warn_c deve essere minore di soc_temp_max_c")
        if self.disk_warn_pct >= self.disk_crit_pct:
            raise ValueError("disk_warn_pct deve essere minore di disk_crit_pct")
        bad = [k for k in self.qbit_categories if not re.fullmatch(CATEGORY_KEY_PATTERN, k)]
        if bad:
            raise ValueError(f"qbit_categories: chiavi non ammesse {bad}")
        unknown = sorted(set(self.qbit_category_labels) - set(self.qbit_categories))
        if unknown:
            raise ValueError(f"qbit_category_labels: categorie sconosciute {unknown}")
        bad = [k for k in self.library if not re.fullmatch(CATEGORY_KEY_PATTERN, k)]
        if bad:
            raise ValueError(f"library: chiavi non ammesse {bad}")
        for key, sec in self.library.items():
            if sec.qbit_category is not None and sec.qbit_category not in self.qbit_categories:
                raise ValueError(f"library.{key}: categoria qBittorrent sconosciuta")
        paths = {k: PurePosixPath(os.path.normpath(s.path)) for k, s in self.library.items()}
        for a, pa in paths.items():
            for b, pb in paths.items():
                if a != b and (pa == pb or pa in pb.parents):
                    raise ValueError(f"library: sezioni annidate ({a}, {b})")
        return self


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
