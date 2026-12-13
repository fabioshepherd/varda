from pathlib import Path

from varda_azioni.config import Config, LockedRule, load_config
from varda_azioni.models import CategoryOption, ServiceLink, Settings
from varda_azioni.settings import build_settings


def test_settings_from_example_config(example_config_path: Path):
    s = build_settings(load_config(example_config_path))
    assert s == Settings(
        disk_warn_pct=85,
        disk_crit_pct=95,
        mem_warn_pct=90,
        soc_temp_warn_c=65.0,
        soc_temp_max_c=75.0,
        fw_rollback_seconds=120,
        qbit_categories=[
            CategoryOption(key="film", label="Film"),
            CategoryOption(key="serie", label="Serie"),
        ],
        access_ports=[22, 443],
        services=[ServiceLink(name="Emby", url="http://badpi.example:8096", container="emby")],
        library_sections=[
            CategoryOption(key="film", label="Film"),
            CategoryOption(key="serie", label="Serie"),
        ],
    )


def test_categories_keep_config_order_and_labels():
    cfg = Config(
        allowed_login="fabio@example.com",
        locked_rules=[LockedRule(port="22")],
        qbit_categories={"serie": "/tv", "documentari": "/docs", "film": "/movies"},
        qbit_category_labels={"serie": "Serie TV"},
    )
    assert [(c.key, c.label) for c in build_settings(cfg).qbit_categories] == [
        ("serie", "Serie TV"),
        ("documentari", "Documentari"),
        ("film", "Film"),
    ]


def test_access_ports_numeric_from_locked_rules_plus_22():
    rules = [LockedRule(port="443", proto="tcp"), LockedRule(port="8000:8002"),
             LockedRule(port="OpenSSH")]  # fmt: skip
    cfg = Config(allowed_login="fabio@example.com", locked_rules=rules)
    assert build_settings(cfg).access_ports == [22, 443, 8000, 8001, 8002]


def test_settings_expose_services_and_sections():
    cfg = Config(
        allowed_login="fabio@example.com",
        locked_rules=[LockedRule(port="22")],
        services=[{"name": "Emby", "url": "http://badpi.example:8096", "container": "emby"}],
        library={
            "serie": {"path": "/mnt/badhd/tv", "label": "Serie TV"},
            "film": {"path": "/mnt/badhd/movies"},
        },
    )
    s = build_settings(cfg)
    assert s.services[0].url == "http://badpi.example:8096"
    assert [(o.key, o.label) for o in s.library_sections] == [
        ("serie", "Serie TV"),
        ("film", "Film"),
    ]
