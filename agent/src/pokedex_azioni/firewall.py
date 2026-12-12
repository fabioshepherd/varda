import fcntl
import ipaddress
import json
import logging
import os
import re
import shutil
import stat
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, ValidationError, model_validator

from pokedex_azioni.config import AGENT_BIN, Config
from pokedex_azioni.containers import Container, PublishedPort
from pokedex_azioni.models import ActionError, ActionResult, AuditLog, Outcome
from pokedex_azioni.runner import CommandTimeout, Runner, RunResult, ToolMissing

logger = logging.getLogger(__name__)

# ufw riempie la colonna To a 27 caratteri: dopo un To lungo non resta alcuno spazio
# prima dell'azione, quindi si ancora l'espressione sulla parola chiave dell'azione.
_LINE_RE = re.compile(
    r"^\[\s*(?P<n>[0-9]+)\]\s+(?P<to>.+?)\s*(?P<action>ALLOW|DENY|REJECT|LIMIT)"
    r"(?:\s+(?P<dir>IN|OUT|FWD))?\s+(?P<src>\S.*?)\s*$"
)
_ON_RE = re.compile(r"\s+on\s+(\S+)$")
_COMMENT_RE = re.compile(r"\s+#(.*)$")
_V6 = " (v6)"
_ANYWHERE = {"Anywhere", "Anywhere (v6)"}


class UfwRule(BaseModel):
    number: int
    to: str
    action: str
    direction: str
    source: str
    comment: str | None = None
    interface: str | None
    v6: bool
    port: str
    proto: str | None
    locked: bool


def _split_interface(text: str) -> tuple[str, str | None]:
    m = _ON_RE.search(text)
    if not m:
        return text, None
    return text[: m.start()], m[1]


def _parse_rule(m: re.Match[str]) -> UfwRule:
    number = int(m["n"])
    to = m["to"].strip()
    source = m["src"]
    comment: str | None = None
    if cm := _COMMENT_RE.search(source):
        comment = cm[1].strip() or None
        source = source[: cm.start()]
    action = m["action"]
    direction = m["dir"] or "IN"

    v6 = _V6 in to or source.endswith("(v6)")
    to_core, to_iface = _split_interface(to)
    to_core = to_core.replace(_V6, "").strip()
    src_core, src_iface = _split_interface(source)
    src_core = src_core.strip()
    if not to_core:
        raise ValueError("colonna To vuota")
    port, _, proto = to_core.partition("/")
    return UfwRule(
        number=number,
        to=to,
        action=action,
        direction=direction,
        source=src_core,
        comment=comment,
        interface=to_iface or src_iface,
        v6=v6,
        port=port,
        proto=proto or None,
        locked=False,
    )


def is_locked(rule: UfwRule, cfg: Config) -> bool:
    for lk in cfg.locked_rules:
        if rule.port != lk.port:
            continue
        if lk.proto is not None and rule.proto != lk.proto:
            continue
        if lk.interface is not None and rule.interface != lk.interface:
            continue
        if lk.source is not None:
            if not _same_net(rule.source, lk.source):
                continue
        elif rule.source not in _ANYWHERE:
            continue
        return True
    return False


def _same_net(a: str, b: str) -> bool:
    if a == b:
        return True
    try:
        return ipaddress.ip_network(a, strict=False) == ipaddress.ip_network(b, strict=False)
    except ValueError:
        return False


def parse_ufw_status(text: str, cfg: Config) -> tuple[bool, list[UfwRule]]:
    lines = text.splitlines()
    status = next((ln for ln in lines if ln.startswith("Status:")), "")
    if status.split(":", 1)[-1].strip() != "active":
        return False, []
    rules: list[UfwRule] = []
    for line in lines:
        if not line.startswith("["):
            continue
        m = _LINE_RE.match(line)
        if not m:
            logger.warning("riga di ufw ignorata: %.200s", line)
            continue
        try:
            rule = _parse_rule(m)
        except ValueError as e:
            logger.warning("riga di ufw ignorata (%s): %.200s", e, line)
            continue
        rule.locked = is_locked(rule, cfg)
        rules.append(rule)
    return True, rules


# --- scrittura: regole, anteprima, applicazione con annullamento automatico ----------

UFW_DIR = Path("/etc/ufw")
RULE_FILES = ("user.rules", "user6.rules")
TIMER_UNIT = "pokedex-fw-rollback"
TIMER = f"{TIMER_UNIT}.timer"
STATUS_ARGV = ["ufw", "status", "numbered"]
_PORT_RE = re.compile(r"^[0-9]{1,5}(:[0-9]{1,5})?$")
LOCK_WAIT_S = 90.0
_DIGITS_RE = re.compile(r"[0-9]{1,5}")
_LOCK_POLL_S = 0.1
OVERDUE_GRACE_S = 5
_SNAPSHOT_MARKERS = ("*filter", "COMMIT")
_MAX_LOG = 500


class RuleSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")

    op: Literal["add", "delete"]
    action: Literal["allow", "deny"] | None = None
    port: str | None = None
    proto: Literal["tcp", "udp"] | None = None
    source: Literal["lan", "tailscale", "any", "cidr"] | None = None
    cidr: str | None = None
    rule: UfwRule | None = None

    @model_validator(mode="after")
    def _check(self) -> "RuleSpec":
        if self.op == "delete":
            if self.rule is None:
                raise ValueError("per eliminare serve la regola")
            if any(v is not None for v in (self.action, self.port, self.proto, self.source)):
                raise ValueError("l'eliminazione accetta solo la regola")
            if self.cidr is not None:
                raise ValueError("l'eliminazione accetta solo la regola")
            return self
        if self.rule is not None:
            raise ValueError("l'aggiunta non accetta una regola esistente")
        if self.action is None or self.port is None or self.source is None:
            raise ValueError("azione, porta e sorgente sono obbligatorie")
        if not _PORT_RE.fullmatch(self.port):
            raise ValueError("porta non valida")
        lo, _, hi = self.port.partition(":")
        if not 1 <= int(lo) <= 65535 or (hi and not 1 <= int(hi) <= 65535):
            raise ValueError("porta fuori dall'intervallo 1-65535")
        if hi:
            if int(lo) >= int(hi):
                raise ValueError("intervallo di porte non valido")
            if self.proto is None:
                raise ValueError("un intervallo di porte richiede il protocollo")
        if self.source == "cidr":
            if not self.cidr:
                raise ValueError("indicare la rete (CIDR)")
            try:
                self.cidr = str(ipaddress.ip_network(self.cidr, strict=False))
            except ValueError as e:
                raise ValueError("rete (CIDR) non valida") from e
        elif self.cidr is not None:
            raise ValueError("la rete (CIDR) si indica solo con sorgente 'cidr'")
        return self


class Pending(BaseModel):
    deadline: int
    audit_id: int
    description: str
    seconds_left: int


class Preview(BaseModel):
    argv: list[str]
    dry_run_output: str


LastOutcome = Literal[
    "confermata", "annullata_auto", "annullata_a_mano", "errore", "verificata_a_mano"
]


class LastChange(BaseModel):
    """Esito dell'ultima modifica uscita dall'attesa (conferma o annullamento)."""

    description: str
    outcome: LastOutcome
    at: int


class DockerBypass(BaseModel):
    container: str
    port: PublishedPort


class FirewallStatus(BaseModel):
    active: bool
    rules: list[UfwRule]
    docker_bypass: list[DockerBypass]
    pending: Pending | None
    last_change: LastChange | None = None


def parse_spec(data: dict) -> RuleSpec:
    """Valida un corpo di richiesta; input non valido → ActionError(400)."""
    try:
        return RuleSpec.model_validate(data)
    except ValidationError as e:
        msgs = "; ".join(str(err.get("msg", "")) for err in e.errors())
        raise ActionError(400, f"regola non valida: {msgs}") from e


def to_ufw_argv(spec: RuleSpec, cfg: Config) -> list[str]:
    if spec.op != "add":
        raise ValueError("to_ufw_argv vale solo per le aggiunte")
    assert spec.action and spec.port and spec.source
    proto = ["proto", spec.proto] if spec.proto else []
    if spec.source == "tailscale":
        return ["ufw", spec.action, "in", "on", "tailscale0", "to", "any", "port", spec.port,
                *proto]  # fmt: skip
    src = {
        "lan": str(ipaddress.ip_network(cfg.lan_cidr, strict=False)),
        "any": "any",
        "cidr": spec.cidr or "",
    }[spec.source]
    return ["ufw", spec.action, *proto, "from", src, "to", "any", "port", spec.port]


def _port_numbers(port: str) -> set[int] | None:
    """Porte coperte da "22", "6000:6010", "80,443"; None se non numerica (profilo, Anywhere)."""
    out: set[int] = set()
    for part in port.split(","):
        lo, _, hi = part.partition(":")
        if not _DIGITS_RE.fullmatch(lo) or (hi and not _DIGITS_RE.fullmatch(hi)):
            return None
        a, b = int(lo), int(hi) if hi else int(lo)
        if a > b:
            return None
        out.update(range(a, b + 1))
    return out


def protected_ports(cfg: Config) -> set[int]:
    """Porte d'accesso: la 22 e le porte numeriche delle regole bloccate."""
    ports = {22}
    for lk in cfg.locked_rules:
        ports |= _port_numbers(lk.port) or set()
    return ports


def _check_allowed(spec: RuleSpec, cfg: Config) -> None:
    if spec.op == "add":
        assert spec.port is not None
        covered = _port_numbers(spec.port)
        if covered is None or covered & protected_ports(cfg):  # non leggibile ⇒ rifiuto
            raise ActionError(409, "la porta 22 e le porte delle regole bloccate non si toccano")
        return
    assert spec.rule is not None
    if is_locked(spec.rule, cfg):
        raise ActionError(409, "questa regola è bloccata e non si può eliminare")
    covered = _port_numbers(spec.rule.port)
    if covered is None:
        raise ActionError(409, "questa regola non si può gestire dalla dashboard")
    if 22 in covered:
        raise ActionError(409, "le regole sulla porta 22 non si eliminano dalla dashboard")


def _same_content(a: UfwRule, b: UfwRule) -> bool:
    keys = ("port", "proto", "source", "interface", "v6", "action", "direction")
    return all(getattr(a, k) == getattr(b, k) for k in keys)


def _resolve_number(runner: Runner, cfg: Config, target: UfwRule) -> int:
    """Numero attuale della regola, cercata per contenuto (mai per numero)."""
    try:
        res = runner.run(STATUS_ARGV)
    except (ToolMissing, CommandTimeout) as e:
        raise ActionError(503, f"ufw non disponibile: {type(e).__name__}") from e
    if res.returncode != 0:
        raise ActionError(503, "lettura delle regole ufw non riuscita")
    _, rules = parse_ufw_status(res.stdout, cfg)
    matches = [r for r in rules if _same_content(r, target)]
    if len(matches) != 1:
        raise ActionError(409, "regola non trovata o ambigua")
    if matches[0].locked:  # ricalcolato da parse_ufw_status sul contenuto reale
        raise ActionError(409, "questa regola è bloccata e non si può eliminare")
    return matches[0].number


def _describe(spec: RuleSpec, cfg: Config) -> str:
    if spec.op == "delete":
        r = spec.rule
        assert r is not None
        proto = f"/{r.proto}" if r.proto else ""
        where = f" on {r.interface}" if r.interface else ""
        v6 = " (v6)" if r.v6 and "(v6)" not in r.source else ""
        return f"eliminazione: {r.port}{proto}{where} {r.action} {r.direction} da {r.source}{v6}"
    src = {
        "lan": f"LAN {cfg.lan_cidr}",
        "tailscale": "tailscale0",
        "any": "ovunque",
        "cidr": spec.cidr or "",
    }[spec.source or "any"]
    proto = f"/{spec.proto}" if spec.proto else ""
    return f"aggiunta: {spec.action} {spec.port}{proto} da {src}"


def preview(runner: Runner, cfg: Config, spec: RuleSpec) -> Preview:
    """Anteprima con `ufw --dry-run`: non scrive nulla."""
    _check_allowed(spec, cfg)
    if spec.op == "add":
        argv = to_ufw_argv(spec, cfg)
        dry = ["ufw", "--dry-run", *argv[1:]]
    else:
        assert spec.rule is not None
        n = _resolve_number(runner, cfg, spec.rule)
        argv = ["ufw", "--force", "delete", str(n)]
        # senza --force ufw chiede (y|n) anche in simulazione; ufw legge --dry-run solo
        # prima di --force (parser.parse_command di ufw 0.36): l'ordine conta
        dry = ["ufw", "--dry-run", "--force", "delete", str(n)]
    try:
        res = runner.run(dry)
    except (ToolMissing, CommandTimeout) as e:
        raise ActionError(503, f"ufw non disponibile: {type(e).__name__}") from e
    if res.returncode != 0:
        msg = (res.stderr or res.stdout).strip()[:_MAX_LOG]
        raise ActionError(400, f"ufw ha rifiutato la regola: {msg}")
    return Preview(argv=argv, dry_run_output=res.stdout)


# --- file di stato -------------------------------------------------------------------


def _pending_path(cfg: Config) -> Path:
    return cfg.state_dir / "fw-pending.json"


def _snapshot_dir(cfg: Config) -> Path:
    return cfg.state_dir / "fw-snapshot"


def _last_path(cfg: Config) -> Path:
    return cfg.state_dir / "fw-last.json"


def _fsync_dir(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _atomic_write(path: Path, data: bytes, mode: int | None = None) -> None:
    """tmp + fsync + os.replace: dopo un riavvio improvviso il file è vecchio o nuovo."""
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600 if mode is None else mode)
    try:
        os.write(fd, data)
        if mode is not None:
            os.fchmod(fd, mode)
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(tmp, path)
    _fsync_dir(path.parent)


def _copy_atomic(src: Path, dst: Path) -> None:
    _atomic_write(dst, src.read_bytes(), stat.S_IMODE(src.stat().st_mode))


def _read_pending(cfg: Config) -> dict | None:
    path = _pending_path(cfg)
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text())
        int(data["deadline"]), int(data["audit_id"]), str(data["description"])
        return data
    except (OSError, ValueError, KeyError, TypeError):
        # un file illeggibile conta comunque come modifica in attesa: blocca nuove
        # modifiche e viene annullato dal timer o al prossimo avvio
        logger.error("file della modifica firewall in attesa illeggibile: %s", path)
        return {"deadline": 0, "audit_id": 0, "description": "modifica sconosciuta"}


def _record_last(
    cfg: Config, description: str, outcome: LastOutcome, at: int, strict: bool = False
) -> None:
    """Scrive l'esito dell'ultima modifica. Di norma mai bloccante: un errore si registra e
    basta; con `strict` l'OSError risale (la chiusura dell'avviso deve essere vera)."""
    data = LastChange(description=description, outcome=outcome, at=at).model_dump_json()
    try:
        _atomic_write(_last_path(cfg), data.encode())
    except OSError as e:
        logger.error("esito della modifica firewall non salvato: %s", e)
        if strict:
            raise


def last_change(cfg: Config) -> LastChange | None:
    """Esito dell'ultima modifica; file assente o illeggibile → None."""
    try:
        return LastChange.model_validate_json(_last_path(cfg).read_bytes())
    except (OSError, ValidationError):
        return None


def _clear_state(cfg: Config) -> None:
    _pending_path(cfg).unlink(missing_ok=True)
    shutil.rmtree(_snapshot_dir(cfg), ignore_errors=True)


@contextmanager
def _fw_lock(cfg: Config) -> Iterator[None]:
    """Serializza le modifiche fra thread e processi (agente e `fw-revert` del timer)."""
    cfg.state_dir.mkdir(parents=True, exist_ok=True)
    with open(cfg.state_dir / "fw.lock", "w") as f:
        give_up = time.monotonic() + LOCK_WAIT_S
        while True:
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= give_up:
                    raise ActionError(503, "firewall occupato") from None
                time.sleep(_LOCK_POLL_S)
        try:
            yield
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def pending(cfg: Config, now: int) -> Pending | None:
    data = _read_pending(cfg)
    if data is None:
        return None
    deadline = int(data["deadline"])
    return Pending(
        deadline=deadline,
        audit_id=int(data["audit_id"]),
        description=str(data["description"]),
        seconds_left=max(0, deadline - now),
    )


def _try(runner: Runner, argv: list[str]) -> RunResult | None:
    try:
        return runner.run(argv)
    except (ToolMissing, CommandTimeout) as e:
        logger.warning("%s: %s", argv[:2], type(e).__name__)
        return None


def _update_audit(db: AuditLog, audit_id: int, outcome: Outcome, log: str) -> None:
    if audit_id > 0:
        db.update_audit(audit_id, outcome, log)


# --- applicazione --------------------------------------------------------------------


def apply(
    runner: Runner, db: AuditLog, cfg: Config, spec: RuleSpec, now: int, ufw_dir: Path = UFW_DIR
) -> Pending:
    """snapshot → pending → timer → regola. La regola non parte mai senza i primi tre."""
    _check_allowed(spec, cfg)
    with _fw_lock(cfg):
        if _read_pending(cfg) is not None:
            raise ActionError(409, "c'è già una modifica del firewall in attesa di conferma")
        description = _describe(spec, cfg)
        audit_id = db.audit("firewall", spec.model_dump(mode="json"), "in_corso", description)
        deadline = now + cfg.fw_rollback_seconds

        def abort(log: str, message: str) -> ActionError:
            _clear_state(cfg)
            db.update_audit(audit_id, "errore", log)
            return ActionError(500, message)

        # (1) snapshot  (2) pending
        try:
            snap = _snapshot_dir(cfg)
            shutil.rmtree(snap, ignore_errors=True)
            snap.mkdir(parents=True)
            for name in RULE_FILES:
                _copy_atomic(ufw_dir / name, snap / name)
                if not _snapshot_ok(snap / name):
                    raise OSError(f"{name}: contenuto inatteso")
            data = {
                "deadline": deadline,
                "audit_id": audit_id,
                "description": description,
                "spec": spec.model_dump(mode="json"),
            }
            _atomic_write(_pending_path(cfg), json.dumps(data).encode())
        except OSError as e:
            raise abort(
                f"copia delle regole non riuscita: {e}", "copia delle regole non riuscita"
            ) from e

        # (3) timer di annullamento
        _try(runner, ["systemctl", "reset-failed", TIMER, f"{TIMER_UNIT}.service"])
        timer_argv = [
            "systemd-run",
            f"--unit={TIMER_UNIT}",
            f"--on-active={cfg.fw_rollback_seconds}",
            "--timer-property=AccuracySec=1s",
            AGENT_BIN,
            "fw-revert",
        ]
        try:
            res = runner.run(timer_argv)
            timer_error = "" if res.returncode == 0 else (res.stderr.strip() or "rc≠0")
        except (ToolMissing, CommandTimeout) as e:
            timer_error = type(e).__name__
        if timer_error:
            # nel dubbio (es. timeout) il timer potrebbe esistere: lo fermo; senza pending
            # comunque `fw-revert` non farebbe nulla
            _try(runner, ["systemctl", "stop", TIMER])
            raise abort(
                f"timer di annullamento non creato: {timer_error[:_MAX_LOG]}",
                "impossibile creare il timer di annullamento: nessuna modifica applicata",
            )

        # (4) regola
        if spec.op == "add":
            rule_argv = to_ufw_argv(spec, cfg)
        else:
            assert spec.rule is not None
            try:
                n = _resolve_number(runner, cfg, spec.rule)
            except ActionError as e:
                # nulla è cambiato: niente ripristino dei file, solo pulizia
                _try(runner, ["systemctl", "stop", TIMER])
                _clear_state(cfg)
                db.update_audit(audit_id, "annullato", f"{description}: {e}")
                raise
            rule_argv = ["ufw", "--force", "delete", str(n)]
        try:
            res = runner.run(rule_argv)
            rule_error = "" if res.returncode == 0 else (res.stderr or res.stdout).strip()
        except (ToolMissing, CommandTimeout) as e:
            rule_error = type(e).__name__
        if rule_error:
            logger.error("regola ufw non applicata: %.500s", rule_error)
            restored = _revert_locked(runner, db, cfg,
                                      f"regola non applicata: {rule_error[:_MAX_LOG]}",
                                      ufw_dir, at=now)  # fmt: skip
            if not restored:
                # copia sparita: non si può dire che la modifica sia stata annullata
                raise ActionError(500, "regola non applicata e ripristino non riuscito: "
                                       "controllare ufw")  # fmt: skip
            raise ActionError(500, "regola non applicata: modifica annullata")
        return Pending(
            deadline=deadline,
            audit_id=audit_id,
            description=description,
            seconds_left=cfg.fw_rollback_seconds,
        )


def confirm(runner: Runner, db: AuditLog, cfg: Config, now: int) -> ActionResult:
    with _fw_lock(cfg):
        data = _read_pending(cfg)
        if data is None:
            raise ActionError(409, "nessuna modifica del firewall in attesa")
        if now >= int(data["deadline"]):
            raise ActionError(409, "tempo scaduto: la modifica verrà annullata")
        res = _try(runner, ["systemctl", "stop", TIMER])
        if res is None or res.returncode != 0:
            raise ActionError(
                500, "impossibile fermare il timer: la modifica verrà annullata automaticamente"
            )
        _clear_state(cfg)
        audit_id = int(data["audit_id"])
        _update_audit(db, audit_id, "ok", f"confermata: {data['description']}")
        _record_last(cfg, str(data["description"]), "confermata", now)
        return ActionResult(ok=True, message="Modifica del firewall confermata", audit_id=audit_id)


def revert(
    runner: Runner,
    db: AuditLog,
    cfg: Config,
    reason: str,
    ufw_dir: Path = UFW_DIR,
    now: int | None = None,
) -> bool:
    """Annullamento automatico (timer, riconciliazione, avvio): ripristina la copia delle
    regole e ricarica ufw. Idempotente. False se la copia mancava (esito "errore"): le
    regole non sono tornate come prima; True se ripristinate o se non c'era nulla da fare."""
    with _fw_lock(cfg):
        at = int(time.time()) if now is None else now
        if _read_pending(cfg) is None:
            return True
        return _revert_locked(runner, db, cfg, reason, ufw_dir, outcome="annullata_auto", at=at)


MANUAL_REASON = "annullata a mano dalla dashboard"
SNAPSHOT_MISSING = "copia delle regole mancante: la modifica potrebbe essere ancora attiva"
SNAPSHOT_INVALID = "copia delle regole non valida: la modifica potrebbe essere ancora attiva"
ACK_DESCRIPTION = "controllo manuale di ufw dichiarato dalla dashboard"


def _record_error(cfg: Config, data: dict, why: str, at: int) -> None:
    """R26: ripristino impossibile. Esito "errore" (voce critica in "Da fare") finché una
    modifica più recente non lo sostituisce."""
    _record_last(cfg, f"{why}, controllare ufw ({data['description']})", "errore", at)


def revert_now(
    runner: Runner, db: AuditLog, cfg: Config, now: int, ufw_dir: Path = UFW_DIR
) -> ActionResult:
    """Pulsante "Annulla ora" della dashboard: stesso ripristino del timer, sotto lo stesso fw.lock
    (se il timer è appena passato non resta nulla da annullare: 409, nessun secondo reload)."""
    with _fw_lock(cfg):
        data = _read_pending(cfg)
        if data is None:
            raise ActionError(409, "nessuna modifica del firewall in attesa")
        restored = _revert_locked(
            runner, db, cfg, MANUAL_REASON, ufw_dir, outcome="annullata_a_mano", at=now
        )
        if not restored:
            # mai un 200 con ok=False: la dashboard lo mostrerebbe come riuscito
            raise ActionError(
                500, "copia delle regole mancante: modifica non annullata, controllare ufw"
            )
        audit_id = int(data["audit_id"])
        return ActionResult(ok=True, message="Modifica del firewall annullata", audit_id=audit_id)


def ack_error(db: AuditLog, cfg: Config, now: int) -> ActionResult:
    """ "Ho controllato ufw": chiude l'avviso dell'esito "errore" dopo un controllo a mano.
    Non tocca le regole né ufw: registra solo l'esito `verificata_a_mano` e una voce di
    registro. Sotto fw.lock (dopo il lucchetto dell'agente, preso dalla rotta)."""
    with _fw_lock(cfg):
        last = last_change(cfg)
        if last is None or last.outcome != "errore":
            raise ActionError(409, "nessun errore del firewall da chiudere")
        if _read_pending(cfg) is not None:
            # copia non valida: il ripristino riprova e l'errore tornerebbe subito
            raise ActionError(
                409, "c'è ancora una modifica del firewall in attesa: l'avviso non si chiude"
            )
        log = f"{ACK_DESCRIPTION}; era: {last.description}"
        try:
            _record_last(cfg, ACK_DESCRIPTION, "verificata_a_mano", now, strict=True)
        except OSError as e:
            db.audit("firewall_ack_error", {}, "errore", f"{log}; esito non salvato: {e}")
            raise ActionError(500, "esito non salvato: avviso non chiuso") from e
        audit_id = db.audit("firewall_ack_error", {}, "ok", log)
        return ActionResult(ok=True, message="Avviso del firewall chiuso", audit_id=audit_id)


def _revert_locked(
    runner: Runner,
    db: AuditLog,
    cfg: Config,
    reason: str,
    ufw_dir: Path,
    outcome: LastOutcome | None = None,
    at: int = 0,
) -> bool:
    """Ripristina la copia; True se le regole sono tornate come prima. `outcome` (se dato)
    finisce in `last_change`: non lo si dà per una regola mai applicata. Se la copia manca
    o non è valida l'esito è sempre "errore" (R26), su ogni percorso."""
    data = _read_pending(cfg)
    if data is None:
        return False
    audit_id = int(data["audit_id"])
    snap = _snapshot_dir(cfg)
    if not all((snap / name).is_file() for name in RULE_FILES):
        logger.error("copia delle regole firewall mancante: impossibile ripristinare")
        _try(runner, ["systemctl", "stop", TIMER])
        _clear_state(cfg)
        _update_audit(db, audit_id, "errore", f"{reason}; copia delle regole mancante")
        _record_error(cfg, data, SNAPSHOT_MISSING, at)
        return False
    bad = [name for name in RULE_FILES if not _snapshot_ok(snap / name)]
    if bad:
        # non sovrascrivo /etc/ufw con una copia rovinata; pending resta
        logger.error("copia di sicurezza del firewall non valida: %s", ", ".join(bad))
        _update_audit(db, audit_id, "in_corso", f"{reason}; copia di sicurezza non valida")
        _record_error(cfg, data, SNAPSHOT_INVALID, at)
        raise ActionError(500, "copia di sicurezza non valida: intervento manuale")
    try:
        for name in RULE_FILES:
            _copy_atomic(snap / name, ufw_dir / name)
    except OSError as e:
        logger.error("ripristino firewall: copia delle regole non riuscita: %s", e)
        _update_audit(db, audit_id, "in_corso", f"{reason}; ripristino dei file non riuscito")
        raise ActionError(500, "ripristino incompleto: file delle regole non scrivibili") from e
    res = _try(runner, ["ufw", "reload"])
    if res is None or res.returncode != 0:
        # pending resta (e il timer, se c'è ancora): riprova `reconcile_firewall`
        # (ogni minuto) o `recover_on_startup`
        err = "" if res is None else (res.stderr or res.stdout).strip()[:_MAX_LOG]
        logger.error("ripristino firewall: ufw reload non riuscito: %s", err)
        _update_audit(db, audit_id, "in_corso", f"{reason}; ufw reload non riuscito: {err}")
        raise ActionError(500, "ripristino incompleto: ufw reload non riuscito")
    _try(runner, ["systemctl", "stop", TIMER])
    _clear_state(cfg)
    _update_audit(db, audit_id, "annullato", f"{data['description']}: annullata ({reason})")
    if outcome is not None:
        _record_last(cfg, str(data["description"]), outcome, at)
    return True


def _snapshot_ok(path: Path) -> bool:
    try:
        text = path.read_text(errors="replace")
    except OSError:
        return False
    return bool(text.strip()) and all(m in text for m in _SNAPSHOT_MARKERS)


def _timer_active(runner: Runner) -> bool:
    res = _try(runner, ["systemctl", "is-active", TIMER])
    return res is not None and res.stdout.strip() == "active"


def reconcile_firewall(
    runner: Runner, db: AuditLog, cfg: Config, now: int, ufw_dir: Path = UFW_DIR
) -> bool:
    """Da chiamare ogni minuto: il timer scatta una volta sola; se `fw-revert` non è
    riuscito (reload fallito, processo ucciso) la modifica scaduta resterebbe applicata.
    Ritorna True se ha annullato."""
    p = pending(cfg, now)
    if p is None or now < p.deadline + OVERDUE_GRACE_S or _timer_active(runner):
        return False
    try:
        revert(runner, db, cfg, reason="annullamento automatico (ripreso)", ufw_dir=ufw_dir,
               now=now)  # fmt: skip
    except ActionError as e:
        logger.error("annullamento firewall ripreso non riuscito: %s", e)
        return False
    return pending(cfg, now) is None


def recover_on_startup(
    runner: Runner, db: AuditLog, cfg: Config, now: int, ufw_dir: Path = UFW_DIR
) -> None:
    """All'avvio: modifica in attesa senza timer attivo → ripristino immediato."""
    if _read_pending(cfg) is None:
        return
    if _timer_active(runner):
        return  # il timer c'è ancora: ci pensa lui (e reconcile_firewall se fallisce)
    try:
        revert(runner, db, cfg, reason="riavvio durante la finestra", ufw_dir=ufw_dir, now=now)
    except ActionError as e:
        logger.error("recupero firewall all'avvio non riuscito: %s", e)


def bypasses_ufw(port: PublishedPort) -> bool:
    """Una porta pubblicata da Docker su un indirizzo non di loopback scavalca ufw
    (le regole di Docker in iptables vengono prima), non solo 0.0.0.0/::."""
    try:
        return not ipaddress.ip_address(port.host_ip).is_loopback
    except ValueError:
        return True  # indirizzo illeggibile: meglio segnalarlo


def read_firewall(
    runner: Runner, cfg: Config, containers: list[Container], now: int
) -> FirewallStatus:
    res = runner.run(STATUS_ARGV)
    if res.returncode != 0:
        raise RuntimeError(f"ufw status fallito: {res.stderr.strip()[:200]}")
    active, rules = parse_ufw_status(res.stdout, cfg)
    bypass = [
        DockerBypass(container=c.name, port=p)
        for c in containers
        for p in c.published
        if bypasses_ufw(p)
    ]
    return FirewallStatus(
        active=active,
        rules=rules,
        docker_bypass=bypass,
        pending=pending(cfg, now),
        last_change=last_change(cfg),
    )
