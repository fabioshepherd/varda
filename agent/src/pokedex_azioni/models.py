from typing import Any, Literal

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
