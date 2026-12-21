"""基于 WebDAV / S3 兼容对象存储的单人多端增量同步引擎。

远端目录布局：
  repo.json
  lock.json
  blobs/<sha256[:2]>/<sha256>
  manifests/base_<000001>.json.gz
  ops/<000001>_<device_id>.json.gz
"""

from __future__ import annotations

import gzip
import json
import re
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, RLock, Thread
from typing import Any
from uuid import uuid4

from ..database.db import SYNC_TABLES, Database
from ..services.data_store import DataStore, sha256_of_file
from .remote import RemoteConfig, RemoteError, RemotePreconditionError, RemoteStore, create_remote
from .secrets import clear_secrets, load_secrets, save_secrets
from .serialization import (
    analysis_content_hash,
    blob_references,
    parse_ts,
    serialize_analysis_snapshot,
    serialize_ec_cell,
    snapshot_library,
    utc_now_iso,
)
from .transfer import apply_serialized_payload

_OP_RE = re.compile(r"^ops/(\d+)_([^/]+)\.json\.gz$")
_BASE_RE = re.compile(r"^manifests/base_(\d+)\.json\.gz$")
_LOCK_TTL_SECONDS = 120
_COMPACT_EVERY_OPS = 25
# v2: 修复按项目筛选同步范围（selectedProjectUuids）时增量 op 缺少父级对象被误过滤的问题
_SYNC_FILTER_VERSION = 2


class SyncError(Exception):
    """同步引擎错误（携带中文人话）。"""

    def __init__(self, reason: str, detail: str = ""):
        super().__init__(reason)
        self.reason = reason
        self.detail = detail


@dataclass
class SyncTask:
    id: str = field(default_factory=lambda: uuid4().hex)
    cancel: Event = field(default_factory=Event)
    status: str = "queued"  # queued | running | done | error | cancelled
    phase: str = ""
    done: int = 0
    total: int = 0
    bytes_transferred: int = 0
    error: str = ""
    detail: str = ""
    result: dict[str, Any] = field(default_factory=dict)

    def payload(self) -> dict[str, Any]:
        return {
            "taskId": self.id,
            "status": self.status,
            "phase": self.phase,
            "done": self.done,
            "total": self.total,
            "bytesTransferred": self.bytes_transferred,
            "error": self.error,
            "detail": self.detail,
            "result": self.result,
        }


def _blob_key(sha256: str) -> str:
    return f"blobs/{sha256[:2]}/{sha256}"


_MarkedRows = list[tuple[str, list[tuple[int, int, str]]]]
_TOMBSTONE_TABLES = {"projects", "samples", "batches", "datasets", "ec_cells", "chi_datasets",
                     "analysis_presets", "material_profiles"}


def _updated_uuids(payload: dict) -> set[str]:
    ids = {row["uuid"] for table in SYNC_TABLES for row in payload.get(table, [])}
    for analysis in payload.get("analyses", []):
        for table in ("peaks", "domain_results"):
            ids.update(row["uuid"] for row in analysis.get(table, []) if row.get("uuid"))
    return ids


class SyncManager:
    """管理同步配置、增量拉取/推送以及分析冲突解决。"""

    def __init__(
        self,
        store: DataStore,
        db: Database,
        *,
        on_library_mutated: Callable[[], None] | None = None,
    ):
        self.store = store
        self.db = db
        self._on_mutated = on_library_mutated
        self._lock = RLock()
        self._tasks: dict[str, SyncTask] = {}
        self._active_task_id: str | None = None

    # ---------- 配置与状态 ----------

    def _raw_config(self) -> dict[str, Any]:
        raw = self.db.get_meta("config_json")
        if not raw:
            return {}
        try:
            data = json.loads(raw)
            return data if isinstance(data, dict) else {}
        except json.JSONDecodeError:
            return {}

    def config_get(self) -> dict[str, Any]:
        cfg = self._raw_config()
        secrets = load_secrets(self.store.root)
        return {
            "protocol": cfg.get("protocol", "none"),
            "endpoint": cfg.get("endpoint", ""),
            "bucket": cfg.get("bucket", ""),
            "prefix": cfg.get("prefix", "xrd-studio"),
            "username": cfg.get("username", ""),
            "hasPassword": bool(secrets.get("password")),
            "region": cfg.get("region", "us-east-1"),
            "pathStyle": bool(cfg.get("pathStyle", True)),
            "verifyTls": bool(cfg.get("verifyTls", True)),
            "autoSync": cfg.get("autoSync", "manual"),
            "selectedProjectUuids": list(cfg.get("selectedProjectUuids") or []),
            "deviceId": self.db.get_device_id(),
            "lastSyncAt": self.db.get_meta("last_sync_at"),
            "lastRemoteSeq": int(self.db.get_meta("last_remote_seq") or 0),
        }

    def config_set(self, p: dict[str, Any]) -> dict[str, Any]:
        protocol = str(p.get("protocol") or "none").strip().lower()
        if protocol not in ("none", "webdav", "s3"):
            raise SyncError("同步协议仅支持关闭、WebDAV 或 S3")
        old_selected = set(self._raw_config().get("selectedProjectUuids") or [])
        cfg = {
            "protocol": protocol,
            "endpoint": str(p.get("endpoint") or "").strip(),
            "bucket": str(p.get("bucket") or "").strip(),
            "prefix": str(p.get("prefix") or "xrd-studio").strip().strip("/") or "xrd-studio",
            "username": str(p.get("username") or "").strip(),
            "region": str(p.get("region") or "us-east-1").strip() or "us-east-1",
            "pathStyle": bool(p.get("pathStyle", True)),
            "verifyTls": bool(p.get("verifyTls", True)),
            "autoSync": "startup" if p.get("autoSync") == "startup" else "manual",
            "selectedProjectUuids": [
                str(u) for u in (p.get("selectedProjectUuids") or []) if u
            ],
        }
        new_selected = set(cfg["selectedProjectUuids"])
        self.db.set_meta("config_json", json.dumps(cfg, ensure_ascii=False))
        # 当同步项目范围扩大（新增勾选项目，或从指定项目切回全部项目）时，
        # 下次同步安全重放远端历史 op，补齐之前跳过项目的变更。
        if old_selected and (not new_selected or bool(new_selected - old_selected)):
            self.db.set_meta("need_replay", "1")
        if p.get("clearPassword"):
            clear_secrets(self.store.root)
        elif p.get("password") not in (None, ""):
            save_secrets(self.store.root, {"password": str(p["password"])})
        return self.config_get()

    def _remote_config_from_params(self, p: dict[str, Any] | None = None) -> RemoteConfig:
        saved = self._raw_config()
        secrets = load_secrets(self.store.root)
        src = p or {}
        protocol = str(src.get("protocol") or saved.get("protocol") or "none").lower()
        endpoint = str(src.get("endpoint") if src.get("endpoint") is not None else saved.get("endpoint", ""))
        bucket = str(src.get("bucket") if src.get("bucket") is not None else saved.get("bucket", ""))
        prefix = str(src.get("prefix") if src.get("prefix") is not None else saved.get("prefix", "xrd-studio"))
        username = str(src.get("username") if src.get("username") is not None else saved.get("username", ""))
        password = str(src["password"]) if src.get("password") not in (None, "") else secrets.get("password", "")
        region = str(src.get("region") if src.get("region") is not None else saved.get("region", "us-east-1"))
        path_style = bool(src["pathStyle"]) if "pathStyle" in src else bool(saved.get("pathStyle", True))
        verify_tls = bool(src["verifyTls"]) if "verifyTls" in src else bool(saved.get("verifyTls", True))
        if protocol not in ("webdav", "s3"):
            raise SyncError("请先配置同步服务器（WebDAV 或 S3）")
        if not endpoint.strip():
            raise SyncError("请填写同步服务器地址")
        return RemoteConfig(
            protocol=protocol,
            endpoint=endpoint.strip(),
            bucket=bucket.strip(),
            prefix=prefix.strip("/") or "xrd-studio",
            username=username.strip(),
            password=password,
            region=region.strip() or "us-east-1",
            path_style=path_style,
            verify_tls=verify_tls,
        )

    def test_connection(self, p: dict[str, Any] | None = None) -> dict[str, Any]:
        cfg = self._remote_config_from_params(p)
        remote = create_remote(cfg)
        try:
            info = remote.test()
            repo_raw = remote.get_bytes("repo.json", allow_missing=True)
            ops = [k for k in remote.list_keys("ops/") if _OP_RE.match(k)]
            return {
                "ok": True,
                **info,
                "repoInitialized": repo_raw is not None,
                "remoteOps": len(ops),
            }
        except RemoteError as exc:
            raise SyncError(exc.reason, exc.detail) from exc

    def _dirty_count(self) -> int:
        selected = sorted(set(self._raw_config().get("selectedProjectUuids") or []))
        total = 0
        if not selected:
            for table in SYNC_TABLES:
                row = self.db.query_one(f"SELECT COUNT(*) AS n FROM {table} WHERE dirty = 1")
                total += int(row["n"]) if row else 0
        else:
            ph = ",".join("?" for _ in selected)
            params = tuple(selected)
            queries = (
                f"SELECT COUNT(*) AS n FROM projects WHERE dirty = 1 AND uuid IN ({ph})",
                f"""SELECT COUNT(*) AS n FROM samples s
                    JOIN projects p ON p.id = s.project_id
                    WHERE s.dirty = 1 AND p.uuid IN ({ph})""",
                f"""SELECT COUNT(*) AS n FROM batches b
                    JOIN samples s ON s.id = b.sample_id
                    JOIN projects p ON p.id = s.project_id
                    WHERE b.dirty = 1 AND p.uuid IN ({ph})""",
                f"""SELECT COUNT(*) AS n FROM analysis_presets pr
                    JOIN projects p ON p.id = pr.project_id
                    WHERE pr.dirty = 1 AND p.uuid IN ({ph})""",
                f"""SELECT COUNT(*) AS n FROM material_profiles mp
                    JOIN projects p ON p.id = mp.project_id
                    WHERE mp.dirty = 1 AND p.uuid IN ({ph})""",
                f"""SELECT COUNT(*) AS n FROM datasets d
                    JOIN samples s ON s.id = d.sample_id
                    JOIN projects p ON p.id = s.project_id
                    WHERE d.dirty = 1 AND p.uuid IN ({ph})""",
                f"""SELECT COUNT(*) AS n FROM analyses a
                    JOIN datasets d ON d.id = a.dataset_id
                    JOIN samples s ON s.id = d.sample_id
                    JOIN projects p ON p.id = s.project_id
                    WHERE a.dirty = 1 AND p.uuid IN ({ph})""",
                f"""SELECT COUNT(*) AS n FROM peaks pk
                    JOIN analyses a ON a.id = pk.analysis_id
                    JOIN datasets d ON d.id = a.dataset_id
                    JOIN samples s ON s.id = d.sample_id
                    JOIN projects p ON p.id = s.project_id
                    WHERE pk.dirty = 1 AND p.uuid IN ({ph})""",
                f"""SELECT COUNT(*) AS n FROM domain_results dr
                    JOIN analyses a ON a.id = dr.analysis_id
                    JOIN datasets d ON d.id = a.dataset_id
                    JOIN samples s ON s.id = d.sample_id
                    JOIN projects p ON p.id = s.project_id
                    WHERE dr.dirty = 1 AND p.uuid IN ({ph})""",
                f"""SELECT COUNT(*) AS n FROM ec_cells c
                    JOIN samples s ON s.id = c.sample_id
                    JOIN projects p ON p.id = s.project_id
                    WHERE c.dirty = 1 AND p.uuid IN ({ph})""",
                f"""SELECT COUNT(*) AS n FROM ec_analyses ea
                    JOIN ec_cells c ON c.id = ea.cell_id
                    JOIN samples s ON s.id = c.sample_id
                    JOIN projects p ON p.id = s.project_id
                    WHERE ea.dirty = 1 AND p.uuid IN ({ph})""",
                f"""SELECT COUNT(*) AS n FROM chi_datasets h
                    JOIN samples s ON s.id = h.sample_id
                    JOIN projects p ON p.id = s.project_id
                    WHERE h.sample_id IS NOT NULL AND h.dirty = 1 AND p.uuid IN ({ph})""",
            )
            for sql in queries:
                row = self.db.query_one(sql, params)
                total += int(row["n"]) if row else 0
        return total + len(self._pending_deletions(set(selected)))

    def _pending_deletions(self, selected: set[str]) -> list:
        # 旧版无项目归属的记录只留在本机。即使范围为全部，也不能猜测删除对象。
        rows = self.db.query_all(
            "SELECT * FROM sync_tombstones WHERE synced=0 AND project_uuid IS NOT NULL ORDER BY id"
        )
        return [t for t in rows if t["project_uuid"] and t["entity_type"] in _TOMBSTONE_TABLES
                and (not selected or t["project_uuid"] in selected)
                and not self.db.entity_project_uuid(t["entity_type"], t["entity_uuid"])]

    def state(self) -> dict[str, Any]:
        cfg = self._raw_config()
        protocol = cfg.get("protocol", "none")
        configured = protocol in ("webdav", "s3") and bool(cfg.get("endpoint"))
        conflicts_row = self.db.query_one(
            "SELECT COUNT(*) AS n FROM sync_conflicts WHERE resolved_at IS NULL"
        )
        running = None
        with self._lock:
            if self._active_task_id and self._active_task_id in self._tasks:
                t = self._tasks[self._active_task_id]
                if t.status in ("queued", "running"):
                    running = t.payload()
        return {
            "configured": configured,
            "protocol": protocol,
            "autoSync": cfg.get("autoSync", "manual"),
            "dirtyCount": self._dirty_count(),
            "openConflicts": int(conflicts_row["n"]) if conflicts_row else 0,
            "lastSyncAt": self.db.get_meta("last_sync_at"),
            "lastRemoteSeq": int(self.db.get_meta("last_remote_seq") or 0),
            "runningTask": running,
        }

    # ---------- 后台同步任务 ----------

    def start(self, p: dict[str, Any] | None = None) -> dict[str, Any]:
        cfg = self._remote_config_from_params()
        with self._lock:
            if self._active_task_id and self._active_task_id in self._tasks:
                cur = self._tasks[self._active_task_id]
                if cur.status in ("queued", "running"):
                    return {"taskId": cur.id}
            task = SyncTask(status="running", phase="连接同步服务器")
            self._tasks[task.id] = task
            self._active_task_id = task.id
        direction = str((p or {}).get("direction") or "both")
        full_resync = bool((p or {}).get("fullResync") or (p or {}).get("full_resync"))
        Thread(target=self._run_sync, args=(task, cfg, direction, full_resync), daemon=True).start()
        return {"taskId": task.id}

    def status(self, task_id: str) -> dict[str, Any]:
        with self._lock:
            task = self._tasks.get(str(task_id or ""))
        if task is None:
            raise SyncError("找不到对应的同步任务")
        return task.payload()

    def cancel(self, task_id: str) -> dict[str, Any]:
        with self._lock:
            task = self._tasks.get(str(task_id or ""))
        if task is None:
            raise SyncError("找不到对应的同步任务")
        task.cancel.set()
        return task.payload()

    # ---------- 同步核心逻辑 ----------

    def _ensure_repo(self, remote: RemoteStore) -> None:
        raw = remote.get_bytes("repo.json", allow_missing=True)
        if raw is None:
            repo = {
                "repo_id": str(uuid4()),
                "format_version": 1,
                "created_at": utc_now_iso(),
            }
            try:
                remote.put_bytes(
                    "repo.json",
                    json.dumps(repo, ensure_ascii=False, indent=2).encode("utf-8"),
                    content_type="application/json",
                    if_none_match=True,
                )
            except RemotePreconditionError:
                raw = remote.get_bytes("repo.json", allow_missing=False)
                repo = json.loads(raw.decode("utf-8"))
        else:
            repo = json.loads(raw.decode("utf-8"))
            if int(repo.get("format_version") or 0) > 1:
                raise SyncError("远端同步仓库版本高于当前软件，请先升级 XRD Studio")

        local_repo = self.db.get_meta("repo_id")
        if local_repo and local_repo != repo["repo_id"]:
            # 连接了新仓库：重置游标并将本地所有实体标记为待推送，避免漏推
            self.db.set_meta("last_remote_seq", "0")
            for table in SYNC_TABLES:
                self.db.execute(f"UPDATE {table} SET dirty = 1")
        self.db.set_meta("repo_id", repo["repo_id"])

    def _acquire_lock(self, remote: RemoteStore, device_id: str) -> None:
        now = datetime.now(UTC)
        payload = json.dumps(
            {
                "device_id": device_id,
                "expires_at": (now + timedelta(seconds=_LOCK_TTL_SECONDS)).isoformat(timespec="seconds"),
            }
        ).encode("utf-8")
        for _ in range(3):
            existing_raw = remote.get_bytes("lock.json", allow_missing=True)
            if existing_raw is not None:
                try:
                    info = json.loads(existing_raw.decode("utf-8"))
                    exp = parse_ts(info.get("expires_at"))
                    if info.get("device_id") != device_id and exp > time.time():
                        raise SyncError("另一台设备正在同步，请几秒后再试")
                except (json.JSONDecodeError, TypeError):
                    pass
            try:
                remote.put_bytes(
                    "lock.json",
                    payload,
                    content_type="application/json",
                    if_none_match=(existing_raw is None),
                )
                return
            except RemotePreconditionError:
                time.sleep(0.3)
        raise SyncError("获取远端同步锁失败，请稍后重试")

    def _release_lock(self, remote: RemoteStore, device_id: str) -> None:
        try:
            raw = remote.get_bytes("lock.json", allow_missing=True)
            if raw is not None:
                info = json.loads(raw.decode("utf-8"))
                if info.get("device_id") == device_id:
                    remote.delete("lock.json")
        except Exception:
            pass

    def _list_remote_ops(self, remote: RemoteStore) -> list[tuple[int, str, str]]:
        ops: list[tuple[int, str, str]] = []
        for key in remote.list_keys("ops/"):
            m = _OP_RE.match(key)
            if m:
                ops.append((int(m.group(1)), m.group(2), key))
        ops.sort(key=lambda item: item[0])
        return ops

    def _latest_base_snapshot(self, remote: RemoteStore) -> tuple[int, str] | None:
        bases: list[tuple[int, str]] = []
        for key in remote.list_keys("manifests/"):
            m = _BASE_RE.match(key)
            if m:
                bases.append((int(m.group(1)), key))
        if not bases:
            return None
        bases.sort(key=lambda item: item[0])
        return bases[-1]

    def _filter_by_selected_projects(
        self, payload: dict[str, Any], selected_projects: set[str]
    ) -> dict[str, Any]:
        """按勾选的项目范围过滤拉取载荷（同时兼容全量快照与增量 op）。

        增量 op 只携带发生改动的子对象（例如新增样品、导入数据集或修改分析时，
        未改动的父项目/父样品/父数据集并不在当前 op 载荷中），因此必须结合
        selected_projects 与本地数据库中属于已选项目的存量 UUID 集合来判定归属。
        """
        if not selected_projects:
            return payload
        allowed_proj_uuids = set(selected_projects)
        ph = ",".join("?" for _ in allowed_proj_uuids)
        proj_tuple = tuple(sorted(allowed_proj_uuids))

        local_samp_uuids = {
            r["uuid"]
            for r in self.db.query_all(
                f"""SELECT s.uuid FROM samples s
                    JOIN projects p ON p.id = s.project_id
                    WHERE p.uuid IN ({ph})""",
                proj_tuple,
            )
        }
        local_ds_uuids = {
            r["uuid"]
            for r in self.db.query_all(
                f"""SELECT d.uuid FROM datasets d
                    JOIN samples s ON s.id = d.sample_id
                    JOIN projects p ON p.id = s.project_id
                    WHERE p.uuid IN ({ph})""",
                proj_tuple,
            )
        }
        local_cell_uuids = {
            r["uuid"]
            for r in self.db.query_all(
                f"""SELECT c.uuid FROM ec_cells c
                    JOIN samples s ON s.id = c.sample_id
                    JOIN projects p ON p.id = s.project_id
                    WHERE p.uuid IN ({ph})""",
                proj_tuple,
            )
        }

        projects = [p for p in payload.get("projects", []) if p["uuid"] in allowed_proj_uuids]
        samples = [s for s in payload.get("samples", []) if s["project_uuid"] in allowed_proj_uuids]
        allowed_samp_uuids = local_samp_uuids | {s["uuid"] for s in samples}
        batches = [b for b in payload.get("batches", []) if b["sample_uuid"] in allowed_samp_uuids]
        datasets = [d for d in payload.get("datasets", []) if d["sample_uuid"] in allowed_samp_uuids]
        allowed_ds_uuids = local_ds_uuids | {d["uuid"] for d in datasets}
        analyses = [a for a in payload.get("analyses", []) if a["dataset_uuid"] in allowed_ds_uuids]
        ec_cells = [c for c in payload.get("ec_cells", []) if c["sample_uuid"] in allowed_samp_uuids]
        allowed_cell_uuids = local_cell_uuids | {c["uuid"] for c in ec_cells}
        ec_analyses = [ea for ea in payload.get("ec_analyses", []) if ea["cell_uuid"] in allowed_cell_uuids]
        chi_datasets = [h for h in payload.get("chi_datasets", []) if h["sample_uuid"] in allowed_samp_uuids]
        presets = [pr for pr in payload.get("analysis_presets", []) if pr["project_uuid"] in allowed_proj_uuids]
        profiles = [mp for mp in payload.get("material_profiles", []) if mp["project_uuid"] in allowed_proj_uuids]
        return {
            "projects": projects,
            "samples": samples,
            "batches": batches,
            "analysis_presets": presets,
            "material_profiles": profiles,
            "datasets": datasets,
            "analyses": analyses,
            "ec_cells": ec_cells,
            "ec_analyses": ec_analyses,
            "chi_datasets": chi_datasets,
        }

    def _download_needed_blobs(
        self,
        remote: RemoteStore,
        payload: dict[str, Any],
        tmp_dir: Path,
        task: SyncTask,
    ) -> dict[str, Path]:
        needed: set[str] = set()
        for d in payload.get("datasets", []):
            if d.get("file_hash"):
                needed.add(d["file_hash"])
        for c in payload.get("ec_cells", []):
            if c.get("file_hash"):
                needed.add(c["file_hash"])
        for h in payload.get("chi_datasets", []):
            if h.get("sha256"):
                needed.add(h["sha256"])

        blob_map: dict[str, Path] = {}
        missing: list[str] = []
        for sha in sorted(needed):
            if not re.fullmatch(r"[0-9a-f]{64}", sha):
                raise SyncError("远端原件摘要无效")
            local_hit = self._find_local_blob(sha)
            if local_hit is not None:
                blob_map[sha] = local_hit
            else:
                missing.append(sha)

        if not missing:
            return blob_map

        task.phase = f"下载缺失原始文件（共 {len(missing)} 个）"
        for idx, sha in enumerate(missing):
            if task.cancel.is_set():
                raise SyncError("同步已取消")
            dest = tmp_dir / sha
            remote.download_file(_blob_key(sha), dest)
            if sha256_of_file(dest) != sha:
                dest.unlink(missing_ok=True)
                raise SyncError(f"远端文件 {sha[:12]} 哈希校验失败")
            task.bytes_transferred += dest.stat().st_size
            blob_map[sha] = dest
            task.done = idx + 1
        return blob_map

    def _find_local_blob(self, sha: str) -> Path | None:
        for sql in (
            "SELECT stored_path FROM datasets WHERE file_hash = ? LIMIT 1",
            "SELECT stored_path FROM ec_cells WHERE file_hash = ? LIMIT 1",
            "SELECT stored_path FROM chi_datasets WHERE sha256 = ? LIMIT 1",
        ):
            hit = self.db.query_one(sql, (sha,))
            if hit and hit["stored_path"]:
                p = self.store.abs_path(hit["stored_path"])
                if p.is_file():
                    return p
        return None

    def _filter_analysis_conflicts(
        self, payload: dict[str, Any], remote_device: str, *, strict_lww: bool = False
    ) -> tuple[dict[str, Any], int]:
        """拦截双端同时修改同一分析/拟合结果的冲突，不静默覆盖。"""
        out = dict(payload)
        safe_analyses: list[dict[str, Any]] = []
        conflicts = 0

        for a in payload.get("analyses", []):
            local = self.db.query_one("SELECT * FROM analyses WHERE uuid = ?", (a["uuid"],))
            if local is None and int(a.get("is_active", 1)) == 1:
                ds_row = self.db.query_one(
                    "SELECT id FROM datasets WHERE uuid = ?", (a["dataset_uuid"],)
                )
                if ds_row is not None:
                    local = self.db.query_one(
                        "SELECT * FROM analyses WHERE dataset_id = ? AND is_active = 1",
                        (ds_row["id"],),
                    )
            if local is not None and int(local["dirty"]) == 1:
                if strict_lww:
                    in_key = (parse_ts(a.get("updated_at")), int(a.get("sync_rev", 0)))
                    cur_key = (parse_ts(local["updated_at"]), int(local["sync_rev"]))
                    if in_key <= cur_key:
                        continue
                local_snap = serialize_analysis_snapshot(self.db, local)
                if analysis_content_hash(local_snap) != analysis_content_hash(a):
                    ds_meta = self.db.query_one(
                        """SELECT d.name AS ds_name, s.name AS samp_name
                           FROM datasets d JOIN samples s ON s.id = d.sample_id
                           WHERE d.id = ?""",
                        (local["dataset_id"],),
                    )
                    title = (
                        f"{ds_meta['samp_name']} / {ds_meta['ds_name']}（XRD 分析）"
                        if ds_meta
                        else f"XRD 分析 {a['uuid'][:8]}"
                    )
                    self._record_conflict("analyses", a["uuid"], title, local_snap, a, remote_device)
                    conflicts += 1
                    continue
            safe_analyses.append(a)
        out["analyses"] = safe_analyses

        safe_chi: list[dict[str, Any]] = []
        for h in payload.get("chi_datasets", []):
            local_h = self.db.query_one("SELECT * FROM chi_datasets WHERE uuid = ?", (h["uuid"],))
            if (
                local_h is not None
                and int(local_h["dirty"]) == 1
                and (local_h["fit_json"] or "") != (h.get("fit_json") or "")
            ):
                if strict_lww:
                    in_key = (parse_ts(h.get("updated_at")), int(h.get("sync_rev", 0)))
                    cur_key = (parse_ts(local_h["updated_at"]), int(local_h["sync_rev"]))
                    if in_key <= cur_key:
                        continue
                title = f"{h['name']}（CHI 拟合）"
                self._record_conflict(
                    "chi_datasets",
                    h["uuid"],
                    title,
                    {"uuid": local_h["uuid"], "fit_json": local_h["fit_json"], "updated_at": local_h["updated_at"]},
                    h,
                    remote_device,
                )
                conflicts += 1
                continue
            safe_chi.append(h)
        out["chi_datasets"] = safe_chi

        safe_ea: list[dict[str, Any]] = []
        for ea in payload.get("ec_analyses", []):
            local_ea = self.db.query_one("SELECT * FROM ec_analyses WHERE uuid = ?", (ea["uuid"],))
            if (
                local_ea is not None
                and int(local_ea["dirty"]) == 1
                and (
                    local_ea["params_hash"] != ea.get("params_hash", "")
                    or local_ea["result_json"] != ea.get("result_json", "{}")
                )
            ):
                if strict_lww:
                    in_key = (parse_ts(ea.get("updated_at")), int(ea.get("sync_rev", 0)))
                    cur_key = (parse_ts(local_ea["updated_at"]), int(local_ea["sync_rev"]))
                    if in_key <= cur_key:
                        continue
                self._record_conflict(
                    "ec_analyses",
                    ea["uuid"],
                    f"蓝电分析 {ea['kind']}",
                    dict(local_ea),
                    ea,
                    remote_device,
                )
                conflicts += 1
                continue
            safe_ea.append(ea)
        out["ec_analyses"] = safe_ea

        return out, conflicts

    def _record_conflict(
        self,
        entity_type: str,
        entity_uuid: str,
        title: str,
        local_obj: dict[str, Any],
        remote_obj: dict[str, Any],
        remote_device: str,
    ) -> None:
        existing = self.db.query_one(
            """SELECT id FROM sync_conflicts
               WHERE entity_type = ? AND entity_uuid = ? AND resolved_at IS NULL""",
            (entity_type, entity_uuid),
        )
        local_json = json.dumps(local_obj, ensure_ascii=False)
        remote_json = json.dumps(remote_obj, ensure_ascii=False)
        if existing is not None:
            self.db.execute(
                """UPDATE sync_conflicts SET local_json=?, remote_json=?, remote_device=?,
                          created_at=datetime('now') WHERE id=?""",
                (local_json, remote_json, remote_device, existing["id"]),
            )
        else:
            self.db.insert(
                """INSERT INTO sync_conflicts
                   (entity_type, entity_uuid, title, local_json, remote_json, remote_device)
                   VALUES (?,?,?,?,?,?)""",
                (entity_type, entity_uuid, title, local_json, remote_json, remote_device),
            )

    def _apply_remote_tombstones(
        self, tombstones: list[dict[str, Any]], selected: set[str], upserts: dict,
    ) -> tuple[list[str], int]:
        if not tombstones:
            return [], 0
        removed_paths: list[str] = []
        deleted_count = 0
        updated = _updated_uuids(upserts)
        with self.db.transaction() as conn:
            # 同一操作也不能通过删除父对象级联清掉刚更新的子对象。
            for table in SYNC_TABLES:
                for record in upserts.get(table, []):
                    updated.update(self.db.entity_lineage(table, record["uuid"]))
            for tomb in tombstones:
                etype = tomb.get("entity_type")
                euuid = tomb.get("entity_uuid")
                project = tomb.get("project_uuid")
                if (etype not in _TOMBSTONE_TABLES or not euuid or euuid in updated
                        or not project or (selected and project not in selected)
                        or self.db.entity_project_uuid(etype, euuid) != project):
                    continue
                row = self.db.query_one(f"SELECT id, dirty, updated_at FROM {etype} WHERE uuid=?", (euuid,))
                deleted_at = parse_ts(tomb.get("deleted_at"))
                if not row or row["dirty"] or not deleted_at or parse_ts(row["updated_at"]) > deleted_at:
                    continue
                rid = row["id"]
                if etype == "projects":
                    removed_paths.extend(self.db.purge_project(rid, record_tombstone=False))
                elif etype == "samples":
                    removed_paths.extend(self.db.purge_sample(rid, record_tombstone=False))
                elif etype == "batches":
                    conn.execute("UPDATE datasets SET batch_id=NULL WHERE batch_id=?", (rid,))
                    self.db.purge_batch(rid, record_tombstone=False)
                elif etype == "datasets":
                    path = self.db.purge_dataset(rid, record_tombstone=False)
                    if path:
                        removed_paths.append(path)
                elif etype == "ec_cells":
                    removed_paths.extend(self.db.purge_ec_cell(rid, record_tombstone=False))
                elif etype == "chi_datasets":
                    removed_paths.extend(self.db.purge_chi_dataset(rid, record_tombstone=False))
                else:
                    conn.execute(f"DELETE FROM {etype} WHERE id=?", (rid,))
                deleted_count += 1
        for rel in removed_paths:
            self.store.remove_stored(rel)
        return removed_paths, deleted_count

    def _pull_pending(
        self,
        remote: RemoteStore,
        task: SyncTask,
        selected_projects: set[str],
        *,
        full_resync: bool = False,
    ) -> dict[str, int]:
        device_id = self.db.get_device_id()
        orig_last_seq = int(self.db.get_meta("last_remote_seq") or 0)
        saved_filter_ver = int(self.db.get_meta("sync_filter_version") or 0)
        need_replay = (
            full_resync
            or (self.db.get_meta("need_replay") == "1")
            or (saved_filter_ver < _SYNC_FILTER_VERSION and bool(selected_projects) and orig_last_seq > 0)
        )
        last_seq = 0 if need_replay else orig_last_seq
        replay_cutoff_seq = orig_last_seq if need_replay else 0
        # 扩大范围时，历史创建记录不能复活本机已经删除、仍待推送的对象。
        pending_deletes = ({r["entity_uuid"] for r in self._pending_deletions(selected_projects)}
                           if need_replay else set())

        ops = self._list_remote_ops(remote)
        pulled_stats = {
            "ops": 0,
            "datasets": 0,
            "ec_cells": 0,
            "chi_datasets": 0,
            "updated": 0,
            "deleted": 0,
            "conflicts": 0,
        }

        with TemporaryDirectory(prefix=".xrd-sync-", dir=self.store.root / "cache") as tmp:
            tmp_dir = Path(tmp)
            # 基线只有存量数据，没有删除事件。扩大范围时必须重放相应历史操作。
            if last_seq == 0 and not replay_cutoff_seq:
                base = self._latest_base_snapshot(remote)
                if base is not None:
                    base_seq, base_key = base
                    task.phase = f"拉取基线快照 #{base_seq}"
                    raw_gz = remote.get_bytes(base_key, allow_missing=True)
                    if raw_gz is not None:
                        snap = json.loads(gzip.decompress(raw_gz).decode("utf-8"))
                        filtered = self._filter_by_selected_projects(snap, selected_projects)
                        blob_map = self._download_needed_blobs(remote, filtered, tmp_dir, task)
                        filtered, c_cnt = self._filter_analysis_conflicts(filtered, "snapshot")
                        pulled_stats["conflicts"] += c_cnt
                        res = apply_serialized_payload(
                            self.db,
                            self.store,
                            filtered,
                            blob_resolver=lambda sha: blob_map.get(sha),
                            mark_dirty=False,
                        )
                        pulled_stats["datasets"] += res["datasets"]
                        pulled_stats["ec_cells"] += res["ec_cells"]
                        pulled_stats["chi_datasets"] += res["chi_datasets"]
                        pulled_stats["updated"] += res["updated"] + res["projects"] + res["samples"]
                        last_seq = base_seq
                        self.db.set_meta("last_remote_seq", str(max(orig_last_seq, last_seq)))

            pending_ops = [op for op in ops if op[0] > last_seq]
            if pending_ops:
                task.phase = (
                    f"校验并补拉历史变更（{len(pending_ops)} 批）"
                    if need_replay
                    else f"拉取远端变更（{len(pending_ops)} 批）"
                )
                task.total = len(pending_ops)
                for idx, (seq, op_dev, key) in enumerate(pending_ops):
                    if task.cancel.is_set():
                        raise SyncError("同步已取消")
                    if op_dev == device_id:
                        last_seq = seq
                        self.db.set_meta("last_remote_seq", str(max(orig_last_seq, last_seq)))
                        task.done = idx + 1
                        continue
                    is_replay_op = need_replay and seq <= replay_cutoff_seq
                    raw_gz = remote.get_bytes(key, allow_missing=False)
                    op_data = json.loads(gzip.decompress(raw_gz).decode("utf-8"))
                    incoming = op_data.get("upserts") or {}
                    if is_replay_op and pending_deletes:
                        incoming = {
                            table: [row for row in rows if row["uuid"] not in pending_deletes]
                            for table, rows in incoming.items()
                        }
                    upserts = self._filter_by_selected_projects(incoming, selected_projects)
                    blob_map = self._download_needed_blobs(remote, upserts, tmp_dir, task)
                    upserts, c_cnt = self._filter_analysis_conflicts(
                        upserts, op_dev, strict_lww=is_replay_op
                    )
                    pulled_stats["conflicts"] += c_cnt
                    res = apply_serialized_payload(
                        self.db,
                        self.store,
                        upserts,
                        blob_resolver=lambda sha, bm=blob_map: bm.get(sha),
                        mark_dirty=False,
                        strict_lww=is_replay_op,
                    )
                    _, del_cnt = self._apply_remote_tombstones(
                        op_data.get("tombstones") or [], selected_projects, op_data.get("upserts") or {},
                    )
                    applied_any = (
                        res["projects"]
                        + res["samples"]
                        + res["datasets"]
                        + res["ec_cells"]
                        + res["chi_datasets"]
                        + res["updated"]
                        + del_cnt
                    ) > 0
                    if applied_any or (not is_replay_op and (any(upserts.values()) or bool(op_data.get("tombstones")))):
                        pulled_stats["ops"] += 1
                    pulled_stats["datasets"] += res["datasets"]
                    pulled_stats["ec_cells"] += res["ec_cells"]
                    pulled_stats["chi_datasets"] += res["chi_datasets"]
                    pulled_stats["updated"] += res["updated"] + res["projects"] + res["samples"]
                    pulled_stats["deleted"] += del_cnt
                    last_seq = seq
                    self.db.set_meta("last_remote_seq", str(max(orig_last_seq, last_seq)))
                    task.done = idx + 1

        if saved_filter_ver < _SYNC_FILTER_VERSION:
            self.db.set_meta("sync_filter_version", str(_SYNC_FILTER_VERSION))
        if self.db.get_meta("need_replay") == "1":
            self.db.set_meta("need_replay", "0")

        if (
            pulled_stats["ops"]
            or pulled_stats["datasets"]
            or pulled_stats["ec_cells"]
            or pulled_stats["chi_datasets"]
            or pulled_stats["updated"]
            or pulled_stats["deleted"]
        ) and self._on_mutated:
            self._on_mutated()
        return pulled_stats

    def _collect_dirty_payload(
        self, selected_projects: set[str]
    ) -> tuple[dict[str, Any], list[dict[str, str]], _MarkedRows, list[int]]:
        # 父记录、分析子表和待清理的修订号必须来自同一个 SQLite 快照。
        with self.db.transaction():
            return self._dirty_snapshot(selected_projects)

    def _dirty_snapshot(
        self, selected_projects: set[str],
    ) -> tuple[dict[str, Any], list[dict[str, str]], _MarkedRows, list[int]]:
        conflicted: dict[str, set[str]] = {}
        for row in self.db.query_all(
            "SELECT entity_type, entity_uuid FROM sync_conflicts WHERE resolved_at IS NULL"
        ):
            conflicted.setdefault(row["entity_type"], set()).add(row["entity_uuid"])

        # 按项目范围筛选（如果用户勾选了部分项目同步）
        def _proj_filter(project_id: int) -> bool:
            if not selected_projects:
                return True
            row = self.db.query_one("SELECT uuid FROM projects WHERE id = ?", (project_id,))
            return bool(row and row["uuid"] in selected_projects)

        projects = [
            r for r in self.db.query_all("SELECT * FROM projects WHERE dirty = 1")
            if not selected_projects or r["uuid"] in selected_projects
        ]
        samples = [
            r for r in self.db.query_all("SELECT * FROM samples WHERE dirty = 1")
            if _proj_filter(r["project_id"])
        ]
        batches = [
            r for r in self.db.query_all(
                """SELECT b.*, s.project_id, s.uuid AS sample_uuid
                   FROM batches b JOIN samples s ON s.id = b.sample_id
                   WHERE b.dirty = 1"""
            )
            if _proj_filter(r["project_id"])
        ]
        presets = [
            r for r in self.db.query_all(
                """SELECT pr.*, p.uuid AS project_uuid
                   FROM analysis_presets pr JOIN projects p ON p.id = pr.project_id
                   WHERE pr.dirty = 1"""
            )
            if not selected_projects or r["project_uuid"] in selected_projects
        ]
        profiles = [
            r for r in self.db.query_all(
                """SELECT mp.*, p.uuid AS project_uuid, d.uuid AS ref_ds_uuid
                   FROM material_profiles mp
                   JOIN projects p ON p.id = mp.project_id
                   LEFT JOIN datasets d ON d.id = mp.reference_dataset_id
                   WHERE mp.dirty = 1"""
            )
            if not selected_projects or r["project_uuid"] in selected_projects
        ]
        datasets = [
            r for r in self.db.query_all(
                """SELECT d.*, s.project_id, s.uuid AS sample_uuid, b.uuid AS batch_uuid
                   FROM datasets d
                   JOIN samples s ON s.id = d.sample_id
                   LEFT JOIN batches b ON b.id = d.batch_id
                   WHERE d.dirty = 1"""
            )
            if _proj_filter(r["project_id"])
        ]

        # 只要 analysis / peak / domain_result 任意一项 dirty，推送整条原子 analysis 快照
        dirty_analysis_ids = {
            r["id"] for r in self.db.query_all("SELECT id FROM analyses WHERE dirty = 1")
        } | {
            r["analysis_id"] for r in self.db.query_all("SELECT DISTINCT analysis_id FROM peaks WHERE dirty = 1")
        } | {
            r["analysis_id"] for r in self.db.query_all("SELECT DISTINCT analysis_id FROM domain_results WHERE dirty = 1")
        }
        analyses_out: list[dict[str, Any]] = []
        peaks = []
        results = []
        analyses = []
        for aid in sorted(dirty_analysis_ids):
            arow = self.db.query_one(
                """SELECT a.*, s.project_id FROM analyses a
                   JOIN datasets d ON d.id = a.dataset_id
                   JOIN samples s ON s.id = d.sample_id
                   WHERE a.id = ?""",
                (aid,),
            )
            if (
                arow
                and _proj_filter(arow["project_id"])
                and arow["uuid"] not in conflicted.get("analyses", set())
            ):
                analyses_out.append(serialize_analysis_snapshot(self.db, arow))
                analyses.append(arow)
                for table, rows in (("peaks", peaks), ("domain_results", results)):
                    rows.extend(self.db.query_all(
                        f"SELECT id, sync_rev, uuid FROM {table} WHERE analysis_id=?", (aid,)
                    ))

        ec_cells = [
            r for r in self.db.query_all(
                """SELECT c.*, s.project_id, s.uuid AS sample_uuid
                   FROM ec_cells c JOIN samples s ON s.id = c.sample_id
                   WHERE c.dirty = 1"""
            )
            if _proj_filter(r["project_id"])
        ]
        ec_analyses = [
            r for r in self.db.query_all(
                """SELECT ea.*, c.uuid AS cell_uuid, s.project_id
                   FROM ec_analyses ea
                   JOIN ec_cells c ON c.id = ea.cell_id
                   JOIN samples s ON s.id = c.sample_id
                   WHERE ea.dirty = 1"""
            )
            if _proj_filter(r["project_id"]) and r["uuid"] not in conflicted.get("ec_analyses", set())
        ]
        chi_datasets = [
            r for r in self.db.query_all(
                """SELECT h.*, s.project_id, s.uuid AS sample_uuid
                   FROM chi_datasets h JOIN samples s ON s.id = h.sample_id
                   WHERE h.sample_id IS NOT NULL AND h.dirty = 1"""
            )
            if _proj_filter(r["project_id"]) and r["uuid"] not in conflicted.get("chi_datasets", set())
        ]

        proj_uuid_by_id = {
            r["id"]: r["uuid"] for r in self.db.query_all("SELECT id, uuid FROM projects")
        }

        blobs = blob_references(datasets, ec_cells, chi_datasets)

        payload = {
            "projects": [
                {
                    "uuid": p["uuid"], "name": p["name"], "description": p["description"],
                    "created_at": p["created_at"], "updated_at": p["updated_at"],
                    "deleted_at": p["deleted_at"], "sync_rev": int(p["sync_rev"]),
                }
                for p in projects
            ],
            "samples": [
                {
                    "uuid": s["uuid"], "project_uuid": proj_uuid_by_id[s["project_id"]],
                    "name": s["name"], "sample_code": s["sample_code"], "batch": s["batch"],
                    "material": s["material"], "temperature": s["temperature"],
                    "duration": s["duration"], "preparation_date": s["preparation_date"],
                    "radiation_target": s["radiation_target"], "wavelength": s["wavelength"],
                    "notes": s["notes"], "tags": s["tags"], "links_json": s["links_json"],
                    "created_at": s["created_at"], "updated_at": s["updated_at"],
                    "deleted_at": s["deleted_at"], "sync_rev": int(s["sync_rev"]),
                }
                for s in samples
            ],
            "batches": [
                {
                    "uuid": b["uuid"], "sample_uuid": b["sample_uuid"],
                    "name": b["name"], "source_path": b["source_path"], "notes": b["notes"],
                    "created_at": b["created_at"], "updated_at": b["updated_at"],
                    "deleted_at": b["deleted_at"], "sync_rev": int(b["sync_rev"]),
                }
                for b in batches
            ],
            "analysis_presets": [
                {
                    "uuid": pr["uuid"], "project_uuid": pr["project_uuid"],
                    "name": pr["name"], "pipeline_json": pr["pipeline_json"],
                    "created_at": pr["created_at"], "updated_at": pr["updated_at"],
                    "sync_rev": int(pr["sync_rev"]),
                }
                for pr in presets
            ],
            "material_profiles": [
                {
                    "uuid": mp["uuid"], "project_uuid": mp["project_uuid"],
                    "name": mp["name"], "family": mp["family"], "formula": mp["formula"],
                    "ni_fraction": mp["ni_fraction"], "li_tm_ratio": mp["li_tm_ratio"],
                    "dopants_json": mp["dopants_json"], "wavelength": mp["wavelength"],
                    "instrument_name": mp["instrument_name"],
                    "reference_dataset_uuid": mp["ref_ds_uuid"],
                    "thresholds_json": mp["thresholds_json"],
                    "created_at": mp["created_at"], "updated_at": mp["updated_at"],
                    "sync_rev": int(mp["sync_rev"]),
                }
                for mp in profiles
            ],
            "datasets": [
                {
                    "uuid": d["uuid"], "sample_uuid": d["sample_uuid"], "batch_uuid": d["batch_uuid"],
                    "name": d["name"], "original_filename": d["original_filename"],
                    "source_path": d["source_path"], "file_hash": d["file_hash"],
                    "x_axis_type": d["x_axis_type"],
                    "acquisition_wavelength": d["acquisition_wavelength"],
                    "x_column": d["x_column"], "y_column": d["y_column"],
                    "x_min": d["x_min"], "x_max": d["x_max"], "step": d["step"],
                    "point_count": d["point_count"], "grid": d["grid"],
                    "imported_at": d["imported_at"], "created_at": d["created_at"],
                    "updated_at": d["updated_at"], "deleted_at": d["deleted_at"],
                    "sync_rev": int(d["sync_rev"]),
                }
                for d in datasets
            ],
            "analyses": analyses_out,
            "ec_cells": [serialize_ec_cell(self.db, c, c["sample_uuid"]) for c in ec_cells],
            "ec_analyses": [
                {
                    "uuid": ea["uuid"], "cell_uuid": ea["cell_uuid"], "kind": ea["kind"],
                    "params_json": ea["params_json"], "params_hash": ea["params_hash"],
                    "result_json": ea["result_json"], "is_active": int(ea["is_active"]),
                    "created_at": ea["created_at"], "updated_at": ea["updated_at"],
                    "sync_rev": int(ea["sync_rev"]),
                }
                for ea in ec_analyses
            ],
            "chi_datasets": [
                {
                    "uuid": h["uuid"], "sample_uuid": h["sample_uuid"], "kind": h["kind"],
                    "name": h["name"], "source_path": h["source_path"], "sha256": h["sha256"],
                    "point_count": h["point_count"], "fit_json": h["fit_json"],
                    "updated_at": h["updated_at"], "deleted_at": h["deleted_at"],
                    "sync_rev": int(h["sync_rev"]),
                }
                for h in chi_datasets
            ],
        }

        marked_ids = [
            (table, [(r["id"], r["sync_rev"], r["uuid"]) for r in rows])
            for table, rows in (
                ("projects", projects), ("samples", samples), ("batches", batches),
                ("analysis_presets", presets), ("material_profiles", profiles), ("datasets", datasets),
                ("analyses", analyses), ("peaks", peaks), ("domain_results", results),
                ("ec_cells", ec_cells), ("ec_analyses", ec_analyses), ("chi_datasets", chi_datasets),
            )
        ]
        updated = _updated_uuids(payload)
        tombstones = [t for t in self._pending_deletions(selected_projects) if t["entity_uuid"] not in updated]
        tomb_ids = [t["id"] for t in tombstones]
        tomb_out = [
            {
                "entity_type": t["entity_type"],
                "entity_uuid": t["entity_uuid"],
                "project_uuid": t["project_uuid"],
                "deleted_at": t["deleted_at"],
                "device_id": t["device_id"],
            }
            for t in tombstones
        ]
        return {"upserts": payload, "tombstones": tomb_out}, blobs, marked_ids, tomb_ids

    def _upload_blobs(
        self, remote: RemoteStore, blobs: list[dict[str, str]], task: SyncTask, pushed: dict,
    ) -> None:
        if not blobs:
            return
        task.phase = f"核对并上传原始文件（共 {len(blobs)} 个）"
        task.total = len(blobs)
        seen = set()
        for idx, blob in enumerate(blobs, 1):
            if task.cancel.is_set():
                raise SyncError("同步已取消")
            sha = blob["sha256"]
            src = self.store.abs_path(blob["stored_path"])
            if not src.is_file() or sha256_of_file(src) != sha:
                raise SyncError(f"原件缺失或损坏，已保留待同步记录：{blob['filename']}")
            key = _blob_key(sha)
            if sha not in seen and not remote.exists(key):
                remote.upload_file(key, src)
                task.bytes_transferred += src.stat().st_size
                pushed["blobs"] += 1
            seen.add(sha)
            task.done = idx

    def _run_sync(
        self, task: SyncTask, cfg: RemoteConfig, direction: str, full_resync: bool = False
    ) -> None:
        if not self.db.library_operation.acquire(blocking=False):
            task.error = "正在导入或同步数据，请等待完成后再试"
            task.status = "error"
            return
        try:
            remote = create_remote(cfg)
            selected_projects = set(self._raw_config().get("selectedProjectUuids") or [])
            task.phase = "检查远端仓库"
            self._ensure_repo(remote)

            pulled = {
                "ops": 0,
                "datasets": 0,
                "ec_cells": 0,
                "chi_datasets": 0,
                "updated": 0,
                "deleted": 0,
                "conflicts": 0,
            }
            if direction in ("both", "pull"):
                pulled = self._pull_pending(remote, task, selected_projects, full_resync=full_resync)

            pushed = {"blobs": 0, "opSeq": None}
            if direction in ("both", "push"):
                op_body, blobs, marked_ids, tomb_ids = self._collect_dirty_payload(selected_projects)
                has_changes = any(op_body["upserts"].values()) or bool(op_body["tombstones"])
                if has_changes:
                    self._upload_blobs(remote, blobs, task, pushed)

                    device_id = self.db.get_device_id()
                    task.phase = "提交增量变更"
                    self._acquire_lock(remote, device_id)
                    try:
                        # 获取锁后再次检查是否有并发新 op
                        ops_now = self._list_remote_ops(remote)
                        last_seq = int(self.db.get_meta("last_remote_seq") or 0)
                        if any(op[0] > last_seq for op in ops_now):
                            extra = self._pull_pending(remote, task, selected_projects)
                            for k in pulled:
                                pulled[k] += extra[k]
                            # 冲突项不强制覆盖远端
                            op_body, blobs, marked_ids, tomb_ids = self._collect_dirty_payload(selected_projects)
                            self._upload_blobs(remote, blobs, task, pushed)

                        if any(op_body["upserts"].values()) or op_body["tombstones"]:
                            for sha in {b["sha256"] for b in blobs}:
                                if not remote.exists(_blob_key(sha)):
                                    raise SyncError(f"远端缺少原件 {sha[:12]}，已保留待同步记录")
                            if task.cancel.is_set():
                                raise SyncError("同步已取消")
                            if selected_projects != set(self._raw_config().get("selectedProjectUuids") or []):
                                raise SyncError("同步项目范围已变更，请重新同步")
                            max_seq = max((op[0] for op in self._list_remote_ops(remote)), default=0)
                            next_seq = max_seq + 1
                            op_payload = {
                                "seq": next_seq,
                                "device_id": device_id,
                                "created_at": utc_now_iso(),
                                **op_body,
                            }
                            compressed = gzip.compress(
                                json.dumps(op_payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                            )
                            remote.put_bytes(
                                f"ops/{next_seq:08d}_{device_id}.json.gz",
                                compressed,
                                content_type="application/gzip",
                            )
                            task.bytes_transferred += len(compressed)
                            pushed["opSeq"] = next_seq

                            with self.db.transaction() as conn:
                                for table, revisions in marked_ids:
                                    conn.executemany(
                                        f"UPDATE {table} SET dirty=0 WHERE id=? AND sync_rev=? AND uuid=?",
                                        revisions,
                                    )
                                if tomb_ids:
                                    tph = ",".join("?" for _ in tomb_ids)
                                    conn.execute(
                                        f"UPDATE sync_tombstones SET synced = 1 WHERE id IN ({tph})",
                                        tuple(tomb_ids),
                                    )
                                self.db.set_meta("last_remote_seq", str(next_seq))

                            if next_seq % _COMPACT_EVERY_OPS == 0 and not selected_projects:
                                with self.db.transaction():
                                    snap = None
                                    if not self._dirty_count() and not self.db.query_one(
                                        "SELECT 1 FROM sync_conflicts WHERE resolved_at IS NULL LIMIT 1"
                                    ):
                                        snap, files = snapshot_library(self.db, include_trash=True)
                            else:
                                snap = None
                            if snap is not None and all(remote.exists(_blob_key(b["sha256"])) for b in files):
                                snap_gz = gzip.compress(
                                    json.dumps(snap, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                                )
                                remote.put_bytes(
                                    f"manifests/base_{next_seq:08d}.json.gz",
                                    snap_gz,
                                    content_type="application/gzip",
                                )
                    finally:
                        self._release_lock(remote, device_id)

            self.db.set_meta("last_sync_at", utc_now_iso())
            task.result = {
                "pulled": pulled,
                "pushed": pushed,
                "lastSyncAt": self.db.get_meta("last_sync_at"),
                "dirtyCount": self._dirty_count(),
            }
            # 前端看到 done 后可立即关闭引擎安装更新，此时必须已完成读库并交付结果。
            task.phase = "完成"
            task.status = "done"
        except Exception as exc:
            if str(getattr(exc, "reason", "")) == "同步已取消":
                task.status = "cancelled"
                task.phase = "已取消"
            else:
                task.error = getattr(exc, "reason", f"同步失败：{exc}")
                task.detail = getattr(exc, "detail", str(exc))
                task.status = "error"
        finally:
            self.db.library_operation.release()

    # ---------- 冲突列表与解决 ----------

    def conflicts_list(self) -> dict[str, Any]:
        rows = self.db.query_all(
            """SELECT id, entity_type, entity_uuid, title, local_json, remote_json,
                      remote_device, created_at
               FROM sync_conflicts
               WHERE resolved_at IS NULL
               ORDER BY id"""
        )
        items = []
        for r in rows:
            try:
                local_obj = json.loads(r["local_json"])
            except json.JSONDecodeError:
                local_obj = {}
            try:
                remote_obj = json.loads(r["remote_json"])
            except json.JSONDecodeError:
                remote_obj = {}
            items.append({
                "id": r["id"],
                "entityType": r["entity_type"],
                "entityUuid": r["entity_uuid"],
                "title": r["title"],
                "localUpdatedAt": local_obj.get("updated_at"),
                "remoteUpdatedAt": remote_obj.get("updated_at"),
                "remoteDevice": r["remote_device"],
                "createdAt": r["created_at"],
            })
        return {"conflicts": items}

    def conflict_resolve(self, conflict_id: int, choice: str) -> dict[str, Any]:
        if choice not in ("local", "remote"):
            raise SyncError("请选择保留本地或采用远端")
        row = self.db.query_one(
            "SELECT * FROM sync_conflicts WHERE id = ? AND resolved_at IS NULL",
            (int(conflict_id),),
        )
        if row is None:
            raise SyncError("冲突记录不存在或已解决")
        if choice == "remote":
            remote_obj = json.loads(row["remote_json"])
            etype = row["entity_type"]
            payload_map = {
                "analyses": {"analyses": [remote_obj]},
                "chi_datasets": {"chi_datasets": [remote_obj]},
                "ec_analyses": {"ec_analyses": [remote_obj]},
            }
            payload = payload_map.get(etype)
            if payload:
                apply_serialized_payload(
                    self.db,
                    self.store,
                    payload,
                    blob_resolver=lambda sha: self._find_local_blob(sha),
                    mark_dirty=False,
                    duplicate_policy="overwrite_analysis",
                )
            if self._on_mutated:
                self._on_mutated()
        else:
            # 保留本地：确保本地仍为 dirty，使下次同步推送覆盖远端
            table = row["entity_type"]
            if table in SYNC_TABLES:
                self.db.execute(
                    f"""UPDATE {table} SET dirty = 1, sync_rev = sync_rev + 1,
                               updated_at = datetime('now') WHERE uuid = ?""",
                    (row["entity_uuid"],),
                )
        self.db.execute(
            "UPDATE sync_conflicts SET resolved_at = datetime('now') WHERE id = ?",
            (int(conflict_id),),
        )
        return {"id": int(conflict_id), "choice": choice}
