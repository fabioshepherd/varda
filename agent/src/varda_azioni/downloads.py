import json
import logging
import posixpath
import re
import time
from typing import Literal
from urllib.parse import unquote

import httpx
from pydantic import BaseModel, Field, field_validator

from varda_azioni.config import CATEGORY_KEY_PATTERN, Config
from varda_azioni.runner import Runner

logger = logging.getLogger(__name__)

TIMEOUT_S = 5.0
MAX_MAGNET_LEN = 8192
ETA_INFINITE = 8640000  # valore di qBittorrent per "nessuna stima"
ERROR_STATES = {"error", "missingFiles"}
STALLED_STATES = {"stalledDL", "metaDL"}

_PRINTABLE_RE = re.compile(r"[\x21-\x7e]+")
_BTIH_RE = re.compile(r"^urn:btih:(?:[0-9a-fA-F]{40}|[A-Za-z2-7]{32})$")
_BTMH_RE = re.compile(r"^urn:btmh:1220[0-9a-fA-F]{64}$")
# `hash` di torrents/info: SHA-1 (v1) o SHA-256 troncato (v2), sempre 40 cifre esadecimali
TORRENT_HASH_PATTERN = r"^[0-9a-fA-F]{40}$"
_TORRENT_HASH_RE = re.compile(TORRENT_HASH_PATTERN)


class QbitAuthError(Exception):
    """qBittorrent ha rifiutato le credenziali."""


class QbitRejected(Exception):
    """qBittorrent ha risposto ma non ha aggiunto il torrent (non valido o già presente)."""


# 4.x: 200 con "Fails."; versioni più nuove: 409 (nessun torrent aggiunto), 415 (non valido)
_ADD_REJECTED_STATUS = {409, 415}


class Torrent(BaseModel):
    hash: str
    name: str
    category: str
    progress: float
    dlspeed: int
    upspeed: int
    state: str
    eta_s: int | None
    problem: Literal["errore", "bloccato"] | None


class TorrentLocation(BaseModel):
    """Dove qBittorrent tiene i file di un torrent (percorso nel container)."""

    hash: str
    name: str
    content_path: str


class MagnetRequest(BaseModel):
    uri: str
    # forma qui; l'appartenenza a `cfg.qbit_categories` la controlla `actions.add_magnet`
    kind: str = Field(pattern=CATEGORY_KEY_PATTERN)

    @field_validator("uri")
    @classmethod
    def _check_uri(cls, uri: str) -> str:
        if len(uri) > MAX_MAGNET_LEN:
            raise ValueError("magnet troppo lungo")
        # qBittorrent separa `urls` sulle nuove righe: niente spazi, controlli o non-ASCII
        if not _PRINTABLE_RE.fullmatch(uri):
            raise ValueError("magnet con caratteri non ammessi")
        if not uri.startswith("magnet:?"):
            raise ValueError("non è un magnet link")
        xts: list[str] = []
        for pair in uri[len("magnet:?") :].split("&"):
            key, _, value = pair.partition("=")
            decoded = unquote(value)
            if any(ord(c) < 0x20 or ord(c) == 0x7F for c in decoded):
                raise ValueError("magnet con caratteri di controllo")
            if key == "xt":
                xts.append(decoded)
        if not xts or not all(_BTIH_RE.fullmatch(x) or _BTMH_RE.fullmatch(x) for x in xts):
            raise ValueError("magnet senza hash valido (xt=urn:btih: o urn:btmh:)")
        return uri


def _problem(
    state: str, last_activity: int, now: int, stalled_hours: int
) -> Literal["errore", "bloccato"] | None:
    if state in ERROR_STATES:
        return "errore"
    if state in STALLED_STATES and now - last_activity > stalled_hours * 3600:
        return "bloccato"
    return None


class QbitClient:
    """Client sincrono per la WebUI API v2; login pigro, un nuovo login su 403."""

    def __init__(
        self,
        base_url: str,
        user: str,
        password: str,
        transport: httpx.BaseTransport | None = None,
    ):
        self._user = user
        self._password = password
        self._logged_in = False
        self._http = httpx.Client(
            base_url=base_url.rstrip("/"),
            headers={"Referer": base_url.rstrip("/")},  # protezione CSRF di qBittorrent
            timeout=TIMEOUT_S,
            transport=transport,
        )

    def close(self) -> None:
        self._http.close()

    def _login(self) -> None:
        res = self._http.post(
            "/api/v2/auth/login", data={"username": self._user, "password": self._password}
        )
        # 4.x: 200 "Ok." / 200 "Fails."; 5.x: 204 senza corpo se riesce.
        # 401 = credenziali errate, 403 = indirizzo bloccato dopo troppi tentativi.
        if res.status_code in (401, 403):
            raise QbitAuthError(f"login a qBittorrent rifiutato (HTTP {res.status_code})")
        res.raise_for_status()
        if res.status_code != 204 and res.text.strip() != "Ok.":
            raise QbitAuthError("login a qBittorrent rifiutato")
        self._logged_in = True

    def _request(self, method: str, path: str, **kwargs) -> httpx.Response:
        if not self._logged_in:
            self._login()
        res = self._http.request(method, path, **kwargs)
        if res.status_code == 403:
            self._login()
            res = self._http.request(method, path, **kwargs)
        res.raise_for_status()
        return res

    def torrents(self, now: int | None = None, stalled_hours: int = 6) -> list[Torrent]:
        now = int(time.time()) if now is None else now
        data = self._request("GET", "/api/v2/torrents/info").json()
        if not isinstance(data, list):
            raise RuntimeError("risposta di qBittorrent inattesa: torrents/info non è una lista")
        out: list[Torrent] = []
        for item in data:
            try:
                out.append(_parse_torrent(item, now, stalled_hours))
            except (ValueError, KeyError, TypeError) as e:
                logger.warning("torrent ignorato (%s): %.200s", e, item)
        return out

    def locations(self) -> list[TorrentLocation]:
        """Percorso dei file di ogni torrent. Una riga illeggibile fa fallire tutto
        (`RuntimeError`): saltarla farebbe cancellare una cartella ancora condivisa."""
        data = self._request("GET", "/api/v2/torrents/info").json()
        if not isinstance(data, list):
            raise RuntimeError("risposta di qBittorrent inattesa: torrents/info non è una lista")
        out: list[TorrentLocation] = []
        for item in data:
            if not isinstance(item, dict) or not all(
                isinstance(item.get(k), str) for k in ("hash", "name", "content_path")
            ):
                raise RuntimeError("risposta di qBittorrent inattesa: torrent senza content_path")
            out.append(
                TorrentLocation(
                    hash=item["hash"], name=item["name"], content_path=item["content_path"]
                )
            )
        return out

    def delete_torrents(self, hashes: list[str]) -> None:
        """Toglie i torrent senza i file (`deleteFiles=false`). Solo hash di 40 cifre
        esadecimali: mai `all` né separatori; elenco vuoto → nessuna richiesta."""
        if not hashes:
            return
        if not all(_TORRENT_HASH_RE.fullmatch(h) for h in hashes):
            raise ValueError("hash di torrent non valido")
        self._request(
            "POST",
            "/api/v2/torrents/delete",
            data={"hashes": "|".join(hashes), "deleteFiles": "false"},
        )
        logger.info("%d torrent tolti da qBittorrent (file lasciati)", len(hashes))

    def add_magnet(self, uri: str, category: str) -> None:
        # multipart come da WebUI API; l'URI non viene mai scritto nei log
        fields = {"urls": (None, uri), "category": (None, category), "autoTMM": (None, "true")}
        try:
            res = self._request("POST", "/api/v2/torrents/add", files=fields)
        except httpx.HTTPStatusError as e:
            if e.response.status_code in _ADD_REJECTED_STATUS:
                raise QbitRejected(f"risposta {e.response.status_code}") from e
            raise
        if res.text.strip() == "Fails.":
            raise QbitRejected("risposta Fails.")
        logger.info("magnet aggiunto in categoria %s", category)

    def categories(self) -> dict[str, str]:
        data = self._request("GET", "/api/v2/torrents/categories").json()
        return {name: str(info.get("savePath", "")) for name, info in data.items()}

    def preferences(self) -> dict:
        return self._request("GET", "/api/v2/app/preferences").json()

    def ensure_setup(self, cfg: Config) -> list[str]:
        changes: list[str] = []
        existing = self.categories()
        for name, path in cfg.qbit_categories.items():
            if name not in existing:
                self._request(
                    "POST",
                    "/api/v2/torrents/createCategory",
                    data={"category": name, "savePath": path},
                )
                changes.append(f"categoria '{name}' creata")
        # una categoria esistente con percorso diverso non si tocca (auto-TMM sposterebbe i file)
        wanted = _wanted_prefs(cfg)
        prefs = self.preferences()
        diff = {k: v for k, v in wanted.items() if prefs.get(k) != v}
        if diff:
            self._request("POST", "/api/v2/app/setPreferences", data={"json": json.dumps(diff)})
            changes.append("impostazioni aggiornate: " + ", ".join(sorted(diff)))
        return changes


def _wanted_prefs(cfg: Config) -> dict:
    return {
        "temp_path_enabled": True,
        "temp_path": cfg.qbit_temp_path,
        "auto_tmm_enabled": True,
    }


def _parse_torrent(item, now: int, stalled_hours: int) -> Torrent:
    if not isinstance(item, dict):
        raise ValueError("la riga non è un oggetto JSON")
    state = item["state"]
    eta = item.get("eta")
    return Torrent(
        hash=item["hash"],
        name=item["name"],
        category=item.get("category", ""),
        progress=item["progress"],
        dlspeed=item["dlspeed"],
        upspeed=item["upspeed"],
        state=state,
        eta_s=None if eta is None or eta >= ETA_INFINITE else eta,
        problem=_problem(state, int(item.get("last_activity", now)), now, stalled_hours),
    )


def setup_problems(client: QbitClient, cfg: Config) -> list[str]:
    """Confronta la configurazione di qBittorrent con quella attesa, senza modificarla."""
    problems: list[str] = []
    existing = client.categories()
    for name, path in cfg.qbit_categories.items():
        if name not in existing:
            problems.append(f"categoria '{name}' assente")
        elif existing[name] != path:
            problems.append(
                f"categoria '{name}' con percorso '{existing[name]}' invece di '{path}'"
            )
    prefs = client.preferences()
    if not prefs.get("temp_path_enabled"):
        problems.append("cartella temporanea non attiva")
    elif prefs.get("temp_path") != cfg.qbit_temp_path:
        problems.append(
            f"cartella temporanea '{prefs.get('temp_path')}' invece di '{cfg.qbit_temp_path}'"
        )
    if not prefs.get("auto_tmm_enabled"):
        problems.append("gestione automatica dei torrent non attiva")
    return problems


# --- mount del container di qBittorrent ----------------------------------------------


def qbit_inspect_argv(container: str) -> list[str]:
    """argv fisso; il nome è validato da `Config.qbit_container` (regex dei container)."""
    return ["docker", "inspect", "--type", "container", "--format", "{{json .Mounts}}", container]


def _under(path: str, mount: str) -> bool:
    return mount == "/" or path == mount or path.startswith(mount + "/")


def missing_mounts(runner: Runner, cfg: Config) -> list[str]:
    """Cartelle delle categorie e cartella temporanea che non stanno su un mount del
    container: qBittorrent ci scriverebbe dentro il container e i file si perderebbero.
    Container assente o Docker non raggiungibile → eccezione (diventa `Unavailable`)."""
    res = runner.run(qbit_inspect_argv(cfg.qbit_container))
    if res.returncode != 0:
        if "No such container" in res.stderr:
            raise RuntimeError(f"container {cfg.qbit_container} non trovato")
        raise RuntimeError(f"docker inspect fallito: {res.stderr.strip()[:200]}")
    try:
        data = json.loads(res.stdout)
        if not isinstance(data, list):
            raise TypeError("non è una lista")
        dests = [posixpath.normpath(str(m["Destination"])) for m in data]
    except (ValueError, KeyError, TypeError) as e:
        raise RuntimeError(f"risposta di docker inspect inattesa: {e}") from e
    wanted = [*cfg.qbit_categories.values(), cfg.qbit_temp_path]
    missing: list[str] = []
    for raw in wanted:
        path = posixpath.normpath(raw)
        if not any(_under(path, d) for d in dests) and path not in missing:
            missing.append(path)
    return missing
