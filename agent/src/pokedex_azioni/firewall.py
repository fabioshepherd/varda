import ipaddress
import logging
import re

from pydantic import BaseModel

from pokedex_azioni.config import Config

logger = logging.getLogger(__name__)

# ufw riempie la colonna To a 27 caratteri: dopo un To lungo non resta alcuno spazio
# prima dell'azione, quindi si ancora l'espressione sulla parola chiave dell'azione.
_LINE_RE = re.compile(
    r"^\[\s*(?P<n>\d+)\]\s+(?P<to>.+?)\s*(?P<action>ALLOW|DENY|REJECT|LIMIT)"
    r"(?:\s+(?P<dir>IN|OUT|FWD))?\s+(?P<src>\S.*?)\s*$"
)
_ON_RE = re.compile(r"\s+on\s+(\S+)$")
_COMMENT_RE = re.compile(r"\s+#(.*)$")
_V6 = " (v6)"
_ANYWHERE = {"Anywhere", "Anywhere (v6)"}


class UfwRule(BaseModel):
    number: int
    to: str
    action: str
    direction: str
    source: str
    comment: str | None = None
    interface: str | None
    v6: bool
    port: str
    proto: str | None
    locked: bool


def _split_interface(text: str) -> tuple[str, str | None]:
    m = _ON_RE.search(text)
    if not m:
        return text, None
    return text[: m.start()], m[1]


def _parse_rule(m: re.Match[str]) -> UfwRule:
    number = int(m["n"])
    to = m["to"].strip()
    source = m["src"]
    comment: str | None = None
    if cm := _COMMENT_RE.search(source):
        comment = cm[1].strip() or None
        source = source[: cm.start()]
    action = m["action"]
    direction = m["dir"] or "IN"

    v6 = _V6 in to or source.endswith("(v6)")
    to_core, to_iface = _split_interface(to)
    to_core = to_core.replace(_V6, "").strip()
    src_core, src_iface = _split_interface(source)
    src_core = src_core.strip()
    if not to_core:
        raise ValueError("colonna To vuota")
    port, _, proto = to_core.partition("/")
    return UfwRule(
        number=number,
        to=to,
        action=action,
        direction=direction,
        source=src_core,
        comment=comment,
        interface=to_iface or src_iface,
        v6=v6,
        port=port,
        proto=proto or None,
        locked=False,
    )


def is_locked(rule: UfwRule, cfg: Config) -> bool:
    for lk in cfg.locked_rules:
        if rule.port != lk.port:
            continue
        if lk.proto is not None and rule.proto != lk.proto:
            continue
        if lk.interface is not None and rule.interface != lk.interface:
            continue
        if lk.source is not None:
            if not _same_net(rule.source, lk.source):
                continue
        elif rule.source not in _ANYWHERE:
            continue
        return True
    return False


def _same_net(a: str, b: str) -> bool:
    if a == b:
        return True
    try:
        return ipaddress.ip_network(a, strict=False) == ipaddress.ip_network(b, strict=False)
    except ValueError:
        return False


def parse_ufw_status(text: str, cfg: Config) -> tuple[bool, list[UfwRule]]:
    lines = text.splitlines()
    status = next((ln for ln in lines if ln.startswith("Status:")), "")
    if status.split(":", 1)[-1].strip() != "active":
        return False, []
    rules: list[UfwRule] = []
    for line in lines:
        if not line.startswith("["):
            continue
        m = _LINE_RE.match(line)
        if not m:
            logger.warning("riga di ufw ignorata: %.200s", line)
            continue
        try:
            rule = _parse_rule(m)
        except ValueError as e:
            logger.warning("riga di ufw ignorata (%s): %.200s", e, line)
            continue
        rule.locked = is_locked(rule, cfg)
        rules.append(rule)
    return True, rules
