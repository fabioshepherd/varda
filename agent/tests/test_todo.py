import pytest

from varda_azioni.config import Config, LockedRule
from varda_azioni.containers import Container
from varda_azioni.downloads import Torrent
from varda_azioni.firewall import FirewallStatus, LastChange, Pending
from varda_azioni.models import Unavailable
from varda_azioni.registry import ImageStatus
from varda_azioni.security import SecurityStatus
from varda_azioni.system import DiskUsage, Memory, SystemStatus, Throttled
from varda_azioni.todo import OverviewParts, build_todo
from varda_azioni.updates import AptPackage, AptStatus

CFG = Config(allowed_login="fabio@example.com", locked_rules=[LockedRule(port="22")])


def throttled(**kw) -> Throttled:
    base = {
        f"{n}_{w}": False
        for n in ("undervoltage", "freq_capped", "throttled", "soft_temp_limit")
        for w in ("now", "since_boot")
    }
    return Throttled(raw="0x0", **{**base, **kw})


def memory(pct: float) -> Memory:
    return Memory(total_bytes=100, available_bytes=100 - int(pct), used_bytes=int(pct),
                  used_pct=pct, swap_total_bytes=0, swap_used_bytes=0)  # fmt: skip


def system(pct=50.0, soc=50.0, th=None, mem=40.0, reboot=None) -> SystemStatus:
    return SystemStatus(
        soc_temp_c=soc,
        throttled=th or throttled(),
        uptime_s=1,
        load=(0, 0, 0),
        cpu_count=4,
        memory=memory(mem) if mem is not None else None,
        disk=DiskUsage(
            path="/mnt/badhd", total_bytes=100, used_bytes=int(pct), free_bytes=0, used_pct=pct
        ),
        reboot_required=reboot,
        hostname="h",
    )


def container(name="emby", state="running", health=None, raw="") -> Container:
    return Container(
        name=name,
        image="i",
        state=state,
        raw_state=raw or state,
        health=health,
        status_text="",
        project=None,
        project_dir=None,
        published=[],
        restartable=True,
    )


def torrent(problem) -> Torrent:
    return Torrent(
        hash="h",
        name="n",
        category="film",
        progress=0,
        dlspeed=0,
        upspeed=0,
        state="x",
        eta_s=None,
        problem=problem,
    )


def security(failed=0, new=()) -> SecurityStatus:
    return SecurityStatus(
        lan_ip=None,
        tailscale_ip=None,
        listening=[],
        tailnet=[],
        sessions=[],
        ssh_recent=[],
        ssh_failed_24h=failed,
        ssh_new_ips=list(new),
        privileged_users=[],
        errors=["x"],
    )


def build(**kw):
    return {i.id: i for i in build_todo(OverviewParts(**kw), CFG)}


def pkg() -> AptPackage:
    return AptPackage(name="p", current="1", candidate="2")


def test_empty_when_all_ok():
    ov = OverviewParts(
        system=system(),
        containers=[container()],
        downloads=[],
        qbit_setup=[],
        apt=AptStatus(checked_at=1, packages=[], touches_docker=[]),
        images=[],
        security=security(),
        firewall=FirewallStatus(active=True, rules=[], docker_bypass=[], pending=None),
    )
    assert build_todo(ov, CFG) == []
    assert build_todo(OverviewParts(), CFG) == []


def test_apt():
    t = build(apt=AptStatus(checked_at=1, packages=[pkg(), pkg()], touches_docker=[]))["apt"]
    assert (t.level, t.text, t.block) == ("avviso", "2 aggiornamenti apt", "aggiornamenti")
    t = build(apt=AptStatus(checked_at=1, packages=[pkg()], touches_docker=["docker-ce"]))["apt"]
    assert t.text == (
        "1 aggiornamento apt (tocca Docker: farlo tra un lotto di ricodifica e l'altro)"
    )
    t = build(
        apt=AptStatus(
            checked_at=1, packages=[pkg(), pkg()], touches_docker=["docker-ce", "containerd.io"]
        )
    )["apt"]
    assert t.text == (
        "2 aggiornamenti apt (toccano Docker: farli tra un lotto di ricodifica e l'altro)"
    )


def test_images_skip_errors():
    def img(u, e=None):
        return ImageStatus(
            image="i",
            local_digest=None,
            remote_digest=None,
            update_available=u,
            error=e,
            checked_at=1,
        )

    t = build(images=[img(True), img(True), img(True, "boom"), img(False)])["images"]
    assert (t.level, t.text) == ("info", "2 immagini aggiornabili")
    assert "images" not in build(images=[img(True, "boom")])
    assert build(images=[img(True)])["images"].text == "1 immagine aggiornabile"


def test_containers():
    got = build(
        containers=[
            container("a", "exited"),
            container("b", "dead"),
            container("c", "restarting"),
            container("d", "unknown", raw="strano"),
            container("e", "running", "unhealthy"),
            container("f", "removing"),
            container("g", "created"),
            container("h", "paused"),
            container("i", "running", "starting"),
        ]
    )
    texts = {k: v.text for k, v in got.items()}
    assert texts == {
        "container:a": "a: fermo",
        "container:b": "b: morto",
        "container:c": "c: in riavvio",
        "container:d": "d: strano",
        "container:e": "e: non sano",
    }
    assert all(v.level == "avviso" and v.block == "container" for v in got.values())


def test_disk():
    assert "disk" not in build(system=system(pct=84.9))
    assert build(system=system(pct=85))["disk"].level == "avviso"
    t = build(system=system(pct=87.6))["disk"]
    assert t.text == "disco 88%"
    t = build(system=system(pct=95))["disk"]
    assert (t.level, t.block) == ("critico", "sistema")


def test_memory():
    assert "memory" not in build(system=system(mem=89.9))
    assert "memory" not in build(system=system(mem=None))
    t = build(system=system(mem=91.6))["memory"]
    assert (t.level, t.text, t.block) == ("avviso", "RAM quasi piena (92 %)", "sistema")
    cfg = CFG.model_copy(update={"mem_warn_pct": 95})
    ov = OverviewParts(system=system(mem=92.0))
    assert "memory" not in {t.id for t in build_todo(ov, cfg)}


def test_reboot_required():
    assert "reboot-required" not in build(system=system(reboot=None))
    t = build(system=system(reboot=[]))["reboot-required"]
    assert (t.level, t.text, t.block) == (
        "avviso", "Riavvio necessario dopo gli aggiornamenti", "aggiornamenti"
    )  # fmt: skip
    t = build(system=system(reboot=["dbus"]))["reboot-required"]
    assert t.text == "Riavvio necessario dopo gli aggiornamenti (dbus)"
    t = build(system=system(reboot=["dbus", "libc6", "systemd"]))["reboot-required"]
    assert t.text == "Riavvio necessario dopo gli aggiornamenti (dbus, libc6, systemd)"
    t = build(system=system(reboot=["dbus", "libc6", "systemd", "udev"]))["reboot-required"]
    assert t.text == "Riavvio necessario dopo gli aggiornamenti (dbus, libc6, systemd…)"


def test_throttled():
    t = build(system=system(th=throttled(undervoltage_now=True)))["throttled"]
    assert (t.level, t.text) == ("critico", "throttling o sottotensione in corso")
    t = build(system=system(th=throttled(throttled_since_boot=True)))["throttled"]
    assert (t.level, t.text) == ("avviso", "throttling o sottotensione dall'avvio")
    assert "throttled" not in build(system=system())


def test_soc():
    assert "soc" not in build(system=system(soc=75.0))
    assert build(system=system(soc=78.4))["soc"].text == "SoC 78 °C"


def test_torrents():
    got = build(
        downloads=[torrent("errore"), torrent("errore"), torrent("bloccato"), torrent(None)]
    )
    assert got["torrent:errore"].text == "2 torrent in errore"
    assert got["torrent:bloccato"].text == "1 torrent bloccato"
    assert got["torrent:errore"].block == "download"
    got = build(downloads=[torrent("bloccato"), torrent("bloccato")])
    assert got["torrent:bloccato"].text == "2 torrent bloccati"


def test_qbit_setup_one_item_per_message():
    got = build(qbit_setup=["uno", "due"])
    assert got["qbit-setup:0"].text == "uno"
    assert got["qbit-setup:1"].text == "due"
    assert got["qbit-setup:0"].level == "avviso"


def test_qbit_mounts_one_item_per_missing_folder():
    got = build(qbit_mounts=["/movies", "/tv"])
    t = got["qbit-mount:/movies"]
    assert (t.level, t.text, t.block) == (
        "avviso",
        "qBittorrent: cartella /movies non montata",
        "download",
    )
    assert got["qbit-mount:/tv"].text == "qBittorrent: cartella /tv non montata"
    assert build(qbit_mounts=[]) == {}


def test_qbit_mounts_unavailable_is_no_false_alarm():
    """Container assente o Docker giù: nessuna voce (Docker giù lo dice già "docker")."""
    assert build(qbit_mounts=Unavailable(error="container qbittorrent non trovato")) == {}


def test_ssh():
    got = build(security=security(failed=3, new=["203.0.113.9"]))
    assert got["ssh-failed"].text == "3 accessi SSH falliti (24 h)"
    assert build(security=security(failed=1))["ssh-failed"].text == "1 accesso SSH fallito (24 h)"
    t = got["ssh-new:203.0.113.9"]
    assert (t.level, t.text, t.block) == (
        "critico",
        "accesso SSH da IP nuovo: 203.0.113.9",
        "sicurezza",
    )
    assert set(got) == {"ssh-failed", "ssh-new:203.0.113.9"}  # errors non producono voci


def test_firewall_pending():
    p = Pending(deadline=1, audit_id=1, description="d", seconds_left=5)
    t = build(firewall=FirewallStatus(active=True, rules=[], docker_bypass=[], pending=p))
    assert t["firewall-pending"].level == "critico"
    assert t["firewall-pending"].text == "modifica firewall da confermare"
    assert t["firewall-pending"].block == "firewall"


@pytest.mark.parametrize(
    "outcome", ["confermata", "annullata_auto", "annullata_a_mano", "verificata_a_mano"]
)
def test_firewall_last_change_normal_outcomes_no_item(outcome):
    last = LastChange(description="d", outcome=outcome, at=1)
    t = build(firewall=FirewallStatus(active=True, rules=[], docker_bypass=[], pending=None,
                                      last_change=last))  # fmt: skip
    assert "firewall-error" not in t


def test_firewall_last_change_error_is_critical():
    last = LastChange(description="copia delle regole mancante: controllare ufw", outcome="errore",
                      at=1)  # fmt: skip
    t = build(firewall=FirewallStatus(active=True, rules=[], docker_bypass=[], pending=None,
                                      last_change=last))  # fmt: skip
    item = t["firewall-error"]
    assert item.level == "critico" and item.block == "firewall"
    assert item.text == "firewall: annullamento non riuscito, controllare ufw"


def test_unavailable_sources():
    u = Unavailable(error="x")
    got = build(downloads=u, qbit_setup=u, containers=u, apt=u)
    assert got["qbit"].text == "qBittorrent non raggiungibile"
    assert got["qbit"].level == "avviso"
    assert got["docker"].text == "Docker non raggiungibile"
    assert got["unavailable:apt"].level == "info"
    assert got["unavailable:apt"].text == "Aggiornamenti apt non disponibile"
    assert sum(1 for k in got if k == "qbit") == 1


def test_order_critico_first():
    p = Pending(deadline=1, audit_id=1, description="d", seconds_left=5)
    items = build_todo(
        OverviewParts(
            apt=AptStatus(checked_at=1, packages=[pkg()], touches_docker=[]),
            images=[
                ImageStatus(
                    image="i",
                    local_digest=None,
                    remote_digest=None,
                    update_available=True,
                    error=None,
                    checked_at=1,
                )
            ],
            firewall=FirewallStatus(active=True, rules=[], docker_bypass=[], pending=p),
            system=system(pct=96),
        ),
        CFG,
    )
    assert [i.id for i in items] == ["disk", "firewall-pending", "apt", "images"]
    assert [i.level for i in items] == ["critico", "critico", "avviso", "info"]
