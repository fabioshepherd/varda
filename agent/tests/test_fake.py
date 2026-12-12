"""Dati dimostrativi dell'agente finto (`serve --fake`): storico e registro già pieni."""

from pathlib import Path

from pokedex_agent.db import Db
from pokedex_agent.fake import seed_demo
from pokedex_agent.sampler import DISK_FREE, DISK_TEMP_PREFIX, SOC_TEMP
from pokedex_azioni.config import load_config

NOW = 1797069600  # 2026-12-12T10:00:00Z
DAY = 86400


def _seeded(tmp_path: Path, example_config_path: Path) -> Db:
    seed_demo(tmp_path / "pokedex.db", load_config(example_config_path), NOW)
    return Db(tmp_path / "pokedex.db")


def test_seed_fills_every_metric_the_ui_charts(tmp_path, example_config_path):
    db = _seeded(tmp_path, example_config_path)
    assert db.metrics() == [DISK_FREE, DISK_TEMP_PREFIX + "sda", SOC_TEMP]
    soc = db.series(SOC_TEMP, NOW - 7 * DAY, NOW, 1800)
    assert 300 < len(soc) <= 7 * 48
    assert all(35 <= v <= 70 for _, v in soc)
    free = db.series(DISK_FREE, NOW - 30 * DAY, NOW, 3600)
    assert len(free) > 600
    assert free[-1][1] < free[0][1]  # i download riempiono il disco
    assert all(ts < NOW for ts, _ in free)  # i campioni veri continuano da qui


def test_seed_leaves_a_gap_of_hours_in_soc_temp(tmp_path, example_config_path):
    db = _seeded(tmp_path, example_config_path)
    ts = [t for t, _ in db.series(SOC_TEMP, NOW - DAY, NOW, 300)]
    assert max(b - a for a, b in zip(ts, ts[1:], strict=False)) >= 2 * 3600


def test_seed_writes_audit_entries_in_the_agent_formats(tmp_path, example_config_path):
    db = _seeded(tmp_path, example_config_path)
    entries = db.audit_list(100)
    assert {e.outcome for e in entries} == {"ok", "errore", "annullato"}
    actions = {e.action for e in entries}
    assert {"firewall", "firewall_ack_error", "add_magnet", "restart_container"} <= actions
    assert {"apt_upgrade", "images_update"} <= actions
    assert all(e.ts < NOW for e in entries)
    assert entries == sorted(entries, key=lambda e: e.ts, reverse=True)
    fw_logs = [e.log for e in entries if e.action == "firewall"]
    assert any(log.startswith("confermata: aggiunta: ") for log in fw_logs)
    assert any("annullata (annullata a mano dalla dashboard)" in log for log in fw_logs)
    assert any("annullata (nessuna conferma entro il tempo previsto)" in log for log in fw_logs)
