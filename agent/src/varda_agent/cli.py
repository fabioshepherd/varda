"""`varda-agent`: servizio e sottocomandi eseguiti dai job e dal timer del firewall."""

import argparse
import json
import logging
import os
import signal
import socket
import stat
import sys
import tempfile
import time
import tomllib
from collections.abc import Callable, Sequence
from pathlib import Path

import httpx
import uvicorn
from fastapi import FastAPI
from pydantic import ValidationError

from varda_agent.db import Db
from varda_agent.deps import DB_NAME, Deps, build_real_deps
from varda_azioni import firewall
from varda_azioni.config import Config, LockedRule, load_config, load_secrets
from varda_azioni.downloads import QbitClient
from varda_azioni.jobs import write_job_result
from varda_azioni.models import ActionError
from varda_azioni.runner import FakeRunner, SubprocessRunner, run_streaming
from varda_azioni.updates import APT_UPDATE, DPKG_LOCK_WAIT

logger = logging.getLogger("varda_agent")

DEFAULT_CONFIG = Path("/etc/varda-agent/config.toml")
DEFAULT_SECRETS = Path("/etc/mcp-homeserver.env")
DEFAULT_SOCKET = Path("/run/varda-agent/agent.sock")
SOCKET_MODE = 0o660
FW_TIMEOUT_REASON = "nessuna conferma entro il tempo previsto"
APT_UPGRADE = [
    "apt-get", "-y", "-q", *DPKG_LOCK_WAIT,
    "-o", "Dpkg::Options::=--force-confdef",
    "-o", "Dpkg::Options::=--force-confold",
    "upgrade",
]  # fmt: skip

Run = Callable[[list[str]], int]


# --- socket e server -----------------------------------------------------------------


def bind_unix_socket(path: Path) -> socket.socket:
    """Crea il socket con permessi 0660 (uvicorn con `uds=` lo renderebbe 0666)."""
    if path.exists() or path.is_symlink():
        if not stat.S_ISSOCK(path.lstat().st_mode):
            raise SystemExit(f"{path} esiste e non è un socket")
        path.unlink()
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sock.bind(str(path))
    os.chmod(path, SOCKET_MODE)
    sock.listen(128)
    return sock


def socket_identity(path: Path) -> tuple[int, int]:
    st = path.lstat()
    return st.st_dev, st.st_ino


def remove_socket_if_ours(path: Path, ident: tuple[int, int]) -> None:
    """Alla chiusura toglie il socket, ma solo se è ancora quello creato da noi.

    /run/varda-agent resta tra un riavvio e l'altro (RuntimeDirectoryPreserve): senza
    questo un socket vecchio farebbe credere a install.sh che l'agente sia partito.
    """
    try:
        st = path.lstat()
    except FileNotFoundError:
        return
    if stat.S_ISSOCK(st.st_mode) and (st.st_dev, st.st_ino) == ident:
        path.unlink(missing_ok=True)


def _exit_on_sigterm(signum: int, frame: object) -> None:
    raise SystemExit(0)


def make_server(app: FastAPI, path: Path) -> tuple[uvicorn.Server, socket.socket]:
    sock = bind_unix_socket(path)
    config = uvicorn.Config(app, log_level="info", access_log=False, proxy_headers=False)
    return uvicorn.Server(config), sock


def openapi_app() -> FastAPI:
    """App con dipendenze inerti, solo per generare lo schema."""
    from varda_agent.api import create_app

    tmp = Path(tempfile.mkdtemp(prefix="varda-openapi-"))
    cfg = Config(
        allowed_login="fabio@example.com", locked_rules=[LockedRule(port="22")], state_dir=tmp
    )
    deps = Deps(
        runner=FakeRunner({}),
        db=Db(tmp / DB_NAME),
        cfg=cfg,
        secrets=None,
        qbit_factory=None,
        http_client=httpx.Client(),
        background=False,
    )
    return create_app(deps)


# --- sottocomandi --------------------------------------------------------------------


def cmd_serve(args: argparse.Namespace) -> int:
    from varda_agent.api import create_app

    cfg = load_config(args.config)
    if args.fake:
        from varda_agent.fake import build_fake_deps, seed_demo

        root = Path(tempfile.mkdtemp(prefix="varda-fake-"))
        logger.info("modalità finta: stato in %s", root)
        deps = build_fake_deps(cfg, root, background=True)
        seed_demo(deps.cfg.state_dir / "varda.db", deps.cfg, int(time.time()))
    else:
        deps = build_real_deps(cfg, args.secrets)
    path = Path(args.socket)
    server, sock = make_server(create_app(deps), path)
    ident = socket_identity(path)
    # uvicorn, finito lo spegnimento, rilancia il SIGTERM ricevuto: con l'azione predefinita
    # il processo morirebbe prima del `finally` e il socket resterebbe
    previous = signal.signal(signal.SIGTERM, _exit_on_sigterm)
    try:
        server.run(sockets=[sock])
    finally:
        sock.close()
        remove_socket_if_ours(path, ident)
        deps.http_client.close()
        signal.signal(signal.SIGTERM, previous)
    return 0


def cmd_fw_revert(args: argparse.Namespace) -> int:
    cfg = load_config(args.config)
    db = Db(cfg.state_dir / DB_NAME)
    try:
        restored = firewall.revert(SubprocessRunner(), db, cfg, reason=FW_TIMEOUT_REASON)
    except ActionError as e:
        print(f"annullamento del firewall non riuscito: {e}", file=sys.stderr)
        return 1
    if not restored:
        # copia delle regole mancante: esito "errore"; rc≠0 così systemd e il journal lo mostrano
        print(
            "annullamento del firewall non riuscito: copia delle regole mancante, controllare ufw",
            file=sys.stderr,
        )
        return 1
    return 0


def _finish_job(state_dir: Path, rc: int) -> int:
    job_id = os.environ.get("VARDA_JOB_ID")
    if job_id:
        try:
            write_job_result(state_dir, job_id, rc)
        except (ValueError, OSError) as e:
            print(f"esito del job non scritto: {e}", file=sys.stderr)
    return rc


def _guarded(state_dir: Path, body: Callable[[], int]) -> int:
    """Qualunque eccezione nel corpo del job diventa rc 1: l'esito va scritto comunque."""
    try:
        rc = body()
    except Exception as e:
        print(f"job interrotto da un errore: {type(e).__name__}: {e}", file=sys.stderr)
        rc = 1
    return _finish_job(state_dir, rc)


def run_apt_upgrade(state_dir: Path, run: Run = run_streaming) -> int:
    def body() -> int:
        rc = run(APT_UPDATE)
        return run(APT_UPGRADE) if rc == 0 else rc

    return _guarded(state_dir, body)


def run_compose_update(state_dir: Path, dirs: Sequence[str], run: Run = run_streaming) -> int:
    return _guarded(state_dir, lambda: _compose_update(dirs, run))


def _compose_update(dirs: Sequence[str], run: Run) -> int:
    for d in dirs:
        p = Path(d)
        if not p.is_absolute() or not p.is_dir():
            print(f"cartella del progetto non valida: {d!r}", file=sys.stderr)
            return 2
    rc = 0 if dirs else 2
    for d in dirs:
        for argv in (
            ["docker", "compose", "--project-directory", d, "pull"],
            ["docker", "compose", "--project-directory", d, "up", "-d"],
        ):
            print(f"==> {' '.join(argv)}", flush=True)
            rc = run(argv)
            if rc != 0:
                return rc
    return rc


def _streaming_env() -> Run:
    env = {**os.environ, "DEBIAN_FRONTEND": "noninteractive"}
    return lambda argv: run_streaming(argv, env=env)


def cmd_run_apt_upgrade(args: argparse.Namespace) -> int:
    cfg = load_config(args.config)
    return run_apt_upgrade(cfg.state_dir, _streaming_env())


def cmd_run_compose_update(args: argparse.Namespace) -> int:
    cfg = load_config(args.config)
    return run_compose_update(cfg.state_dir, args.dirs)


def cmd_setup_qbit(args: argparse.Namespace) -> int:
    cfg = load_config(args.config)
    try:
        secrets = load_secrets(args.secrets)
    except (OSError, ValueError) as e:
        print(f"credenziali qBittorrent non leggibili: {e}", file=sys.stderr)
        return 1
    client = QbitClient(cfg.qbit_url, secrets.qbit_user, secrets.qbit_pass)
    try:
        changes = client.ensure_setup(cfg)
    except Exception as e:
        print(f"qBittorrent non configurato: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    finally:
        client.close()
    print("\n".join(changes) if changes else "qBittorrent già configurato: nessuna modifica")
    return 0


# messaggi di pydantic tradotti per `check-config`; gli altri restano com'è
_PYDANTIC_IT = {
    "missing": "campo obbligatorio mancante",
    "extra_forbidden": "campo sconosciuto",
    "string_type": "deve essere un testo",
    "int_type": "deve essere un numero intero",
    "int_parsing": "deve essere un numero intero",
    "float_type": "deve essere un numero",
    "float_parsing": "deve essere un numero",
    "list_type": "deve essere un elenco",
    "dict_type": "deve essere una tabella",
    "too_short": "non può essere vuoto",
    "string_pattern_mismatch": "valore non ammesso",
}


def config_errors(e: ValidationError) -> list[str]:
    out = []
    for err in e.errors():
        where = ".".join(str(p) for p in err["loc"]) or "configurazione"
        if err["type"] == "value_error":
            msg = str(err["ctx"]["error"])  # messaggio italiano dei nostri validatori
        elif err["type"] == "greater_than_equal":
            msg = f"deve essere almeno {err['ctx']['ge']}"
        elif err["type"] == "greater_than":
            msg = f"deve essere maggiore di {err['ctx']['gt']}"
        elif err["type"] == "less_than":
            msg = f"deve essere minore di {err['ctx']['lt']}"
        elif err["type"] == "less_than_equal":
            msg = f"deve essere al massimo {err['ctx']['le']}"
        else:
            msg = _PYDANTIC_IT.get(err["type"], err["msg"])
        out.append(f"{where}: {msg}")
    return out


def cmd_check_config(args: argparse.Namespace) -> int:
    """Stessa lettura e stessi controlli del servizio: install.sh lo usa prima dell'avvio."""
    try:
        load_config(args.config)
    except ValidationError as e:
        print(f"configurazione non valida ({args.config}):", file=sys.stderr)
        for line in config_errors(e):
            print(f"  - {line}", file=sys.stderr)
        return 1
    except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError) as e:
        print(f"configurazione non leggibile ({args.config}): {e}", file=sys.stderr)
        return 1
    print("config ok")
    return 0


def cmd_openapi(_args: argparse.Namespace) -> int:
    print(json.dumps(openapi_app().openapi(), ensure_ascii=False, indent=2))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="varda-agent", description="Agente di BadServer")
    sub = parser.add_subparsers(dest="command", required=True)

    def add(name: str, fn, help: str, secrets: bool = False) -> argparse.ArgumentParser:
        p = sub.add_parser(name, help=help)
        p.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
        if secrets:
            p.add_argument("--secrets", type=Path, default=DEFAULT_SECRETS)
        p.set_defaults(fn=fn)
        return p

    serve = add("serve", cmd_serve, "avvia il servizio sul socket Unix", secrets=True)
    serve.add_argument("--socket", type=Path, default=DEFAULT_SOCKET)
    serve.add_argument("--fake", action="store_true", help="dati finti dalle fixture (sviluppo)")
    add("fw-revert", cmd_fw_revert, "annulla la modifica del firewall in attesa")
    add("run-apt-upgrade", cmd_run_apt_upgrade, "apt-get update + upgrade (dentro un job)")
    compose = add("run-compose-update", cmd_run_compose_update, "pull + up -d (dentro un job)")
    compose.add_argument("dirs", nargs="+", metavar="DIR")
    add("setup-qbit", cmd_setup_qbit, "crea categorie e impostazioni in qBittorrent", True)
    add("check-config", cmd_check_config, "controlla la configurazione senza avviare nulla")
    openapi = sub.add_parser("openapi", help="stampa lo schema OpenAPI")
    openapi.set_defaults(fn=cmd_openapi)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)  # una riga per richiesta: troppo
    args = build_parser().parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
