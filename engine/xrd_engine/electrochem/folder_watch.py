"""Versioned snapshots and background tasks for the electrochemistry source tree."""

from __future__ import annotations

import logging
import time
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from threading import Event, RLock, Thread
from uuid import uuid4

from ..database.db import Database
from .folder_scan import (
    FileVersion,
    FolderUnavailable,
    Gap,
    Observation,
    ScanCancelled,
    ScanProgress,
    path_key,
    scan_tree,
    verify_root,
)

log = logging.getLogger(__name__)
_UNREAD = "key IS NOT NULL AND (seen_digest IS NULL OR seen_digest <> digest)"
_ROOT_QUERY = "SELECT * FROM ec_watch_roots WHERE active = 1"


class FolderWatchError(Exception):
    pass


def _scope_sql(key: str, subtree: bool) -> tuple[str, tuple]:
    if not subtree:
        return "key = ?", (key,)
    if not key:
        return "key IS NOT NULL", ()
    return "(key = ? OR (key >= ? AND key < ?))", (key, key + "/", key + "0")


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
        root = self.db.query_one("SELECT version FROM ec_watch_roots WHERE id = ?", (root_id,))
        version = root["version"]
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
        file_writes = self._file_writes(root_id, version + 1, current, files, pending, changes)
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
    def _file_writes(root_id: int, version: int, rows: dict, files: dict[str, FileVersion],
                     old_pending: dict[str, Gap], changes: ScanChanges) -> tuple:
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
            if row is None:
                seen = version == 1 or _covered(key, old_pending)
                inserts.append((root_id, *metadata, version, file.digest if seen else None, version if seen else 0))
            elif origin != key or file != files[key]:
                since = version if origin in ends else row["since_version"]
                updates.append((*metadata, since, row["id"]))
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
               mtime_ns = ?, digest = ?, since_version = ? WHERE id = ?""", updates,
        )
        conn.executemany(
            """INSERT INTO ec_watch_files(root_id, key, parent, path, kind, size, mtime_ns,
               digest, since_version, seen_digest, seen_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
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
            entries.sort(key=lambda row: (row["kind"] != "folder", row["name"].casefold(), row["name"]))
            return {"entries": entries, "version": root["version"], "seenRevision": root["seen_revision"]}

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
