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
