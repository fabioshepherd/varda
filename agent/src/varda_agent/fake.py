"""Agente finto per sviluppo locale (`serve --fake`) e test: fixture al posto dell'host.

Usa le fixture di `agent/tests/fixtures`, un qBittorrent e un registro simulati con
`httpx.MockTransport`; nessun comando reale viene mai eseguito.
"""

import hashlib
import json
import math
import os
import random
import shlex
from pathlib import Path
from urllib.parse import parse_qs

import httpx

from varda_agent.cli import FW_TIMEOUT_REASON
from varda_agent.db import Db
from varda_agent.deps import Deps
from varda_agent.sampler import DISK_FREE, DISK_TEMP_PREFIX, SOC_TEMP
from varda_azioni import firewall
from varda_azioni.config import Config, Secrets
from varda_azioni.containers import DOCKER_PS
from varda_azioni.downloads import QbitClient
from varda_azioni.firewall import RuleSpec
from varda_azioni.jobs import write_job_result
from varda_azioni.models import Outcome
from varda_azioni.recode import Probe
from varda_azioni.runner import RunResult, ToolMissing
from varda_azioni.security import IP_ADDR, JOURNAL_SSH, SS, TAILSCALE, WHO
from varda_azioni.updates import APT_SIM, APT_UPDATE

FIXTURES = Path(__file__).resolve().parents[2] / "tests" / "fixtures"
QBIT_URL = "http://qbit.fake"
IP_OUT = (
    "lo               UNKNOWN        127.0.0.1/8\n"
    "eth0             UP             192.168.1.10/24\n"
    "tailscale0       UNKNOWN        100.64.0.5/32\n"
)
# l'immagine con un aggiornamento disponibile nel registro finto
OUTDATED_IMAGE = "lscr.io/linuxserver/emby"
_UFW_RULES = "*filter\n:ufw-user-input - [0:0]\n### RULES ###\nCOMMIT\n"


def _fx(name: str) -> str:
    return (FIXTURES / name).read_text()


def _strip_tag(image: str) -> str:
    head, _, last = image.rpartition("/")
    name = last.partition(":")[0]
    return f"{head}/{name}" if head else name


def _digest(text: str) -> str:
    return "sha256:" + hashlib.sha256(text.encode()).hexdigest()


class FakeHostRunner:
    """Risposte fisse per i comandi noti; i comandi sconosciuti riescono senza output."""

    def __init__(self, state_dir: Path, now: int = 0) -> None:
        self._state_dir = state_dir
        self.calls: list[list[str]] = []
        self.responses: dict[tuple[str, ...], RunResult | Exception] = {
            ("vcgencmd", "get_throttled"): RunResult(0, _fx("throttled_0x0.txt"), ""),
            tuple(DOCKER_PS): RunResult(0, _fx("docker_ps.jsonl"), ""),
            tuple(SS): RunResult(0, _fx("ss.txt"), ""),
            tuple(TAILSCALE): RunResult(0, _fx("tailscale_status.json"), ""),
            tuple(WHO): RunResult(0, _fx("who.txt"), ""),
            tuple(JOURNAL_SSH): RunResult(0, _fx("journal_ssh.json"), ""),
            tuple(IP_ADDR): RunResult(0, IP_OUT, ""),
            # come `ufw_status.txt` (Pi reale) più la regola bloccata 443/tcp su tailscale0
            ("ufw", "status", "numbered"): RunResult(0, _fx("ufw_status_pi.txt"), ""),
            tuple(APT_UPDATE): RunResult(0, "", ""),
            tuple(APT_SIM): RunResult(0, _fx("apt_sim.txt"), ""),
            ("lsblk", "-J", "-d", "-o", "NAME,TYPE"): RunResult(0, _fx("lsblk.json"), ""),
            ("smartctl", "-A", "-j", "-n", "standby", "/dev/sda"): RunResult(
                1, _fx("smartctl_sda_unknown.json"), ""
            ),
            ("smartctl", "-A", "-j", "-n", "standby", "-d", "sat", "/dev/sda"): RunResult(
                0, _fx("smartctl_sda_sat.json"), ""
            ),
        }

    def run(self, argv: list[str], timeout: float = 30) -> RunResult:
        self.calls.append(list(argv))
        response = self.responses.get(tuple(argv))
        if isinstance(response, Exception):
            raise response
        if response is not None:
            return response
        return self._dynamic(argv)

    def _dynamic(self, argv: list[str]) -> RunResult:
        if argv[:4] == ["docker", "inspect", "--type", "container"]:
            # come se la Pi montasse /downloads, /movies, /tv e /config
            return RunResult(0, _fx("qbit_mounts_all.json"), "")
        if argv[:3] == ["docker", "image", "inspect"]:
            repo = _strip_tag(argv[-1])
            return RunResult(0, json.dumps([f"{repo}@{_digest(repo)}"]), "")
        if argv[0] == "systemd-run" and any(a.startswith("--unit=varda-job-") for a in argv):
            # il job finto finisce subito, con successo
            job_id = next(a for a in argv if a.startswith("--unit=")).partition("=")[2]
            write_job_result(self._state_dir, job_id, 0)
            return RunResult(0, f"Running as unit: {job_id}.service\n", "")
        if argv[:2] == ["docker", "logs"]:
            return RunResult(0, _fake_logs(argv[-1]), "")
        if argv[:2] == ["journalctl", "-u"]:
            return RunResult(0, "Lettura degli elenchi dei pacchetti...\nFatto.\n", "")
        if argv[:2] == ["ufw", "--dry-run"]:
            # uscita simulata (non di ufw): l'argv dopo --dry-run, per riconoscerlo nei test
            return RunResult(0, f"(simulazione) {shlex.join(argv[2:])}\n", "")
        if "ffprobe" in argv:
            # niente video veri: il giro non tocca la cache dimostrativa (`_seed_probes`)
            raise ToolMissing("ffprobe")
        if argv[:3] == ["smartctl", "-A", "-j"]:
            return RunResult(1, _fx("smartctl_mmcblk0.json"), "")
        return RunResult(0, "", "")


def _fake_logs(name: str) -> str:
    """20 righe nel formato di `docker logs --timestamps` (RFC 3339 con nanosecondi)."""
    return "".join(
        f"2026-12-12T10:{i:02d}:00.123456789Z {name}: riga di log finta {i + 1}\n"
        for i in range(20)
    )


def _torrents(now: int) -> list[dict]:
    base = {"category": "film", "upspeed": 0, "last_activity": now, "eta": 8640000}
    return [
        base
        | {
            "hash": "a" * 40,
            "name": "Film in arrivo",
            "progress": 0.42,
            "dlspeed": 2_500_000,
            "upspeed": 40_000,
            "state": "downloading",
            "eta": 1800,
            "content_path": "/downloads/incomplete/Film in arrivo",
        },
        base
        | {
            "hash": "b" * 40,
            "name": "Serie completa",
            "category": "serie",
            "progress": 1.0,
            "dlspeed": 0,
            "upspeed": 120_000,
            "state": "uploading",
            # una delle serie finte (`_fake_library`): la cancellazione la mostra
            "content_path": "/tv/Serie prima",
        },
        base
        | {
            "hash": "c" * 40,
            "name": "Torrent fermo",
            "progress": 0.1,
            "dlspeed": 0,
            "state": "stalledDL",
            "last_activity": now - 10 * 3600,
            "content_path": "/downloads/incomplete/Torrent fermo",
        },
    ]


def qbit_transport(cfg: Config, clock) -> httpx.MockTransport:
    removed: set[str] = set()  # torrent tolti con torrents/delete

    def handler(req: httpx.Request) -> httpx.Response:
        match req.url.path:
            case "/api/v2/auth/login":
                return httpx.Response(200, text="Ok.")
            case "/api/v2/torrents/info":
                rows = [t for t in _torrents(clock()) if t["hash"] not in removed]
                return httpx.Response(200, json=rows)
            case "/api/v2/torrents/delete":
                form = parse_qs(req.content.decode())
                removed.update(form.get("hashes", [""])[0].lower().split("|"))
                return httpx.Response(200)
            case "/api/v2/torrents/categories":
                cats = {n: {"name": n, "savePath": p} for n, p in cfg.qbit_categories.items()}
                return httpx.Response(200, json=cats)
            case "/api/v2/app/preferences":
                prefs = {
                    "temp_path_enabled": True,
                    "temp_path": cfg.qbit_temp_path,
                    "auto_tmm_enabled": True,
                }
                return httpx.Response(200, json=prefs)
        return httpx.Response(200, text="Ok.")

    return httpx.MockTransport(handler)


def registry_transport() -> httpx.MockTransport:
    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/v2/":
            return httpx.Response(200)
        repo = req.url.path.removeprefix("/v2/").split("/manifests/")[0]
        host = req.url.host
        name = repo.removeprefix("library/") if host == "registry-1.docker.io" else repo
        local = name if host == "registry-1.docker.io" else f"{host}/{repo}"
        digest = _digest(local + ("-nuova" if local == OUTDATED_IMAGE else ""))
        return httpx.Response(200, headers={"Docker-Content-Digest": digest})

    return httpx.MockTransport(handler)


def _fake_host(root: Path, cfg: Config) -> tuple[Path, Path]:
    sys_root = root / "host"
    (sys_root / "proc").mkdir(parents=True, exist_ok=True)
    (sys_root / "proc" / "uptime").write_text("356400.25 1200000.00\n")
    (sys_root / "proc" / "loadavg").write_text("0.42 0.55 0.61 2/312 4242\n")
    (sys_root / "proc" / "meminfo").write_text(_fx("meminfo.txt"))
    cpu = sys_root / "sys" / "devices" / "system" / "cpu"
    cpu.mkdir(parents=True, exist_ok=True)
    (cpu / "online").write_text("0-3\n")  # Pi 4: quattro core
    # riavvio chiesto dopo un aggiornamento, come oggi sulla Pi (dbus)
    (sys_root / "run").mkdir(exist_ok=True)
    (sys_root / "run" / "reboot-required").write_text("*** System restart required ***\n")
    (sys_root / "run" / "reboot-required.pkgs").write_text("dbus\n")
    thermal = sys_root / "sys" / "class" / "thermal" / "thermal_zone0"
    thermal.mkdir(parents=True, exist_ok=True)
    (thermal / "temp").write_text("48312\n")
    (sys_root / cfg.media_mount.lstrip("/")).mkdir(parents=True, exist_ok=True)
    (sys_root / "etc").mkdir(exist_ok=True)
    (sys_root / "etc" / "passwd").write_text(_fx("passwd"))
    (sys_root / "etc" / "group").write_text(_fx("group"))
    ufw_dir = root / "ufw"
    ufw_dir.mkdir(exist_ok=True)
    for name in ("user.rules", "user6.rules"):
        (ufw_dir / name).write_text(_UFW_RULES)
    return sys_root, ufw_dir


def _statvfs(_path: Path) -> os.statvfs_result:
    # 4 TB, 3,1 TB usati: f_bsize, f_frsize, f_blocks, f_bfree, f_bavail, ...
    total = 4_000_000_000_000 // 4096
    free = 900_000_000_000 // 4096
    return os.statvfs_result((4096, 4096, total, free, free, 0, 0, 0, 0, 255))


def _fake_library(root: Path, cfg: Config) -> Config:
    """3 film e 2 serie (con stagioni) di pochi KB in `root/library/<sezione>`."""
    base = root / "library"
    movies, tv = base / "film", base / "serie"
    for name in ("Film uno (2019)", "Film due (2021)", "Film tre (2024)"):
        (movies / name).mkdir(parents=True, exist_ok=True)
        (movies / name / f"{name}.mkv").write_bytes(b"\0" * 8192)
    for name, seasons in (("Serie prima", 2), ("Serie seconda", 3)):
        for n in range(1, seasons + 1):
            season = tv / name / f"Season {n}"
            season.mkdir(parents=True, exist_ok=True)
            for ep in range(1, 3):
                (season / f"{name} S{n:02d}E{ep:02d}.mkv").write_bytes(b"\0" * 4096)
        (tv / name / "poster.jpg").write_bytes(b"\0" * 1024)
    (base / "download").mkdir(exist_ok=True)
    (base / "download" / "in-corso.part").write_bytes(b"\0" * 4096)
    section = {k: v.model_copy(update={"path": base / k}) for k, v in cfg.library.items()}
    return cfg.model_copy(update={"library": section, "downloads_path": base / "download"})


def _seed_probes(db: Db, cfg: Config) -> None:
    """Cache di ffprobe dimostrativa per i file della libreria finta: tre gruppi candidati
    (uno senza stima) e un file HEVC che non compare. I byte sono finti, i file veri no."""
    gb = 10**9

    def put(section: str, rel: str, size: int, **kw) -> None:
        path = cfg.library[section].path / rel
        probe = Probe(
            codec="h264", width=1920, height=1080, duration_s=2700.0, video_bytes=int(size * 0.95),
            other_bytes=size - int(size * 0.95), hdr=False, dolby_vision=False, interlaced=False,
        )  # fmt: skip
        probe = probe.model_copy(update=kw)
        db.put_probe(str(path), 1, size, probe)

    for ep in (1, 2):
        put("serie", f"Serie prima/Season 1/Serie prima S01E{ep:02d}.mkv", 4 * gb)
    put("film", "Film uno (2019)/Film uno (2019).mkv", 9 * gb)
    put("film", "Film due (2021)/Film due (2021).mkv", 6 * gb, codec="hevc")
    put("serie", "Serie seconda/Season 1/Serie seconda S01E01.mkv", 5 * gb, video_bytes=None)


def build_fake_deps(cfg: Config, root: Path, background: bool = False) -> Deps:
    """Tutto sotto `root`: stato, database, finto /proc, finte regole ufw."""
    root.mkdir(parents=True, exist_ok=True)
    cfg = cfg.model_copy(update={"state_dir": root / "state", "qbit_url": QBIT_URL})
    cfg.state_dir.mkdir(parents=True, exist_ok=True)
    cfg = _fake_library(root, cfg)
    sys_root, ufw_dir = _fake_host(root, cfg)
    db = Db(cfg.state_dir / "varda.db")
    deps = Deps(
        runner=FakeHostRunner(cfg.state_dir),
        db=db,
        cfg=cfg,
        secrets=Secrets(qbit_user="fake", qbit_pass="fake"),
        qbit_factory=None,
        http_client=httpx.Client(transport=registry_transport()),
        sys_root=sys_root,
        etc_root=sys_root,
        is_mount=lambda _p: True,
        statvfs=_statvfs,
        ufw_dir=ufw_dir,
        background=background,
    )
    _seed_probes(db, cfg)
    transport = qbit_transport(cfg, lambda: deps.clock())  # segue un orologio sostituito dopo
    deps.qbit_factory = lambda: QbitClient(QBIT_URL, "fake", "fake", transport=transport)
    return deps


# --- dati dimostrativi (solo `serve --fake`) -----------------------------------------

_HOUR = 3600
_DAY = 24 * _HOUR
DEMO_MAGNET_HASH = "0123456789abcdef0123456789abcdef01234567"


def _seed_samples(db: Db, now: int, rnd: random.Random) -> None:
    # SoC: ogni 5 min per 7 giorni, ciclo giornaliero 43–49 °C (la finta SoC ora dà 48 °C);
    # un buco di 3 h (Pi spenta)
    gap = range(now - 10 * _HOUR, now - 7 * _HOUR)
    soc: list[tuple[int, float]] = []
    for ts in range(now - 7 * _DAY, now, 300):
        if ts in gap:
            continue
        hour = (ts % _DAY) / _HOUR
        temp = 46 + 3 * math.sin((hour - 9) / 24 * 2 * math.pi) + rnd.uniform(-1.2, 1.2)
        soc.append((ts, round(temp, 1)))
    db.add_samples(SOC_TEMP, soc)
    # spazio libero: ogni ora per 30 giorni, da 1,25 TB a 0,9 TB (come la finta statvfs)
    free = 1_250_000_000_000.0
    hours = 30 * 24
    rows: list[tuple[int, float]] = []
    for i, ts in enumerate(range(now - 30 * _DAY, now, _HOUR)):
        if rnd.random() < 0.04:  # un download finito
            free -= rnd.uniform(4e9, 25e9)
        free -= rnd.uniform(0, 3e8)
        target = 1_250_000_000_000 - 350_000_000_000 * (i + 1) / hours
        free = max(min(free, target + 2e10), target)  # finisce sui 900 GB della statvfs finta
        rows.append((ts, free))
    db.add_samples(DISK_FREE, rows)
    # temperatura del disco: ogni 10 min per 7 giorni, 34–41 °C
    disk: list[tuple[int, float]] = []
    for ts in range(now - 7 * _DAY, now, 600):
        hour = (ts % _DAY) / _HOUR
        temp = 37 + 3 * math.sin((hour - 11) / 24 * 2 * math.pi) + rnd.uniform(-0.5, 0.5)
        disk.append((ts, round(temp)))
    db.add_samples(DISK_TEMP_PREFIX + "sda", disk)


def _rule(port: str, source: str = "lan") -> RuleSpec:
    return RuleSpec(op="add", action="allow", port=port, proto="tcp", source=source)


def _seed_audit(path: Path, cfg: Config, now: int) -> None:
    """Voci nei formati scritti da `actions`, `jobs` e `firewall` (stessi testi di log)."""
    at = {"t": 0}
    db = Db(path, clock=lambda: at["t"])

    def add(ago: int, action: str, params: dict, outcome: Outcome, log: str = "") -> None:
        at["t"] = now - ago
        db.audit(action, params, outcome, log)

    def fw(ago: int, spec: RuleSpec, outcome: Outcome, log: str) -> None:
        add(ago, "firewall", spec.model_dump(mode="json"), outcome, log)

    apt_log = (
        "Lettura degli elenchi dei pacchetti...\nCalcolo dell'aggiornamento...\n"
        "I seguenti pacchetti saranno aggiornati:\n  curl libcurl4t64 openssl\n"
        "3 aggiornati, 0 installati, 0 da rimuovere e 0 non aggiornati.\nFatto.\n"
    )
    add(6 * _DAY + 3 * _HOUR, "apt_upgrade", {}, "ok", apt_log)
    spec = _rule("8096")
    fw(5 * _DAY + 2 * _HOUR, spec, "ok", f"confermata: {firewall._describe(spec, cfg)}")
    add(4 * _DAY + 5 * _HOUR, "restart_container", {"container": "emby"}, "ok", "emby")
    add(3 * _DAY + 7 * _HOUR, "add_magnet", {"kind": "film", "hash": DEMO_MAGNET_HASH}, "ok")
    spec = _rule("9000", "any")
    desc = firewall._describe(spec, cfg)
    fw(2 * _DAY + 4 * _HOUR, spec, "annullato", f"{desc}: annullata ({firewall.MANUAL_REASON})")
    spec = _rule("8080", "tailscale")
    desc = firewall._describe(spec, cfg)
    fw(30 * _HOUR, spec, "annullato", f"{desc}: annullata ({FW_TIMEOUT_REASON})")
    add(
        20 * _HOUR,
        "images_update",
        {"project": "emby"},
        "errore",
        'emby Pulling\nError response from daemon: Get "https://lscr.io/v2/": '
        "net/http: TLS handshake timeout\n",
    )
    add(
        5 * _HOUR,
        "add_magnet",
        {"kind": "serie", "hash": DEMO_MAGNET_HASH},
        "errore",
        "qBittorrent: autenticazione fallita",
    )
    spec = _rule("8443")
    desc = firewall._describe(spec, cfg)
    reason = f"{FW_TIMEOUT_REASON}; copia delle regole mancante"
    fw(3 * _HOUR, spec, "errore", reason)
    add(
        2 * _HOUR,
        "firewall_ack_error",
        {},
        "ok",
        f"{firewall.ACK_DESCRIPTION}; era: {firewall.SNAPSHOT_MISSING}, controllare ufw ({desc})",
    )


def seed_demo(path: Path, cfg: Config, now: int) -> None:
    """Storico e registro dimostrativi, così l'agente finto mostra curve e voci vere.
    Solo `serve --fake`: tutti i campioni sono prima di `now`, poi continuano quelli veri."""
    _seed_samples(Db(path), now, random.Random(16))
    _seed_audit(path, cfg, now)
