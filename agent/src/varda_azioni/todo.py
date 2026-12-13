"""Striscia "Da fare": elenco ordinato di ciò che richiede attenzione."""

from typing import Literal

from pydantic import BaseModel

from varda_azioni.config import Config
from varda_azioni.containers import Container
from varda_azioni.downloads import Torrent
from varda_azioni.firewall import FirewallStatus
from varda_azioni.models import Unavailable
from varda_azioni.registry import ImageStatus
from varda_azioni.security import SecurityStatus
from varda_azioni.system import SystemStatus
from varda_azioni.updates import AptStatus

Level = Literal["info", "avviso", "critico"]
_RANK: dict[str, int] = {"critico": 0, "avviso": 1, "info": 2}
_STATE_IT = {"exited": "fermo", "dead": "morto", "restarting": "in riavvio"}


class TodoItem(BaseModel):
    id: str
    level: Level
    text: str
    block: str


class OverviewParts(BaseModel):
    """Parti della panoramica; None = non ancora calcolata, Unavailable = fonte non risponde."""

    system: SystemStatus | Unavailable | None = None
    containers: list[Container] | Unavailable | None = None
    downloads: list[Torrent] | Unavailable | None = None
    qbit_setup: list[str] | Unavailable | None = None
    qbit_mounts: list[str] | Unavailable | None = None  # cartelle non montate nel container
    apt: AptStatus | Unavailable | None = None
    images: list[ImageStatus] | Unavailable | None = None
    security: SecurityStatus | Unavailable | None = None
    firewall: FirewallStatus | Unavailable | None = None


def _n(n: int, one: str, many: str) -> str:
    """Numero con il sostantivo al singolare o al plurale."""
    return f"{n} {one if n == 1 else many}"


def _container_text(c: Container) -> str | None:
    if c.health == "unhealthy":
        return f"{c.name}: non sano"
    if c.state in _STATE_IT:
        return f"{c.name}: {_STATE_IT[c.state]}"
    if c.state == "unknown":
        return f"{c.name}: {c.raw_state}"
    return None


def build_todo(ov: OverviewParts, cfg: Config) -> list[TodoItem]:
    items: list[TodoItem] = []

    def add(id: str, level: Level, text: str, block: str) -> None:
        items.append(TodoItem(id=id, level=level, text=text, block=block))

    apt = ov.apt
    if isinstance(apt, AptStatus) and apt.packages:
        n = len(apt.packages)
        text = _n(n, "aggiornamento apt", "aggiornamenti apt")
        if apt.touches_docker:
            verb, obj = ("tocca", "farlo") if n == 1 else ("toccano", "farli")
            text += f" ({verb} Docker: {obj} tra un lotto di ricodifica e l'altro)"
        add("apt", "avviso", text, "aggiornamenti")

    if isinstance(ov.images, list):
        n = sum(1 for i in ov.images if i.update_available and not i.error)
        if n:
            add(
                "images",
                "info",
                _n(n, "immagine aggiornabile", "immagini aggiornabili"),
                "aggiornamenti",
            )

    if isinstance(ov.containers, list):
        for c in ov.containers:
            text = _container_text(c)
            if text:
                add(f"container:{c.name}", "avviso", text, "container")

    sy = ov.system
    if isinstance(sy, SystemStatus):
        if sy.disk is not None:
            pct = sy.disk.used_pct
            text = f"disco {round(pct)}%"
            if pct >= cfg.disk_crit_pct:
                add("disk", "critico", text, "sistema")
            elif pct >= cfg.disk_warn_pct:
                add("disk", "avviso", text, "sistema")
        mem = sy.memory
        if mem is not None and mem.used_pct >= cfg.mem_warn_pct:
            add("memory", "avviso", f"RAM quasi piena ({round(mem.used_pct)} %)", "sistema")
        if sy.reboot_required is not None:
            text = "Riavvio necessario dopo gli aggiornamenti"
            pkgs = sy.reboot_required
            if pkgs:
                text += f" ({', '.join(pkgs[:3])}{'…' if len(pkgs) > 3 else ''})"
            add("reboot-required", "avviso", text, "aggiornamenti")
        th = sy.throttled
        if th is not None:
            if (
                th.undervoltage_now
                or th.freq_capped_now
                or th.throttled_now
                or (th.soft_temp_limit_now)
            ):
                add("throttled", "critico", "throttling o sottotensione in corso", "sistema")
            elif (
                th.undervoltage_since_boot
                or th.freq_capped_since_boot
                or th.throttled_since_boot
                or th.soft_temp_limit_since_boot
            ):
                add("throttled", "avviso", "throttling o sottotensione dall'avvio", "sistema")
        if sy.soc_temp_c is not None and sy.soc_temp_c > cfg.soc_temp_max_c:
            add("soc", "avviso", f"SoC {sy.soc_temp_c:.0f} °C", "sistema")

    if isinstance(ov.downloads, list):
        n = sum(1 for t in ov.downloads if t.problem == "errore")
        if n:
            add("torrent:errore", "avviso", f"{n} torrent in errore", "download")
        n = sum(1 for t in ov.downloads if t.problem == "bloccato")
        if n:
            add(
                "torrent:bloccato",
                "avviso",
                _n(n, "torrent bloccato", "torrent bloccati"),
                "download",
            )

    if isinstance(ov.qbit_setup, list):
        for i, msg in enumerate(ov.qbit_setup):
            add(f"qbit-setup:{i}", "avviso", msg, "download")

    # Unavailable (container assente, Docker giù): nessun falso allarme
    if isinstance(ov.qbit_mounts, list):
        for path in ov.qbit_mounts:
            add(f"qbit-mount:{path}", "avviso", f"qBittorrent: cartella {path} non montata",
                "download")  # fmt: skip

    sec = ov.security
    if isinstance(sec, SecurityStatus):
        if sec.ssh_failed_24h > 0:
            add(
                "ssh-failed",
                "avviso",
                _n(sec.ssh_failed_24h, "accesso SSH fallito", "accessi SSH falliti") + " (24 h)",
                "sicurezza",
            )
        for ip in sec.ssh_new_ips:
            add(f"ssh-new:{ip}", "critico", f"accesso SSH da IP nuovo: {ip}", "sicurezza")

    fw = ov.firewall
    if isinstance(fw, FirewallStatus) and fw.pending is not None:
        add("firewall-pending", "critico", "modifica firewall da confermare", "firewall")
    if (
        isinstance(fw, FirewallStatus)
        and fw.last_change is not None
        and fw.last_change.outcome == "errore"
    ):
        add("firewall-error", "critico", "firewall: annullamento non riuscito, controllare ufw",
            "firewall")  # fmt: skip

    if isinstance(ov.downloads, Unavailable) or isinstance(ov.qbit_setup, Unavailable):
        add("qbit", "avviso", "qBittorrent non raggiungibile", "download")
    if isinstance(ov.containers, Unavailable):
        add("docker", "avviso", "Docker non raggiungibile", "container")

    names = {
        "system": ("sistema", "Sistema"),
        "apt": ("aggiornamenti", "Aggiornamenti apt"),
        "images": ("aggiornamenti", "Immagini"),
        "security": ("sicurezza", "Sicurezza"),
        "firewall": ("firewall", "Firewall"),
    }
    for field, (block, label) in names.items():
        if isinstance(getattr(ov, field), Unavailable):
            add(f"unavailable:{field}", "info", f"{label} non disponibile", block)

    return sorted(items, key=lambda i: _RANK[i.level])
