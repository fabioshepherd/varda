"""Autenticazione con le intestazioni di Tailscale Serve e controllo anti-CSRF."""

from email.header import decode_header, make_header

from starlette.datastructures import Headers

LOGIN_HEADER = "tailscale-user-login"
NAME_HEADER = "tailscale-user-name"
SAFE_METHODS = frozenset({"GET", "HEAD"})


def login_allowed(login: str, allowed: str) -> bool:
    """Parte locale identica; dominio confrontato senza badare alle maiuscole."""
    local, at, domain = login.rpartition("@")
    a_local, a_at, a_domain = allowed.strip().rpartition("@")
    if not at or not a_at:
        return login == allowed.strip()
    return local == a_local and domain.lower() == a_domain.lower()


def request_login(headers: Headers, allowed: str) -> str | None:
    """Login della richiesta se è quello ammesso (una sola intestazione), altrimenti None."""
    values = headers.getlist(LOGIN_HEADER)
    if len(values) != 1 or not values[0] or not login_allowed(values[0], allowed):
        return None
    return values[0]


def display_name(headers: Headers) -> str | None:
    """`Tailscale-User-Name`, decodificato se Serve l'ha codificato (RFC 2047)."""
    raw = headers.get(NAME_HEADER)
    if not raw:
        return None
    try:
        return str(make_header(decode_header(raw)))
    except (ValueError, LookupError):
        return raw


def same_origin(headers: Headers) -> bool:
    """Vero solo se la richiesta viene da una pagina di questa stessa origine.

    `Sec-Fetch-Site` decide se presente; altrimenti serve `Origin` uguale a
    `https://<Host>` o `https://<X-Forwarded-Host>` (il browser non li può falsificare).
    """
    site = headers.get("sec-fetch-site")
    if site is not None:
        return site == "same-origin"
    origin = headers.get("origin")
    if not origin:
        return False
    hosts = [headers.get("host", ""), headers.get("x-forwarded-host", "").split(",")[0].strip()]
    return any(h and origin == f"https://{h}" for h in hosts)


def is_json(headers: Headers) -> bool:
    ctype = headers.get("content-type", "")
    return ctype.split(";", 1)[0].strip().lower() == "application/json"
