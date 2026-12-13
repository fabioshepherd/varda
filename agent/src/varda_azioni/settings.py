"""Impostazioni esposte nella panoramica, ricavate dalla configurazione."""

from varda_azioni.config import Config
from varda_azioni.firewall import protected_ports
from varda_azioni.models import CategoryOption, Settings


def category_label(cfg: Config, key: str) -> str:
    return cfg.qbit_category_labels.get(key) or key[:1].upper() + key[1:]


def build_settings(cfg: Config) -> Settings:
    return Settings(
        disk_warn_pct=cfg.disk_warn_pct,
        disk_crit_pct=cfg.disk_crit_pct,
        mem_warn_pct=cfg.mem_warn_pct,
        soc_temp_warn_c=cfg.soc_temp_warn_c,
        soc_temp_max_c=cfg.soc_temp_max_c,
        fw_rollback_seconds=cfg.fw_rollback_seconds,
        qbit_categories=[
            CategoryOption(key=k, label=category_label(cfg, k)) for k in cfg.qbit_categories
        ],
        access_ports=sorted(protected_ports(cfg)),
        services=list(cfg.services),
        library_sections=[
            CategoryOption(key=k, label=sec.label or k[:1].upper() + k[1:])
            for k, sec in cfg.library.items()
        ],
    )
