import subprocess

import pytest

from pokedex_azioni.runner import (
    CommandTimeout,
    FakeRunner,
    RunResult,
    SubprocessRunner,
    ToolMissing,
)


def test_subprocess_runner_never_uses_shell():
    res = SubprocessRunner().run(["echo", "$HOME"])
    assert res.returncode == 0
    assert res.stdout == "$HOME\n"


def test_subprocess_runner_never_waits_on_stdin(monkeypatch):
    """Un comando che chiede conferma (es. `ufw delete`) legge EOF, non resta appeso
    al terminale né eredita lo stdin del servizio."""
    seen: dict = {}
    real = subprocess.run

    def spy(argv, **kw):
        seen.update(kw)
        return real(argv, **kw)

    monkeypatch.setattr(subprocess, "run", spy)
    res = SubprocessRunner().run(["cat"], timeout=5)
    assert seen.get("stdin") is subprocess.DEVNULL
    assert res.returncode == 0 and res.stdout == ""


def test_missing_tool_raises_ToolMissing():
    with pytest.raises(ToolMissing):
        SubprocessRunner().run(["pokedex-no-such-tool-xyz"])


def test_fake_runner_records_calls():
    ok = RunResult(0, "ok", "")
    fake = FakeRunner({("ls", "-l"): ok})
    assert fake.run(["ls", "-l"]) is ok
    assert fake.calls == [["ls", "-l"]]
    with pytest.raises(KeyError):
        fake.run(["rm", "x"])


def test_fake_runner_raises_configured_exception():
    fake = FakeRunner({("vcgencmd", "x"): ToolMissing("vcgencmd")})
    with pytest.raises(ToolMissing):
        fake.run(["vcgencmd", "x"])


def test_timeout_raises_CommandTimeout():
    with pytest.raises(CommandTimeout):
        SubprocessRunner().run(["sleep", "5"], timeout=0.1)
