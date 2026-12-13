import os
import re
import socket
from collections.abc import Callable
from pathlib import Path

from pydantic import BaseModel

from varda_azioni.config import Config
from varda_azioni.runner import CommandTimeout, Runner, ToolMissing

_THROTTLED_RE = re.compile(r"throttled=(0x[0-9a-fA-F]+)")
_CPU_RANGE_RE = re.compile(r"(\d+)(?:-(\d+))?")
# nome di pacchetto Debian (prudente): il resto delle righe di reboot-required.pkgs si ignora
_DEB_PKG_RE = re.compile(r"[a-z0-9][a-z0-9+.-]+")


class Throttled(BaseModel):
    raw: str
    undervoltage_now: bool
    freq_capped_now: bool
    throttled_now: bool
    soft_temp_limit_now: bool
    undervoltage_since_boot: bool
    freq_capped_since_boot: bool
    throttled_since_boot: bool
    soft_temp_limit_since_boot: bool


class DiskUsage(BaseModel):
    path: str
    total_bytes: int
    used_bytes: int
    free_bytes: int
    used_pct: float


class Memory(BaseModel):
    total_bytes: int
    available_bytes: int
    used_bytes: int  # total - available, come `free`
    used_pct: float
    swap_total_bytes: int
    swap_used_bytes: int


class SystemStatus(BaseModel):
    soc_temp_c: float | None
    throttled: Throttled | None
    uptime_s: int
    load: tuple[float, float, float]
    cpu_count: int | None
    memory: Memory | None
    disk: DiskUsage | None
    # None = nessun riavvio richiesto; altrimenti i pacchetti che lo chiedono (anche [])
    reboot_required: list[str] | None
    hostname: str


def decode_throttled(raw: str) -> Throttled:
    v = int(raw, 16)

    def bit(n: int) -> bool:
        return bool(v >> n & 1)

    return Throttled(
        raw=raw,
        undervoltage_now=bit(0),
        freq_capped_now=bit(1),
        throttled_now=bit(2),
        soft_temp_limit_now=bit(3),
        undervoltage_since_boot=bit(16),
        freq_capped_since_boot=bit(17),
        throttled_since_boot=bit(18),
        soft_temp_limit_since_boot=bit(19),
    )


def _read_throttled(runner: Runner) -> Throttled | None:
    try:
        res = runner.run(["vcgencmd", "get_throttled"], timeout=5)
    except (ToolMissing, CommandTimeout):
        return None
    if res.returncode != 0:
        return None
    m = _THROTTLED_RE.search(res.stdout)
    return decode_throttled(m.group(1)) if m else None


def _read_temp(sys_root: Path) -> float | None:
    try:
        text = (sys_root / "sys/class/thermal/thermal_zone0/temp").read_text()
        return int(text.strip()) / 1000
    except (OSError, ValueError):
        return None


def _read_memory(sys_root: Path) -> Memory | None:
    try:
        text = (sys_root / "proc/meminfo").read_text()
    except OSError:
        return None
    kb: dict[str, int] = {}
    for line in text.splitlines():
        key, _, rest = line.partition(":")
        parts = rest.split()
        if parts and parts[0].isdigit():
            kb[key.strip()] = int(parts[0])
    try:
        total, avail = kb["MemTotal"] * 1024, kb["MemAvailable"] * 1024
    except KeyError:
        return None
    if total <= 0:
        return None
    swap_total = kb.get("SwapTotal", 0) * 1024
    swap_free = kb.get("SwapFree", 0) * 1024
    used = max(total - avail, 0)
    return Memory(
        total_bytes=total,
        available_bytes=avail,
        used_bytes=used,
        used_pct=round(used / total * 100, 1),
        swap_total_bytes=swap_total,
        swap_used_bytes=max(swap_total - swap_free, 0),
    )


def _read_cpu_count(sys_root: Path) -> int | None:
    """Core in linea da `sys/devices/system/cpu/online` ("0-3", "0-1,4")."""
    try:
        text = (sys_root / "sys/devices/system/cpu/online").read_text().strip()
    except OSError:
        return None
    n = 0
    for part in text.split(","):
        m = _CPU_RANGE_RE.fullmatch(part.strip())
        if not m:
            return None
        lo = int(m.group(1))
        hi = int(m.group(2)) if m.group(2) is not None else lo
        if hi < lo:
            return None
        n += hi - lo + 1
    return n or None


def _read_reboot_required(sys_root: Path) -> list[str] | None:
    """Debian crea /run/reboot-required dopo aggiornamenti che chiedono un riavvio."""
    if not (sys_root / "run/reboot-required").exists():
        return None
    try:
        text = (sys_root / "run/reboot-required.pkgs").read_text(errors="replace")
    except OSError:
        return []
    names = (line.strip() for line in text.splitlines())
    return list(dict.fromkeys(n for n in names if _DEB_PKG_RE.fullmatch(n)))


def _read_disk(
    cfg: Config,
    sys_root: Path,
    is_mount: Callable[[Path], bool],
    statvfs: Callable[[Path], os.statvfs_result],
) -> DiskUsage | None:
    path = sys_root / cfg.media_mount.lstrip("/")
    # Una cartella non montata descriverebbe la SD, non il disco esterno.
    if not path.exists() or not is_mount(path):
        return None
    try:
        st = statvfs(path)
    except OSError:
        return None
    # Come df: i blocchi riservati non contano come liberi ne come usati.
    total = st.f_blocks * st.f_frsize
    used = (st.f_blocks - st.f_bfree) * st.f_frsize
    avail = st.f_bavail * st.f_frsize
    denom = used + avail
    return DiskUsage(
        path=cfg.media_mount,
        total_bytes=total,
        used_bytes=used,
        free_bytes=avail,
        used_pct=round(used / denom * 100, 1) if denom else 0.0,
    )


def read_system(
    runner: Runner,
    cfg: Config,
    sys_root: Path = Path("/"),
    is_mount: Callable[[Path], bool] = os.path.ismount,
    statvfs: Callable[[Path], os.statvfs_result] = os.statvfs,
) -> SystemStatus:
    uptime_s = int(float((sys_root / "proc/uptime").read_text().split()[0]))
    l1, l5, l15 = (float(x) for x in (sys_root / "proc/loadavg").read_text().split()[:3])
    return SystemStatus(
        soc_temp_c=_read_temp(sys_root),
        throttled=_read_throttled(runner),
        uptime_s=uptime_s,
        load=(l1, l5, l15),
        cpu_count=_read_cpu_count(sys_root),
        memory=_read_memory(sys_root),
        disk=_read_disk(cfg, sys_root, is_mount, statvfs),
        reboot_required=_read_reboot_required(sys_root),
        hostname=socket.gethostname(),
    )
