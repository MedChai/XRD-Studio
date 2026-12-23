"""Versioned snapshots and background tasks for the electrochemistry source tree."""

from __future__ import annotations

import hashlib
import logging
import os
import re
import shutil
import time
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from threading import Event, RLock, Thread
from uuid import uuid4

from ..database.db import Database
from .classify import classify_path
from .folder_scan import (
    CHUNK_BYTES,
    FileVersion,
    FolderUnavailable,
    Gap,
    Observation,
    ScanCancelled,
    ScanProgress,
    is_reparse,
    path_key,
    scan_tree,
    verify_root,
)

log = logging.getLogger(__name__)
_UNREAD = "key IS NOT NULL AND (seen_digest IS NULL OR seen_digest <> digest)"
_ROOT_QUERY = "SELECT * FROM ec_watch_roots WHERE active = 1"
_INVALID_NAME_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_RESERVED_WIN_NAMES = {
    "CON", "PRN", "AUX", "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


def _validate_entry_name(raw_name: object, *, expected_suffix: str | None = None) -> str:
    if not isinstance(raw_name, str):
        raise FolderWatchError("名称不能为空")
    name = raw_name.strip()
    if not name:
        raise FolderWatchError("名称不能为空")
    if len(name) > 200:
        raise FolderWatchError("名称过长（最多 200 字）")
    if name in (".", "..") or "/" in name or "\\" in name or _INVALID_NAME_RE.search(name):
        raise FolderWatchError("名称包含不允许的字符")
    if name.endswith((".", " ")):
        raise FolderWatchError("名称不能以空格或点结尾")
    if expected_suffix:
        suffix = Path(name).suffix
        if not suffix:
            name = name + expected_suffix
        elif suffix.casefold() != expected_suffix.casefold():
            raise FolderWatchError(f"重命名需保留原文件扩展名 {expected_suffix}")
        stem = name[:-len(expected_suffix)] if len(name) > len(expected_suffix) else ""
        if not stem.strip() or stem.endswith((".", " ")):
            raise FolderWatchError("文件名不能为空")
    else:
        stem = name
    if stem.upper() in _RESERVED_WIN_NAMES or name.upper() in _RESERVED_WIN_NAMES:
        raise FolderWatchError("该名称为系统保留名称，请换一个名称")
    return name


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while block := handle.read(CHUNK_BYTES):
            digest.update(block)
    return digest.hexdigest()


def _unique_copy_path(target_dir: Path, name: str, *, is_dir: bool) -> Path:
    suffix = "" if is_dir else Path(name).suffix
    stem = name if is_dir or not suffix else name[:-len(suffix)]
    candidate = target_dir / f"{stem} (副本){suffix}"
    index = 2
    while candidate.exists():
        candidate = target_dir / f"{stem} (副本 {index}){suffix}"
        index += 1
    return candidate


def _replace_prefix(value: str, old_prefix: str, new_prefix: str) -> str:
    if value == old_prefix:
        return new_prefix
    return new_prefix + value[len(old_prefix):]


_MULTI_SLASH_RE = re.compile(r"/+")


def _subtree_sql(column: str, prefix: str) -> tuple[str, tuple[str, str, str]]:
    return f"({column} = ? OR ({column} >= ? AND {column} < ?))", (prefix, prefix + "/", prefix + "0")


class FolderWatchError(Exception):
    pass


def watch_root_id(value: object) -> int:
    # The database uses integer IDs. Some callers send the JSON string form.
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,19}", value):
        value = int(value)
    if type(value) is not int or not 0 < value < 2**63:
        raise FolderWatchError("缺少有效的跟踪文件夹 ID")
    return value


def _scope_sql(key: str, subtree: bool) -> tuple[str, tuple]:
    if not subtree:
        return "key = ?", (key,)
    if not key:
        return "key IS NOT NULL", ()
    return "(key = ? OR (key >= ? AND key < ?))", (key, key + "/", key + "0")


def normalize_scope_path(raw: object) -> str:
    """Normalize a relative watch path key: backslash -> slash, collapse slashes, strip edges."""
    if not isinstance(raw, str):
        raise FolderWatchError("目录范围参数无效")
    cleaned = _MULTI_SLASH_RE.sub("/", raw.replace("\\", "/")).strip("/")
    if not cleaned:
        return ""
    return path_key(cleaned)


def parse_scope_params(
    p: dict,
    *,
    fallback_field: str = "scopeKey",
    alt_fallback_field: str | None = None,
) -> tuple[list[str] | None, list[str] | None, str]:
    """Parse optional scopeKeys / directKeys arrays and legacy single scope key from payload."""
    raw_scope_keys = p.get("scopeKeys")
    if raw_scope_keys is None:
        scope_keys: list[str] | None = None
    elif isinstance(raw_scope_keys, list) and all(isinstance(k, str) for k in raw_scope_keys):
        scope_keys = raw_scope_keys
    else:
        raise FolderWatchError("目录范围参数无效")

    raw_direct_keys = p.get("directKeys")
    if raw_direct_keys is None:
        direct_keys: list[str] | None = None
    elif isinstance(raw_direct_keys, list) and all(isinstance(k, str) for k in raw_direct_keys):
        direct_keys = raw_direct_keys
    else:
        raise FolderWatchError("目录范围参数无效")

    if fallback_field in p:
        raw_fallback = p.get(fallback_field)
    elif alt_fallback_field is not None and alt_fallback_field in p:
        raw_fallback = p.get(alt_fallback_field)
    else:
        raw_fallback = ""
    if raw_fallback is None:
        fallback_key = ""
    elif isinstance(raw_fallback, str):
        fallback_key = raw_fallback
    else:
        raise FolderWatchError("目录范围参数无效")

    return scope_keys, direct_keys, fallback_key


def normalize_scope_selection(
    scope_keys: list[str] | None,
    direct_keys: list[str] | None,
    fallback_key: str = "",
) -> tuple[bool, list[str], list[str]]:
    """Normalize multi-folder scope selection with ancestor deduplication.

    Returns (is_legacy, normalized_scope_keys, normalized_direct_keys).
    When both scope_keys and direct_keys are None, is_legacy is True and callers
    should fall back to _scope_sql(fallback_key, subtree=True).
    """
    del fallback_key  # Retained in signature for callers' convenience.
    if scope_keys is None and direct_keys is None:
        return True, [], []

    scope_set = {normalize_scope_path(k) for k in (scope_keys or ())}
    direct_set = {normalize_scope_path(k) for k in (direct_keys or ())}

    if "" in scope_set:
        return False, [""], []

    kept_scopes: list[str] = []
    for k in sorted(scope_set, key=lambda s: (len(s), s)):
        if not any(k.startswith(ancestor + "/") for ancestor in kept_scopes):
            kept_scopes.append(k)

    kept_directs = sorted(
        dk for dk in direct_set
        if not any(dk == ancestor or dk.startswith(ancestor + "/") for ancestor in kept_scopes)
    )
    return False, sorted(kept_scopes), kept_directs


def multi_scope_sql(
    scope_keys: list[str] | None,
    direct_keys: list[str] | None,
    *,
    fallback_key: str = "",
    key_col: str = "key",
    parent_col: str | None = "parent",
) -> tuple[str, tuple]:
    """Build SQL WHERE predicate for multi-scope (subtree + direct) filtering.

    - Legacy fallback when both scope_keys and direct_keys are None.
    - Empty explicit selection returns ("1 = 0", ()).
    - Full-root match when "" is in scope_keys.
    - Uses parent_col = ? when available (e.g. ec_watch_files), or derives direct
      membership from key_col (e.g. ec_watch_history) without LIKE wildcard issues.
    - Always wraps compound OR predicates in parentheses for safe AND chaining.
    """
    is_legacy, norm_scopes, norm_directs = normalize_scope_selection(
        scope_keys, direct_keys, fallback_key,
    )
    if is_legacy:
        if key_col == "key":
            return _scope_sql(fallback_key, subtree=True)
        if not fallback_key:
            return f"{key_col} IS NOT NULL", ()
        return _subtree_sql(key_col, fallback_key)

    if norm_scopes == [""]:
        return f"{key_col} IS NOT NULL", ()
    if not norm_scopes and not norm_directs:
        return "1 = 0", ()

    clauses: list[str] = []
    args: list[object] = []
    for sk in norm_scopes:
        sub_sql, sub_args = _subtree_sql(key_col, sk)
        clauses.append(sub_sql)
        args.extend(sub_args)
    for dk in norm_directs:
        if parent_col is not None:
            clauses.append(f"{parent_col} = ?")
            args.append(dk)
        elif dk == "":
            clauses.append(f"instr({key_col}, '/') = 0")
        else:
            clauses.append(f"({key_col} >= ? AND {key_col} < ? AND instr(substr({key_col}, ?), '/') = 0)")
            args.extend((dk + "/", dk + "0", len(dk) + 2))

    return f"({key_col} IS NOT NULL AND ({' OR '.join(clauses)}))", tuple(args)


def _covered(key: str, gaps: dict[str, Gap]) -> bool:
    if key in gaps:
        return True
    while "/" in key:
        key = key.rpartition("/")[0]
        if key in gaps and gaps[key].subtree:
            return True
    return False


def _counts() -> dict[str, int]:
    return {"new": 0, "updated": 0}


def _row_file(row) -> FileVersion:
    return FileVersion(row["path"], row["kind"], row["size"], row["mtime_ns"], row["digest"])


@dataclass
class ScanTask:
    root_id: int
    path: Path
    id: str = field(default_factory=lambda: uuid4().hex)
    cancel: Event = field(default_factory=Event)
    status: str = "queued"
    checked: int = 0
    bytes_read: int = 0
    started: float | None = None
    elapsed: float = 0.0

    def payload(self) -> dict:
        elapsed = time.monotonic() - self.started if self.started is not None else self.elapsed
        return {
            "id": self.id, "status": self.status, "checked": self.checked,
            "bytesRead": self.bytes_read, "elapsedMs": round(elapsed * 1000),
        }


@dataclass
class ScanChanges:
    observation: Observation
    pending: dict[str, Gap]
    removed_files: set[str]
    moved_from: dict[str, str]
    removed_dirs: set[str]


def _compare(observed: Observation, old_files: dict[str, FileVersion], old_dirs: dict[str, str],
             old_pending: dict[str, Gap], initial: bool) -> ScanChanges:
    for key, file in old_files.items():
        if key not in observed.files and _covered(key, observed.gaps):
            observed.files[key] = file
    for key, path in old_dirs.items():
        if key not in observed.directories and _covered(key, observed.gaps):
            observed.directories[key] = path

    pending = {
        key: gap for key, gap in observed.gaps.items() if initial or _covered(key, old_pending)
    }
    # A newly inaccessible ancestor can hide previously deferred baselines below it.
    pending.update({key: gap for key, gap in old_pending.items() if _covered(key, observed.gaps)})

    removed = old_files.keys() - observed.files.keys()
    added = observed.files.keys() - old_files.keys()
    moved = {}
    if removed and added:
        before = Counter(file.digest for file in old_files.values())
        after = Counter(file.digest for file in observed.files.values())
        unique_missing = {
            old_files[key].digest: key for key in removed - observed.reclassified
            if before[old_files[key].digest] == 1 and key not in observed.directories
        }
        for key in added:
            digest = observed.files[key].digest
            if after[digest] == 1 and digest in unique_missing:
                moved[key] = unique_missing[digest]
        removed.difference_update(moved.values())
    return ScanChanges(observed, pending, removed, moved, old_dirs.keys() - observed.directories.keys())


class FolderWatch:
    def __init__(self, db: Database):
        self.db = db
        self._lock = RLock()
        self._task: ScanTask | None = None
        self._running: ScanTask | None = None
        self._closed = False

    def select(self, supplied: object) -> dict:
        if not isinstance(supplied, str) or not supplied or not Path(supplied).is_absolute():
            raise FolderWatchError("请选择存放电化学数据的子文件夹")
        root = Path(supplied)
        if root == Path(root.anchor):
            raise FolderWatchError("请选择存放电化学数据的子文件夹")
        try:
            root = root.resolve(strict=True)
            if not root.is_dir():
                raise FolderWatchError("文件夹不可用")
        except (OSError, ValueError, RuntimeError) as exc:
            raise FolderWatchError("文件夹不可用") from exc
        if root == Path(root.anchor):
            raise FolderWatchError("请选择存放电化学数据的子文件夹")

        with self._lock:
            current = self.db.query_one(_ROOT_QUERY)
            key = path_key(str(root))
            if current is None or current["path_key"] != key:
                with self.db.transaction() as conn:
                    conn.execute("UPDATE ec_watch_roots SET active = 0 WHERE active = 1")
                    conn.execute(
                        """INSERT INTO ec_watch_roots(path_key, path, active) VALUES (?, ?, 1)
                           ON CONFLICT(path_key) DO UPDATE SET path = excluded.path, active = 1""",
                        (key, str(root)),
                    )
                current = self.db.query_one(_ROOT_QUERY)
            self._start(current)
            return self.state()

    def _start(self, root) -> ScanTask:
        if self._closed:
            raise FolderWatchError("文件夹检查已停止")
        if self._task and self._task.root_id == root["id"] and self._task.status in (
            "queued", "running", "cancelling",
        ):
            return self._task
        if self._task and self._task.status == "queued":
            self._task.cancel.set()
        if self._running:
            self._running.cancel.set()
        self._task = ScanTask(root["id"], Path(root["path"]))
        if self._running is None:
            self._launch(self._task)
        return self._task

    def start(self, root_id: int) -> dict:
        with self._lock:
            root = self.db.query_one(_ROOT_QUERY)
            if root is None or root["id"] != root_id:
                raise FolderWatchError("跟踪文件夹已切换，请重新选择")
            return self._start(root).payload()

    def status(self, task_id: object) -> dict:
        with self._lock:
            if self._task and self._task.id == task_id:
                return self._task.payload()
            return {"id": task_id, "status": "superseded", "checked": 0, "bytesRead": 0, "elapsedMs": 0}

    def cancel(self, task_id: object) -> dict:
        with self._lock:
            if self._task and self._task.id == task_id:
                task = self._task
                if task.status in ("queued", "running"):
                    task.cancel.set()
                    task.status = "cancelled" if task.status == "queued" else "cancelling"
            return self.status(task_id)

    def _launch(self, task: ScanTask) -> None:
        self._running = task
        task.status = "running"
        task.started = time.monotonic()
        Thread(target=self._run, args=(task,), daemon=True, name="ec-folder-scan").start()

    def _run(self, task: ScanTask) -> None:
        def report(checked: int, bytes_read: int) -> None:
            with self._lock:
                task.checked, task.bytes_read = checked, bytes_read

        progress = ScanProgress(task.cancel, report)
        try:
            status = self._scan(task, progress)
        except ScanCancelled:
            status = "cancelled"
        except FolderUnavailable:
            status = "unavailable"
        except Exception:
            status = "failed"
            log.exception("Electrochemistry folder scan failed")
        finally:
            self.db.close()
        with self._lock:
            report(progress.checked, progress.bytes_read)
            task.elapsed = time.monotonic() - task.started
            task.started = None
            task.status = status
            self._running = None
            if not self._closed and self._task and self._task.status == "queued":
                self._launch(self._task)

    def _scan(self, task: ScanTask, progress: ScanProgress) -> str:
        root_id = task.root_id
        root = self.db.query_one("SELECT path, version FROM ec_watch_roots WHERE id = ?", (root_id,))
        version = root["version"]
        root_abs = Path(root["path"])
        root_key = path_key(str(root_abs))
        root_prefix = root_key + "/"
        copied_targets = {
            (row["target_path_key"], row["digest"])
            for row in self.db.query_all(
                "SELECT target_path_key, digest FROM ec_copy_records WHERE target_path_key >= ? AND target_path_key < ?",
                (root_prefix, root_key + "0"),
            )
        }
        current = {row["key"]: row for row in self.db.query_all(
            "SELECT * FROM ec_watch_files WHERE root_id = ? AND key IS NOT NULL", (root_id,),
        )}
        files = {key: _row_file(row) for key, row in current.items()}
        directories = {row["key"]: row["path"] for row in self.db.query_all(
            "SELECT key, path FROM ec_watch_dirs WHERE root_id = ?", (root_id,),
        )}
        pending = {row["key"]: Gap(row["path"], bool(row["subtree"])) for row in self.db.query_all(
            "SELECT key, path, subtree FROM ec_watch_gaps WHERE root_id = ? AND baseline", (root_id,),
        )}
        observed, root_info = scan_tree(task.path, files, progress)
        changes = _compare(observed, files, directories, pending, initial=version == 0)
        file_writes = self._file_writes(
            root_id, version + 1, root_abs, current, files, pending, changes, copied_targets,
        )
        progress.check()
        verify_root(task.path, root_info)
        with self._lock:
            progress.check()
            with self.db.transaction() as conn:
                published = conn.execute(_ROOT_QUERY).fetchone()
                if published is None or published["id"] != root_id or published["version"] != version:
                    raise ScanCancelled
                self._publish(conn, root_id, version + 1, directories, changes, file_writes)
            task.status = "complete"
        return "complete"

    @staticmethod
    def _file_writes(root_id: int, version: int, root_abs: Path, rows: dict, files: dict[str, FileVersion],
                     old_pending: dict[str, Gap], changes: ScanChanges,
                     copied_targets: set[tuple[str, str]]) -> tuple:
        observed = changes.observation
        ends = changes.removed_files | set(changes.moved_from.values()) | {
            key for key in observed.files.keys() & files.keys() if observed.files[key].digest != files[key].digest
        }
        history = [(rows[key]["id"], root_id, key, files[key].digest, rows[key]["since_version"], version)
                   for key in ends]
        removals = [(rows[key]["id"],) for key in changes.removed_files]
        updates, inserts = [], []
        for key, file in observed.files.items():
            parent = key.rpartition("/")[0]
            metadata = (key, parent, file.path, file.kind, file.size, file.mtime_ns, file.digest)
            origin = changes.moved_from.get(key, key)
            row = rows.get(origin)
            is_copied = (path_key(str(root_abs / file.path)), file.digest) in copied_targets
            if row is None:
                seen = version == 1 or _covered(key, old_pending) or is_copied
                inserts.append((root_id, *metadata, version, file.digest if seen else None, version if seen else 0))
            elif origin != key or file != files[key]:
                since = version if origin in ends else row["since_version"]
                seen_digest = file.digest if is_copied else row["seen_digest"]
                seen_version = version if is_copied else row["seen_version"]
                updates.append((*metadata, since, seen_digest, seen_version, row["id"]))
        return history, removals, updates, inserts

    @staticmethod
    def _publish(conn, root_id: int, version: int, old_dirs: dict[str, str],
                 changes: ScanChanges, file_writes: tuple) -> None:
        history, removals, updates, inserts = file_writes
        observed = changes.observation
        conn.executemany(
            """INSERT INTO ec_watch_history(file_id, root_id, key, digest, since_version, until_version)
               VALUES (?, ?, ?, ?, ?, ?)""", history,
        )
        conn.executemany("UPDATE ec_watch_files SET key = NULL WHERE id = ?", removals)
        conn.executemany(
            """UPDATE ec_watch_files SET key = ?, parent = ?, path = ?, kind = ?, size = ?,
               mtime_ns = ?, digest = ?, since_version = ?, seen_digest = ?, seen_version = ? WHERE id = ?""",
            updates,
        )
        conn.executemany(
            """INSERT INTO ec_watch_files(root_id, key, parent, path, kind, size, mtime_ns,
               digest, since_version, seen_digest, seen_version, first_seen_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))""",
            inserts,
        )
        conn.executemany(
            "DELETE FROM ec_watch_dirs WHERE root_id = ? AND key = ?",
            ((root_id, key) for key in changes.removed_dirs),
        )
        conn.executemany(
            """INSERT INTO ec_watch_dirs(root_id, key, parent, path) VALUES (?, ?, ?, ?)
               ON CONFLICT(root_id, key) DO UPDATE SET path = excluded.path""",
            ((root_id, key, key.rpartition("/")[0], path) for key, path in observed.directories.items()
             if path != old_dirs.get(key)),
        )
        conn.execute("DELETE FROM ec_watch_gaps WHERE root_id = ?", (root_id,))
        gaps = observed.gaps | changes.pending
        conn.executemany(
            """INSERT INTO ec_watch_gaps(root_id, key, path, subtree, baseline) VALUES (?, ?, ?, ?, ?)""",
            ((root_id, key, gap.path, gap.subtree, key in changes.pending) for key, gap in gaps.items()),
        )
        conn.execute(
            """UPDATE ec_watch_roots SET version = ?, scanned_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
               removed_count = ? WHERE id = ?""", (version, len(changes.removed_files), root_id),
        )

    def state(self) -> dict:
        with self._lock:
            root = self.db.query_one(_ROOT_QUERY)
            if root is None:
                return {"root": None, "task": None}
            root_id = root["id"]
            unread = self.db.query_one(
                f"""SELECT count(*) AS total, count(seen_digest) AS updated FROM ec_watch_files
                    WHERE root_id = ? AND {_UNREAD}""", (root_id,),
            )
            issues = self.db.query_all(
                "SELECT path FROM ec_watch_gaps WHERE root_id = ? ORDER BY key LIMIT 12", (root_id,),
            )
            issue_count = self.db.query_one("SELECT count(*) FROM ec_watch_gaps WHERE root_id = ?", (root_id,))[0]
            return {"root": {
                "id": root_id, "path": root["path"], "version": root["version"],
                "seenRevision": root["seen_revision"], "scannedAt": root["scanned_at"],
                "removed": root["removed_count"], "issueCount": issue_count,
                "issues": [row["path"] for row in issues],
                "changes": {"new": unread["total"] - unread["updated"], "updated": unread["updated"]},
            }, "task": self._task.payload() if self._task and self._task.root_id == root_id else None}

    def listing(self, root_id: int, key: str) -> dict:
        with self._lock:
            root = self.db.query_one("SELECT * FROM ec_watch_roots WHERE id = ?", (root_id,))
            if root is None:
                raise FolderWatchError("跟踪文件夹不存在")
            params = (root_id, key)
            rows = self.db.query_all(
                """SELECT key, path, 'folder' AS kind FROM ec_watch_dirs WHERE root_id = ? AND parent = ?
                   UNION ALL
                   SELECT key, path, kind FROM ec_watch_files WHERE root_id = ? AND parent = ? AND key IS NOT NULL""",
                (*params, *params),
            )
            counts = self._child_counts(root_id, key)
            entries = []
            for row in rows:
                relative = row["path"]
                child_key = row["key"]
                entries.append({
                    "path": str(Path(root["path"]) / relative), "name": relative.rpartition("/")[2],
                    "kind": row["kind"],
                    "key": child_key, "changes": counts.get(child_key, _counts()),
                })
            self._attach_copy_info(root["path"], entries)
            entries.sort(key=lambda row: (row["kind"] != "folder", row["name"].casefold(), row["name"]))
            return {"entries": entries, "version": root["version"], "seenRevision": root["seen_revision"]}

    def _attach_copy_info(self, root_path: str, entries: list[dict]) -> None:
        if not entries:
            return
        file_entries = [entry for entry in entries if entry["kind"] != "folder"]
        folder_entries = [entry for entry in entries if entry["kind"] == "folder"]

        if file_entries:
            file_keys = [path_key(entry["path"]) for entry in file_entries]
            placeholders = ",".join("?" for _ in file_keys)
            copied_from_map: dict[str, dict] = {}
            for row in self.db.query_all(
                f"""SELECT source_path, target_path_key, copied_at FROM ec_copy_records
                    WHERE target_path_key IN ({placeholders}) ORDER BY id DESC""",
                tuple(file_keys),
            ):
                copied_from_map.setdefault(row["target_path_key"], {
                    "sourcePath": row["source_path"],
                    "sourceName": Path(row["source_path"]).name,
                    "copiedAt": row["copied_at"],
                })
            copied_to_map: dict[str, list[dict]] = {}
            for row in self.db.query_all(
                f"""SELECT source_path_key, target_path, copied_at FROM ec_copy_records
                    WHERE source_path_key IN ({placeholders}) ORDER BY id DESC""",
                tuple(file_keys),
            ):
                copied_to_map.setdefault(row["source_path_key"], []).append({
                    "targetPath": row["target_path"],
                    "copiedAt": row["copied_at"],
                })
            for entry in file_entries:
                ekey = path_key(entry["path"])
                if origin := copied_from_map.get(ekey):
                    entry["copiedFrom"] = origin
                if targets := copied_to_map.get(ekey):
                    entry["copiedTo"] = {
                        "count": len(targets),
                        "lastTarget": targets[0]["targetPath"],
                        "targets": [item["targetPath"] for item in targets],
                        "copiedAt": targets[0]["copiedAt"],
                    }

        if folder_entries:
            root_key = path_key(root_path)
            target_rows = self.db.query_all(
                "SELECT DISTINCT target_path_key FROM ec_copy_records WHERE target_path_key >= ? AND target_path_key < ?",
                (root_key + "/", root_key + "0"),
            )
            target_keys = [row["target_path_key"] for row in target_rows]
            if target_keys:
                for entry in folder_entries:
                    prefix = path_key(entry["path"]) + "/"
                    count = sum(1 for item in target_keys if item.startswith(prefix))
                    if count > 0:
                        entry["copiedInCount"] = count

    def rename(self, root_id: object, key: object, raw_name: object) -> dict:
        if not isinstance(key, str) or not key:
            raise FolderWatchError("请选择要重命名的文件或子文件夹")
        with self._lock:
            root = self.db.query_one(_ROOT_QUERY)
            if root is None or root["id"] != root_id:
                raise FolderWatchError("跟踪文件夹已切换，请重新选择")
            root_path = Path(root["path"])
            file_row = self.db.query_one(
                "SELECT * FROM ec_watch_files WHERE root_id = ? AND key = ?", (root_id, key),
            )
            dir_row = None if file_row else self.db.query_one(
                "SELECT * FROM ec_watch_dirs WHERE root_id = ? AND key = ?", (root_id, key),
            )
            if file_row is None and dir_row is None:
                raise FolderWatchError("条目不存在，请刷新文件夹后重试")

            is_folder = dir_row is not None
            old_rel = dir_row["path"] if is_folder else file_row["path"]
            old_path = root_path / old_rel
            if not old_path.exists():
                raise FolderWatchError("本地文件或文件夹已不存在，请刷新文件夹")

            expected_suffix = None if is_folder else old_path.suffix
            new_name = _validate_entry_name(raw_name, expected_suffix=expected_suffix)
            parent_rel = old_rel.rpartition("/")[0]
            new_rel = f"{parent_rel}/{new_name}" if parent_rel else new_name
            new_key = path_key(new_rel)
            new_path = root_path / new_rel

            try:
                if new_path.resolve().parent != old_path.resolve().parent:
                    raise FolderWatchError("非法的目标名称")
            except OSError as exc:
                raise FolderWatchError(f"无法解析路径：{exc}") from exc

            if new_rel == old_rel:
                return {
                    "root": self.state()["root"],
                    "oldPath": str(old_path),
                    "newPath": str(new_path),
                    "newName": new_name,
                    "isFolder": is_folder,
                    "renamedFiles": [],
                }

            same_ci = os.path.normcase(str(new_path)) == os.path.normcase(str(old_path))
            if not same_ci:
                if new_path.exists():
                    raise FolderWatchError("目标位置已存在同名文件或文件夹")
                conflict_sql = (
                    "SELECT 1 FROM ec_watch_dirs WHERE root_id = ? AND key = ? "
                    "UNION ALL SELECT 1 FROM ec_watch_files WHERE root_id = ? AND key = ?"
                )
                if self.db.query_one(conflict_sql, (root_id, new_key, root_id, new_key)):
                    raise FolderWatchError("目标名称已存在，请先刷新文件夹")

            if self._running and self._running.root_id == root_id:
                self._running.cancel.set()

            try:
                os.replace(old_path, new_path)
            except OSError as exc:
                raise FolderWatchError(f"重命名失败：{exc}") from exc

            renamed_files: list[tuple[str, str]] = []
            with self.db.transaction() as conn:
                if not is_folder:
                    new_parent = new_key.rpartition("/")[0]
                    conn.execute(
                        "UPDATE ec_watch_files SET key = ?, parent = ?, path = ? WHERE id = ?",
                        (new_key, new_parent, new_rel, file_row["id"]),
                    )
                    conn.execute(
                        "UPDATE ec_watch_history SET key = ? WHERE root_id = ? AND key = ?",
                        (new_key, root_id, key),
                    )
                    conn.execute(
                        "UPDATE ec_watch_gaps SET key = ?, path = ? WHERE root_id = ? AND key = ?",
                        (new_key, new_rel, root_id, key),
                    )
                    renamed_files.append((str(old_path), str(new_path)))
                else:
                    dir_cond, dir_args = _subtree_sql("key", key)
                    for row in conn.execute(
                        f"SELECT key, path FROM ec_watch_dirs WHERE root_id = ? AND {dir_cond}",
                        (root_id, *dir_args),
                    ).fetchall():
                        updated_key = _replace_prefix(row["key"], key, new_key)
                        updated_rel = _replace_prefix(row["path"], old_rel, new_rel)
                        conn.execute(
                            "UPDATE ec_watch_dirs SET key = ?, parent = ?, path = ? WHERE root_id = ? AND key = ?",
                            (updated_key, updated_key.rpartition("/")[0], updated_rel, root_id, row["key"]),
                        )
                    for row in conn.execute(
                        f"SELECT id, key, path FROM ec_watch_files WHERE root_id = ? AND {dir_cond}",
                        (root_id, *dir_args),
                    ).fetchall():
                        updated_key = _replace_prefix(row["key"], key, new_key)
                        updated_rel = _replace_prefix(row["path"], old_rel, new_rel)
                        conn.execute(
                            "UPDATE ec_watch_files SET key = ?, parent = ?, path = ? WHERE id = ?",
                            (updated_key, updated_key.rpartition("/")[0], updated_rel, row["id"]),
                        )
                        renamed_files.append((str(root_path / row["path"]), str(root_path / updated_rel)))
                    for row in conn.execute(
                        f"SELECT file_id, since_version, key FROM ec_watch_history WHERE root_id = ? AND {dir_cond}",
                        (root_id, *dir_args),
                    ).fetchall():
                        conn.execute(
                            "UPDATE ec_watch_history SET key = ? WHERE file_id = ? AND since_version = ?",
                            (_replace_prefix(row["key"], key, new_key), row["file_id"], row["since_version"]),
                        )
                    for row in conn.execute(
                        f"SELECT key, path FROM ec_watch_gaps WHERE root_id = ? AND {dir_cond}",
                        (root_id, *dir_args),
                    ).fetchall():
                        conn.execute(
                            "UPDATE ec_watch_gaps SET key = ?, path = ? WHERE root_id = ? AND key = ?",
                            (_replace_prefix(row["key"], key, new_key),
                             _replace_prefix(row["path"], old_rel, new_rel),
                             root_id, row["key"]),
                        )

                self._sync_renamed_paths(
                    conn,
                    renamed_files,
                    root_path=root_path,
                    renamed_dir=(key, new_key) if is_folder else None,
                )
                conn.execute(
                    "UPDATE ec_watch_roots SET version = version + 1, seen_revision = seen_revision + 1 WHERE id = ?",
                    (root_id,),
                )
            return {
                "root": self.state()["root"],
                "oldPath": str(old_path),
                "newPath": str(new_path),
                "newName": new_name,
                "isFolder": is_folder,
                "renamedFiles": [{"oldPath": old_p, "newPath": new_p} for old_p, new_p in renamed_files],
            }

    @staticmethod
    def _sync_renamed_paths(
        conn,
        renamed_files: list[tuple[str, str]],
        *,
        root_path: Path | None = None,
        renamed_dir: tuple[str, str] | None = None,
    ) -> None:
        if not renamed_files and renamed_dir is None:
            return
        by_norm = {os.path.normcase(old_p): new_p for old_p, new_p in renamed_files}
        for table in ("ec_cells", "chi_datasets"):
            for row in conn.execute(f"SELECT id, source_path FROM {table} WHERE source_path IS NOT NULL AND source_path <> ''").fetchall():
                if new_p := by_norm.get(os.path.normcase(row["source_path"])):
                    conn.execute(f"UPDATE {table} SET source_path = ? WHERE id = ?", (new_p, row["id"]))
        for old_p, new_p in renamed_files:
            old_k, new_k = path_key(old_p), path_key(new_p)
            for row in conn.execute(
                "SELECT id, target_path_key, target_path, digest, copied_at FROM ec_copy_records WHERE source_path_key = ?",
                (old_k,),
            ).fetchall():
                conn.execute("DELETE FROM ec_copy_records WHERE id = ?", (row["id"],))
                conn.execute(
                    """INSERT INTO ec_copy_records(source_path_key, source_path, target_path_key, target_path, digest, copied_at)
                       VALUES (?, ?, ?, ?, ?, ?)
                       ON CONFLICT(source_path_key, target_path_key) DO UPDATE SET
                           source_path = excluded.source_path, target_path = excluded.target_path,
                           digest = excluded.digest, copied_at = excluded.copied_at""",
                    (new_k, new_p, row["target_path_key"], row["target_path"], row["digest"], row["copied_at"]),
                )
            for row in conn.execute(
                "SELECT id, source_path_key, source_path, digest, copied_at FROM ec_copy_records WHERE target_path_key = ?",
                (old_k,),
            ).fetchall():
                conn.execute("DELETE FROM ec_copy_records WHERE id = ?", (row["id"],))
                conn.execute(
                    """INSERT INTO ec_copy_records(source_path_key, source_path, target_path_key, target_path, digest, copied_at)
                       VALUES (?, ?, ?, ?, ?, ?)
                       ON CONFLICT(source_path_key, target_path_key) DO UPDATE SET
                           source_path = excluded.source_path, target_path = excluded.target_path,
                           digest = excluded.digest, copied_at = excluded.copied_at""",
                    (row["source_path_key"], row["source_path"], new_k, new_p, row["digest"], row["copied_at"]),
                )
        from .ec_replicates import sync_renamed_paths as sync_replicate_paths

        sync_replicate_paths(conn, renamed_files, root_path=root_path, renamed_dir=renamed_dir)
        from .hub_store import sync_renamed_paths as sync_hub_paths

        sync_hub_paths(conn, renamed_files, root_path=root_path, renamed_dir=renamed_dir)

    def copy(self, root_id: object, key: object, target_dir: object, conflict: object = "ask") -> dict:
        if not isinstance(key, str):
            raise FolderWatchError("请选择要复制的文件或文件夹")
        if conflict not in ("ask", "overwrite", "rename"):
            raise FolderWatchError("未知的冲突处理方式")
        if not isinstance(target_dir, str) or not target_dir.strip():
            raise FolderWatchError("请选择目标文件夹")
        try:
            target_root = Path(target_dir).resolve(strict=True)
            if not target_root.is_dir():
                raise FolderWatchError("目标文件夹不可用")
        except (OSError, ValueError, RuntimeError) as exc:
            raise FolderWatchError("目标文件夹不可用") from exc

        with self._lock:
            root = self.db.query_one(_ROOT_QUERY)
            if root is None or root["id"] != root_id:
                raise FolderWatchError("跟踪文件夹已切换，请重新选择")
            root_path = Path(root["path"])
            if key == "":
                src_path = root_path
                is_folder = True
            else:
                file_row = self.db.query_one(
                    "SELECT path FROM ec_watch_files WHERE root_id = ? AND key = ?", (root_id, key),
                )
                dir_row = None if file_row else self.db.query_one(
                    "SELECT path FROM ec_watch_dirs WHERE root_id = ? AND key = ?", (root_id, key),
                )
                if file_row is None and dir_row is None:
                    raise FolderWatchError("条目不存在，请刷新文件夹后重试")
                is_folder = dir_row is not None
                src_path = root_path / (dir_row["path"] if is_folder else file_row["path"])

            if not src_path.exists():
                raise FolderWatchError("源文件或文件夹已不存在，请刷新文件夹")

            src_resolved = src_path.resolve()
            if is_folder and (target_root == src_resolved or target_root.is_relative_to(src_resolved)):
                raise FolderWatchError("不能将文件夹复制到自身或其子文件夹内")

            dst_path = target_root / src_path.name
            if dst_path.exists():
                if conflict == "ask":
                    return {
                        "status": "conflict",
                        "targetPath": str(dst_path),
                        "name": dst_path.name,
                        "isFolder": is_folder,
                    }
                if conflict == "rename":
                    dst_path = _unique_copy_path(target_root, src_path.name, is_dir=is_folder)
                else:
                    if os.path.normcase(str(dst_path.resolve())) == os.path.normcase(str(src_resolved)):
                        raise FolderWatchError("不能覆盖源文件本身")
                    if is_folder != dst_path.is_dir():
                        raise FolderWatchError("目标位置存在不同类型的同名文件或文件夹，无法覆盖")

            copied_files: list[tuple[Path, Path]] = []
            try:
                if not is_folder:
                    shutil.copy2(src_path, dst_path)
                    copied_files.append((src_path, dst_path))
                else:
                    self._copy_tree(src_path, dst_path, copied_files)
            except FolderWatchError:
                raise
            except OSError as exc:
                raise FolderWatchError(f"复制失败：{exc}") from exc

            ec_records: list[tuple[Path, Path, str, str, int, int]] = []
            for s_file, d_file in copied_files:
                info = classify_path(d_file)
                if info["kind"] in ("cex", "CV", "EIS"):
                    st = d_file.stat()
                    ec_records.append((s_file, d_file, info["kind"], _sha256_file(d_file), st.st_size, st.st_mtime_ns))

            if self._running and self._running.root_id == root_id:
                self._running.cancel.set()

            with self.db.transaction() as conn:
                for s_file, d_file, _kind, digest, _size, _mtime in ec_records:
                    conn.execute(
                        """INSERT INTO ec_copy_records(
                               source_path_key, source_path, target_path_key, target_path, digest, copied_at
                           ) VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                           ON CONFLICT(source_path_key, target_path_key) DO UPDATE SET
                               source_path = excluded.source_path,
                               target_path = excluded.target_path,
                               digest = excluded.digest,
                               copied_at = excluded.copied_at""",
                        (path_key(str(s_file)), str(s_file), path_key(str(d_file)), str(d_file), digest),
                    )
                self._register_copied_targets_in_roots(conn, root_id, dst_path, is_folder, ec_records)
                conn.execute(
                    "UPDATE ec_watch_roots SET seen_revision = seen_revision + 1 WHERE id = ?",
                    (root_id,),
                )
            return {
                "status": "copied",
                "root": self.state()["root"],
                "targetDir": str(target_root),
                "targetPath": str(dst_path),
                "targetName": dst_path.name,
                "copiedCount": len(ec_records),
                "totalFiles": len(copied_files),
                "isFolder": is_folder,
            }

    @staticmethod
    def _copy_tree(src_dir: Path, dst_dir: Path, copied_files: list[tuple[Path, Path]]) -> None:
        if dst_dir.exists() and not dst_dir.is_dir():
            raise FolderWatchError("目标位置存在同名文件，无法复制文件夹")
        dst_dir.mkdir(parents=True, exist_ok=True)
        with os.scandir(src_dir) as entries:
            for entry in entries:
                if entry.name.startswith("."):
                    continue
                s_entry = Path(entry.path)
                d_entry = dst_dir / entry.name
                if entry.is_dir(follow_symlinks=False):
                    if not is_reparse(entry.stat(follow_symlinks=False)):
                        FolderWatch._copy_tree(s_entry, d_entry, copied_files)
                elif entry.is_file(follow_symlinks=False) and not is_reparse(entry.stat(follow_symlinks=False)):
                    if d_entry.exists() and d_entry.is_dir():
                        raise FolderWatchError(f"目标位置存在同名文件夹 {entry.name}，无法覆盖")
                    shutil.copy2(s_entry, d_entry)
                    copied_files.append((s_entry, d_entry))

    @staticmethod
    def _register_copied_targets_in_roots(
        conn, active_root_id: int, dst_path: Path, is_folder: bool,
        ec_records: list[tuple[Path, Path, str, str, int, int]],
    ) -> None:
        roots = conn.execute("SELECT id, path, version FROM ec_watch_roots WHERE version > 0").fetchall()
        for wroot in roots:
            w_path = Path(wroot["path"]).resolve()
            try:
                rel_root = dst_path.resolve().relative_to(w_path)
            except ValueError:
                continue
            next_ver = wroot["version"] + 1
            wid = wroot["id"]
            # Register folder chain for dst_path (if subfolder or parent folders are new)
            parts = rel_root.parts if is_folder else rel_root.parent.parts
            acc = []
            for part in parts:
                acc.append(part)
                rel_dir = "/".join(acc)
                dir_key = path_key(rel_dir)
                conn.execute(
                    """INSERT INTO ec_watch_dirs(root_id, key, parent, path) VALUES (?, ?, ?, ?)
                       ON CONFLICT(root_id, key) DO UPDATE SET path = excluded.path""",
                    (wid, dir_key, dir_key.rpartition("/")[0], rel_dir),
                )
            for _s_file, d_file, kind, digest, size, mtime_ns in ec_records:
                try:
                    rel_file = d_file.resolve().relative_to(w_path).as_posix()
                except ValueError:
                    continue
                # Ensure intermediate folders under dst_path (for copied subfolders) exist in ec_watch_dirs
                parent_parts = Path(rel_file).parent.parts
                acc_dir = []
                for part in parent_parts:
                    acc_dir.append(part)
                    rel_dir = "/".join(acc_dir)
                    dir_key = path_key(rel_dir)
                    conn.execute(
                        """INSERT INTO ec_watch_dirs(root_id, key, parent, path) VALUES (?, ?, ?, ?)
                           ON CONFLICT(root_id, key) DO UPDATE SET path = excluded.path""",
                        (wid, dir_key, dir_key.rpartition("/")[0], rel_dir),
                    )
                fkey = path_key(rel_file)
                fparent = fkey.rpartition("/")[0]
                existing = conn.execute(
                    "SELECT id, digest, since_version FROM ec_watch_files WHERE root_id = ? AND key = ?",
                    (wid, fkey),
                ).fetchone()
                if existing is None:
                    conn.execute(
                        """INSERT INTO ec_watch_files(
                               root_id, key, parent, path, kind, size, mtime_ns,
                               digest, since_version, seen_digest, seen_version, first_seen_at
                           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))""",
                        (wid, fkey, fparent, rel_file, kind, size, mtime_ns, digest, next_ver, digest, next_ver),
                    )
                else:
                    if existing["digest"] != digest:
                        conn.execute(
                            """INSERT OR IGNORE INTO ec_watch_history(file_id, root_id, key, digest, since_version, until_version)
                               VALUES (?, ?, ?, ?, ?, ?)""",
                            (existing["id"], wid, fkey, existing["digest"], existing["since_version"], next_ver),
                        )
                    conn.execute(
                        """UPDATE ec_watch_files
                           SET key = ?, parent = ?, path = ?, kind = ?, size = ?, mtime_ns = ?,
                               digest = ?, since_version = ?, seen_digest = ?, seen_version = ?
                           WHERE id = ?""",
                        (fkey, fparent, rel_file, kind, size, mtime_ns, digest, next_ver, digest, next_ver, existing["id"]),
                    )
            if wid == active_root_id or ec_records or is_folder:
                conn.execute("UPDATE ec_watch_roots SET version = ? WHERE id = ?", (next_ver, wid))

    def clear_copy(self, root_id: object, key: object) -> dict:
        if not isinstance(key, str):
            raise FolderWatchError("请选择要清除复制提示的条目")
        with self._lock:
            root = self.db.query_one(_ROOT_QUERY)
            if root is None or root["id"] != root_id:
                raise FolderWatchError("跟踪文件夹已切换，请重新选择")
            root_path = Path(root["path"])
            if key == "":
                target_path = root_path
                is_folder = True
            else:
                file_row = self.db.query_one(
                    "SELECT path FROM ec_watch_files WHERE root_id = ? AND key = ?", (root_id, key),
                )
                dir_row = None if file_row else self.db.query_one(
                    "SELECT path FROM ec_watch_dirs WHERE root_id = ? AND key = ?", (root_id, key),
                )
                if file_row is None and dir_row is None:
                    raise FolderWatchError("条目不存在，请刷新文件夹后重试")
                is_folder = dir_row is not None
                target_path = root_path / (dir_row["path"] if is_folder else file_row["path"])

            abs_key = path_key(str(target_path))
            with self.db.transaction() as conn:
                if is_folder:
                    prefix = abs_key + "/"
                    end = abs_key + "0"
                    conn.execute(
                        "DELETE FROM ec_copy_records WHERE target_path_key >= ? AND target_path_key < ?",
                        (prefix, end),
                    )
                else:
                    has_target = conn.execute(
                        "SELECT 1 FROM ec_copy_records WHERE target_path_key = ? LIMIT 1", (abs_key,),
                    ).fetchone()
                    has_source = conn.execute(
                        "SELECT 1 FROM ec_copy_records WHERE source_path_key = ? LIMIT 1", (abs_key,),
                    ).fetchone()
                    if has_target and has_source:
                        conn.execute(
                            "DELETE FROM ec_copy_records WHERE target_path_key = ? OR source_path_key = ?",
                            (abs_key, abs_key),
                        )
                    elif has_target:
                        conn.execute("DELETE FROM ec_copy_records WHERE target_path_key = ?", (abs_key,))
                    elif has_source:
                        conn.execute("DELETE FROM ec_copy_records WHERE source_path_key = ?", (abs_key,))
                conn.execute(
                    "UPDATE ec_watch_roots SET seen_revision = seen_revision + 1 WHERE id = ?",
                    (root_id,),
                )
            return self.state()

    def _child_counts(self, root_id: int, key: str) -> dict[str, dict[str, int]]:
        prefix = key + "/" if key else ""
        scopes, args = ("AND key >= ? AND key < ?", (prefix, key + "0")) if key else ("", ())
        counts: dict[str, dict[str, int]] = {}
        for row in self.db.query_all(
            f"SELECT key, seen_digest IS NULL AS is_new FROM ec_watch_files WHERE root_id = ? AND {_UNREAD} {scopes}",
            (root_id, *args),
        ):
            child = prefix + row["key"][len(prefix):].partition("/")[0]
            counts.setdefault(child, _counts())["new" if row["is_new"] else "updated"] += 1
        return counts

    def mark_items_seen(self, root_id: int | str, items: object, version: int | None) -> dict:
        rid = watch_root_id(root_id)
        if not isinstance(items, list):
            raise FolderWatchError("请选择要标记为已看的文件")
        selected: dict[int, str | None] = {}
        for item in items:
            fid = item.get("fileId") if isinstance(item, dict) else None
            if type(fid) is not int or not 0 < fid < 2**63:
                raise FolderWatchError("文件 ID 无效")
            digest = item.get("digest")
            if digest is not None:
                if not isinstance(digest, str) or not digest.strip():
                    raise FolderWatchError("文件指纹无效")
                digest = digest.strip().lower()
            if fid in selected and selected[fid] != digest:
                raise FolderWatchError("同一文件包含不同的确认记录，请刷新后重试")
            selected[fid] = digest

        with self._lock, self.db.transaction() as conn:
            root = conn.execute(_ROOT_QUERY).fetchone()
            if root is None or root["id"] != rid:
                raise FolderWatchError("跟踪文件夹已切换，请重新选择")
            displayed = root["version"] if version is None else version
            if type(displayed) is not int or not 0 < displayed <= root["version"]:
                raise FolderWatchError("检查结果已失效，请刷新文件夹")
            updated = 0
            for fid, expected in selected.items():
                # The displayed version takes precedence. Without a version, an explicit
                # digest can only confirm the last snapshot containing that exact content.
                snapshot = conn.execute(
                    """SELECT digest, ? AS at_version FROM ec_watch_files
                       WHERE root_id = ? AND id = ? AND key IS NOT NULL AND since_version <= ?
                         AND (? IS NULL OR digest = ?)
                       UNION ALL
                       SELECT digest, min(?, until_version - 1) FROM ec_watch_history
                       WHERE root_id = ? AND file_id = ? AND since_version <= ?
                         AND (until_version > ? OR ? IS NULL) AND (? IS NULL OR digest = ?)
                       ORDER BY at_version DESC LIMIT 1""",
                    (displayed, rid, fid, displayed, expected, expected,
                     displayed, rid, fid, displayed, displayed, version, expected, expected),
                ).fetchone()
                if snapshot is None:
                    continue  # No matching snapshot for this root/file. Never widen to a directory.
                at = snapshot["at_version"]
                updated += conn.execute(
                    """UPDATE ec_watch_files SET seen_digest = ?, seen_version = ?
                       WHERE root_id = ? AND id = ? AND key IS NOT NULL AND seen_version < ?""",
                    (snapshot["digest"], at, rid, fid, at),
                ).rowcount
            conn.execute("UPDATE ec_watch_roots SET seen_revision = seen_revision + 1 WHERE id = ?", (rid,))
            return {"ok": True, "updated": updated, "rootId": root_id,
                    "version": root["version"], "seenRevision": root["seen_revision"] + 1}

    def mark_seen(self, root_id: int, key: str, subtree: bool, version: int) -> dict:
        with self._lock, self.db.transaction() as conn:
            root = conn.execute(_ROOT_QUERY).fetchone()
            if root is None or root["id"] != root_id:
                raise FolderWatchError("跟踪文件夹已切换，请重新选择")
            if not 0 < version <= root["version"]:
                raise FolderWatchError("检查结果已失效，请刷新文件夹")
            scope, args = _scope_sql(key, subtree)
            # Select the exact version displayed, including paths that moved after that scan.
            # A delayed confirmation must not replace a later confirmation for the same file.
            conn.execute(
                f"""WITH snapshot AS MATERIALIZED (
                        SELECT id, digest FROM ec_watch_files
                        WHERE root_id = ? AND key IS NOT NULL AND since_version <= ? AND {scope}
                        UNION ALL
                        SELECT file_id, digest FROM ec_watch_history
                        WHERE root_id = ? AND since_version <= ? AND until_version > ? AND {scope}
                    )
                    UPDATE ec_watch_files SET seen_digest = snapshot.digest, seen_version = ?
                    FROM snapshot WHERE ec_watch_files.id = snapshot.id AND seen_version < ?""",
                (root_id, version, *args, root_id, version, version, *args, version, version),
            )
            conn.execute("UPDATE ec_watch_roots SET seen_revision = seen_revision + 1 WHERE id = ?", (root_id,))
        return self.state()

    def close(self) -> None:
        with self._lock:
            self._closed = True
            if self._task:
                self._task.cancel.set()
            if self._running:
                self._running.cancel.set()
