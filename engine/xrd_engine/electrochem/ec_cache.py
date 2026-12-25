"""Disposable local electrochemistry cache. Only content, never file names or fits, owns Tier 1."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import sqlite3
import threading
import time
import zlib
from contextlib import contextmanager
from pathlib import Path

from .cex_native import CYCLE_COLUMNS, STEP_COLUMNS, CexFile
from .cex_protocol import (
    _read_light_cycles,
    _read_light_steps,
    analyze_protocol_from_data,
    build_procedure_from_data,
)

CACHE_DB_FILENAME = "ec_cache.db"
CACHE_DB_VERSION = 1
CEX_TIER1_SCHEMA_VER = 1
CHI_TIER1_SCHEMA_VER = 1
MAX_CACHE_ENTRIES = 5000
MAX_CACHE_BYTES = 200 * 1024 * 1024
CACHE_TTL_DAYS = 90
HIT_UPDATE_INTERVAL_S = 3600
LAZY_V50_CYCLE_THRESHOLD = 1000

_SCHEMA = """
CREATE TABLE ec_file_index (
    path_key TEXT PRIMARY KEY, size_bytes INTEGER NOT NULL, mtime_ns INTEGER NOT NULL,
    quick_fp TEXT NOT NULL, content_sha256 TEXT NOT NULL, kind TEXT NOT NULL, last_hit_at REAL NOT NULL
);
CREATE INDEX idx_ec_file_index_hit ON ec_file_index(last_hit_at);
CREATE INDEX idx_ec_file_index_sha ON ec_file_index(content_sha256, kind);
CREATE TABLE ec_tier1_cache (
    content_sha256 TEXT NOT NULL, kind TEXT NOT NULL, schema_ver INTEGER NOT NULL,
    codec TEXT NOT NULL, raw_bytes INTEGER NOT NULL, stored_bytes INTEGER NOT NULL,
    payload BLOB NOT NULL, created_at REAL NOT NULL, last_hit_at REAL NOT NULL,
    PRIMARY KEY (content_sha256, kind, schema_ver)
);
CREATE INDEX idx_ec_tier1_hit ON ec_tier1_cache(last_hit_at);
"""
# Separately encoded to avoid inflating the time plots for every overview cache hit.
_DISPLAY_SCHEMA = """
CREATE TABLE IF NOT EXISTS ec_cex_display (
    digest TEXT PRIMARY KEY, payload BLOB NOT NULL
);
CREATE TRIGGER IF NOT EXISTS ec_display_cleanup AFTER DELETE ON ec_tier1_cache WHEN OLD.kind='cex'
BEGIN DELETE FROM ec_cex_display WHERE digest=OLD.content_sha256; END;
"""
# Lightweight inbox/ledger summary cached alongside Tier 1 without bumping CEX_TIER1_SCHEMA_VER.
_SUMMARY_SCHEMA = """
CREATE TABLE IF NOT EXISTS ec_tier1_summary (
    content_sha256 TEXT NOT NULL,
    kind TEXT NOT NULL,
    schema_ver INTEGER NOT NULL,
    summary_json TEXT NOT NULL,
    updated_at REAL NOT NULL,
    PRIMARY KEY (content_sha256, kind)
);
CREATE TRIGGER IF NOT EXISTS ec_summary_cleanup AFTER DELETE ON ec_tier1_cache
BEGIN DELETE FROM ec_tier1_summary WHERE content_sha256=OLD.content_sha256 AND kind=OLD.kind; END;
"""
_KEY = "content_sha256=? AND kind=? AND schema_ver=?"
_LOG = logging.getLogger(__name__)


def normalize_path_key(path: Path | str) -> str:
    return os.path.normcase(os.path.abspath(path)).replace("\\", "/")


def quick_fingerprint(path: Path, st: os.stat_result) -> str:
    with path.open("rb") as src:
        head = src.read(64)
        src.seek(max(0, st.st_size - 4096))
        return hashlib.blake2b(head + src.read(4096), digest_size=16).hexdigest()


def schema_version(kind: str) -> int:
    return CEX_TIER1_SCHEMA_VER if kind == "cex" else CHI_TIER1_SCHEMA_VER


def _encode(data: dict) -> tuple:
    raw = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
    blob = zlib.compress(raw, 6)
    return "zlib", len(raw), len(blob), blob


class EcDiskCache:
    """One WAL connection per thread. Never hold a write lock during CEX extraction."""

    def __init__(self, cache_dir: Path):
        cache_dir.mkdir(parents=True, exist_ok=True)
        self.path = cache_dir / CACHE_DB_FILENAME
        self._local = threading.local()
        self._connections = []
        try:
            self._initialize()
        except sqlite3.DatabaseError as exc:
            self.close()
            # A busy writer or transient I/O failure is not evidence of corruption.
            if isinstance(exc, sqlite3.OperationalError):
                raise
            _LOG.warning("Rebuilding electrochemistry cache: %s", exc)
            for suffix in ("", "-wal", "-shm"):
                Path(str(self.path) + suffix).unlink(missing_ok=True)
            self._initialize()

    def _connection(self) -> sqlite3.Connection:
        if not hasattr(self._local, "conn"):
            # Each thread uses only its own connection. Engine.close closes all after workers stop.
            conn = sqlite3.connect(self.path, timeout=10.0, isolation_level=None, check_same_thread=False)
            self._connections.append(conn)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
            self._local.conn = conn
        return self._local.conn

    def _initialize(self) -> None:
        conn = self._connection()
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if version == 0 and not tables:
            conn.executescript(f"BEGIN IMMEDIATE;{_SCHEMA}PRAGMA user_version={CACHE_DB_VERSION};COMMIT;")
        elif version != CACHE_DB_VERSION or tables - {"ec_cex_display", "ec_tier1_summary"} != {"ec_file_index", "ec_tier1_cache"}:
            raise sqlite3.DatabaseError("incompatible cache schema")
        conn.executescript(_DISPLAY_SCHEMA)
        conn.executescript(_SUMMARY_SCHEMA)

    def has_tier1(self, digest: str, kind: str) -> bool:
        return self._connection().execute(
            f"SELECT 1 FROM ec_tier1_cache WHERE {_KEY}", (digest, kind, schema_version(kind)),
        ).fetchone() is not None

    def first_view(self, digest: str) -> dict | None:
        row = self._connection().execute(
            """SELECT d.payload FROM ec_cex_display d JOIN ec_tier1_cache t ON d.digest=t.content_sha256
               WHERE d.digest=? AND t.kind='cex' AND t.schema_ver=?""", (digest, CEX_TIER1_SCHEMA_VER),
        ).fetchone()
        if row:
            try:
                data = json.loads(zlib.decompress(row[0]))
                if data.get("version") == 1 and isinstance(data.get("series"), list) and isinstance(data.get("rows"), list):
                    return data
            except (zlib.error, ValueError, TypeError, AttributeError):
                pass
        return None

    def release_thread(self) -> None:
        conn = getattr(self._local, "conn", None)
        if conn is not None:
            self._connections.remove(conn)
            conn.close()
            del self._local.conn

    @contextmanager
    def _write(self):
        conn = self._connection()
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            yield conn

    def close(self) -> None:
        for conn in self._connections:
            conn.close()
        self._connections.clear()
        self._local = threading.local()

    def lookup_index(self, path_key: str, size_bytes: int, mtime_ns: int, quick_fp: str) -> dict | None:
        row = self._connection().execute(
            "SELECT * FROM ec_file_index WHERE path_key=? AND size_bytes=? AND mtime_ns=? AND quick_fp=?",
            (path_key, size_bytes, mtime_ns, quick_fp),
        ).fetchone()
        return dict(row) if row else None

    def existing_tier1_keys(self, keys: list[tuple[str, str]]) -> set[tuple[str, str]]:
        """Batch-check which (content_sha256, kind) pairs currently exist in ec_tier1_cache."""
        if not keys:
            return set()
        wanted = {(sha, kind) for sha, kind in keys if sha and kind}
        if not wanted:
            return set()
        unique_shas = list({sha for sha, _ in wanted})
        conn = self._connection()
        found: set[tuple[str, str]] = set()
        chunk_size = 400
        for i in range(0, len(unique_shas), chunk_size):
            chunk = unique_shas[i : i + chunk_size]
            placeholders = ",".join("?" for _ in chunk)
            rows = conn.execute(
                f"SELECT content_sha256, kind, schema_ver FROM ec_tier1_cache "
                f"WHERE content_sha256 IN ({placeholders})",
                tuple(chunk),
            ).fetchall()
            for row in rows:
                pair = (row["content_sha256"], row["kind"])
                if pair in wanted and int(row["schema_ver"]) == schema_version(row["kind"]):
                    found.add(pair)
        return found

    def get_tier1(self, content_sha256: str, kind: str, schema_ver: int | None = None,
                  *, read_only: bool = False) -> dict | None:
        key = (content_sha256, kind, schema_version(kind) if schema_ver is None else schema_ver)
        row = self._connection().execute(f"SELECT * FROM ec_tier1_cache WHERE {_KEY}", key).fetchone()
        if row is None:
            return None
        try:
            raw = zlib.decompress(row["payload"])
            data = json.loads(raw)
            if row["codec"] != "zlib" or len(raw) != row["raw_bytes"] or not isinstance(data, dict):
                raise ValueError("invalid payload")
            if kind == "cex":
                if data.get("v") != key[2] or not _CEX_FIELDS.issubset(data):
                    raise ValueError("invalid CEX schema")
                cycles = data["cycles"]
                count = data["counts"]["cycles"]
                columns = [*_CYCLE_KEYS.values(), "stepSpans", "disStepSpans"]
                if cycles["v50Mode"] == "all":
                    columns.extend(["v50", "v50Err"])
                elif cycles["v50Mode"] != "lazy" or not isinstance(cycles["v50"], dict) or not isinstance(cycles["v50Err"], dict):
                    raise ValueError("invalid V50 data")
                if any(len(cycles[name]) != count for name in columns) or len(data["lightSteps"]) != data["counts"]["steps"]:
                    raise ValueError("invalid CEX dimensions")
            elif "pointCount" not in data:
                raise ValueError("invalid CHI schema")
            return data
        except (zlib.error, ValueError, TypeError, KeyError):
            if read_only:
                return None
            with self._write() as conn:
                conn.execute(f"DELETE FROM ec_tier1_cache WHERE {_KEY} AND payload=?", (*key, row["payload"]))
            return None

    def get_summary(self, content_sha256: str, kind: str) -> dict | None:
        return self.get_summary_batch([(content_sha256, kind)]).get((content_sha256, kind))

    def get_summary_batch(self, keys: list[tuple[str, str]]) -> dict[tuple[str, str], dict]:
        if not keys:
            return {}
        wanted = {(sha, kind) for sha, kind in keys if sha and kind}
        if not wanted:
            return {}
        unique_shas = list({sha for sha, _ in wanted})
        conn = self._connection()
        result: dict[tuple[str, str], dict] = {}
        chunk_size = 400
        for i in range(0, len(unique_shas), chunk_size):
            chunk = unique_shas[i : i + chunk_size]
            placeholders = ",".join("?" for _ in chunk)
            rows = conn.execute(
                f"SELECT content_sha256, kind, schema_ver, summary_json FROM ec_tier1_summary "
                f"WHERE content_sha256 IN ({placeholders})",
                tuple(chunk),
            ).fetchall()
            for row in rows:
                pair = (row["content_sha256"], row["kind"])
                if pair not in wanted or int(row["schema_ver"]) != schema_version(row["kind"]):
                    continue
                try:
                    data = json.loads(row["summary_json"])
                except (ValueError, TypeError):
                    continue
                if isinstance(data, dict):
                    result[pair] = data
        return result

    def put_summary(self, content_sha256: str, kind: str, summary: dict) -> None:
        if not content_sha256 or not kind or not isinstance(summary, dict):
            return
        self.put_summary_batch([(content_sha256, kind, summary)])

    def put_summary_batch(self, rows: list[tuple[str, str, dict]]) -> None:
        if not rows:
            return
        now = time.time()
        packed = []
        for sha, kind, summary in rows:
            if not sha or not kind or not isinstance(summary, dict):
                continue
            packed.append((
                sha,
                kind,
                schema_version(kind),
                json.dumps(summary, ensure_ascii=False, allow_nan=False, separators=(",", ":")),
                now,
            ))
        if not packed:
            return
        with self._write() as conn:
            conn.executemany(
                "INSERT OR REPLACE INTO ec_tier1_summary(content_sha256, kind, schema_ver, summary_json, updated_at) "
                "VALUES (?, ?, ?, ?, ?)",
                packed,
            )

    def put_batch(self, index_rows: list[tuple], tier1_rows: list[tuple], *,
                  v50_updates: dict[str, list[tuple]] | None = None,
                  displays: dict[str, bytes] | None = None,
                  summaries: list[tuple[str, str, dict]] | None = None) -> None:
        """Index rows omit last_hit_at. Content rows are (digest, kind, schema, data)."""
        if not index_rows and not tier1_rows and not v50_updates and not summaries:
            return
        now = time.time()
        packed = [(sha, kind, ver, *_encode(data), now, now) for sha, kind, ver, data in tier1_rows]
        with self._write() as conn:
            conn.executemany("INSERT OR REPLACE INTO ec_file_index VALUES(?,?,?,?,?,?,?)",
                             ((*row, now) for row in index_rows))
            if tier1_rows:
                # INSERT OR REPLACE does not fire AFTER DELETE triggers without recursive_triggers.
                conn.executemany(
                    "DELETE FROM ec_tier1_summary WHERE content_sha256=? AND kind=?",
                    ((sha, kind) for sha, kind, _, _ in tier1_rows),
                )
            conn.executemany("INSERT OR REPLACE INTO ec_tier1_cache VALUES(?,?,?,?,?,?,?,?,?)", packed)
            if summaries:
                conn.executemany(
                    "INSERT OR REPLACE INTO ec_tier1_summary(content_sha256, kind, schema_ver, summary_json, updated_at) "
                    "VALUES (?, ?, ?, ?, ?)",
                    (
                        (
                            sha,
                            kind,
                            schema_version(kind),
                            json.dumps(summary, ensure_ascii=False, allow_nan=False, separators=(",", ":")),
                            now,
                        )
                        for sha, kind, summary in summaries
                        if sha and kind and isinstance(summary, dict)
                    ),
                )
            if displays:
                conn.executemany("INSERT OR REPLACE INTO ec_cex_display VALUES(?, ?)", displays.items())
            for digest, updates in (v50_updates or {}).items():
                self._merge_v50(conn, digest, updates)
            count, size = conn.execute(
                """SELECT count(*), total(stored_bytes) + (SELECT total(length(payload)) FROM ec_cex_display)
                   FROM ec_tier1_cache""",
            ).fetchone()
            if count > MAX_CACHE_ENTRIES or size > MAX_CACHE_BYTES or conn.execute(
                "SELECT 1 FROM ec_file_index WHERE last_hit_at < ? LIMIT 1", (now - CACHE_TTL_DAYS * 86400,)
            ).fetchone():
                self._prune(conn, now)

    def touch_hits(self, index_keys, tier1_keys, now: float) -> None:
        # Filter before BEGIN IMMEDIATE so a warm scan remains read-only.
        conn = self._connection()
        cutoff = now - HIT_UPDATE_INTERVAL_S
        paths = [k for k in set(index_keys) if conn.execute(
            "SELECT 1 FROM ec_file_index WHERE path_key=? AND last_hit_at<?", (k, cutoff)
        ).fetchone()]
        contents = [k for k in set(tier1_keys) if conn.execute(
            f"SELECT 1 FROM ec_tier1_cache WHERE {_KEY} AND last_hit_at<?", (*k, cutoff)
        ).fetchone()]
        if paths or contents:
            with self._write() as conn:
                conn.executemany("UPDATE ec_file_index SET last_hit_at=? WHERE path_key=? AND last_hit_at<?",
                                 ((now, k, cutoff) for k in paths))
                conn.executemany(f"UPDATE ec_tier1_cache SET last_hit_at=? WHERE {_KEY} AND last_hit_at<?",
                                 ((now, *k, cutoff) for k in contents))

    def update_tier1_v50(self, content_sha256: str, cycle_idx: int, val, err) -> None:
        self.put_batch([], [], v50_updates={content_sha256: [(cycle_idx, val, err)]})

    @staticmethod
    def _merge_v50(conn, digest: str, updates: list[tuple]) -> None:
        # Merge once per file under the write lock to preserve concurrent backfills.
        key = (digest, "cex", CEX_TIER1_SCHEMA_VER)
        row = conn.execute(f"SELECT payload FROM ec_tier1_cache WHERE {_KEY}", key).fetchone()
        if row is None:
            return
        try:
            data = json.loads(zlib.decompress(row[0]))
            cycles = data["cycles"]
            if cycles["v50Mode"] != "lazy":
                return
            for i, val, err in updates:
                cycles["v50"][str(i)], cycles["v50Err"][str(i)] = val, err
        except (zlib.error, ValueError, KeyError, TypeError):
            conn.execute(f"DELETE FROM ec_tier1_cache WHERE {_KEY}", key)
            return
        conn.execute(f"UPDATE ec_tier1_cache SET codec=?,raw_bytes=?,stored_bytes=?,payload=? WHERE {_KEY}",
                     (*_encode(data), *key))

    def invalidate_path(self, path: Path | str) -> None:
        with self._write() as conn:
            conn.execute("DELETE FROM ec_file_index WHERE path_key=?", (normalize_path_key(path),))

    def prune(self) -> int:
        with self._write() as conn:
            return self._prune(conn, time.time())

    @staticmethod
    def _prune(conn, now: float) -> int:
        start = conn.total_changes
        conn.execute("DELETE FROM ec_file_index WHERE last_hit_at<?", (now - CACHE_TTL_DAYS * 86400,))
        conn.execute("""DELETE FROM ec_tier1_cache AS t WHERE schema_ver != CASE WHEN kind='cex' THEN ? ELSE ? END
                        OR NOT EXISTS (SELECT 1 FROM ec_file_index i WHERE i.content_sha256=t.content_sha256 AND i.kind=t.kind)""",
                     (CEX_TIER1_SCHEMA_VER, CHI_TIER1_SCHEMA_VER))
        conn.execute("""DELETE FROM ec_tier1_cache WHERE rowid IN (
            SELECT rowid FROM (SELECT rowid, row_number() OVER recent AS n,
                sum(stored_bytes + coalesce((SELECT length(payload) FROM ec_cex_display
                    WHERE digest=content_sha256 AND kind='cex'), 0)) OVER recent AS size FROM ec_tier1_cache
                WINDOW recent AS (ORDER BY last_hit_at DESC, rowid DESC)) WHERE n>? OR size>?
        )""", (MAX_CACHE_ENTRIES, MAX_CACHE_BYTES))
        conn.execute("""DELETE FROM ec_file_index AS i WHERE NOT EXISTS
            (SELECT 1 FROM ec_tier1_cache t WHERE i.content_sha256=t.content_sha256 AND i.kind=t.kind)""")
        conn.execute("""DELETE FROM ec_tier1_summary AS s WHERE NOT EXISTS
            (SELECT 1 FROM ec_tier1_cache t WHERE t.content_sha256=s.content_sha256 AND t.kind=s.kind AND t.schema_ver=s.schema_ver)""")
        return conn.total_changes - start


_CEX_FIELDS = {"counts", "massMg", "sessionInfo", "plannedProcedures", "testEvents", "lightSteps", "cycles"}
_CYCLE_KEYS = {col.code: name for name, col in CYCLE_COLUMNS.items() if name != "retention"}
_STEP_KEYS = {col.code: name for name, col in STEP_COLUMNS.items()}


class Tier1CexAdapter:
    """Read the same cycle/step columns as CexFile, without opening the SDK."""

    def __init__(self, tier1: dict):
        self.counts = tier1["counts"]
        self.mass_mg = tier1["massMg"]
        self.cycles = tier1["cycles"]
        self.steps = tier1["lightSteps"]

    def value(self, column, index: int):
        if column.code in _CYCLE_KEYS:
            return self.cycles[_CYCLE_KEYS[column.code]][index]
        return self.steps[index][_STEP_KEYS[column.code]]

    def cycle_span(self, index: int, level: str) -> tuple[int, int]:
        return tuple(self.cycles[{"discharge": "disStepSpans", "steps": "stepSpans"}[level]][index])

    def step_mode(self, index: int) -> int:
        return self.steps[index]["mode"]


def light_cycles_from_tier1(tier1: dict) -> list[dict]:
    return _read_light_cycles(Tier1CexAdapter(tier1))


def rate_rows_from_tier1(tier1: dict) -> list[dict]:
    from .cex_viewer import _cycle_rate_rows

    return _cycle_rate_rows(Tier1CexAdapter(tier1))


def step_current_ma(get_value) -> float | None:
    """Keep the SDK's short-circuit column reads and the same fallback for cached steps."""
    for key in ("startI", "endI"):
        value = get_value(key)
        if value is not None and abs(value) > 0:
            return abs(value)
    capacity, seconds = get_value("capacity"), get_value("seconds")
    if capacity is not None and abs(capacity) > 0 and seconds is not None and seconds > 0:
        return abs(capacity) * 3600.0 / seconds
    return None


def step_current_from_light_step(step: dict) -> float | None:
    return step_current_ma(step.get)


def build_procedure_from_tier1(tier1: dict) -> dict:
    return build_procedure_from_data(
        tier1["plannedProcedures"], tier1["testEvents"], tier1["lightSteps"],
        light_cycles_from_tier1(tier1), tier1["massMg"],
    )


def extract_cex_tier1(file: CexFile, *, session_info: dict | None = None, v50_fn=None,
                      cycle_limit: int = LAZY_V50_CYCLE_THRESHOLD) -> dict:
    if v50_fn is None:
        from .overview import compute_cycle_v50

        v50_fn = compute_cycle_v50
    info = session_info if session_info is not None else file.session_info()
    total = file.counts["cycles"]
    cycles = {name: [file.value(CYCLE_COLUMNS[name], i) for i in range(total)] for name in _CYCLE_KEYS.values()}
    cycles.update(count=total, stepSpans=[list(file.cycle_span(i, "steps")) for i in range(total)],
                  disStepSpans=[list(file.cycle_span(i, "discharge")) for i in range(total)])
    data = {
        "v": CEX_TIER1_SCHEMA_VER, "counts": file.counts, "massMg": file.mass_mg,
        "sessionInfo": {k: info[k] for k in ("channel", "barcode", "batch", "note", "massMg", "startTime", "endTime", "programs") if k in info},
        "plannedProcedures": getattr(file, "read_procedures", list)(),
        "testEvents": getattr(file, "test_events", list)(),
        "lightSteps": _read_light_steps(file), "cycles": cycles,
    }
    if total <= cycle_limit:
        values = [v50_fn(file, i) for i in range(total)]
        cycles.update(v50Mode="all", v50=[v for v, _ in values], v50Err=[e for _, e in values])
    else:
        protocol = analyze_protocol_from_data(
            light_cycles=light_cycles_from_tier1(data), light_steps=data["lightSteps"],
            procedures=data["plannedProcedures"], events=data["testEvents"],
            rate_rows=rate_rows_from_tier1(data), mass_mg=file.mass_mg,
        )
        # Lazy keys are zero-based cycle indices, as in compute_cycle_v50.
        indices = {0, (protocol["baseCycle"] or 1) - 1, total - 1}
        cycles.update(v50Mode="lazy", v50={}, v50Err={})
        for i in sorted(indices):
            cycles["v50"][str(i)], cycles["v50Err"][str(i)] = v50_fn(file, i)
    return data
