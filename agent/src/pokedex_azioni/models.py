from typing import Any, Literal, Protocol

from pydantic import BaseModel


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
