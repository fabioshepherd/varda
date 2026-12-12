"""Storico campioni, registro azioni e IP visti (SQLite, modalità WAL)."""

import json
import sqlite3
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import get_args

from pokedex_azioni.models import AuditEntry, Outcome

LOG_MAX_BYTES = 64 * 1024
DAY_S = 86400
_OUTCOMES = frozenset(get_args(Outcome))

_SCHEMA = """
CREATE TABLE IF NOT EXISTS samples (
    metric TEXT NOT NULL,
    ts INTEGER NOT NULL,
    value REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_samples_metric_ts ON samples (metric, ts);
CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    action TEXT NOT NULL,
    params TEXT NOT NULL,
    outcome TEXT NOT NULL,
    log TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS seen_ips (
    ip TEXT PRIMARY KEY,
    first_seen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def truncate_log(log: str, limit: int = LOG_MAX_BYTES) -> str:
    data = log.encode("utf-8")
    if len(data) <= limit:
        return log
    return data[:limit].decode("utf-8", errors="ignore")


class Db:
    def __init__(self, path: Path, clock: Callable[[], int] = lambda: int(time.time())) -> None:
        self._path = Path(path)
        self._clock = clock
        self._path.parent.mkdir(parents=True, exist_ok=True)
        with self._conn() as con:
            con.execute("PRAGMA journal_mode=WAL")
            con.executescript(_SCHEMA)

    @contextmanager
    def _conn(self) -> Iterator[sqlite3.Connection]:
        con = sqlite3.connect(self._path, timeout=10)
        try:
            with con:
                yield con
        finally:
            con.close()

    def add_sample(self, metric: str, ts: int, value: float) -> None:
        with self._conn() as con:
            con.execute(
                "INSERT INTO samples (metric, ts, value) VALUES (?, ?, ?)",
                (metric, ts, value),
            )

    def add_samples(self, metric: str, rows: list[tuple[int, float]]) -> None:
        """Molti campioni in una sola transazione (dati dimostrativi dell'agente finto)."""
        with self._conn() as con:
            con.executemany(
                "INSERT INTO samples (metric, ts, value) VALUES (?, ?, ?)",
                [(metric, ts, value) for ts, value in rows],
            )

    def series(self, metric: str, since: int, until: int, bucket_s: int) -> list[tuple[int, float]]:
        with self._conn() as con:
            rows = con.execute(
                "SELECT (ts / ?) * ? AS b, AVG(value) FROM samples "
                "WHERE metric = ? AND ts >= ? AND ts <= ? GROUP BY b ORDER BY b",
                (bucket_s, bucket_s, metric, since, until),
            ).fetchall()
        return [(int(b), float(v)) for b, v in rows]

    def metrics(self) -> list[str]:
        with self._conn() as con:
            rows = con.execute("SELECT DISTINCT metric FROM samples ORDER BY metric").fetchall()
        return [r[0] for r in rows]

    def audit(self, action: str, params: dict, outcome: Outcome, log: str = "") -> int:
        with self._conn() as con:
            cur = con.execute(
                "INSERT INTO audit (ts, action, params, outcome, log) VALUES (?, ?, ?, ?, ?)",
                (
                    self._clock(),
                    action,
                    json.dumps(params),
                    outcome,
                    truncate_log(log),
                ),
            )
            return int(cur.lastrowid or 0)

    def update_audit(self, id: int, outcome: Outcome, log: str) -> None:
        if outcome not in _OUTCOMES:
            raise ValueError(f"esito non valido: {outcome!r}")
        with self._conn() as con:
            con.execute(
                "UPDATE audit SET outcome = ?, log = ? WHERE id = ?",
                (outcome, truncate_log(log), id),
            )

    def audit_list(self, limit: int = 100) -> list[AuditEntry]:
        with self._conn() as con:
            rows = con.execute(
                "SELECT id, ts, action, params, outcome, log FROM audit ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [
            AuditEntry(
                id=r[0],
                ts=r[1],
                action=r[2],
                params=json.loads(r[3]),
                outcome=r[4],
                log=r[5],
            )
            for r in rows
        ]

    def seen_ip(self, ip: str) -> bool:
        with self._conn() as con:
            cur = con.execute(
                "INSERT OR IGNORE INTO seen_ips (ip, first_seen) VALUES (?, ?)",
                (ip, self._clock()),
            )
            return cur.rowcount == 0

    def ips_initialised(self) -> bool:
        with self._conn() as con:
            row = con.execute("SELECT 1 FROM meta WHERE key = 'ips_initialised'").fetchone()
            return row is not None

    def mark_ips_initialised(self) -> None:
        with self._conn() as con:
            con.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('ips_initialised', '1')")

    def prune(self, now: int, retention_days: int) -> int:
        cutoff = now - retention_days * DAY_S
        with self._conn() as con:
            a = con.execute("DELETE FROM samples WHERE ts < ?", (cutoff,)).rowcount
            b = con.execute("DELETE FROM audit WHERE ts < ?", (cutoff,)).rowcount
        return a + b
