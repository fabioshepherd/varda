from pydantic import BaseModel


class Unavailable(BaseModel):
    """Usato da ogni blocco che non riesce a leggere la sua fonte."""

    error: str
