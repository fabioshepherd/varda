import ipaddress
import logging
import re

from pydantic import BaseModel

from pokedex_azioni.config import Config

logger = logging.getLogger(__name__)

_LINE_RE = re.compile(r"^\[\s*(\d+)\]\s+(?P<rest>.+?)\s*$")
_COLS_RE = re.compile(r"\s{2,}")
_ON_RE = re.compile(r"\s+on\s+(\S+)$")
_V6 = " (v6)"
_DIRECTIONS = {"IN", "OUT", "FWD"}
_ANYWHERE = {"Anywhere", "Anywhere (v6)"}


class UfwRule(BaseModel):
    number: int
    to: str
    action: str
    direction: str
    source: str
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


def _parse_rule(number: int, rest: str) -> UfwRule:
    cols = _COLS_RE.split(rest)
    if len(cols) != 3:
        raise ValueError("attese 3 colonne")
    to, action_col, source = cols
    action_words = action_col.split()
    if not action_words:
        raise ValueError("azione vuota")
    direction = (
        action_words[-1] if len(action_words) > 1 and action_words[-1] in _DIRECTIONS else "IN"
    )
    action = action_words[0]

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
        m = _LINE_RE.match(line)
        if not m:
            continue
        try:
            rule = _parse_rule(int(m[1]), m["rest"])
        except ValueError as e:
            logger.warning("riga di ufw ignorata (%s): %.200s", e, line)
            continue
        rule.locked = is_locked(rule, cfg)
        rules.append(rule)
    return True, rules
