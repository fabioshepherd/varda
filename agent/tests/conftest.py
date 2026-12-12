from pathlib import Path

import pytest

AGENT_DIR = Path(__file__).resolve().parent.parent


@pytest.fixture
def example_config_path() -> Path:
    return AGENT_DIR / "config.example.toml"
