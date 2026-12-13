from typing import Any, Literal, Protocol

from pydantic import (
    AnyHttpUrl,
    BaseModel,
    ConfigDict,
    Field,
    TypeAdapter,
    ValidationError,
    field_validator,
)

# nomi dei container Docker (regex di Docker), senza "-" iniziale: finisce in argv
CONTAINER_NAME_PATTERN = r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$"
_HTTP_URL = TypeAdapter(AnyHttpUrl)


class Unavailable(BaseModel):
    """Usato da ogni blocco che non riesce a leggere la sua fonte."""

    error: str


Outcome = Literal["ok", "errore", "annullato", "in_corso"]


class AuditEntry(BaseModel):
    id: int
    ts: int
    action: str
    params: dict[str, Any]
    outcome: Outcome
    log: str


class SeenIpStore(Protocol):
    """Archivio degli IP già visti negli accessi SSH (implementato da `Db` dell'agente)."""

    def seen_ip(self, ip: str) -> bool: ...

    def ips_initialised(self) -> bool: ...

    def mark_ips_initialised(self) -> None: ...


class ActionError(Exception):
    """Azione rifiutata o fallita; `status` è il codice HTTP da restituire."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


class ActionResult(BaseModel):
    ok: bool
    message: str
    audit_id: int


class AuditLog(Protocol):
    """Registro delle azioni (implementato da `Db` dell'agente)."""

    def audit(self, action: str, params: dict, outcome: Outcome, log: str = "") -> int: ...

    def update_audit(self, id: int, outcome: Outcome, log: str) -> None: ...


class CategoryOption(BaseModel):
    """Categoria di qBittorrent offerta nel form del magnet."""

    key: str
    label: str


class ServiceLink(BaseModel):
    """Collegamento a un servizio (blocco "Servizi"); `container` lo lega a un container."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=40)
    url: str
    container: str | None = Field(default=None, pattern=CONTAINER_NAME_PATTERN)

    @field_validator("url")
    @classmethod
    def _http_only(cls, v: str) -> str:
        try:
            _HTTP_URL.validate_python(v)  # solo http/https; si conserva il testo scritto
        except ValidationError:
            raise ValueError("deve iniziare con http:// o https://") from None
        return v


class Settings(BaseModel):
    """Valori di `/etc/varda-agent/config.toml` che l'interfaccia usa (soglie per i colori,
    categorie, porte d'accesso, finestra del firewall): l'interfaccia non li duplica."""

    disk_warn_pct: int
    disk_crit_pct: int
    mem_warn_pct: int
    soc_temp_warn_c: float
    soc_temp_max_c: float
    fw_rollback_seconds: int
    qbit_categories: list[CategoryOption]
    access_ports: list[int]
    services: list[ServiceLink]
    library_sections: list[CategoryOption]
