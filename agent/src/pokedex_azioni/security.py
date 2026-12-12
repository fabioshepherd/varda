import json
import logging
import re
from pathlib import Path

from pydantic import BaseModel

from pokedex_azioni.config import Config
from pokedex_azioni.models import SeenIpStore
from pokedex_azioni.runner import CommandTimeout, Runner, ToolMissing

logger = logging.getLogger(__name__)

SS = ["ss", "-Htulpn"]
TAILSCALE = ["tailscale", "status", "--json"]
WHO = ["who"]
JOURNAL_SSH = ["journalctl", "-u", "ssh", "--since", "-24h", "-o", "json", "--no-pager"]
IP_ADDR = ["ip", "-4", "-br", "addr"]
WINDOW_S = 24 * 3600
SSH_RECENT_MAX = 50

_PROC_RE = re.compile(r'\("([^"]+)"')
_SSH_OK_RE = re.compile(r"^Accepted (\S+) for (\S+) from (\S+) port \d+")
_SSH_FAIL_RE = re.compile(r"^Failed (\S+) for (?:invalid user )?(\S+) from (\S+) port \d+")
_SSH_INVALID_RE = re.compile(r"^Invalid user (\S+) from (\S+)")
_WHO_RE = re.compile(r"^(\S+)\s+(\S+)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})(?:\s+\((.*)\))?\s*$")


class Listener(BaseModel):
    proto: str
    address: str
    port: int
    process: str | None


class TailnetPeer(BaseModel):
    name: str
    os: str
    online: bool
    last_seen: str | None
    ip: str


class Session(BaseModel):
    user: str
    tty: str
    source: str | None
    since: str


class SshEvent(BaseModel):
    ts: int
    user: str
    source_ip: str
    ok: bool
    method: str | None


class SecurityStatus(BaseModel):
    lan_ip: str | None
    tailscale_ip: str | None
    listening: list[Listener]
    tailnet: list[TailnetPeer]
    sessions: list[Session]
    ssh_recent: list[SshEvent]
    ssh_failed_24h: int
    ssh_new_ips: list[str]
    privileged_users: list[str]
    errors: list[str]


class _SourceError(Exception):
    pass


def _run(runner: Runner, argv: list[str]) -> str:
    try:
        res = runner.run(argv)
    except (ToolMissing, CommandTimeout) as e:
        raise _SourceError(f"{argv[0]}: {type(e).__name__}") from e
    if res.returncode != 0:
        raise _SourceError(f"{argv[0]} rc={res.returncode}: {res.stderr.strip()[:200]}")
    return res.stdout


def parse_ss(text: str) -> list[Listener]:
    out: list[Listener] = []
    for line in text.splitlines():
        if not line.strip():
            continue
        cols = line.split(None, 6)
        try:
            proto, local = cols[0], cols[4]
            addr, _, port = local.rpartition(":")
            if not addr and not port:
                raise ValueError("indirizzo locale vuoto")
            addr = addr.strip("[]").split("%", 1)[0]
            m = _PROC_RE.search(cols[6]) if len(cols) > 6 else None
            out.append(
                Listener(proto=proto, address=addr, port=int(port), process=m[1] if m else None)
            )
        except (ValueError, IndexError) as e:
            logger.warning("riga di ss ignorata (%s): %.200s", e, line)
    return out


def _parse_tailnet(text: str) -> list[TailnetPeer]:
    data = json.loads(text)
    nodes = [data["Self"], *data.get("Peer", {}).values()]
    peers: list[TailnetPeer] = []
    for n in nodes:
        try:
            last = n.get("LastSeen")
            if not last or last.startswith("0001-"):
                last = None
            ips = n.get("TailscaleIPs") or []
            peers.append(
                TailnetPeer(
                    name=n["HostName"],
                    os=n.get("OS", ""),
                    online=bool(n.get("Online", False)),
                    last_seen=last,
                    ip=ips[0] if ips else "",
                )
            )
        except (KeyError, TypeError, AttributeError, ValueError) as e:
            logger.warning("nodo tailscale ignorato (%s): %.200s", e, n)
    return peers


def _parse_who(text: str) -> list[Session]:
    out: list[Session] = []
    for line in text.splitlines():
        if not line.strip():
            continue
        m = _WHO_RE.match(line)
        if not m:
            logger.warning("riga di who ignorata: %.200s", line)
            continue
        out.append(Session(user=m[1], tty=m[2], since=m[3], source=m[4] or None))
    return out


def _parse_ips(text: str) -> tuple[str | None, str | None]:
    lan = tail = None
    for line in text.splitlines():
        cols = line.split()
        if len(cols) < 3:
            continue
        ip = cols[2].split("/", 1)[0]
        if cols[0] == "eth0":
            lan = ip
        elif cols[0] == "tailscale0":
            tail = ip
    return lan, tail


def _parse_ssh(text: str, now: int) -> list[SshEvent]:
    """Eventi in ordine cronologico, solo nelle ultime 24 h."""
    events: list[SshEvent] = []
    for line in text.splitlines():
        if not line.strip():
            continue
        try:
            row = json.loads(line)
            msg = row["MESSAGE"]
            ts = int(row["__REALTIME_TIMESTAMP"]) // 1_000_000
        except (ValueError, KeyError, TypeError) as e:
            logger.warning("riga di journalctl ignorata (%s): %.200s", e, line)
            continue
        if not isinstance(msg, str) or ts <= now - WINDOW_S:
            continue
        if m := _SSH_OK_RE.match(msg):
            events.append(SshEvent(ts=ts, user=m[2], source_ip=m[3], ok=True, method=m[1]))
        elif m := _SSH_FAIL_RE.match(msg):
            events.append(SshEvent(ts=ts, user=m[2], source_ip=m[3], ok=False, method=m[1]))
        elif m := _SSH_INVALID_RE.match(msg):
            events.append(SshEvent(ts=ts, user=m[1], source_ip=m[2], ok=False, method=None))
    # "Invalid user" + "Failed password for invalid user" sono lo stesso tentativo
    failed_pw = {(e.user, e.source_ip) for e in events if not e.ok and e.method}
    return [e for e in events if e.ok or e.method or (e.user, e.source_ip) not in failed_pw]


def _privileged(etc_root: Path) -> list[str]:
    users: set[str] = set()
    passwd = (etc_root / "etc" / "passwd").read_text()
    sudo_gid: str | None = None
    for line in (etc_root / "etc" / "group").read_text().splitlines():
        f = line.split(":")
        if len(f) >= 4 and f[0] == "sudo":
            sudo_gid = f[2]
            users.update(u for u in f[3].split(",") if u)
    for line in passwd.splitlines():
        f = line.split(":")
        if len(f) >= 4 and (f[2] == "0" or (sudo_gid is not None and f[3] == sudo_gid)):
            users.add(f[0])
    return sorted(users)


def read_security(
    runner: Runner, db: SeenIpStore, cfg: Config, now: int, etc_root: Path = Path("/")
) -> SecurityStatus:
    errors: list[str] = []

    def source(label: str, fn, default):
        try:
            return fn()
        except (_SourceError, ValueError, KeyError, TypeError, AttributeError, OSError) as e:
            logger.warning("fonte di sicurezza %s non leggibile: %s", label, e)
            errors.append(label)
            return default

    listening = source("ss non disponibile", lambda: parse_ss(_run(runner, SS)), [])
    tailnet = source(
        "tailscale non disponibile", lambda: _parse_tailnet(_run(runner, TAILSCALE)), []
    )
    sessions = source("who non disponibile", lambda: _parse_who(_run(runner, WHO)), [])
    events = source(
        "journal ssh non disponibile", lambda: _parse_ssh(_run(runner, JOURNAL_SSH), now), []
    )
    lan_ip, tailscale_ip = source(
        "indirizzi IP non disponibili", lambda: _parse_ips(_run(runner, IP_ADDR)), (None, None)
    )
    privileged = source("utenti privilegiati non leggibili", lambda: _privileged(etc_root), [])

    journal_ok = "journal ssh non disponibile" not in errors
    first_run = not db.ips_initialised()
    new_ips: list[str] = []
    for e in events:
        if e.ok and not db.seen_ip(e.source_ip) and not first_run and e.source_ip not in new_ips:
            new_ips.append(e.source_ip)
    if first_run and journal_ok:
        db.mark_ips_initialised()

    return SecurityStatus(
        lan_ip=lan_ip,
        tailscale_ip=tailscale_ip,
        listening=listening,
        tailnet=tailnet,
        sessions=sessions,
        ssh_recent=sorted(events, key=lambda e: e.ts, reverse=True)[:SSH_RECENT_MAX],
        ssh_failed_24h=sum(1 for e in events if not e.ok),
        ssh_new_ips=new_ips,
        privileged_users=privileged,
        errors=errors,
    )
