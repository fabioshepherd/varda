import copy
import json
from pathlib import Path

import pytest

from varda_azioni import recode
from varda_azioni.config import Config, load_config
from varda_azioni.recode import Probe

FIXTURES = Path(__file__).parent / "fixtures"
GB = 10**9


def load(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text())


def file_size(data: dict) -> int:
    return int(data["format"]["size"])


@pytest.fixture
def cfg(example_config_path: Path) -> Config:
    return load_config(example_config_path)


def make_probe(**kw) -> Probe:
    base = dict(
        codec="h264",
        width=1920,
        height=1080,
        duration_s=3600.0,
        video_bytes=10 * GB,
        other_bytes=0,
        hdr=False,
        dolby_vision=False,
        interlaced=False,
    )
    base.update(kw)
    return Probe(**base)


def test_ffprobe_argv_is_fixed():
    assert recode.FFPROBE_ARGV == [
        "nice", "-n", "19", "ionice", "-c3", "ffprobe", "-v", "error",
        "-print_format", "json", "-show_streams", "-show_format",
        "-protocol_whitelist", "file",
    ]  # fmt: skip


def test_parse_mkv_uses_number_of_bytes():
    data = load("ffprobe_h264_mkv.json")
    p = recode.parse_probe(data, file_size(data))
    assert p.codec == "h264"
    assert (p.width, p.height) == (1920, 1080)
    assert p.video_bytes == 1928138  # tag NUMBER_OF_BYTES della traccia video
    assert p.other_bytes == 16417  # tag NUMBER_OF_BYTES dell'audio
    assert p.duration_s == pytest.approx(2.043)
    assert not (p.hdr or p.dolby_vision or p.interlaced)


def test_parse_number_of_bytes_with_language_suffix():
    data = load("ffprobe_h264_mkv.json")
    tags = data["streams"][0]["tags"]
    tags["NUMBER_OF_BYTES-eng"] = tags.pop("NUMBER_OF_BYTES")
    assert recode.parse_probe(data, file_size(data)).video_bytes == 1928138


def test_parse_bps_times_duration_without_number_of_bytes():
    data = load("ffprobe_h264_mkv.json")
    del data["streams"][0]["tags"]["NUMBER_OF_BYTES"]
    p = recode.parse_probe(data, file_size(data))
    assert p.video_bytes == round(7712552 * 2.043 / 8)


def test_parse_mp4_uses_stream_bit_rate():
    data = load("ffprobe_h264_mp4.json")
    p = recode.parse_probe(data, file_size(data))
    assert p.video_bytes == round(4714540 * 2.0 / 8)
    assert p.other_bytes == round(64914 * 2.0 / 8)
    assert p.duration_s == pytest.approx(2.0)


def test_parse_file_size_minus_other_streams():
    data = load("ffprobe_h264_mp4.json")
    del data["streams"][0]["bit_rate"]
    p = recode.parse_probe(data, file_size(data))
    assert p.video_bytes == file_size(data) - round(64914 * 2.0 / 8)


def test_parse_no_statistics_at_all_gives_none():
    data = load(
        "ffprobe_h264_mkv_nostats.json"
    )  # ffmpeg senza mkvmerge: niente tag, niente bit_rate
    p = recode.parse_probe(data, file_size(data))
    assert p.video_bytes is None
    assert p.other_bytes is None
    assert p.duration_s == pytest.approx(2.023)


def test_parse_hdr_and_interlaced_flags():
    hdr = load("ffprobe_hdr.json")
    assert recode.parse_probe(hdr, file_size(hdr)).hdr is True
    il = load("ffprobe_interlaced.json")
    p = recode.parse_probe(il, file_size(il))
    assert p.interlaced is True and p.hdr is False
    prog = load("ffprobe_h264_mp4.json")
    assert recode.parse_probe(prog, file_size(prog)).interlaced is False


def test_parse_hlg_is_hdr():
    data = load("ffprobe_h264_mp4.json")
    data["streams"][0]["color_transfer"] = "arib-std-b67"
    assert recode.parse_probe(data, file_size(data)).hdr is True


@pytest.mark.parametrize("field_order", ["progressive", "unknown"])
def test_parse_progressive_or_unknown_field_order_is_not_interlaced(field_order):
    data = load("ffprobe_h264_mp4.json")
    data["streams"][0]["field_order"] = field_order
    assert recode.parse_probe(data, file_size(data)).interlaced is False


def test_parse_dolby_vision_from_side_data():
    # Dolby Vision non si può produrre con gli strumenti del container di sviluppo:
    # side data sintetico, nel formato di ffprobe (vedi README-ffprobe.md).
    data = load("ffprobe_h264_mp4.json")
    data["streams"][0]["side_data_list"] = [{"side_data_type": "DOVI configuration record"}]
    assert recode.parse_probe(data, file_size(data)).dolby_vision is True


@pytest.mark.parametrize("tag", ["dvh1", "dvhe"])
def test_parse_dolby_vision_from_codec_tag(tag):
    data = load("ffprobe_h264_mp4.json")
    data["streams"][0]["codec_tag_string"] = tag
    assert recode.parse_probe(data, file_size(data)).dolby_vision is True


def test_parse_without_video_stream_raises():
    data = load("ffprobe_h264_mp4.json")
    data["streams"] = [s for s in data["streams"] if s["codec_type"] != "video"]
    with pytest.raises(ValueError, match="traccia video"):
        recode.parse_probe(data, file_size(data))


def test_parse_skips_attached_pic_and_counts_it_as_other():
    data = load("ffprobe_cover.json")
    assert data["streams"][2]["disposition"]["attached_pic"] == 1
    data["streams"].reverse()  # la copertina in testa: non deve essere scelta
    assert data["streams"][0]["codec_name"] == "mjpeg"
    p = recode.parse_probe(data, file_size(data))
    assert p.codec == "h264"
    assert (p.width, p.height) == (1920, 1080)
    assert p.video_bytes == 1928138
    assert p.other_bytes is None  # la copertina non ha statistiche: byte altrui ignoti


def test_parse_only_attached_pic_raises():
    data = load("ffprobe_cover.json")
    data["streams"] = [data["streams"][2]]
    with pytest.raises(ValueError):
        recode.parse_probe(data, file_size(data))


def test_parse_missing_duration_is_none():
    data = load("ffprobe_h264_mp4.json")
    del data["format"]["duration"]
    for s in data["streams"]:
        s.pop("duration", None)
    p = recode.parse_probe(data, file_size(data))
    assert p.duration_s is None
    assert p.video_bytes is None  # bit_rate senza durata non dà byte


@pytest.mark.parametrize(
    "fixture,reason",
    [
        ("ffprobe_hevc.json", "hevc"),
        ("ffprobe_av1.json", "av1"),
        ("ffprobe_hdr.json", "hdr"),
        ("ffprobe_interlaced.json", "interlaced"),
    ],
)
def test_estimate_excludes(fixture, reason, cfg):
    data = load(fixture)
    p = recode.parse_probe(data, file_size(data))
    e = recode.estimate(p, file_size(data), cfg)
    assert e.excluded == reason
    assert e.saving_bytes is None and e.after_bytes is None
    assert e.size_bytes == file_size(data)


def test_estimate_excludes_dolby_vision(cfg):
    e = recode.estimate(make_probe(dolby_vision=True), 11 * GB, cfg)
    assert e.excluded == "dolby_vision"


def test_estimate_exclusion_order_hevc_before_hdr(cfg):
    e = recode.estimate(make_probe(codec="hevc", hdr=True), 11 * GB, cfg)
    assert e.excluded == "hevc"


def test_estimate_applies_reduction(cfg):
    # 1080p, 3600 s, video 10 GB, audio 0.5 GB: dopo = 3.5 GB (sopra il pavimento 0.9 GB)
    e = recode.estimate(make_probe(), 10_500_000_000, cfg)
    assert e.excluded is None
    assert e.saving_bytes == 6_500_000_000
    assert e.after_bytes == 4_000_000_000  # file: 3.5 GB di video + 0.5 GB invariati


def test_estimate_floor_wins_for_light_files(cfg):
    # pavimento 0.9 GB > 1.0 GB x 0.35: video dopo 0.9 GB, risparmio 0.1 GB (8% del file)
    e = recode.estimate(make_probe(video_bytes=1 * GB), 1_200_000_000, cfg)
    assert e.saving_bytes == 100_000_000
    assert e.after_bytes == 1_100_000_000
    assert e.excluded == "small_saving"


def test_estimate_floor_scales_with_pixels(cfg):
    # 720p = 4/9 dei pixel: pavimento 0.4 GB > 1 GB x 0.35, vince il pavimento
    p = make_probe(width=1280, height=720, video_bytes=1 * GB)
    e = recode.estimate(p, 1_100_000_000, cfg)
    assert e.saving_bytes == 600_000_000
    assert e.excluded is None


def test_estimate_small_saving_excluded(cfg):
    # video 5 GB -> risparmio 3.25 GB, ma il file è 60 GB: 5.4% < 10%
    e = recode.estimate(make_probe(video_bytes=5 * GB), 60 * GB, cfg)
    assert e.saving_bytes == 3_250_000_000
    assert e.excluded == "small_saving"


def test_estimate_saving_exactly_at_threshold_is_candidate(cfg):
    # risparmio 6.5 GB su file da 65 GB = esattamente 10%: non è sotto la soglia
    e = recode.estimate(make_probe(), 65 * GB, cfg)
    assert e.excluded is None


def test_estimate_without_bitrates_is_none_saving(cfg):
    data = load("ffprobe_h264_mkv_nostats.json")
    p = recode.parse_probe(data, file_size(data))
    e = recode.estimate(p, file_size(data), cfg)
    assert e.saving_bytes is None and e.after_bytes is None
    assert e.excluded is None
    assert e.size_bytes == file_size(data)


def test_estimate_without_duration_is_none_saving(cfg):
    e = recode.estimate(make_probe(duration_s=None), 11 * GB, cfg)
    assert e.saving_bytes is None and e.after_bytes is None and e.excluded is None


def test_estimate_real_mkv_fixture_is_computed(cfg):
    # clip di 2 s a 7.7 Mbps: il pavimento (0.5 MB) è sotto 0.35 x 1.9 MB
    data = load("ffprobe_h264_mkv.json")
    e = recode.estimate(recode.parse_probe(data, file_size(data)), file_size(data), cfg)
    assert e.saving_bytes is not None and e.saving_bytes > 0
    assert e.after_bytes == file_size(data) - e.saving_bytes


def test_parse_does_not_mutate_input():
    data = load("ffprobe_h264_mkv.json")
    before = copy.deepcopy(data)
    recode.parse_probe(data, file_size(data))
    assert data == before
