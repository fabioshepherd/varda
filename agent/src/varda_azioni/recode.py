"""Candidati alla ricodifica H.265: lettura dell'output di ffprobe, esclusioni e stima.

Solo logica: `ffprobe` lo lancia chi chiama (via `Runner`, con `FFPROBE_ARGV` + percorso).
"""

import json
import logging
import os
import stat
from collections.abc import Callable
from pathlib import Path
from typing import Any, Literal, Protocol

from pydantic import BaseModel

from varda_azioni.config import Config
from varda_azioni.library import is_inside
from varda_azioni.runner import CommandTimeout, Runner, ToolMissing

logger = logging.getLogger(__name__)

FFPROBE_ARGV = [
    "nice", "-n", "19", "ionice", "-c3",
    "ffprobe", "-v", "error", "-print_format", "json", "-show_streams", "-show_format",
    "-protocol_whitelist", "file",
]  # fmt: skip

VIDEO_EXT = {".mkv", ".mp4", ".m4v", ".avi", ".mov", ".ts", ".wmv"}
PROBE_TIMEOUT_S = 60
HDR_TRANSFERS = {"smpte2084", "arib-std-b67"}
DOLBY_VISION_TAGS = {"dvh1", "dvhe"}
NOT_INTERLACED = {"progressive", "unknown"}
PIXELS_1080P = 1920 * 1080

Excluded = Literal["hevc", "av1", "hdr", "dolby_vision", "interlaced", "small_saving"]


class Probe(BaseModel):
    codec: str
    width: int
    height: int
    duration_s: float | None
    video_bytes: int | None
    other_bytes: int | None
    hdr: bool
    dolby_vision: bool
    interlaced: bool


class Estimate(BaseModel):
    size_bytes: int
    after_bytes: int | None
    saving_bytes: int | None
    excluded: Excluded | None


def _float(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _tag(stream: dict, name: str) -> float | None:
    """Tag di statistiche MKV (`NUMBER_OF_BYTES`, `BPS`, anche con suffisso di lingua `-eng`)."""
    for key, value in (stream.get("tags") or {}).items():
        upper = str(key).upper()
        if upper == name or upper.startswith(name + "-"):
            return _float(value)
    return None


def _stream_duration(stream: dict, format_duration: float | None) -> float | None:
    return _float(stream.get("duration")) or format_duration


def _stream_bytes(stream: dict, format_duration: float | None) -> int | None:
    """Byte di una traccia: NUMBER_OF_BYTES, poi BPS x durata, poi bit_rate x durata."""
    exact = _tag(stream, "NUMBER_OF_BYTES")
    if exact is not None:
        return round(exact)
    duration = _stream_duration(stream, format_duration)
    if duration is None:
        return None
    for rate in (_tag(stream, "BPS"), _float(stream.get("bit_rate"))):
        if rate is not None:
            return round(rate * duration / 8)
    return None


def _is_attached_pic(stream: dict) -> bool:
    return bool((stream.get("disposition") or {}).get("attached_pic"))


def _is_video(stream: dict) -> bool:
    return stream.get("codec_type") == "video" and not _is_attached_pic(stream)


def parse_probe(data: dict, file_size: int) -> Probe:
    streams = data.get("streams") or []
    video = next((s for s in streams if _is_video(s)), None)
    if video is None:
        raise ValueError("nessuna traccia video nel file")
    format_duration = _float((data.get("format") or {}).get("duration"))
    duration = _stream_duration(video, format_duration)

    others = [_stream_bytes(s, format_duration) for s in streams if s is not video]
    other_bytes = None if any(b is None for b in others) else sum(others)

    video_bytes = _stream_bytes(video, format_duration)
    if video_bytes is None and other_bytes is not None:
        video_bytes = max(file_size - other_bytes, 0)

    side_data = video.get("side_data_list") or []
    dolby_vision = video.get("codec_tag_string") in DOLBY_VISION_TAGS or any(
        "dovi" in str(entry.get("side_data_type", "")).lower()
        or "dolby vision" in str(entry.get("side_data_type", "")).lower()
        for entry in side_data
    )
    field_order = video.get("field_order")
    return Probe(
        codec=str(video.get("codec_name", "")),
        width=int(video.get("width") or 0),
        height=int(video.get("height") or 0),
        duration_s=duration,
        video_bytes=video_bytes,
        other_bytes=other_bytes,
        hdr=video.get("color_transfer") in HDR_TRANSFERS,
        dolby_vision=dolby_vision,
        interlaced=field_order is not None and field_order not in NOT_INTERLACED,
    )


def estimate(p: Probe, size_bytes: int, cfg: Config) -> Estimate:
    """Risparmio stimato di una ricodifica H.265 (spec: candidati-h265-design, "Stima")."""
    excluded: Excluded | None = None
    if p.codec == "hevc":
        excluded = "hevc"
    elif p.codec == "av1":
        excluded = "av1"
    elif p.hdr:
        excluded = "hdr"
    elif p.dolby_vision:
        excluded = "dolby_vision"
    elif p.interlaced:
        excluded = "interlaced"
    if excluded is not None:
        return Estimate(
            size_bytes=size_bytes, after_bytes=None, saving_bytes=None, excluded=excluded
        )

    if p.video_bytes is None or p.duration_s is None or size_bytes <= 0:
        return Estimate(size_bytes=size_bytes, after_bytes=None, saving_bytes=None, excluded=None)

    floor = (
        cfg.recode_floor_1080p_mbps * 1e6 / 8 * p.duration_s * (p.width * p.height) / PIXELS_1080P
    )
    video_after = max(p.video_bytes * (1 - cfg.recode_reduction), floor)
    saving = max(round(p.video_bytes - video_after), 0)
    small = saving / size_bytes < cfg.recode_min_saving
    return Estimate(
        size_bytes=size_bytes,
        after_bytes=size_bytes - saving,
        saving_bytes=saving,
        excluded="small_saving" if small else None,
    )


# --- giro di ffprobe con cache ----------------------------------------------------------


class ProbeRow(BaseModel):
    """Riga della cache: risultato (o errore) di ffprobe per un file a una data mtime/dimensione."""

    path: str
    mtime: int  # nanosecondi
    size: int
    probe: Probe | None
    error: str | None = None


class ProbeStore(Protocol):
    def get_probe(self, path: str, mtime: int, size: int) -> Probe | None | Literal["error"]: ...
    def put_probe(
        self, path: str, mtime: int, size: int, probe: Probe | None, error: str | None = None
    ) -> None: ...
    def prune_probes(self, existing: set[str]) -> int: ...


class Progress(Protocol):
    running: bool
    done: int
    total: int
    finished_at: int | None


def _video_files(cfg: Config) -> tuple[list[tuple[Path, os.stat_result]], bool]:
    """File video delle sezioni (senza seguire collegamenti) e se il giro è completo."""
    files: list[tuple[Path, os.stat_result]] = []
    complete = True

    def onerror(e: OSError) -> None:
        nonlocal complete
        complete = False
        logger.warning("ricodifica: cartella non leggibile: %s", e)

    for section in cfg.library.values():
        root = section.path
        if not root.is_dir():
            complete = False
            logger.warning("ricodifica: sezione %s non trovata", root)
            continue
        for dirpath, _dirs, names in os.walk(root, followlinks=False, onerror=onerror):
            for name in sorted(names):
                path = Path(dirpath) / name
                if path.suffix.lower() not in VIDEO_EXT:
                    continue
                try:
                    st = os.lstat(path)
                except OSError as e:
                    complete = False
                    logger.warning("ricodifica: %s non leggibile: %s", path, e)
                    continue
                if stat.S_ISREG(st.st_mode) and is_inside(root, path):
                    files.append((path, st))
    return files, complete


def scan(
    cfg: Config,
    runner: Runner,
    store: ProbeStore,
    progress: Progress,
    is_mount: Callable[[Path], bool] = os.path.ismount,
    clock: Callable[[], int] = lambda: 0,
) -> None:
    """Analizza con ffprobe i file video nuovi o cambiati (uno alla volta) e li mette in cache.

    Un file che non si legge diventa una riga con `error` (log una volta) e il giro continua;
    `ToolMissing` ferma tutto con un solo avviso. Disco non montato: nulla (e nessuna potatura).
    """
    if not is_mount(Path(cfg.media_mount)):
        logger.warning("ricodifica: %s non è montato, analisi saltata", cfg.media_mount)
        return
    progress.running = True
    try:
        files, complete = _video_files(cfg)
        progress.total, progress.done = len(files), 0
        for path, st in files:
            key = str(path)
            if store.get_probe(key, st.st_mtime_ns, st.st_size) is None:
                try:
                    res = runner.run([*FFPROBE_ARGV, key], timeout=PROBE_TIMEOUT_S)
                    if res.returncode != 0:
                        detail = res.stderr.strip()[:200]
                        raise ValueError(
                            f"ffprobe ha risposto con codice {res.returncode}: {detail}"
                        )
                    probe = parse_probe(json.loads(res.stdout), st.st_size)
                except ToolMissing:
                    logger.warning("ricodifica: ffprobe non installato, analisi interrotta")
                    return
                except Exception as e:
                    error = "tempo scaduto" if isinstance(e, CommandTimeout) else str(e) or repr(e)
                    logger.warning("ricodifica: %s non analizzabile: %s", path, error)
                    store.put_probe(key, st.st_mtime_ns, st.st_size, None, error)
                else:
                    store.put_probe(key, st.st_mtime_ns, st.st_size, probe)
            progress.done += 1
        if complete:
            store.prune_probes({str(p) for p, _ in files})
        progress.finished_at = clock()
    finally:
        progress.running = False


# --- rapporto ---------------------------------------------------------------------------


class RecodeFile(BaseModel):
    name: str
    codec: str
    width: int
    height: int
    video_mbps: float | None
    size_bytes: int
    after_bytes: int | None
    saving_bytes: int | None


class RecodeGroup(BaseModel):
    section: str
    title: str  # cartella (film o serie)
    season: str | None  # sottocartella diretta; None per i file sciolti
    size_bytes: int
    after_bytes: int | None
    saving_bytes: int | None
    files: list[RecodeFile]


class RecodeScan(BaseModel):
    running: bool
    done: int
    total: int
    finished_at: int | None


class RecodeReport(BaseModel):
    groups: list[RecodeGroup]
    total_saving_bytes: int
    scan: RecodeScan


def _locate(cfg: Config, path: Path) -> tuple[str, str, str | None] | None:
    """(sezione, titolo, stagione) di un file, dalla sua posizione sotto la radice."""
    for key, section in cfg.library.items():
        try:
            rel = path.relative_to(section.path)
        except ValueError:
            continue
        parts = rel.parts
        if len(parts) == 1:
            return key, parts[0], None
        return key, parts[0], parts[1] if len(parts) > 2 else None
    return None


def _file_entry(row: ProbeRow, probe: Probe, est: Estimate) -> RecodeFile:
    mbps = None
    if probe.video_bytes is not None and probe.duration_s:
        mbps = probe.video_bytes * 8 / probe.duration_s / 1e6
    return RecodeFile(
        name=Path(row.path).name,
        codec=probe.codec,
        width=probe.width,
        height=probe.height,
        video_mbps=mbps,
        size_bytes=row.size,
        after_bytes=est.after_bytes,
        saving_bytes=est.saving_bytes,
    )


def build_report(cfg: Config, rows: list[ProbeRow], scan: RecodeScan) -> RecodeReport:
    """Candidati dalla sola cache. Gli esclusi (hevc, av1, hdr, dv, interlacciati, poco
    risparmio) e i file in errore non compaiono; quelli senza stima sì, in fondo."""
    buckets: dict[tuple[str, str, str | None], list[RecodeFile]] = {}
    for row in sorted(rows, key=lambda r: r.path):
        if row.probe is None:
            continue
        where = _locate(cfg, Path(row.path))
        if where is None:
            continue
        est = estimate(row.probe, row.size, cfg)
        if est.excluded is not None:
            continue
        buckets.setdefault(where, []).append(_file_entry(row, row.probe, est))
    groups = []
    for (section, title, season), files in buckets.items():
        estimated = [f for f in files if f.saving_bytes is not None]
        groups.append(
            RecodeGroup(
                section=section,
                title=title,
                season=season,
                size_bytes=sum(f.size_bytes for f in files),
                after_bytes=sum(f.after_bytes or 0 for f in estimated) if estimated else None,
                saving_bytes=sum(f.saving_bytes or 0 for f in estimated) if estimated else None,
                files=files,
            )
        )
    groups.sort(
        key=lambda g: (g.saving_bytes is None, -(g.saving_bytes or 0), g.title, g.season or "")
    )
    return RecodeReport(
        groups=groups,
        total_saving_bytes=sum(g.saving_bytes or 0 for g in groups),
        scan=scan,
    )
