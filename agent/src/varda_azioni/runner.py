import subprocess
from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class RunResult:
    returncode: int
    stdout: str
    stderr: str


class ToolMissing(Exception):
    """L'eseguibile richiesto non esiste sull'host."""


class CommandTimeout(Exception):
    """Il comando ha superato il tempo massimo."""


class Runner(Protocol):
    def run(self, argv: list[str], timeout: float = 30) -> RunResult: ...


class SubprocessRunner:
    """Esegue argv come lista: mai shell, mai stringhe di comando."""

    def run(self, argv: list[str], timeout: float = 30) -> RunResult:
        # stdin vuoto: un comando che chiede conferma legge EOF invece di restare appeso
        try:
            p = subprocess.run(
                argv,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=timeout,
                check=False,
            )
        except FileNotFoundError as e:
            raise ToolMissing(argv[0]) from e
        except subprocess.TimeoutExpired as e:
            raise CommandTimeout(argv[0]) from e
        return RunResult(p.returncode, p.stdout, p.stderr)


class FakeRunner:
    def __init__(self, responses: dict[tuple[str, ...], RunResult | Exception]):
        self.responses = responses
        self.calls: list[list[str]] = []

    def run(self, argv: list[str], timeout: float = 30) -> RunResult:
        self.calls.append(list(argv))
        response = self.responses[tuple(argv)]
        if isinstance(response, Exception):
            raise response
        return response


def run_streaming(argv: list[str], env: dict[str, str] | None = None) -> int:
    """Esegue argv lasciando l'output sul terminale/journal (per i job `run-*`).

    Mai shell. Eseguibile assente → 127, come una shell."""
    try:
        return subprocess.run(argv, env=env, check=False).returncode
    except FileNotFoundError:
        return 127
