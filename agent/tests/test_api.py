import asyncio
import os
import stat
import threading
import time
from pathlib import Path

import httpx
import pytest

from varda_agent import loops
from varda_agent.api import create_app
from varda_agent.cli import make_server
from varda_agent.deps import Deps
from varda_agent.fake import build_fake_deps
from varda_agent.overview import MOUNTS_TTL_S
from varda_azioni.config import load_config
from varda_azioni.downloads import QbitClient, qbit_inspect_argv
from varda_azioni.models import ActionError, Unavailable
from varda_azioni.registry import ImageStatus
from varda_azioni.runner import CommandTimeout, RunResult, ToolMissing
from varda_azioni.updates import APT_UPDATE, AptPackage, AptStatus

NOW = 1797069600  # 2026-12-12T10:00:00Z
HEX40 = "0123456789abcdef0123456789abcdef01234567"


@pytest.fixture
def deps(tmp_path: Path, example_config_path: Path) -> Deps:
    d = build_fake_deps(load_config(example_config_path), tmp_path)
    d.clock = lambda: NOW
    # tempo generoso: sotto carico (CI) una fonte lenta non deve diventare Unavailable;
    # il test del tempo scaduto imposta il suo
    d.collector_timeout_s = 60
    return d


def call(deps: Deps, method: str, path: str, **kw) -> httpx.Response:
    async def go() -> httpx.Response:
        transport = httpx.ASGITransport(app=create_app(deps))
        async with httpx.AsyncClient(transport=transport, base_url="http://agent") as c:
            return await c.request(method, path, **kw)

    return asyncio.run(go())


def failing_qbit() -> QbitClient:
    def handler(req: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connessione rifiutata", request=req)

    return QbitClient("http://qbit.test", "u", "p", transport=httpx.MockTransport(handler))


# --- panoramica ----------------------------------------------------------------------


def test_overview_shape(deps: Deps) -> None:
    res = call(deps, "GET", "/overview")
    assert res.status_code == 200
    body = res.json()
    assert set(body) == {
        "generated_at", "system", "containers", "downloads", "qbit_setup", "qbit_mounts",
        "apt", "images", "security", "firewall", "todo", "settings",
    }  # fmt: skip
    assert body["generated_at"] == NOW
    assert body["system"]["soc_temp_c"] == pytest.approx(48.312)
    assert body["system"]["disk"]["path"] == "/mnt/badhd"
    assert body["system"]["cpu_count"] == 4
    assert body["system"]["memory"]["total_bytes"] == 16473220 * 1024  # fixtures/meminfo.txt
    assert body["system"]["reboot_required"] == ["dbus"]
    assert body["settings"]["mem_warn_pct"] == 90
    assert {c["name"] for c in body["containers"]} >= {"emby", "varda"}
    assert len(body["downloads"]) == 3
    assert body["qbit_setup"] == []
    assert body["qbit_mounts"] == []
    assert body["settings"]["access_ports"] == [22, 443]
    assert body["settings"]["qbit_categories"][0] == {"key": "film", "label": "Film"}
    assert body["settings"]["fw_rollback_seconds"] == 120
    assert body["security"]["lan_ip"] == "192.168.1.10"
    assert len(body["firewall"]["rules"]) == 8  # le regole reali della Pi (13/12/2026)
    assert {b["container"] for b in body["firewall"]["docker_bypass"]} >= {"dockge"}
    assert body["apt"] is None and body["images"] is None  # cache non ancora calcolata
    ids = [t["id"] for t in body["todo"]]
    assert "container:filebrowser" in ids and "torrent:bloccato" in ids
    assert "reboot-required" in ids and "memory" not in ids


def test_overview_follows_the_test_clock_not_the_wall_clock(deps: Deps, monkeypatch) -> None:
    """CI rossa alle 14:05 UTC: il qBittorrent finto usava l'ora reale (NOW + 4 h), così il
    torrent fermo da 10 h risultava fermo da meno di 6 h e "torrent:bloccato" spariva."""
    monkeypatch.setattr(time, "time", lambda: NOW + 5 * 3600)
    ids = [t["id"] for t in call(deps, "GET", "/overview").json()["todo"]]
    assert "torrent:bloccato" in ids


def test_overview_survives_failing_collector(deps: Deps) -> None:
    deps.qbit_factory = failing_qbit
    deps.runner.responses[("vcgencmd", "get_throttled")] = ToolMissing("vcgencmd")
    res = call(deps, "GET", "/overview")
    assert res.status_code == 200
    body = res.json()
    assert body["downloads"] == {"error": "non raggiungibile"}
    assert body["qbit_setup"] == {"error": "non raggiungibile"}
    assert "qBittorrent non raggiungibile" in [t["text"] for t in body["todo"]]
    assert body["system"]["soc_temp_c"] is not None and body["system"]["throttled"] is None
    for part in ("containers", "security", "firewall"):
        assert "error" not in body[part] if isinstance(body[part], dict) else True
    assert isinstance(body["containers"], list)


def test_overview_unreadable_proc_and_docker_down(deps: Deps, tmp_path: Path) -> None:
    deps.sys_root = tmp_path / "vuoto"  # /proc illeggibile: read_system solleva
    deps.runner.responses[("docker", "ps", "-a", "--no-trunc", "--format", "{{json .}}")] = (
        RunResult(1, "", "Cannot connect to the Docker daemon")
    )
    body = call(deps, "GET", "/overview").json()
    assert body["system"] == {"error": "lettura non riuscita"}
    assert body["containers"]["error"].startswith("docker ps fallito")
    assert body["firewall"]["docker_bypass"] == []
    texts = [t["text"] for t in body["todo"]]
    assert "Docker non raggiungibile" in texts and "Sistema non disponibile" in texts
    assert isinstance(body["downloads"], list)


def test_overview_collector_timeout(deps: Deps) -> None:
    deps.collector_timeout_s = 0.2
    real_run = deps.runner.run

    def slow_run(argv, timeout=30):
        if argv[:2] == ["ufw", "status"]:
            time.sleep(0.6)
        return real_run(argv, timeout)

    deps.runner.run = slow_run  # type: ignore[method-assign]
    body = call(deps, "GET", "/overview").json()
    assert body["firewall"] == {"error": "nessuna risposta entro 0.2 s"}
    assert isinstance(body["containers"], list)


def inspect_calls(deps: Deps) -> int:
    return sum(1 for c in deps.runner.calls if c[:2] == ["docker", "inspect"])


def test_overview_qbit_mounts_cached(deps: Deps) -> None:
    call(deps, "GET", "/overview")
    call(deps, "GET", "/overview")
    assert inspect_calls(deps) == 1
    deps.clock = lambda: NOW + MOUNTS_TTL_S
    call(deps, "GET", "/overview")
    assert inspect_calls(deps) == 2


def test_overview_unmounted_category_folder(deps: Deps) -> None:
    cats = {**deps.cfg.qbit_categories, "documentari": "/docs"}
    deps.cfg = deps.cfg.model_copy(update={"qbit_categories": cats})
    body = call(deps, "GET", "/overview").json()
    assert body["qbit_mounts"] == ["/docs"]
    todo = {t["id"]: t for t in body["todo"]}
    assert todo["qbit-mount:/docs"]["text"] == "qBittorrent: cartella /docs non montata"
    assert body["settings"]["qbit_categories"][-1] == {"key": "documentari", "label": "Documentari"}


def test_overview_qbit_container_absent_no_false_alarm(deps: Deps) -> None:
    absent = RunResult(1, "", "Error response from daemon: No such container: qbittorrent\n")
    deps.runner.responses[tuple(qbit_inspect_argv("qbittorrent"))] = absent
    body = call(deps, "GET", "/overview").json()
    assert body["qbit_mounts"] == {"error": "container qbittorrent non trovato"}
    assert not [t for t in body["todo"] if t["id"].startswith(("qbit-mount", "unavailable"))]


def test_startup_mounts_check_fills_cache_and_logs(deps: Deps, caplog) -> None:
    cats = {**deps.cfg.qbit_categories, "documentari": "/docs"}
    deps.cfg = deps.cfg.model_copy(update={"qbit_categories": cats})
    loops.check_qbit_mounts(deps)
    assert deps.mounts.value == ["/docs"]
    assert "cartella /docs non montata" in caplog.text
    call(deps, "GET", "/overview")
    assert inspect_calls(deps) == 1


def test_overview_missing_credentials(deps: Deps) -> None:
    deps.qbit_factory = None
    body = call(deps, "GET", "/overview").json()
    assert body["downloads"] == {"error": "credenziali qBittorrent mancanti"}


def test_overview_uses_cached_updates(deps: Deps) -> None:
    registry_calls: list[httpx.Request] = []

    def handler(req: httpx.Request) -> httpx.Response:
        registry_calls.append(req)
        return httpx.Response(500)

    deps.http_client = httpx.Client(transport=httpx.MockTransport(handler))
    deps.cache.apt = AptStatus(
        checked_at=NOW, packages=[AptPackage(name="libc6", current="1", candidate="2")],
        touches_docker=[],
    )  # fmt: skip
    deps.cache.images = Unavailable(error="registro lento")
    body = call(deps, "GET", "/overview").json()
    assert body["apt"]["packages"][0]["name"] == "libc6"
    assert body["images"] == {"error": "registro lento"}
    assert registry_calls == []
    assert not [c for c in deps.runner.calls if c[0] == "apt-get" or c[:2] == ["docker", "image"]]


def test_refresh_updates_fills_cache(deps: Deps) -> None:
    assert loops.refresh_updates(deps)
    assert isinstance(deps.cache.apt, AptStatus)
    assert deps.cache.apt.touches_docker == ["docker-ce"]
    images = {i.image: i for i in deps.cache.images}  # type: ignore[union-attr]
    assert images["lscr.io/linuxserver/emby:latest"].update_available
    assert not images["louislam/dockge:latest"].update_available
    assert all(i.error is None for i in images.values())


def test_refresh_failure_becomes_unavailable(deps: Deps) -> None:
    deps.runner.responses[tuple(APT_UPDATE)] = CommandTimeout("apt-get")
    loops.refresh_updates(deps)
    assert deps.cache.apt == Unavailable(error="il comando apt-get non ha risposto in tempo")
    assert isinstance(deps.cache.images, list)


# --- errori e rotte ------------------------------------------------------------------


def test_action_error_maps_to_status(deps: Deps) -> None:
    res = call(deps, "POST", "/actions/container-restart", json={"name": "varda"})
    assert res.status_code == 409
    assert res.json() == {"detail": "questo container non si può riavviare da qui"}
    res = call(deps, "POST", "/actions/container-restart", json={"name": "nessuno"})
    assert res.status_code == 404 and res.json()["detail"] == "container sconosciuto"
    res = call(deps, "POST", "/actions/firewall/confirm")
    assert res.status_code == 409
    assert call(deps, "GET", "/jobs/varda-job-1-abcd").status_code == 404


def test_container_and_project_ops_via_api(deps: Deps) -> None:
    res = call(deps, "POST", "/actions/container", json={"name": "filebrowser", "op": "start"})
    assert res.status_code == 200 and res.json()["ok"] is True
    assert ["docker", "start", "filebrowser"] in deps.runner.calls
    res = call(deps, "POST", "/actions/container", json={"name": "filebrowser", "op": "stop"})
    assert res.status_code == 409 and res.json() == {"detail": "il container è già fermo"}
    res = call(deps, "POST", "/actions/container", json={"name": "emby", "op": "kill"})
    assert res.status_code == 400
    res = call(deps, "POST", "/actions/container", json={"name": "../x", "op": "stop"})
    assert res.status_code == 400
    res = call(deps, "POST", "/actions/project", json={"project": "emby", "op": "stop"})
    assert res.status_code == 200
    assert [
        "docker", "compose", "--project-directory", "/home/pi/docker/emby", "stop"
    ] in deps.runner.calls  # fmt: skip
    res = call(deps, "POST", "/actions/project", json={"project": "varda", "op": "stop"})
    assert res.status_code == 404 and res.json()["detail"] == "progetto sconosciuto o escluso"


def test_logs_route_returns_fake_logs(deps: Deps) -> None:
    res = call(deps, "GET", "/containers/logs", params={"name": "emby", "lines": 100})
    assert res.status_code == 200
    body = res.json()
    assert body["name"] == "emby" and body["lines"] == 100 and body["truncated"] is False
    assert len(body["text"].splitlines()) == 20
    assert ["docker", "logs", "--tail", "100", "--timestamps", "emby"] in deps.runner.calls


def test_logs_route_timeout_is_503(deps: Deps) -> None:
    inner = deps.runner

    class SlowLogs:
        def run(self, argv, timeout=30):
            if argv[:2] == ["docker", "logs"]:
                raise CommandTimeout("docker")
            return inner.run(argv, timeout)

    deps.runner = SlowLogs()
    res = call(deps, "GET", "/containers/logs", params={"name": "emby", "lines": 100})
    assert res.status_code == 503 and res.json() == {"detail": "Docker non raggiungibile"}


def test_logs_route_rejects_lines_200(deps: Deps) -> None:
    res = call(deps, "GET", "/containers/logs", params={"name": "emby", "lines": 200})
    assert res.status_code == 400
    res = call(deps, "GET", "/containers/logs", params={"name": "emby"})
    assert res.status_code == 400
    res = call(deps, "GET", "/containers/logs", params={"name": "a b", "lines": 100})
    assert res.status_code == 400


def test_logs_route_unknown_container_404(deps: Deps) -> None:
    res = call(deps, "GET", "/containers/logs", params={"name": "nessuno", "lines": 500})
    assert res.status_code == 404 and res.json()["detail"] == "container sconosciuto"


def test_unknown_route_404(deps: Deps) -> None:
    res = call(deps, "GET", "/nulla")
    assert res.status_code == 404 and res.json() == {"detail": "non trovato"}
    assert call(deps, "DELETE", "/overview").status_code == 405


def test_validation_errors_are_400_in_italian(deps: Deps) -> None:
    res = call(deps, "POST", "/actions/magnet", json={"uri": "http://x", "kind": "film"})
    assert res.status_code == 400
    assert res.json()["detail"] == "richiesta non valida: non è un magnet link"
    res = call(deps, "POST", "/actions/container-restart", json={})
    assert res.status_code == 400 and "'name' mancante" in res.json()["detail"]
    res = call(deps, "POST", "/actions/images-update", json={"project": "x", "altro": 1})
    assert res.status_code == 400 and "'altro' non ammesso" in res.json()["detail"]
    assert call(deps, "GET", "/history/soc_temp?range=1y").status_code == 400
    assert call(deps, "GET", "/history/Soc%20Temp").status_code == 400
    assert call(deps, "GET", "/audit?limit=0").status_code == 400


def test_firewall_invalid_spec_is_400(deps: Deps) -> None:
    res = call(deps, "POST", "/actions/firewall/preview", json={"op": "add", "port": "22"})
    assert res.status_code == 400 and res.json()["detail"].startswith("regola non valida")
    res = call(deps, "POST", "/actions/firewall/apply", content=b"[1]",
               headers={"content-type": "application/json"})  # fmt: skip
    assert res.status_code == 400


def test_firewall_preview_apply_confirm(deps: Deps) -> None:
    spec = {"op": "add", "action": "allow", "port": "8096", "proto": "tcp", "source": "lan"}
    res = call(deps, "POST", "/actions/firewall/preview", json=spec)
    assert res.status_code == 200 and res.json()["argv"][:2] == ["ufw", "allow"]
    res = call(deps, "POST", "/actions/firewall/apply", json=spec)
    assert res.status_code == 200 and res.json()["seconds_left"] == 120
    assert call(deps, "POST", "/actions/firewall/apply", json=spec).status_code == 409
    body = call(deps, "GET", "/overview").json()
    assert body["firewall"]["pending"]["deadline"] == NOW + 120
    assert call(deps, "POST", "/actions/firewall/confirm", content=b"").status_code == 200
    last = call(deps, "GET", "/overview").json()["firewall"]["last_change"]
    assert last == {"description": "aggiunta: allow 8096/tcp da LAN 192.168.1.0/24",
                    "outcome": "confermata", "at": NOW}  # fmt: skip


def test_firewall_revert_route(deps: Deps) -> None:
    assert call(deps, "GET", "/overview").json()["firewall"]["last_change"] is None
    res = call(deps, "POST", "/actions/firewall/revert")
    assert res.status_code == 409
    assert res.json() == {"detail": "nessuna modifica del firewall in attesa"}
    assert call(deps, "POST", "/actions/firewall/apply", json=FW_SPEC).status_code == 200
    res = call(deps, "POST", "/actions/firewall/revert", content=b"")
    assert res.status_code == 200
    assert res.json()["ok"] is True and res.json()["message"] == "Modifica del firewall annullata"
    fw_part = call(deps, "GET", "/overview").json()["firewall"]
    assert fw_part["pending"] is None
    assert fw_part["last_change"]["outcome"] == "annullata_a_mano"
    assert ["ufw", "reload"] in deps.runner.calls
    assert call(deps, "POST", "/actions/firewall/revert", json={}).status_code == 409


def test_fake_firewall_shows_all_locked_rules(deps: Deps) -> None:
    """Come sulla Pi: le due regole della 22 e la 443/tcp su tailscale0 (v4 e v6)."""
    rules = call(deps, "GET", "/overview").json()["firewall"]["rules"]
    locked = [(r["port"], r["proto"], r["interface"], r["v6"]) for r in rules if r["locked"]]
    assert locked == [
        ("22", None, None, False),
        ("22", None, None, False),
        ("443", "tcp", "tailscale0", False),
        ("443", "tcp", "tailscale0", True),
    ]


def test_firewall_revert_without_snapshot_is_500_and_todo(deps: Deps) -> None:
    """R26: senza copia delle regole "Annulla ora" non è un successo: 500 ed esito "errore"."""
    import shutil

    assert call(deps, "POST", "/actions/firewall/apply", json=FW_SPEC).status_code == 200
    shutil.rmtree(deps.cfg.state_dir / "fw-snapshot")
    res = call(deps, "POST", "/actions/firewall/revert")
    assert res.status_code == 500
    assert "copia delle regole mancante" in res.json()["detail"]
    body = call(deps, "GET", "/overview").json()
    assert body["firewall"]["pending"] is None
    assert body["firewall"]["last_change"]["outcome"] == "errore"
    todo = {t["id"]: t for t in body["todo"]}
    assert todo["firewall-error"]["level"] == "critico"
    assert todo["firewall-error"]["block"] == "firewall"


def test_firewall_ack_error_route(deps: Deps) -> None:
    import shutil

    res = call(deps, "POST", "/actions/firewall/ack-error")
    assert res.status_code == 409
    assert res.json() == {"detail": "nessun errore del firewall da chiudere"}
    assert call(deps, "POST", "/actions/firewall/apply", json=FW_SPEC).status_code == 200
    shutil.rmtree(deps.cfg.state_dir / "fw-snapshot")
    assert call(deps, "POST", "/actions/firewall/revert").status_code == 500
    n = len(deps.runner.calls)
    res = call(deps, "POST", "/actions/firewall/ack-error", content=b"")
    assert res.status_code == 200 and res.json()["ok"] is True
    assert deps.runner.calls[n:] == []  # nessun comando: ufw non si tocca
    body = call(deps, "GET", "/overview").json()
    assert body["firewall"]["last_change"]["outcome"] == "verificata_a_mano"
    assert "firewall-error" not in {t["id"] for t in body["todo"]}
    audit = call(deps, "GET", "/audit?limit=1").json()[0]
    assert audit["action"] == "firewall_ack_error" and audit["id"] == res.json()["audit_id"]
    assert call(deps, "POST", "/actions/firewall/ack-error", json={}).status_code == 409


def _image(image: str, update: bool = True) -> ImageStatus:
    return ImageStatus(
        image=image, local_digest=None, remote_digest=None,
        update_available=update, error=None, checked_at=NOW,
    )  # fmt: skip


def test_empty_body_accepted_for_actions_without_params(deps: Deps) -> None:
    deps.cache.images = [_image("lscr.io/linuxserver/emby:latest")]
    assert call(deps, "POST", "/actions/reboot").status_code == 200
    res = call(deps, "POST", "/actions/images-update", json={})
    assert res.status_code == 200 and res.json()["action"] == "images_update"
    job_id = res.json()["id"]
    job = call(deps, "GET", f"/jobs/{job_id}").json()
    assert job["state"] == "ok"
    assert call(deps, "POST", "/actions/apt-upgrade", content=b"").status_code == 200


def test_magnet_action(deps: Deps) -> None:
    uri = f"magnet:?xt=urn:btih:{HEX40}&dn=x"
    res = call(deps, "POST", "/actions/magnet", json={"uri": uri, "kind": "film"})
    assert res.status_code == 200 and res.json()["ok"] is True
    deps.qbit_factory = None
    res = call(deps, "POST", "/actions/magnet", json={"uri": uri, "kind": "film"})
    assert res.status_code == 503
    audit = call(deps, "GET", "/audit?limit=5").json()
    assert audit[0]["action"] == "add_magnet" and audit[0]["params"]["hash"] == HEX40


def test_magnet_kind_follows_config(deps: Deps) -> None:
    uri = f"magnet:?xt=urn:btih:{HEX40}"
    res = call(deps, "POST", "/actions/magnet", json={"uri": uri, "kind": "documentari"})
    assert res.status_code == 400 and res.json() == {"detail": "categoria non configurata"}
    cats = {**deps.cfg.qbit_categories, "documentari": "/docs"}
    deps.cfg = deps.cfg.model_copy(update={"qbit_categories": cats})
    res = call(deps, "POST", "/actions/magnet", json={"uri": uri, "kind": "documentari"})
    assert res.status_code == 200 and res.json()["ok"] is True


FW_SPEC = {"op": "add", "action": "allow", "port": "8096", "proto": "tcp", "source": "lan"}
MUTATING = [
    ("/actions/magnet", {"uri": f"magnet:?xt=urn:btih:{HEX40}", "kind": "film"}),
    ("/actions/apt-upgrade", None),
    ("/actions/images-update", {}),
    ("/actions/container-restart", {"name": "emby"}),
    ("/actions/container", {"name": "emby", "op": "restart"}),
    ("/actions/project", {"project": "emby", "op": "restart"}),
    ("/actions/reboot", None),
    ("/actions/firewall/apply", FW_SPEC),
    ("/actions/firewall/confirm", None),
    ("/actions/firewall/revert", None),
    ("/actions/firewall/ack-error", None),
    ("/actions/library/delete", {"section": "film", "name": "Film uno (2019)", "torrents": []}),
]


@pytest.mark.parametrize(("path", "body"), MUTATING, ids=[p for p, _ in MUTATING])
def test_mutating_route_takes_the_agent_lock(deps: Deps, path: str, body) -> None:
    deps.cache.images = [_image("lscr.io/linuxserver/emby:latest")]
    deps.lock_wait_s = 0.1
    deps.lock.acquire()
    try:
        res = call(deps, "POST", path, json=body)
    finally:
        deps.lock.release()
    assert res.status_code == 503
    assert res.json() == {"detail": "agente occupato: riprovare tra poco"}
    if path.startswith(("/actions/firewall/confirm", "/actions/firewall/revert",
                        "/actions/firewall/ack-error")):  # fmt: skip
        return  # senza modifica in attesa (o senza errore): 409, non 503
    assert call(deps, "POST", path, json=body).status_code == 200


def test_actions_wait_for_the_agent_lock(deps: Deps) -> None:
    deps.lock.acquire()
    released = threading.Timer(0.3, deps.lock.release)
    released.start()
    started = time.monotonic()
    assert call(deps, "POST", "/actions/reboot").status_code == 200
    assert time.monotonic() - started >= 0.25


def test_preview_and_reads_do_not_take_the_lock(deps: Deps) -> None:
    deps.lock_wait_s = 0.1
    deps.lock.acquire()
    try:
        assert call(deps, "POST", "/actions/firewall/preview", json=FW_SPEC).status_code == 200
        assert call(deps, "GET", "/overview").status_code == 200
        lib = {"section": "film", "name": "Film uno (2019)"}
        assert call(deps, "POST", "/actions/library/preview", json=lib).status_code == 200
    finally:
        deps.lock.release()


def test_lifespan_startup_recovers_then_reconciles_under_lock(deps: Deps, monkeypatch) -> None:
    from varda_azioni import firewall

    seen: list[tuple[str, bool]] = []
    monkeypatch.setattr(
        firewall, "recover_on_startup",
        lambda *a, **k: seen.append(("recover", deps.lock.locked())),
    )  # fmt: skip
    monkeypatch.setattr(deps.jobs, "reconcile", lambda: seen.append(("jobs", deps.lock.locked())))
    started: list[Deps] = []
    monkeypatch.setattr(loops, "start", lambda d: started.append(d) or [])
    deps.background = True
    app = create_app(deps)

    async def go() -> None:
        async with app.router.lifespan_context(app):
            assert seen == [("recover", True), ("jobs", True)]
            assert started == [deps]
            assert not deps.lock.locked()

    asyncio.run(go())


def test_periodic_reconcile_takes_the_lock(deps: Deps, monkeypatch) -> None:
    from varda_azioni import firewall

    seen: list[tuple[str, bool]] = []
    monkeypatch.setattr(
        deps.jobs, "reconcile", lambda: seen.append(("jobs", deps.lock.locked())) or 0
    )
    monkeypatch.setattr(
        firewall, "reconcile_firewall",
        lambda *a, **k: seen.append(("firewall", deps.lock.locked())),
    )  # fmt: skip
    loops.reconcile(deps)
    assert seen == [("jobs", True), ("firewall", True)]
    deps.lock_wait_s = 0.1
    deps.lock.acquire()
    try:
        with pytest.raises(ActionError):
            loops.reconcile(deps)
    finally:
        deps.lock.release()


def test_history_bucket_for_7d(deps: Deps) -> None:
    for ts, v in [(NOW - 3600, 40.0), (NOW - 3600 + 60, 42.0), (NOW - 8 * 86400, 99.0)]:
        deps.db.add_sample("soc_temp", ts, v)
    deps.db.add_sample("disk_temp:sda", NOW, 37.0)
    res = call(deps, "GET", "/history/soc_temp?range=7d")
    assert res.status_code == 200
    bucket = (NOW - 3600) // 1800 * 1800
    assert res.json() == [[bucket, 41.0]]
    assert call(deps, "GET", "/history").json() == ["disk_temp:sda", "soc_temp"]
    assert call(deps, "GET", "/history/nessuna").json() == []


def test_finished_update_job_requests_refresh(deps: Deps, monkeypatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(loops, "request_refresh", lambda d: calls.append("x"))
    deps.background = True
    job = deps.jobs.start("apt_upgrade", {}, ["true"])
    app = create_app(deps)  # senza lifespan: nessun ciclo parte

    async def go() -> None:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://a") as c:
            assert (await c.get(f"/jobs/{job.id}")).json()["state"] == "ok"
            await c.get(f"/jobs/{job.id}")

    asyncio.run(go())
    assert calls == ["x"]


def test_reconcile_closes_jobs_and_reverts_overdue_firewall(deps: Deps, monkeypatch) -> None:
    monkeypatch.setattr(loops, "request_refresh", lambda d: None)  # nessun ricalcolo qui
    spec = {"op": "add", "action": "allow", "port": "8096", "source": "lan"}
    assert call(deps, "POST", "/actions/firewall/apply", json=spec).status_code == 200
    deps.clock = lambda: NOW + 200
    loops.reconcile(deps)
    assert call(deps, "GET", "/overview").json()["firewall"]["pending"] is None
    assert ["ufw", "reload"] in deps.runner.calls


def test_openapi_lists_routes(deps: Deps) -> None:
    schema = create_app(deps).openapi()
    assert "/actions/firewall/apply" in schema["paths"]
    assert "/actions/firewall/revert" in schema["paths"]
    assert "/actions/firewall/ack-error" in schema["paths"]
    assert "LastChange" in schema["components"]["schemas"]
    assert "RuleSpec" in schema["components"]["schemas"]
    assert "Overview" in schema["components"]["schemas"]


# --- socket --------------------------------------------------------------------------


def test_socket_created_with_group_perms(deps: Deps, tmp_path: Path) -> None:
    path = tmp_path / "agent.sock"
    old = os.umask(0o007)
    try:
        server, sock = make_server(create_app(deps), path)
    finally:
        os.umask(old)
    thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
    thread.start()
    try:
        for _ in range(100):
            if server.started:
                break
            time.sleep(0.05)
        assert server.started
        assert stat.S_ISSOCK(path.stat().st_mode)
        assert stat.S_IMODE(path.stat().st_mode) == 0o660
        with httpx.Client(transport=httpx.HTTPTransport(uds=str(path))) as c:
            assert c.get("http://agent/history").status_code == 200
    finally:
        server.should_exit = True
        thread.join(5)
        sock.close()


def test_daily_prune_removes_old_job_files(deps: Deps) -> None:
    old = NOW - 91 * 86400
    deps.clock = lambda: old
    deps.jobs._clock = lambda: old
    job = deps.jobs.start("apt_upgrade", {}, ["true"])
    assert deps.jobs.get(job.id).state == "ok"
    deps.clock = lambda: NOW
    loops.prune(deps)
    assert not list((deps.cfg.state_dir / "jobs").glob(f"{job.id}*"))


def test_update_all_touches_only_running_projects_with_updates(deps: Deps) -> None:
    deps.cache.images = [
        _image("lscr.io/linuxserver/emby:latest"),
        _image("filebrowser/filebrowser:latest"),  # progetto fermo apposta
        _image("louislam/dockge:latest", update=False),
        _image("ghcr.io/example/varda:latest"),  # escluso
    ]
    res = call(deps, "POST", "/actions/images-update", json={})
    assert res.status_code == 200
    start = next(c for c in deps.runner.calls if c[0] == "systemd-run")
    assert start[start.index("run-compose-update") + 1 :] == ["/home/pi/docker/emby"]
    audit = call(deps, "GET", "/audit?limit=1").json()[0]
    assert audit["params"] == {"project": None, "projects": ["emby"]}


def test_update_all_without_checked_images_is_409(deps: Deps) -> None:
    deps.cache.images = None
    res = call(deps, "POST", "/actions/images-update", json={})
    assert res.status_code == 409 and "immagini" in res.json()["detail"]
    deps.cache.images = Unavailable(error="registro giù")
    assert call(deps, "POST", "/actions/images-update", json={}).status_code == 409


def test_update_all_with_only_stopped_projects_is_404(deps: Deps) -> None:
    deps.cache.images = [_image("filebrowser/filebrowser:latest")]
    res = call(deps, "POST", "/actions/images-update", json={})
    assert res.status_code == 404
    assert not [c for c in deps.runner.calls if c[0] == "systemd-run"]


# Sulla Pi (13/12/2026): immagine aggiornata da un container poco dopo il riavvio
# dell'agente; il ricalcolo di fine job veniva saltato (ultimo ricalcolo < 120 s prima)
# e il container restava "aggiornabile" fino al giro successivo (6 h).
def _fake_refresh(calls: list[int], results: list[bool]):
    def fake(d: Deps) -> bool:
        calls.append(1)
        ok = results.pop(0) if results else True
        if ok:
            d.cache.dirty = False
        return ok

    return fake


def test_refresh_after_job_runs_even_right_after_another_refresh(deps: Deps, monkeypatch) -> None:
    calls: list[int] = []
    monkeypatch.setattr(loops, "refresh_updates", _fake_refresh(calls, []))
    deps.cache.last_started = time.monotonic()
    loops.request_refresh(deps)
    deadline = time.monotonic() + 5
    while not calls and time.monotonic() < deadline:
        time.sleep(0.01)
    assert calls


def test_refresh_after_job_waits_for_a_refresh_already_running(deps: Deps, monkeypatch) -> None:
    calls: list[int] = []
    # il primo tentativo trova un ricalcolo in corso (iniziato prima della fine del job)
    monkeypatch.setattr(loops, "refresh_updates", _fake_refresh(calls, [False, True]))
    deps.cache.dirty = True
    loops.drain_refresh(deps, sleep=lambda s: None)
    assert len(calls) == 2
    assert not deps.cache.dirty


def test_refresh_updates_clears_pending_request(deps: Deps) -> None:
    deps.cache.dirty = True
    assert loops.refresh_updates(deps)
    assert not deps.cache.dirty


# --- libreria ------------------------------------------------------------------------


def test_library_route_fake_deps(deps: Deps):
    res = call(deps, "GET", "/library")
    assert res.status_code == 200
    body = res.json()
    assert set(body) == {"sections", "space", "computed_at", "refreshing", "errors"}
    assert len(body["sections"]["film"]) == 3
    assert any(i["seasons"] for i in body["sections"]["serie"])
    assert body["errors"] == {} and body["refreshing"] is False
    assert body["space"]["total_bytes"] == 4_000_000_000_000 // 4096 * 4096


SERIES_HASH = "b" * 40  # torrent finto con content_path /tv/Serie prima


def test_library_preview_route(deps: Deps):
    body = {"section": "serie", "name": "Serie prima", "season": "Season 1"}
    res = call(deps, "POST", "/actions/library/preview", json=body)
    assert res.status_code == 200
    got = res.json()
    assert got["section"] == "serie" and got["season"] == "Season 1"
    assert got["size_bytes"] > 0
    assert got["torrents"] == [{"hash": SERIES_HASH, "name": "Serie completa", "covers_more": True}]
    assert call(deps, "GET", "/audit").json() == []  # lettura: nessuna voce di registro


@pytest.mark.parametrize(
    "body",
    [
        {"section": "../film", "name": "x"},
        {"section": "film", "name": "x", "path": "/etc"},
        {"section": "film"},
    ],
)
def test_library_preview_validation_is_400(deps: Deps, body: dict):
    res = call(deps, "POST", "/actions/library/preview", json=body)
    assert res.status_code == 400 and res.json()["detail"].startswith("richiesta non valida")


def test_library_preview_qbit_down_is_502(deps: Deps):
    deps.qbit_factory = failing_qbit
    body = {"section": "film", "name": "Film uno (2019)"}
    res = call(deps, "POST", "/actions/library/preview", json=body)
    assert res.status_code == 502
    assert res.json() == {"detail": "qBittorrent non raggiungibile"}


def test_library_delete_route_removes_and_refreshes(deps: Deps):
    scanned = threading.Event()
    real_scan = deps.library_scan

    def scan(cfg, statvfs, is_mount):
        lib = real_scan(cfg, statvfs, is_mount)
        scanned.set()
        return lib

    deps.library_scan = scan
    series = deps.cfg.library["serie"].path / "Serie prima"
    body = {"section": "serie", "name": "Serie prima", "torrents": [SERIES_HASH]}
    res = call(deps, "POST", "/actions/library/delete", json=body)
    assert res.status_code == 200 and res.json()["ok"] is True
    assert not series.exists()
    assert scanned.wait(5)  # ricalcolo forzato in un thread
    entry = call(deps, "GET", "/audit").json()[0]
    assert entry["action"] == "library_delete" and entry["outcome"] == "ok"
    assert entry["params"]["torrents"] == [SERIES_HASH]
    names = [t["name"] for t in call(deps, "GET", "/overview").json()["downloads"]]
    assert "Serie completa" not in names  # il qBittorrent finto ha tolto il torrent


def test_library_delete_during_scan_does_not_keep_deleted_item(deps: Deps):
    """Una cancellazione durante una scansione in corso: quella scansione ha letto il
    disco prima e non vale come dato fresco; la GET successiva ricalcola."""
    real_scan = deps.library_scan
    started, gate = threading.Event(), threading.Event()
    blocked: list[int] = []

    def scan(cfg, statvfs, is_mount):
        lib = real_scan(cfg, statvfs, is_mount)
        if not blocked:
            blocked.append(1)
            started.set()
            assert gate.wait(10)
        return lib

    deps.library_scan = scan
    threading.Thread(target=lambda: deps.library(force=True), daemon=True).start()
    assert started.wait(5)
    running = deps.library_cache.done
    assert running is not None
    body = {"section": "serie", "name": "Serie prima", "torrents": [SERIES_HASH]}
    assert call(deps, "POST", "/actions/library/delete", json=body).status_code == 200
    gate.set()
    assert running.wait(5)  # la scansione partita prima della cancellazione è finita
    names = [i["name"] for i in call(deps, "GET", "/library").json()["sections"]["serie"]]
    assert "Serie prima" not in names


def test_library_delete_forgets_probes_of_deleted_folder(deps: Deps):
    root = deps.cfg.library["serie"].path
    sibling = root / "Serie prima 2" / "Season 1" / "Serie prima 2 S01E01.mkv"
    probe = next(r.probe for r in deps.db.list_probes() if "Serie prima" in r.path)
    deps.db.put_probe(str(sibling), 1, 4 * 10**9, probe)  # nome con lo stesso prefisso
    titles = {g["title"] for g in call(deps, "GET", "/library/recode").json()["groups"]}
    assert {"Serie prima", "Serie prima 2"} <= titles
    body = {"section": "serie", "name": "Serie prima", "torrents": [SERIES_HASH]}
    assert call(deps, "POST", "/actions/library/delete", json=body).status_code == 200
    titles = {g["title"] for g in call(deps, "GET", "/library/recode").json()["groups"]}
    assert "Serie prima" not in titles and "Serie prima 2" in titles


def test_library_delete_changed_torrents_is_409(deps: Deps):
    body = {"section": "serie", "name": "Serie prima", "torrents": []}
    res = call(deps, "POST", "/actions/library/delete", json=body)
    assert res.status_code == 409
    assert res.json() == {"detail": "i torrent coinvolti sono cambiati: riapri la conferma"}
    assert (deps.cfg.library["serie"].path / "Serie prima").is_dir()


@pytest.mark.parametrize("torrents", [["all"], ["x" * 40], "b" * 40])
def test_library_delete_bad_hashes_is_400(deps: Deps, torrents):
    body = {"section": "serie", "name": "Serie prima", "torrents": torrents}
    res = call(deps, "POST", "/actions/library/delete", json=body)
    assert res.status_code == 400
    assert (deps.cfg.library["serie"].path / "Serie prima").is_dir()


def test_library_delete_without_credentials_is_503(deps: Deps):
    deps.qbit_factory = None
    body = {"section": "film", "name": "Film uno (2019)", "torrents": []}
    res = call(deps, "POST", "/actions/library/delete", json=body)
    assert res.status_code == 503
    assert res.json() == {"detail": "credenziali qBittorrent mancanti"}
    assert (deps.cfg.library["film"].path / "Film uno (2019)").is_dir()


def test_library_delete_section_without_category_skips_qbit(deps: Deps):
    from varda_azioni.config import LibrarySection

    root = deps.cfg.library["film"].path.parent / "altro"
    (root / "X").mkdir(parents=True)
    library = {**deps.cfg.library, "altro": LibrarySection(path=root)}
    deps.cfg = deps.cfg.model_copy(update={"library": library})
    deps.qbit_factory = None  # se servisse qBittorrent sarebbe 503
    res = call(deps, "POST", "/actions/library/delete",
               json={"section": "altro", "name": "X", "torrents": []})  # fmt: skip
    assert res.status_code == 200 and not (root / "X").exists()


# --- ricodifica ------------------------------------------------------------------------


def test_recode_route_fake_deps(deps: Deps):
    res = call(deps, "GET", "/library/recode")
    assert res.status_code == 200
    body = res.json()
    assert set(body) == {"groups", "total_saving_bytes", "scan"}
    assert set(body["scan"]) == {"running", "done", "total", "finished_at"}
    assert body["scan"]["running"] is False
    groups = body["groups"]
    assert len(groups) == 3
    assert groups[-1]["saving_bytes"] is None  # senza stima in fondo
    savings = [g["saving_bytes"] for g in groups[:-1]]
    assert savings == sorted(savings, reverse=True) and all(s > 0 for s in savings)
    assert body["total_saving_bytes"] == sum(savings)
    assert set(groups[0]) == {
        "section", "title", "season", "size_bytes", "after_bytes", "saving_bytes", "files",
    }  # fmt: skip
    assert set(groups[0]["files"][0]) == {
        "name", "codec", "width", "height", "video_mbps", "size_bytes", "after_bytes",
        "saving_bytes",
    }  # fmt: skip


def test_route_never_runs_ffprobe(deps: Deps):
    deps.runner = RecordingRunner(deps.runner)
    assert call(deps, "GET", "/library/recode").status_code == 200
    assert not [c for c in deps.runner.calls if "ffprobe" in c]
    assert deps.runner.calls == []  # nessun comando nella richiesta


def test_recode_route_reports_running_scan(deps: Deps):
    deps.recode.running, deps.recode.done, deps.recode.total = True, 4, 9
    scan = call(deps, "GET", "/library/recode").json()["scan"]
    assert scan == {"running": True, "done": 4, "total": 9, "finished_at": None}


class RecordingRunner:
    def __init__(self, inner):
        self.inner, self.calls = inner, []

    def run(self, argv, timeout=30):
        self.calls.append(list(argv))
        return self.inner.run(argv, timeout)
