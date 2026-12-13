import json
import logging
import time
from pathlib import Path

import pytest

from varda_agent import loops
from varda_agent.db import Db
from varda_agent.deps import RecodeState
from varda_azioni import recode
from varda_azioni.config import Config, LibrarySection, load_config
from varda_azioni.recode import Probe, ProbeRow, RecodeScan
from varda_azioni.runner import CommandTimeout, RunResult, ToolMissing

FIXTURES = Path(__file__).parent / "fixtures"
GB = 10**9
OK = RunResult(0, (FIXTURES / "ffprobe_h264_mkv.json").read_text(), "")


class ProbeRunner:
    """Risponde a `ffprobe ... <percorso>`: per nome file o con `default`."""

    def __init__(self, responses: dict[str, RunResult | Exception] | None = None) -> None:
        self.responses = responses or {}
        self.calls: list[list[str]] = []

    def run(self, argv: list[str], timeout: float = 30) -> RunResult:
        self.calls.append(list(argv))
        assert argv[: len(recode.FFPROBE_ARGV)] == recode.FFPROBE_ARGV
        assert timeout == recode.PROBE_TIMEOUT_S
        r = self.responses.get(Path(argv[-1]).name, OK)
        if isinstance(r, Exception):
            raise r
        return r

    @property
    def probed(self) -> list[str]:
        return sorted(Path(c[-1]).name for c in self.calls)


@pytest.fixture
def cfg(tmp_path: Path, example_config_path: Path) -> Config:
    base = load_config(example_config_path)
    library = {
        "film": LibrarySection(path=tmp_path / "movies", qbit_category="film"),
        "serie": LibrarySection(path=tmp_path / "tv", qbit_category="serie"),
    }
    for section in library.values():
        section.path.mkdir(parents=True, exist_ok=True)
    return base.model_copy(update={"library": library, "media_mount": str(tmp_path)})


@pytest.fixture
def db(tmp_path: Path) -> Db:
    return Db(tmp_path / "state" / "varda.db")


def touch(path: Path, data: bytes = b"x") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def run_scan(cfg, runner, db, state=None, mounted=True) -> RecodeState:
    state = state or RecodeState()
    recode.scan(cfg, runner, db, state, is_mount=lambda _p: mounted, clock=lambda: 1234)
    return state


def cached(db: Db) -> dict[str, ProbeRow]:
    return {Path(r.path).name: r for r in db.list_probes()}


# --- scansione -------------------------------------------------------------------------


def test_scan_probes_only_new_or_changed_files(cfg, db, tmp_path):
    a = touch(tmp_path / "movies" / "Film" / "a.mkv")
    touch(tmp_path / "tv" / "Serie" / "Season 1" / "b.mkv")
    runner = ProbeRunner()
    run_scan(cfg, runner, db)
    assert runner.probed == ["a.mkv", "b.mkv"]
    runner.calls.clear()
    run_scan(cfg, runner, db)
    assert runner.calls == []  # niente di nuovo: zero chiamate a ffprobe
    a.write_bytes(b"xx")  # ricodificato e rimesso al suo posto: dimensione diversa
    run_scan(cfg, runner, db)
    assert runner.probed == ["a.mkv"]


def test_scan_survives_probe_failure(cfg, db, tmp_path, caplog):
    for n in ("ok.mkv", "rc1.mkv", "slow.mkv", "junk.mkv", "novideo.mkv"):
        touch(tmp_path / "movies" / "F" / n)
    no_video = RunResult(0, json.dumps({"streams": [{"codec_type": "audio"}], "format": {}}), "")
    runner = ProbeRunner(
        {
            "rc1.mkv": RunResult(1, "", "Invalid data found"),
            "slow.mkv": CommandTimeout("ffprobe"),
            "junk.mkv": RunResult(0, "non è json", ""),
            "novideo.mkv": no_video,
        }
    )
    with caplog.at_level(logging.WARNING):
        state = run_scan(cfg, runner, db)
    assert runner.probed == ["junk.mkv", "novideo.mkv", "ok.mkv", "rc1.mkv", "slow.mkv"]
    rows = cached(db)
    assert rows["ok.mkv"].probe is not None and rows["ok.mkv"].error is None
    for bad in ("rc1.mkv", "slow.mkv", "junk.mkv", "novideo.mkv"):
        assert rows[bad].probe is None and rows[bad].error
    warned = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warned) == 4 and all("F/" in m for m in warned)
    assert state.finished_at == 1234 and not state.running
    # un file in errore non si riprova finché non cambia
    runner.calls.clear()
    run_scan(cfg, runner, db)
    assert runner.calls == []


def test_scan_survives_overflow_in_parse(cfg, db, tmp_path, monkeypatch):
    touch(tmp_path / "movies" / "F" / "a.mkv")
    touch(tmp_path / "movies" / "F" / "b.mkv")

    real = recode.parse_probe
    calls = []

    def parse(data, size):
        calls.append(size)
        if len(calls) == 1:
            raise OverflowError("cannot convert float infinity to integer")
        return real(data, size)

    monkeypatch.setattr(recode, "parse_probe", parse)
    run_scan(cfg, ProbeRunner(), db)
    errors = [r.error for r in cached(db).values()]
    assert sorted(bool(e) for e in errors) == [False, True]


def test_scan_stops_with_one_warning_when_ffprobe_missing(cfg, db, tmp_path, caplog):
    for n in ("a.mkv", "b.mkv", "c.mkv"):
        touch(tmp_path / "movies" / "F" / n)
    runner = ProbeRunner({n: ToolMissing("ffprobe") for n in ("a.mkv", "b.mkv", "c.mkv")})
    with caplog.at_level(logging.WARNING):
        state = run_scan(cfg, runner, db)
    assert len(runner.calls) == 1
    assert len([r for r in caplog.records if r.levelno == logging.WARNING]) == 1
    assert db.list_probes() == []  # niente in cache: al prossimo giro si riprova
    assert not state.running and state.finished_at is None


def test_scan_ignores_symlinks_and_non_video(cfg, db, tmp_path):
    touch(tmp_path / "movies" / "F" / "film.MKV")  # estensione maiuscola ammessa
    touch(tmp_path / "movies" / "F" / "film.nfo")
    touch(tmp_path / "movies" / "F" / "poster.jpg")
    outside = touch(tmp_path / "outside" / "evil.mkv")
    (tmp_path / "movies" / "F" / "link.mkv").symlink_to(outside)
    (tmp_path / "movies" / "dirlink").symlink_to(tmp_path / "outside")
    runner = ProbeRunner()
    run_scan(cfg, runner, db)
    assert runner.probed == ["film.MKV"]


def test_scan_skips_everything_when_media_not_mounted(cfg, db, tmp_path, caplog):
    touch(tmp_path / "movies" / "F" / "a.mkv")
    runner = ProbeRunner()
    with caplog.at_level(logging.WARNING):
        state = run_scan(cfg, runner, db, mounted=False)
    assert runner.calls == []
    assert len([r for r in caplog.records if r.levelno == logging.WARNING]) == 1
    assert not state.running and state.finished_at is None


def test_scan_does_not_prune_when_not_mounted(cfg, db, tmp_path):
    f = touch(tmp_path / "movies" / "F" / "a.mkv")
    run_scan(cfg, ProbeRunner(), db)
    f.unlink()
    run_scan(cfg, ProbeRunner(), db, mounted=False)
    assert len(db.list_probes()) == 1


def test_prune_drops_deleted_files(cfg, db, tmp_path):
    a = touch(tmp_path / "movies" / "F" / "a.mkv")
    touch(tmp_path / "movies" / "F" / "b.mkv")
    run_scan(cfg, ProbeRunner(), db)
    a.unlink()
    run_scan(cfg, ProbeRunner(), db)
    assert list(cached(db)) == ["b.mkv"]


def test_prune_skipped_when_a_section_is_unreadable(cfg, db, tmp_path):
    touch(tmp_path / "movies" / "F" / "a.mkv")
    run_scan(cfg, ProbeRunner(), db)
    (tmp_path / "movies" / "F" / "a.mkv").unlink()
    (tmp_path / "movies").rename(tmp_path / "movies-away")  # sezione sparita
    run_scan(cfg, ProbeRunner(), db)
    assert list(cached(db)) == ["a.mkv"]  # nessuna potatura su un giro incompleto


def test_scan_reports_progress(cfg, db, tmp_path):
    for n in ("a.mkv", "b.mkv", "c.mkv"):
        touch(tmp_path / "movies" / "F" / n)
    seen: list[tuple[bool, int, int]] = []

    class Spy(ProbeRunner):
        def run(self, argv, timeout=30):
            seen.append((state.running, state.done, state.total))
            return super().run(argv, timeout)

    state = RecodeState()
    run_scan(cfg, Spy(), db, state)
    assert seen == [(True, 0, 3), (True, 1, 3), (True, 2, 3)]
    assert (state.running, state.done, state.total, state.finished_at) == (False, 3, 3, 1234)


# --- rapporto --------------------------------------------------------------------------


def make_probe(**kw) -> Probe:
    base = dict(
        codec="h264", width=1920, height=1080, duration_s=3600.0, video_bytes=10 * GB,
        other_bytes=0, hdr=False, dolby_vision=False, interlaced=False,
    )  # fmt: skip
    base.update(kw)
    return Probe(**base)


def row(cfg, rel: str, probe: Probe | None, size: int = 12 * GB, error: str | None = None):
    section, _, rest = rel.partition("/")
    path = cfg.library[section].path / rest
    return ProbeRow(path=str(path), mtime=1, size=size, probe=probe, error=error)


SCAN = RecodeScan(running=False, done=0, total=0, finished_at=None)


def test_report_groups_by_season_and_sorts(cfg):
    rows = [
        row(cfg, "serie/Show/Season 1/e1.mkv", make_probe()),
        row(cfg, "serie/Show/Season 1/e2.mkv", make_probe()),
        row(cfg, "serie/Show/Season 2/e1.mkv", make_probe(video_bytes=40 * GB), size=42 * GB),
        row(cfg, "serie/Show/extra.mkv", make_probe()),
        row(cfg, "film/Film (2019)/Film.mkv", make_probe(video_bytes=20 * GB), size=22 * GB),
    ]
    rep = recode.build_report(cfg, rows, SCAN)
    keys = [(g.section, g.title, g.season) for g in rep.groups]
    assert keys == [
        ("serie", "Show", "Season 2"),
        ("film", "Film (2019)", None),
        ("serie", "Show", "Season 1"),
        ("serie", "Show", None),
    ]
    s1 = rep.groups[2]
    assert len(s1.files) == 2 and s1.size_bytes == 24 * GB
    assert s1.saving_bytes == sum(f.saving_bytes for f in s1.files)
    assert s1.after_bytes == s1.size_bytes - s1.saving_bytes
    assert rep.total_saving_bytes == sum(g.saving_bytes for g in rep.groups)
    f = s1.files[0]
    assert (f.name, f.codec, f.width, f.height) == ("e1.mkv", "h264", 1920, 1080)
    assert f.video_mbps == pytest.approx(10 * GB * 8 / 3600 / 1e6)


def test_report_puts_unestimated_last(cfg):
    rows = [
        row(cfg, "film/Senza stima/a.mkv", make_probe(video_bytes=None)),
        row(cfg, "film/Piccolo/a.mkv", make_probe(video_bytes=2 * GB), size=3 * GB),
        row(cfg, "film/Grande/a.mkv", make_probe(video_bytes=30 * GB), size=32 * GB),
    ]
    rep = recode.build_report(cfg, rows, SCAN)
    assert [g.title for g in rep.groups] == ["Grande", "Piccolo", "Senza stima"]
    last = rep.groups[-1]
    assert last.after_bytes is None and last.saving_bytes is None
    assert last.size_bytes == 12 * GB
    assert last.files[0].saving_bytes is None and last.files[0].video_mbps is None
    assert rep.total_saving_bytes == sum(g.saving_bytes for g in rep.groups[:2])


def test_report_omits_excluded_and_failed_files(cfg):
    rows = [
        row(cfg, "film/Hevc/a.mkv", make_probe(codec="hevc")),
        row(cfg, "film/Av1/a.mkv", make_probe(codec="av1")),
        row(cfg, "film/Hdr/a.mkv", make_probe(hdr=True)),
        row(cfg, "film/Dv/a.mkv", make_probe(dolby_vision=True)),
        row(cfg, "film/Int/a.mkv", make_probe(interlaced=True)),
        row(cfg, "film/Light/a.mkv", make_probe(video_bytes=100_000_000), size=12 * GB),
        row(cfg, "film/Rotto/a.mkv", None, error="ffprobe rc 1"),
        row(cfg, "film/Buono/a.mkv", make_probe()),
    ]
    rep = recode.build_report(cfg, rows, SCAN)
    assert [g.title for g in rep.groups] == ["Buono"]


def test_report_mixed_group_sums_only_estimated_files(cfg):
    rows = [
        row(cfg, "serie/Show/Season 1/e1.mkv", make_probe(), size=12 * GB),
        row(cfg, "serie/Show/Season 1/e2.mkv", make_probe(video_bytes=None), size=5 * GB),
    ]
    (g,) = recode.build_report(cfg, rows, SCAN).groups
    assert g.size_bytes == 17 * GB
    est = g.files[0]
    assert g.saving_bytes == est.saving_bytes and g.after_bytes == est.after_bytes
    assert any(f.saving_bytes is None for f in g.files)


def test_report_loose_file_in_section_root_and_foreign_paths(cfg, tmp_path):
    rows = [
        row(cfg, "film/Solo.mkv", make_probe()),
        ProbeRow(path=str(tmp_path / "altrove" / "x.mkv"), mtime=1, size=GB, probe=make_probe()),
    ]
    rep = recode.build_report(cfg, rows, SCAN)
    assert [(g.title, g.season) for g in rep.groups] == [("Solo.mkv", None)]


def test_report_carries_scan_state(cfg):
    scan = RecodeScan(running=True, done=3, total=10, finished_at=99)
    assert recode.build_report(cfg, [], scan).scan == scan


# --- pianificazione --------------------------------------------------------------------


def local_ts(h: int, m: int, day: int = 13) -> int:
    return int(time.mktime((2026, 12, day, h, m, 0, 0, 0, -1)))


class FakeDeps:
    """Quanto basta a `loops.recode_tick`: orologio, db, stato, scansione registrata."""

    def __init__(self, db: Db, now: int) -> None:
        self.db, self.now = db, now
        self.clock = lambda: self.now
        self.recode = RecodeState()


def test_recode_due_at_0330_once_per_day(db, monkeypatch):
    runs: list[int] = []
    monkeypatch.setattr(loops, "recode_scan", lambda d: runs.append(d.now))
    d = FakeDeps(db, local_ts(3, 29))
    loops.recode_tick(d)
    assert runs == []  # non ancora le 03:30
    d.now = local_ts(3, 30)
    loops.recode_tick(d)
    assert runs == [local_ts(3, 30)]
    d.now = local_ts(3, 31)
    loops.recode_tick(d)
    d.now = local_ts(15, 0)
    loops.recode_tick(d)
    assert len(runs) == 1  # oggi è già fatto
    d.now = local_ts(3, 30, day=14)
    loops.recode_tick(d)
    assert len(runs) == 2
    # il segno di oggi sta nel Db: sopravvive a un riavvio
    again = FakeDeps(db, local_ts(4, 0, day=14))
    loops.recode_tick(again)
    assert len(runs) == 2


def test_recode_due_after_restart_past_0330_if_not_done(db, monkeypatch):
    runs: list[int] = []
    monkeypatch.setattr(loops, "recode_scan", lambda d: runs.append(d.now))
    loops.recode_tick(FakeDeps(db, local_ts(9, 0)))
    assert len(runs) == 1


def test_recode_scan_not_started_when_already_running(cfg, db, monkeypatch):
    calls = []
    state = RecodeState()

    class D:
        pass

    d = D()
    d.cfg, d.runner, d.db, d.recode = cfg, ProbeRunner(), db, state
    d.is_mount, d.clock = lambda _p: True, lambda: 1
    monkeypatch.setattr(recode, "scan", lambda *a, **k: calls.append(1))
    assert state.busy.acquire(blocking=False)
    assert loops.recode_scan(d) is False
    assert calls == [] and state.again is True
    state.busy.release()
    assert loops.recode_scan(d) is True
    assert calls == [1]
