"""Candidati alla ricodifica H.265: lettura dell'output di ffprobe, esclusioni e stima.

Solo logica: `ffprobe` lo lancia chi chiama (via `Runner`, con `FFPROBE_ARGV` + percorso).
"""

from typing import Any, Literal

from pydantic import BaseModel

from varda_azioni.config import Config

FFPROBE_ARGV = [
    "nice", "-n", "19", "ionice", "-c3",
    "ffprobe", "-v", "error", "-print_format", "json", "-show_streams", "-show_format",
]  # fmt: skip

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
