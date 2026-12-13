import logging
import sqlite3
from pathlib import Path

import pytest

from varda_agent.db import Db

DAY = 86400


def make(tmp_path: Path, now: int = 1_000_000) -> Db:
    return Db(tmp_path / "sub" / "h.db", clock=lambda: now)


def test_series_buckets_average(tmp_path: Path) -> None:
    db = make(tmp_path)
    for ts, v in [(0, 10.0), (30, 20.0), (60, 40.0), (200, 5.0)]:
        db.add_sample("soc_temp", ts, v)
    db.add_sample("other", 10, 99.0)
    assert db.series("soc_temp", 0, 300, 60) == [(0, 15.0), (60, 40.0), (180, 5.0)]


def test_add_samples_inserts_many_in_one_go(tmp_path: Path) -> None:
    db = make(tmp_path)
    db.add_samples("soc_temp", [(0, 10.0), (60, 20.0)])
    db.add_samples("soc_temp", [])
    assert db.series("soc_temp", 0, 300, 60) == [(0, 10.0), (60, 20.0)]


def test_prune_removes_older_than_90_days(tmp_path: Path) -> None:
    now = 100 * DAY
    db = make(tmp_path, now - 91 * DAY)
    db.audit("old", {}, "ok")
    db.add_sample("soc_temp", now - 91 * DAY, 1.0)
    db.add_sample("soc_temp", now - 89 * DAY, 2.0)
    db._clock = lambda: now - 89 * DAY
    db.audit("new", {}, "ok")
    assert db.prune(now, 90) == 2
    assert db.series("soc_temp", 0, now, 1) == [(now - 89 * DAY, 2.0)]
    assert [e.action for e in db.audit_list()] == ["new"]


def test_audit_log_truncated_to_64k(tmp_path: Path) -> None:
    db = make(tmp_path)
    i = db.audit("a", {"x": 1}, "in_corso", "è" * 40000)
    log = db.audit_list()[0].log
    assert len(log.encode()) <= 65536
    assert log == "è" * 32768
    db.update_audit(i, "ok", "x" * 70000)
    e = db.audit_list()[0]
    assert e.outcome == "ok" and len(e.log) == 65536


def test_audit_list_newest_first_and_params(tmp_path: Path) -> None:
    t = [1]
    db = Db(tmp_path / "h.db", clock=lambda: t[0])
    db.audit("a", {"k": "v"}, "ok")
    t[0] = 2
    db.audit("b", {}, "errore", "boom")
    entries = db.audit_list(limit=1)
    assert [e.action for e in entries] == ["b"]
    assert [e.action for e in db.audit_list()] == ["b", "a"]
    assert db.audit_list()[1].params == {"k": "v"} and db.audit_list()[1].ts == 1


def test_seen_ip_first_false_then_true(tmp_path: Path) -> None:
    db = make(tmp_path)
    assert db.seen_ip("1.2.3.4") is False
    assert db.seen_ip("1.2.3.4") is True


def test_db_uses_wal_mode(tmp_path: Path) -> None:
    db = make(tmp_path)
    db.add_sample("m", 1, 1.0)
    con = sqlite3.connect(tmp_path / "sub" / "h.db")
    assert con.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
    con.close()


def test_ips_initialised_flag_persists(tmp_path: Path) -> None:
    db = make(tmp_path)
    assert db.ips_initialised() is False
    db.mark_ips_initialised()
    assert db.ips_initialised() is True
    assert make(tmp_path).ips_initialised() is True


def test_update_audit_rejects_invalid_outcome(tmp_path: Path) -> None:
    import pytest

    db = make(tmp_path)
    i = db.audit("a", {}, "in_corso")
    with pytest.raises(ValueError):
        db.update_audit(i, "boh", "x")  # type: ignore[arg-type]
    assert db.audit_list()[0].outcome == "in_corso"


# --- cache di ffprobe ------------------------------------------------------------------


def _probe():
    from varda_azioni.recode import Probe

    return Probe(
        codec="h264", width=1920, height=1080, duration_s=60.0, video_bytes=1000,
        other_bytes=10, hdr=False, dolby_vision=False, interlaced=False,
    )  # fmt: skip


def test_probe_cache_hit_miss_and_error(tmp_path: Path) -> None:
    db = make(tmp_path)
    assert db.get_probe("/a.mkv", 5, 100) is None
    db.put_probe("/a.mkv", 5, 100, _probe())
    assert db.get_probe("/a.mkv", 5, 100) == _probe()
    assert db.get_probe("/a.mkv", 6, 100) is None  # mtime cambiato
    assert db.get_probe("/a.mkv", 5, 101) is None  # dimensione cambiata
    db.put_probe("/a.mkv", 7, 100, None, error="ffprobe rc 1")
    assert db.get_probe("/a.mkv", 7, 100) == "error"
    assert db.get_probe("/a.mkv", 5, 100) is None  # la riga è una sola per percorso
    rows = db.list_probes()
    assert [(r.path, r.mtime, r.size, r.probe, r.error) for r in rows] == [
        ("/a.mkv", 7, 100, None, "ffprobe rc 1")
    ]


@pytest.mark.parametrize("stored", ['{"codec": "h264"}', "non è json", '{"width": "x"}'])
def test_invalid_stored_probe_is_a_miss(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, stored: str
) -> None:
    """Una riga che non è più un `Probe` valido (schema cambiato, file rovinato) non fa
    cadere la rotta: `get_probe` la tratta come assente (si rianalizza), `list_probes`
    la salta con un avviso."""
    db = make(tmp_path)
    db.put_probe("/a.mkv", 1, 1, _probe())
    db.put_probe("/b.mkv", 1, 1, _probe())
    with sqlite3.connect(tmp_path / "sub" / "h.db") as con:
        con.execute("UPDATE probe_cache SET probe = ? WHERE path = ?", (stored, "/b.mkv"))
    assert db.get_probe("/b.mkv", 1, 1) is None
    assert db.get_probe("/a.mkv", 1, 1) == _probe()
    with caplog.at_level(logging.WARNING, logger="varda_agent.db"):
        rows = db.list_probes()
    assert [r.path for r in rows] == ["/a.mkv"]
    assert "/b.mkv" in caplog.text


def test_prune_probes_keeps_only_existing(tmp_path: Path) -> None:
    db = make(tmp_path)
    for name in ("a", "b", "c"):
        db.put_probe(f"/{name}.mkv", 1, 1, _probe())
    assert db.prune_probes({"/a.mkv", "/c.mkv", "/zzz.mkv"}) == 1
    assert sorted(r.path for r in db.list_probes()) == ["/a.mkv", "/c.mkv"]


def test_forget_probes_under_compares_path_components(tmp_path: Path) -> None:
    db = make(tmp_path)
    for p in (
        "/m/Film/a.mkv", "/m/Film/sub/b.mkv", "/m/Film 2/c.mkv", "/m/Film_x/d.mkv",
        "/m/Filmato.mkv", "/m/Altro/Film/e.mkv", "/m/100%/f.mkv",
    ):  # fmt: skip
        db.put_probe(p, 1, 1, _probe())
    assert db.forget_probes_under(Path("/m/Film")) == 2
    assert db.forget_probes_under(Path("/m/100%")) == 1  # niente caratteri jolly
    assert sorted(r.path for r in db.list_probes()) == [
        "/m/Altro/Film/e.mkv", "/m/Film 2/c.mkv", "/m/Film_x/d.mkv", "/m/Filmato.mkv",
    ]  # fmt: skip
    assert db.forget_probes_under(Path("/m/Filmato.mkv")) == 1  # un file singolo


def test_meta_get_set(tmp_path: Path) -> None:
    db = make(tmp_path)
    assert db.get_meta("recode_day") is None
    db.set_meta("recode_day", "2026-12-13")
    db.set_meta("recode_day", "2026-12-14")
    assert db.get_meta("recode_day") == "2026-12-14"
