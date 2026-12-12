"""Agente finto per sviluppo locale (`serve --fake`) e test: fixture al posto dell'host.

Usa le fixture di `agent/tests/fixtures`, un qBittorrent e un registro simulati con
`httpx.MockTransport`; nessun comando reale viene mai eseguito.
"""

import hashlib
import json
import os
import shlex
from pathlib import Path

import httpx

from pokedex_agent.db import Db
from pokedex_agent.deps import Deps
from pokedex_azioni.config import Config, Secrets
from pokedex_azioni.containers import DOCKER_PS
from pokedex_azioni.downloads import QbitClient
from pokedex_azioni.jobs import write_job_result
from pokedex_azioni.runner import RunResult
from pokedex_azioni.security import IP_ADDR, JOURNAL_SSH, SS, TAILSCALE, WHO
from pokedex_azioni.updates import APT_SIM, APT_UPDATE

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
        if argv[0] == "systemd-run" and any(a.startswith("--unit=pokedex-job-") for a in argv):
            # il job finto finisce subito, con successo
            job_id = next(a for a in argv if a.startswith("--unit=")).partition("=")[2]
            write_job_result(self._state_dir, job_id, 0)
            return RunResult(0, f"Running as unit: {job_id}.service\n", "")
        if argv[:2] == ["journalctl", "-u"]:
            return RunResult(0, "Lettura degli elenchi dei pacchetti...\nFatto.\n", "")
        if argv[:2] == ["ufw", "--dry-run"]:
            return RunResult(0, f"(simulazione) {shlex.join(argv[2:])}\n", "")
        if argv[:3] == ["smartctl", "-A", "-j"]:
            return RunResult(1, _fx("smartctl_mmcblk0.json"), "")
        return RunResult(0, "", "")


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
        },
        base
        | {
            "hash": "c" * 40,
            "name": "Torrent fermo",
            "progress": 0.1,
            "dlspeed": 0,
            "state": "stalledDL",
            "last_activity": now - 10 * 3600,
        },
    ]


def qbit_transport(cfg: Config, clock) -> httpx.MockTransport:
    def handler(req: httpx.Request) -> httpx.Response:
        match req.url.path:
            case "/api/v2/auth/login":
                return httpx.Response(200, text="Ok.")
            case "/api/v2/torrents/info":
                return httpx.Response(200, json=_torrents(clock()))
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


def build_fake_deps(cfg: Config, root: Path, background: bool = False) -> Deps:
    """Tutto sotto `root`: stato, database, finto /proc, finte regole ufw."""
    root.mkdir(parents=True, exist_ok=True)
    cfg = cfg.model_copy(update={"state_dir": root / "state", "qbit_url": QBIT_URL})
    cfg.state_dir.mkdir(parents=True, exist_ok=True)
    sys_root, ufw_dir = _fake_host(root, cfg)
    db = Db(cfg.state_dir / "pokedex.db")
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
    transport = qbit_transport(cfg, lambda: deps.clock())  # segue un orologio sostituito dopo
    deps.qbit_factory = lambda: QbitClient(QBIT_URL, "fake", "fake", transport=transport)
    return deps
