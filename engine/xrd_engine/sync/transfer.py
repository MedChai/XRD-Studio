"""归档包（.xrdpkg）导出、预检与合并/恢复导入（含 XRD 与电化学 CEX/CHI）。"""

from __future__ import annotations

import hashlib
import json
import re
import shutil
from collections.abc import Callable
from contextlib import closing, suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, RLock, Thread
from typing import Any
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, is_zipfile

from ..database.db import SCHEMA_VERSION, Database
from ..services.data_store import DataStore, sha256_of_file
from .serialization import analysis_content_hash, parse_ts, snapshot_library

PACKAGE_FORMAT_VERSION = 1
_ALREADY_COMPRESSED_SUFFIXES = {".zip", ".gz", ".xz", ".bz2", ".7z", ".png", ".jpg"}


class TransferError(Exception):
    """归档导出/导入错误。"""

    def __init__(self, reason: str, detail: str = ""):
        super().__init__(reason)
        self.reason = reason
        self.detail = detail


@dataclass
class TransferTask:
    kind: str  # "export" | "import"
    id: str = field(default_factory=lambda: uuid4().hex)
    cancel: Event = field(default_factory=Event)
    status: str = "queued"  # queued | running | done | error | cancelled
    phase: str = ""
    done: int = 0
    total: int = 0
    bytes_processed: int = 0
    error: str = ""
    detail: str = ""
    result: dict[str, Any] = field(default_factory=dict)

    def payload(self) -> dict[str, Any]:
        return {
            "taskId": self.id,
            "kind": self.kind,
            "status": self.status,
            "phase": self.phase,
            "done": self.done,
            "total": self.total,
            "bytesProcessed": self.bytes_processed,
            "error": self.error,
            "detail": self.detail,
            "result": self.result,
        }


# 按外键依赖排序。切换时逆序删除、正序写入，本机监听表和配置不参与替换。
_RESTORE_TABLES = (
    "projects", "samples", "batches", "datasets", "analysis_presets", "material_profiles",
    "analyses", "peaks", "domain_results", "ec_cells", "ec_cycles", "ec_analyses", "chi_datasets",
)
_TOP_LEVEL = tuple(t for t in _RESTORE_TABLES if t not in ("peaks", "domain_results", "ec_cycles"))


def _counts(payload: dict) -> dict[str, int]:
    aliases = {"analysis_presets": "presets", "material_profiles": "profiles"}
    return {aliases.get(t, t): len(payload[t]) for t in _TOP_LEVEL}


def _validate_index(payload: dict, manifest: dict) -> set[str]:
    ids = {}
    for table in _TOP_LEVEL:
        rows = payload.get(table)
        if not isinstance(rows, list):
            raise TransferError(f"归档包缺少有效的 {table} 数据表")
        ids[table] = {row.get("uuid") for row in rows}
        if len(ids[table]) != len(rows) or not all(ids[table]):
            raise TransferError(f"归档包 {table} 的 UUID 缺失或重复")
    counts = _counts(payload)
    if any(counts.get(k) != v for k, v in manifest.get("counts", {}).items()):
        raise TransferError("归档包清单与实际记录数量不符")
    for table, key, parent in (
        ("samples", "project_uuid", "projects"), ("analysis_presets", "project_uuid", "projects"),
        ("material_profiles", "project_uuid", "projects"), ("batches", "sample_uuid", "samples"),
        ("datasets", "sample_uuid", "samples"), ("analyses", "dataset_uuid", "datasets"),
        ("ec_cells", "sample_uuid", "samples"), ("ec_analyses", "cell_uuid", "ec_cells"),
        ("chi_datasets", "sample_uuid", "samples"),
    ):
        if any(row.get(key) not in ids[parent] for row in payload[table]):
            raise TransferError(f"归档包 {table} 缺少对应的 {parent} 记录")
    batch_samples = {b["uuid"]: b["sample_uuid"] for b in payload["batches"]}
    for row in payload["datasets"]:
        if row.get("batch_uuid") and batch_samples.get(row["batch_uuid"]) != row["sample_uuid"]:
            raise TransferError("归档包中的批次与实验不匹配")
    for rec in payload["analyses"]:
        if rec.get("preset_uuid") and rec["preset_uuid"] not in ids["analysis_presets"]:
            raise TransferError("归档包缺少分析预设")
        if any(r.get("profile_uuid") and r["profile_uuid"] not in ids["material_profiles"]
               for r in rec.get("domain_results", [])):
            raise TransferError("归档包缺少分析使用的材料档案")
    if any(p.get("reference_dataset_uuid") and p["reference_dataset_uuid"] not in ids["datasets"]
           for p in payload["material_profiles"]):
        raise TransferError("归档包缺少材料档案引用的谱图")
    refs = {r.get("file_hash") for r in payload["datasets"] + payload["ec_cells"]}
    refs.update(r.get("sha256") for r in payload["chi_datasets"])
    if any(not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{64}", sha) for sha in refs):
        raise TransferError("归档包中的原件摘要无效")
    return refs


def _read_package(path: Path, dest: Path | None = None, task: TransferTask | None = None) -> tuple[dict, dict]:
    """预检和实际解包使用同一套校验，绝不把 ZIP 自带路径用作解压路径。"""
    try:
        with ZipFile(path) as zf:
            names = set(zf.namelist())
            if len(names) != len(zf.infolist()) or not {"manifest.json", "data.json"} <= names:
                raise TransferError("归档包索引缺失或包含重名文件")
            manifest = json.loads(zf.read("manifest.json"))
            if manifest.get("format_version") != PACKAGE_FORMAT_VERSION:
                raise TransferError("当前软件不支持该归档包格式，请检查版本")
            raw = zf.read("data.json")
            if hashlib.sha256(raw).hexdigest() != manifest.get("data_sha256"):
                raise TransferError("归档包索引校验失败，文件内容可能已损坏")
            # 格式 v1 的历史导出包和自动备份包把业务库版本固定写为 14。
            if not 14 <= manifest.get("schema_version", 0) <= SCHEMA_VERSION:
                raise TransferError("归档包业务库版本不兼容，请检查软件版本")
            if manifest.get("scope") not in ("library", "project", "sample"):
                raise TransferError("归档包导出范围无效")
            payload = json.loads(raw)
            refs = _validate_index(payload, manifest)
            blobs = manifest.get("blobs")
            if not isinstance(blobs, dict) or refs != set(blobs):
                raise TransferError("归档包清单缺少原件或与数据引用不符")
            if {n for n in names if n.startswith("blobs/")} != {f"blobs/{sha}" for sha in refs}:
                raise TransferError("归档包缺少原件或包含未登记文件")
            if task:
                task.total = len(refs) + 2
            if dest and sum(zf.getinfo(f"blobs/{s}").file_size for s in refs) > shutil.disk_usage(dest).free:
                raise TransferError("磁盘空间不足，无法解压归档包")
            for sha, meta in blobs.items():
                member = zf.getinfo(f"blobs/{sha}")
                if meta.get("sha256") != sha or meta.get("size") != member.file_size:
                    raise TransferError(f"原件 {sha[:12]} 的摘要或大小与清单不符")
                with zf.open(member) as src:
                    if dest:
                        file = dest / sha
                        with file.open("xb") as out:
                            shutil.copyfileobj(src, out, 1 << 20)
                        digest = sha256_of_file(file)
                    else:
                        digest = hashlib.file_digest(src, "sha256").hexdigest()
                if digest != sha:
                    raise TransferError(f"原件 {sha[:12]} 校验失败，归档包可能已损坏")
                if task:
                    task.bytes_processed += member.file_size
                    task.done += 1
                    if task.cancel.is_set():
                        raise TransferError("导入已取消")
            return manifest, payload
    except TransferError:
        raise
    except Exception as exc:
        raise TransferError("归档包校验失败，请检查文件是否完整", str(exc)) from exc


def _remap_payload_uuids(payload: dict[str, Any], *, project_name_suffix: str = "") -> dict[str, Any]:
    """为导入包重新生成全新 UUID（用于「作为新项目导入」，完全隔离现有库）。"""
    out = json.loads(json.dumps(payload, ensure_ascii=False))
    proj_map: dict[str, str] = {}
    samp_map: dict[str, str] = {}
    batch_map: dict[str, str] = {}
    preset_map: dict[str, str] = {}
    profile_map: dict[str, str] = {}
    ds_map: dict[str, str] = {}
    cell_map: dict[str, str] = {}

    for p in out.get("projects", []):
        new_id = str(uuid4())
        proj_map[p["uuid"]] = new_id
        p["uuid"] = new_id
        if project_name_suffix:
            p["name"] = f"{p['name']}{project_name_suffix}"
    for s in out.get("samples", []):
        new_id = str(uuid4())
        samp_map[s["uuid"]] = new_id
        s["uuid"] = new_id
        s["project_uuid"] = proj_map.get(s["project_uuid"], s["project_uuid"])
    for b in out.get("batches", []):
        new_id = str(uuid4())
        batch_map[b["uuid"]] = new_id
        b["uuid"] = new_id
        b["sample_uuid"] = samp_map.get(b["sample_uuid"], b["sample_uuid"])
    for pr in out.get("analysis_presets", []):
        new_id = str(uuid4())
        preset_map[pr["uuid"]] = new_id
        pr["uuid"] = new_id
        pr["project_uuid"] = proj_map.get(pr["project_uuid"], pr["project_uuid"])
    for d in out.get("datasets", []):
        new_id = str(uuid4())
        ds_map[d["uuid"]] = new_id
        d["uuid"] = new_id
        d["sample_uuid"] = samp_map.get(d["sample_uuid"], d["sample_uuid"])
        if d.get("batch_uuid"):
            d["batch_uuid"] = batch_map.get(d["batch_uuid"], d["batch_uuid"])
    for mp in out.get("material_profiles", []):
        new_id = str(uuid4())
        profile_map[mp["uuid"]] = new_id
        mp["uuid"] = new_id
        mp["project_uuid"] = proj_map.get(mp["project_uuid"], mp["project_uuid"])
        if mp.get("reference_dataset_uuid"):
            mp["reference_dataset_uuid"] = ds_map.get(mp["reference_dataset_uuid"])
    for a in out.get("analyses", []):
        a["uuid"] = str(uuid4())
        a["dataset_uuid"] = ds_map.get(a["dataset_uuid"], a["dataset_uuid"])
        if a.get("preset_uuid"):
            a["preset_uuid"] = preset_map.get(a["preset_uuid"])
        for pk in a.get("peaks", []):
            pk["uuid"] = str(uuid4())
        for dr in a.get("domain_results", []):
            dr["uuid"] = str(uuid4())
            if dr.get("profile_uuid"):
                dr["profile_uuid"] = profile_map.get(dr["profile_uuid"])
    for c in out.get("ec_cells", []):
        new_id = str(uuid4())
        cell_map[c["uuid"]] = new_id
        c["uuid"] = new_id
        c["sample_uuid"] = samp_map.get(c["sample_uuid"], c["sample_uuid"])
    for ea in out.get("ec_analyses", []):
        ea["uuid"] = str(uuid4())
        ea["cell_uuid"] = cell_map.get(ea["cell_uuid"], ea["cell_uuid"])
    for h in out.get("chi_datasets", []):
        h["uuid"] = str(uuid4())
        h["sample_uuid"] = samp_map.get(h["sample_uuid"], h["sample_uuid"])
    return out


class TransferManager:
    """管理 .xrdpkg 归档包导出、预检与导入的后台任务。"""

    def __init__(
        self,
        store: DataStore,
        db: Database,
        *,
        app_version: str,
        on_library_mutated: Callable[[], None] | None = None,
    ):
        self.store = store
        self.db = db
        self.app_version = app_version
        self._on_mutated = on_library_mutated
        self._lock = RLock()
        self._tasks: dict[str, TransferTask] = {}

    def _get_task(self, task_id: str) -> TransferTask:
        with self._lock:
            task = self._tasks.get(task_id)
        if task is None:
            raise TransferError("找不到对应的导出/导入任务")
        return task

    def status(self, task_id: str) -> dict[str, Any]:
        return self._get_task(str(task_id or "")).payload()

    def cancel(self, task_id: str) -> dict[str, Any]:
        task = self._get_task(str(task_id or ""))
        task.cancel.set()
        return task.payload()

    def export_start(self, params: dict[str, Any]) -> dict[str, Any]:
        scope = str(params.get("scope") or "library")
        if scope not in ("library", "project", "sample"):
            raise TransferError("不支持的导出范围")
        raw_path = str(params.get("path") or "").strip()
        if not raw_path:
            raise TransferError("请选择导出文件路径")
        target = Path(raw_path).expanduser()
        if target.suffix.lower() != ".xrdpkg":
            target = target.with_suffix(".xrdpkg")
        target_ids = [int(x) for x in (params.get("target_ids") or [])]
        include_trash = bool(params.get("include_trash", False))

        # 先同步校验范围是否有效，避免起线程才发现空项目
        with self.db.transaction():
            payload, blobs = snapshot_library(
                self.db, scope=scope, target_ids=target_ids, include_trash=include_trash
            )
        if scope != "library" and not payload["projects"]:
            raise TransferError("所选对象不存在或已在回收站中")

        task = TransferTask(kind="export", status="running", phase="准备打包", total=len(blobs) + 1)
        with self._lock:
            self._tasks[task.id] = task
        Thread(
            target=self._run_export,
            args=(task, target, scope, include_trash, payload, blobs),
            daemon=True,
        ).start()
        return {"taskId": task.id}

    def _run_export(
        self,
        task: TransferTask,
        target: Path,
        scope: str,
        include_trash: bool,
        payload: dict[str, Any],
        blobs: list[dict[str, str]],
    ) -> None:
        staging = target.with_name(f".{target.name}.{uuid4().hex}.tmp")
        missing_files: list[str] = []
        blob_manifest: dict[str, dict[str, Any]] = {}
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            with ZipFile(staging, "x", compression=ZIP_DEFLATED) as zf:
                task.phase = "写入原始数据文件"
                for idx, blob in enumerate(blobs):
                    if task.cancel.is_set():
                        task.status = "cancelled"
                        return
                    src = self.store.abs_path(blob["stored_path"])
                    sha = blob["sha256"]
                    if not src.is_file() or not sha or sha256_of_file(src) != sha:
                        missing_files.append(blob["filename"])
                    elif sha not in blob_manifest:
                        ext = Path(blob["filename"]).suffix.lower()
                        comp = ZIP_STORED if ext in _ALREADY_COMPRESSED_SUFFIXES else ZIP_DEFLATED
                        zf.write(src, f"blobs/{sha}", compress_type=comp)
                        size = src.stat().st_size
                        task.bytes_processed += size
                        blob_manifest[sha] = {
                            "sha256": sha,
                            "size": size,
                            "kind": blob["kind"],
                            "filename": blob["filename"],
                        }
                    task.done = idx + 1

                if missing_files:
                    task.result = {"missingFiles": missing_files}
                    raise TransferError(f"有 {len(missing_files)} 个原件缺失或损坏，未写入归档包")
                task.phase = "写入结构索引"
                data_bytes = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                zf.writestr("data.json", data_bytes, compress_type=ZIP_DEFLATED)
                manifest = {
                    "format_version": PACKAGE_FORMAT_VERSION,
                    "schema_version": SCHEMA_VERSION,
                    "app_version": self.app_version,
                    "scope": scope,
                    "include_trash": include_trash,
                    "exported_at": datetime.now(UTC).isoformat(timespec="seconds"),
                    "data_sha256": hashlib.sha256(data_bytes).hexdigest(),
                    "blobs": blob_manifest,
                    "counts": _counts(payload),
                }
                zf.writestr(
                    "manifest.json",
                    json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"),
                    compress_type=ZIP_DEFLATED,
                )
                task.done = task.total

            task.phase = "校验归档包"
            _read_package(staging)
            if task.cancel.is_set():
                task.status = "cancelled"
                return
            staging.replace(target)
            task.result = {
                "path": str(target),
                "bytes": target.stat().st_size,
                "counts": manifest["counts"],
                "missingFiles": missing_files,
            }
            task.phase = "完成"
            task.status = "done"
        except Exception as exc:
            task.error = getattr(exc, "reason", f"导出归档包失败：{exc}")
            task.detail = str(exc)
            task.phase = "导出失败"
            task.status = "error"
        finally:
            staging.unlink(missing_ok=True)

    def inspect_package(self, path_str: str) -> dict[str, Any]:
        """预检 .xrdpkg 归档包，返回内容摘要与冲突清单（不落库）。"""
        path = Path(str(path_str or "").strip()).expanduser()
        if not path.is_file() or not is_zipfile(path):
            raise TransferError("请选择有效的 .xrdpkg 归档包文件")
        manifest, payload = _read_package(path)

        existing_proj_uuids = {
            r["uuid"]: r["name"]
            for r in self.db.query_all("SELECT uuid, name FROM projects WHERE deleted_at IS NULL")
        }
        existing_proj_names = {
            r["name"]: r["id"]
            for r in self.db.query_all("SELECT id, name FROM projects WHERE deleted_at IS NULL")
        }
        existing_xrd_hashes = {
            r["file_hash"]
            for r in self.db.query_all(
                """SELECT d.file_hash FROM datasets d
                   JOIN samples s ON s.id = d.sample_id
                   JOIN projects p ON p.id = s.project_id
                   WHERE d.deleted_at IS NULL AND s.deleted_at IS NULL AND p.deleted_at IS NULL"""
            )
        }
        existing_ec_hashes = {
            r["file_hash"]
            for r in self.db.query_all(
                """SELECT c.file_hash FROM ec_cells c
                   JOIN samples s ON s.id = c.sample_id
                   JOIN projects p ON p.id = s.project_id
                   WHERE c.deleted_at IS NULL AND s.deleted_at IS NULL AND p.deleted_at IS NULL"""
            )
        }
        existing_chi_hashes = {
            r["sha256"]
            for r in self.db.query_all(
                """SELECT h.sha256 FROM chi_datasets h
                   JOIN samples s ON s.id = h.sample_id
                   JOIN projects p ON p.id = s.project_id
                   WHERE h.deleted_at IS NULL AND s.deleted_at IS NULL AND p.deleted_at IS NULL"""
            )
        }

        project_conflicts = [
            {"uuid": p["uuid"], "name": p["name"], "match": "uuid" if p["uuid"] in existing_proj_uuids else "name"}
            for p in payload.get("projects", [])
            if p["uuid"] in existing_proj_uuids or p["name"] in existing_proj_names
        ]
        dup_xrd = sum(1 for d in payload.get("datasets", []) if d["file_hash"] in existing_xrd_hashes)
        dup_cex = sum(1 for c in payload.get("ec_cells", []) if c["file_hash"] in existing_ec_hashes)
        dup_chi = sum(1 for h in payload.get("chi_datasets", []) if h["sha256"] in existing_chi_hashes)

        total_blob_bytes = sum(int(b.get("size") or 0) for b in (manifest.get("blobs") or {}).values())
        return {
            "path": str(path),
            "manifest": {
                "formatVersion": manifest["format_version"],
                "schemaVersion": manifest["schema_version"],
                "appVersion": manifest.get("app_version", ""),
                "scope": manifest.get("scope", "library"),
                "exportedAt": manifest.get("exported_at", ""),
                "includeTrash": bool(manifest.get("include_trash", False)),
                "counts": _counts(payload),
                "blobBytes": total_blob_bytes,
            },
            "projects": [{"uuid": p["uuid"], "name": p["name"]} for p in payload.get("projects", [])],
            "conflicts": {
                "projects": project_conflicts,
                "duplicateXrd": dup_xrd,
                "duplicateCex": dup_cex,
                "duplicateChi": dup_chi,
            },
        }

    def import_start(self, params: dict[str, Any]) -> dict[str, Any]:
        path = Path(str(params.get("path") or "").strip()).expanduser()
        if not path.is_file() or not is_zipfile(path):
            raise TransferError("请选择有效的 .xrdpkg 归档包文件")
        mode = str(params.get("mode") or "merge")  # "merge" | "as_new" | "restore"
        if mode not in ("merge", "as_new", "restore"):
            raise TransferError("未知的导入模式")
        duplicate_policy = str(params.get("duplicate_policy") or "skip")  # "skip" | "overwrite_analysis"
        if duplicate_policy not in ("skip", "overwrite_analysis"):
            raise TransferError("未知的重复数据处理策略")
        target_project_id = params.get("target_project_id")
        if target_project_id is not None:
            target_project_id = int(target_project_id)

        info = self.inspect_package(str(path))
        if mode == "restore" and info["manifest"]["scope"] != "library":
            raise TransferError("只有整库备份包才能执行「整库替换恢复」")

        task = TransferTask(kind="import", status="running", phase="校验归档包", total=1)
        with self._lock:
            self._tasks[task.id] = task
        Thread(
            target=self._run_import,
            args=(task, path, mode, duplicate_policy, target_project_id),
            daemon=True,
        ).start()
        return {"taskId": task.id}

    def _backup_before_restore(self, task: TransferTask, payload: dict, blobs: list) -> None:
        ts = datetime.now().strftime("%Y%m%d_%H%M%S")
        backup = self.store.root / "backups" / f"pre_restore_{ts}_{uuid4().hex[:8]}.xrdpkg"
        export = TransferTask(kind="export", cancel=task.cancel, total=len(blobs) + 1)
        self._run_export(export, backup, "library", True, payload, blobs)
        if export.status != "done":
            task.result.update(export.result)
            raise TransferError(f"当前库自动备份未完成，已停止恢复。{export.error}")
        task.result["backupPath"] = str(backup)

    def _restore(self, task: TransferTask, tmp: Path, payload: dict) -> dict:
        task.phase = "备份当前数据"
        with self.db.transaction() as conn:
            version = conn.execute("PRAGMA data_version").fetchone()[0]
            previous, old_blobs = snapshot_library(self.db, include_trash=True)
            sequences = {r[0]: r[1] for r in conn.execute("SELECT name, seq FROM sqlite_sequence")
                         if r[0] in _RESTORE_TABLES}
        self._backup_before_restore(task, previous, old_blobs)
        # 进程若恰在提交前中断，磁盘可能已有未被引用的新目录。重试时跳过这些编号。
        for folder in (self.store.root / "projects").iterdir():
            if match := re.match(r"^(\d{1,18})-", folder.name):
                sequences["projects"] = max(sequences.get("projects", 0), int(match[1]))
        task.done += 1
        task.phase = "在临时库中验证恢复"
        staged = DataStore(tmp / "stage")
        with closing(Database(staged.db_path)) as db:
            with db.transaction() as conn:
                # 从旧库高水位继续分配，避免复用旧 ID、项目路径及仍在途的操作目标。
                conn.executemany("INSERT INTO sqlite_sequence(name, seq) VALUES (?, ?)", sequences.items())
                summary = apply_serialized_payload(
                    db, staged, payload, blob_resolver=lambda sha: tmp / sha, mark_dirty=True,
                    duplicate_policy="restore",
                )
            restored, files = snapshot_library(db, include_trash=True)
            if (restored != payload or db.query_all("PRAGMA foreign_key_check")
                    or db.query_one("PRAGMA integrity_check")[0] != "ok"):
                raise TransferError("临时库的记录或关联与归档包不一致，已停止恢复")
            for blob in files:
                if sha256_of_file(staged.abs_path(blob["stored_path"])) != blob["sha256"]:
                    raise TransferError(f"临时库原件校验失败：{blob['filename']}")
            if task.cancel.is_set():
                raise TransferError("恢复已取消")
            task.phase = "切换项目库"
            self._switch_library(db, staged, version, task)

        # 提交后才允许清理旧副本。清理失败只会留下冗余副本，不能逆向删除新库。
        for blob in old_blobs:
            with suppress(OSError):
                self.store.remove_stored(blob["stored_path"])
        return summary

    def _switch_library(self, db: Database, staged: DataStore, version: int, task: TransferTask) -> None:
        # 同卷移动到全新的目录，再原子提交 SQLite。进程中断时，提交前旧路径全部有效，
        # 提交后新路径全部有效。无需替换正在被其他线程读写的 WAL 数据库文件。
        moved: list[Path] = []
        try:
            with self.db.transaction() as conn:
                if conn.execute("PRAGMA data_version").fetchone()[0] != version:
                    raise TransferError("备份期间本地库已变更，请重新执行恢复")
                for folder in (staged.root / "projects").iterdir():
                    target = self.store.root / "projects" / folder.name
                    if target.exists():
                        raise TransferError("恢复目录已存在，已停止恢复以保护原件")
                    folder.rename(target)
                    moved.append(target)
                for table in reversed(_RESTORE_TABLES):
                    # 早期独立打开、尚未归档的 CHI 不属于项目树。
                    where = " WHERE sample_id IS NOT NULL" if table == "chi_datasets" else ""
                    conn.execute(f"DELETE FROM {table}{where}")
                conn.execute("DELETE FROM sync_tombstones")
                conn.execute("DELETE FROM sync_conflicts")
                conn.execute("DELETE FROM sync_meta WHERE key IN ('need_replay', 'last_sync_at')")
                # 保留设备、配置和已消费远端游标，避免下次同步重放旧删除。
                for table in _RESTORE_TABLES:
                    rows = db.query_all(f"SELECT * FROM {table}")
                    if rows:
                        columns = ",".join(rows[0].keys())
                        marks = ",".join("?" for _ in rows[0])
                        conn.executemany(f"INSERT INTO {table} ({columns}) VALUES ({marks})", rows)
                if conn.execute("PRAGMA foreign_key_check").fetchone():
                    raise TransferError("恢复数据的关联校验失败")
                if task.cancel.is_set():
                    raise TransferError("恢复已取消")
                if self._on_mutated:
                    self._on_mutated()
        except BaseException:
            for folder in moved:
                shutil.rmtree(folder, ignore_errors=True)
            raise

    def _run_import(
        self,
        task: TransferTask,
        path: Path,
        mode: str,
        duplicate_policy: str,
        target_project_id: int | None,
    ) -> None:
        if not self.db.library_operation.acquire(blocking=False):
            task.error = "正在同步或导入数据，请等待完成后再试"
            task.status = "error"
            return
        task.result = {"mode": mode, "backupPath": None}
        try:
            with TemporaryDirectory(prefix=".xrd-import-", dir=self.store.root / "cache",
                                    ignore_cleanup_errors=True) as tmp:
                tmp_dir = Path(tmp)
                task.phase = "解压并校验原件"
                manifest, payload = _read_package(path, tmp_dir, task)
                if mode == "restore":
                    if manifest["scope"] != "library":
                        raise TransferError("只有整库备份包才能执行「整库替换恢复」")
                    summary = self._restore(task, tmp_dir, payload)
                else:
                    if mode == "as_new":
                        names = {r["name"] for r in self.db.query_all("SELECT name FROM projects WHERE deleted_at IS NULL")}
                        need_suffix = any(p["name"] in names for p in payload["projects"])
                        payload = _remap_payload_uuids(payload, project_name_suffix=" (导入)" if need_suffix else "")
                    task.phase = "写入数据库与项目库"
                    created: list[str] = []
                    replaced: list[str] = []
                    try:
                        with self.db.transaction():
                            summary = apply_serialized_payload(
                                self.db, self.store, payload, blob_resolver=lambda sha: tmp_dir / sha,
                                mark_dirty=True, duplicate_policy=duplicate_policy,
                                match_project_by_name=(mode == "merge"), target_project_id=target_project_id,
                                created_stored_out=created, replaced_stored_out=replaced,
                            )
                            if self._on_mutated:
                                self._on_mutated()
                    except Exception:
                        for rel in created:
                            self.store.remove_stored(rel)
                        raise
                    for rel in replaced:
                        with suppress(OSError):
                            self.store.remove_stored(rel)
            task.done = task.total
            task.result.update(summary)
            task.phase = "完成"
            task.status = "done"
        except Exception as exc:
            task.error = getattr(exc, "reason", f"导入归档包失败：{exc}")
            task.detail = str(exc)
            task.phase = "已取消" if task.cancel.is_set() else "导入失败"
            task.status = "cancelled" if task.cancel.is_set() else "error"
        finally:
            self.db.library_operation.release()


def _should_apply_incoming(
    row: Any,
    incoming: dict[str, Any],
    *,
    mark_dirty: bool,
    strict_lww: bool = False,
) -> bool:
    """判断远端/导入记录是否应更新本地已存在行。

    常规前向同步拉取（mark_dirty=False 且非历史重放 strict_lww=False）且本地行未修改
    （dirty=0）时直接采用远端版本，避免同一秒内两次 datetime('now') 相等导致更新被跳过。
    历史重放（strict_lww=True）或本地已有未推送改动时，严格按 (updated_at, sync_rev) 比较，
    防止旧操作覆盖本地更新状态。
    """
    if not mark_dirty and not strict_lww and int(row["dirty"]) == 0:
        return True
    in_key = (parse_ts(incoming.get("updated_at")), int(incoming.get("sync_rev", 0)))
    cur_key = (parse_ts(row["updated_at"]), int(row["sync_rev"]))
    return in_key > cur_key


def apply_serialized_payload(
    db: Database,
    store: DataStore,
    payload: dict[str, Any],
    *,
    blob_resolver: Callable[[str], Path | None],
    mark_dirty: bool,
    duplicate_policy: str = "skip",
    match_project_by_name: bool = False,
    target_project_id: int | None = None,
    created_stored_out: list[str] | None = None,
    replaced_stored_out: list[str] | None = None,
    strict_lww: bool = False,
) -> dict[str, int]:
    """将序列化后的库数据落入本地 SQLite 与 DataStore（导入与同步共用）。"""
    dirty_val = 1 if mark_dirty else 0
    created_stored = created_stored_out if created_stored_out is not None else []
    counts = {
        "projects": 0,
        "samples": 0,
        "datasets": 0,
        "ec_cells": 0,
        "chi_datasets": 0,
        "updated": 0,
        "skipped": 0,
    }

    def _local_blob_by_hash(sha: str) -> Path | None:
        resolved = blob_resolver(sha)
        if resolved is not None and resolved.is_file():
            return resolved
        for sql in (
            "SELECT stored_path FROM datasets WHERE file_hash = ? LIMIT 1",
            "SELECT stored_path FROM ec_cells WHERE file_hash = ? LIMIT 1",
            "SELECT stored_path FROM chi_datasets WHERE sha256 = ? LIMIT 1",
        ):
            hit = db.query_one(sql, (sha,))
            if hit and hit["stored_path"]:
                candidate = store.abs_path(hit["stored_path"])
                if candidate.is_file():
                    return candidate
        return None

    proj_id_by_uuid: dict[str, int] = {}
    samp_id_by_uuid: dict[str, int] = {}
    batch_id_by_uuid: dict[str, int] = {}
    preset_id_by_uuid: dict[str, int] = {}
    profile_id_by_uuid: dict[str, int] = {}
    ds_id_by_uuid: dict[str, int] = {}
    skipped_ds_uuids: set[str] = set()
    cell_id_by_uuid: dict[str, int] = {}

    # 1. Projects
    for p in payload.get("projects", []):
        if target_project_id is not None and len(payload.get("projects", [])) == 1:
            row = db.query_one("SELECT id FROM projects WHERE id = ?", (target_project_id,))
            if row is not None:
                proj_id_by_uuid[p["uuid"]] = row["id"]
                continue
        row = db.query_one("SELECT * FROM projects WHERE uuid = ?", (p["uuid"],))
        if row is None and match_project_by_name:
            row = db.query_one(
                "SELECT * FROM projects WHERE name = ? AND deleted_at IS NULL ORDER BY id LIMIT 1",
                (p["name"],),
            )
        if row is not None:
            proj_id_by_uuid[p["uuid"]] = row["id"]
            if _should_apply_incoming(row, p, mark_dirty=mark_dirty, strict_lww=strict_lww):
                db.execute(
                    """UPDATE projects SET name=?, description=?, updated_at=?, deleted_at=?,
                              dirty=?, sync_rev=MAX(sync_rev, ?) WHERE id=?""",
                    (
                        p["name"], p.get("description", ""), p.get("updated_at") or row["updated_at"],
                        p.get("deleted_at"), dirty_val, int(p.get("sync_rev", 0)), row["id"],
                    ),
                )
                counts["updated"] += 1
        else:
            pid = db.insert(
                """INSERT INTO projects
                   (uuid, name, description, created_at, updated_at, deleted_at, dirty, sync_rev)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (
                    p["uuid"], p["name"], p.get("description", ""),
                    p.get("created_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    p.get("updated_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    p.get("deleted_at"), dirty_val, int(p.get("sync_rev", 0)),
                ),
            )
            proj_id_by_uuid[p["uuid"]] = pid
            counts["projects"] += 1

    # 2. Samples
    for s in payload.get("samples", []):
        pid = proj_id_by_uuid.get(s["project_uuid"])
        if pid is None:
            pr = db.query_one("SELECT id FROM projects WHERE uuid = ?", (s["project_uuid"],))
            if pr is None:
                continue
            pid = pr["id"]
            proj_id_by_uuid[s["project_uuid"]] = pid
        row = db.query_one("SELECT * FROM samples WHERE uuid = ?", (s["uuid"],))
        if row is not None:
            samp_id_by_uuid[s["uuid"]] = row["id"]
            if _should_apply_incoming(row, s, mark_dirty=mark_dirty, strict_lww=strict_lww):
                db.execute(
                    """UPDATE samples SET project_id=?, name=?, sample_code=?, batch=?, material=?,
                              temperature=?, duration=?, preparation_date=?, radiation_target=?,
                              wavelength=?, notes=?, tags=?, links_json=?, updated_at=?, deleted_at=?,
                              dirty=?, sync_rev=MAX(sync_rev, ?) WHERE id=?""",
                    (
                        pid, s["name"], s.get("sample_code", ""), s.get("batch", ""),
                        s.get("material", ""), s.get("temperature", ""), s.get("duration", ""),
                        s.get("preparation_date", ""), s.get("radiation_target", "Cu"),
                        s.get("wavelength", 1.5418), s.get("notes", ""), s.get("tags", ""),
                        s.get("links_json", "[]"), s.get("updated_at") or row["updated_at"],
                        s.get("deleted_at"), dirty_val, int(s.get("sync_rev", 0)), row["id"],
                    ),
                )
                counts["updated"] += 1
        else:
            sid = db.insert(
                """INSERT INTO samples
                   (uuid, project_id, name, sample_code, batch, material, temperature, duration,
                    preparation_date, radiation_target, wavelength, notes, tags, links_json,
                    created_at, updated_at, deleted_at, dirty, sync_rev)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    s["uuid"], pid, s["name"], s.get("sample_code", ""), s.get("batch", ""),
                    s.get("material", ""), s.get("temperature", ""), s.get("duration", ""),
                    s.get("preparation_date", ""), s.get("radiation_target", "Cu"),
                    s.get("wavelength", 1.5418), s.get("notes", ""), s.get("tags", ""),
                    s.get("links_json", "[]"),
                    s.get("created_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    s.get("updated_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    s.get("deleted_at"), dirty_val, int(s.get("sync_rev", 0)),
                ),
            )
            samp_id_by_uuid[s["uuid"]] = sid
            counts["samples"] += 1

    # 3. Batches
    for b in payload.get("batches", []):
        sid = samp_id_by_uuid.get(b["sample_uuid"])
        if sid is None:
            sr = db.query_one("SELECT id FROM samples WHERE uuid = ?", (b["sample_uuid"],))
            if sr is None:
                continue
            sid = sr["id"]
            samp_id_by_uuid[b["sample_uuid"]] = sid
        row = db.query_one("SELECT * FROM batches WHERE uuid = ?", (b["uuid"],))
        if row is not None:
            batch_id_by_uuid[b["uuid"]] = row["id"]
            if _should_apply_incoming(row, b, mark_dirty=mark_dirty, strict_lww=strict_lww):
                db.execute(
                    """UPDATE batches SET name=?, source_path=?, notes=?, updated_at=?, deleted_at=?,
                              dirty=?, sync_rev=MAX(sync_rev, ?) WHERE id=?""",
                    (
                        b["name"], b.get("source_path", ""), b.get("notes", ""),
                        b.get("updated_at") or row["updated_at"], b.get("deleted_at"),
                        dirty_val, int(b.get("sync_rev", 0)), row["id"],
                    ),
                )
                counts["updated"] += 1
        else:
            bid = db.insert(
                """INSERT INTO batches
                   (uuid, sample_id, name, source_path, notes, created_at, updated_at, deleted_at, dirty, sync_rev)
                   VALUES (?,?,?,?,?,?,?,?,?,?)""",
                (
                    b["uuid"], sid, b["name"], b.get("source_path", ""), b.get("notes", ""),
                    b.get("created_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    b.get("updated_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    b.get("deleted_at"), dirty_val, int(b.get("sync_rev", 0)),
                ),
            )
            batch_id_by_uuid[b["uuid"]] = bid
            counts["updated"] += 1

    # 4. Analysis Presets
    for pr in payload.get("analysis_presets", []):
        pid = proj_id_by_uuid.get(pr["project_uuid"])
        if pid is None:
            prow = db.query_one("SELECT id FROM projects WHERE uuid = ?", (pr["project_uuid"],))
            if prow is None:
                continue
            pid = prow["id"]
            proj_id_by_uuid[pr["project_uuid"]] = pid
        row = db.query_one("SELECT * FROM analysis_presets WHERE uuid = ?", (pr["uuid"],))
        if row is not None:
            preset_id_by_uuid[pr["uuid"]] = row["id"]
            if _should_apply_incoming(row, pr, mark_dirty=mark_dirty, strict_lww=strict_lww):
                db.execute(
                    """UPDATE analysis_presets SET name=?, pipeline_json=?, updated_at=?,
                              dirty=?, sync_rev=MAX(sync_rev, ?) WHERE id=?""",
                    (
                        pr["name"], pr.get("pipeline_json", "{}"),
                        pr.get("updated_at") or row["updated_at"],
                        dirty_val, int(pr.get("sync_rev", 0)), row["id"],
                    ),
                )
                counts["updated"] += 1
        else:
            pr_id = db.insert(
                """INSERT INTO analysis_presets
                   (uuid, project_id, name, pipeline_json, created_at, updated_at, dirty, sync_rev)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (
                    pr["uuid"], pid, pr["name"], pr.get("pipeline_json", "{}"),
                    pr.get("created_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    pr.get("updated_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    dirty_val, int(pr.get("sync_rev", 0)),
                ),
            )
            preset_id_by_uuid[pr["uuid"]] = pr_id
            counts["updated"] += 1

    # 5. Datasets (XRD)
    for d in payload.get("datasets", []):
        sid = samp_id_by_uuid.get(d["sample_uuid"])
        if sid is None:
            sr = db.query_one("SELECT id FROM samples WHERE uuid = ?", (d["sample_uuid"],))
            if sr is None:
                continue
            sid = sr["id"]
            samp_id_by_uuid[d["sample_uuid"]] = sid
        bid = batch_id_by_uuid.get(d["batch_uuid"]) if d.get("batch_uuid") else None
        if d.get("batch_uuid") and bid is None:
            br = db.query_one("SELECT id FROM batches WHERE uuid = ?", (d["batch_uuid"],))
            bid = br["id"] if br else None

        row = db.query_one("SELECT * FROM datasets WHERE uuid = ?", (d["uuid"],))
        if row is None and duplicate_policy in ("skip", "overwrite_analysis"):
            dup = db.query_one(
                """SELECT d.* FROM datasets d
                   JOIN samples s ON s.id = d.sample_id
                   JOIN projects p ON p.id = s.project_id
                   WHERE d.file_hash = ? AND d.deleted_at IS NULL
                     AND s.deleted_at IS NULL AND p.deleted_at IS NULL
                   LIMIT 1""",
                (d["file_hash"],),
            )
            if dup is not None and match_project_by_name:
                ds_id_by_uuid[d["uuid"]] = dup["id"]
                if duplicate_policy == "skip":
                    counts["skipped"] += 1
                    skipped_ds_uuids.add(d["uuid"])
                continue

        if row is not None:
            ds_id_by_uuid[d["uuid"]] = row["id"]
            if _should_apply_incoming(row, d, mark_dirty=mark_dirty, strict_lww=strict_lww):
                db.execute(
                    """UPDATE datasets SET sample_id=?, batch_id=?, name=?, x_axis_type=?,
                              acquisition_wavelength=?, x_column=?, y_column=?, x_min=?, x_max=?,
                              step=?, point_count=?, grid=?, updated_at=?, deleted_at=?,
                              dirty=?, sync_rev=MAX(sync_rev, ?) WHERE id=?""",
                    (
                        sid, bid, d["name"], d.get("x_axis_type", "two_theta"),
                        d.get("acquisition_wavelength"), d.get("x_column"), d.get("y_column"),
                        d.get("x_min"), d.get("x_max"), d.get("step"), d.get("point_count"),
                        d.get("grid", "uniform"), d.get("updated_at") or row["updated_at"],
                        d.get("deleted_at"), dirty_val, int(d.get("sync_rev", 0)), row["id"],
                    ),
                )
                counts["updated"] += 1
        else:
            blob_path = _local_blob_by_hash(d["file_hash"])
            if blob_path is None:
                raise TransferError(f"缺少 XRD 数据文件：{d['original_filename']}")
            srow = db.query_one("SELECT project_id FROM samples WHERE id = ?", (sid,))
            proj_folder = db.project_storage_folder(srow["project_id"])
            stored, _ = store.import_from_blob(
                blob_path,
                d["original_filename"],
                d.get("source_path") or d["original_filename"],
                {"sample_id": sid},
                project_folder=proj_folder,
            )
            created_stored.append(stored)
            did = db.insert(
                """INSERT INTO datasets
                   (uuid, sample_id, name, original_filename, source_path, stored_path, file_hash,
                    x_axis_type, acquisition_wavelength, x_column, y_column, x_min, x_max, step,
                    point_count, grid, batch_id, imported_at, created_at, updated_at, deleted_at,
                    dirty, sync_rev)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    d["uuid"], sid, d["name"], d["original_filename"],
                    d.get("source_path", ""), stored, d["file_hash"],
                    d.get("x_axis_type", "two_theta"), d.get("acquisition_wavelength"),
                    d.get("x_column"), d.get("y_column"), d.get("x_min"), d.get("x_max"),
                    d.get("step"), d.get("point_count"), d.get("grid", "uniform"), bid,
                    d.get("imported_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    d.get("created_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    d.get("updated_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    d.get("deleted_at"), dirty_val, int(d.get("sync_rev", 0)),
                ),
            )
            ds_id_by_uuid[d["uuid"]] = did
            counts["datasets"] += 1

    # 6. Material Profiles
    for mp in payload.get("material_profiles", []):
        pid = proj_id_by_uuid.get(mp["project_uuid"])
        if pid is None:
            prow = db.query_one("SELECT id FROM projects WHERE uuid = ?", (mp["project_uuid"],))
            if prow is None:
                continue
            pid = prow["id"]
        ref_ds_id = None
        if mp.get("reference_dataset_uuid"):
            ref_ds_id = ds_id_by_uuid.get(mp["reference_dataset_uuid"])
            if ref_ds_id is None:
                dr = db.query_one("SELECT id FROM datasets WHERE uuid = ?", (mp["reference_dataset_uuid"],))
                ref_ds_id = dr["id"] if dr else None
        row = db.query_one("SELECT * FROM material_profiles WHERE uuid = ?", (mp["uuid"],))
        if row is not None:
            profile_id_by_uuid[mp["uuid"]] = row["id"]
            if _should_apply_incoming(row, mp, mark_dirty=mark_dirty, strict_lww=strict_lww):
                db.execute(
                    """UPDATE material_profiles
                       SET project_id=?, name=?, family=?, formula=?, ni_fraction=?, li_tm_ratio=?,
                           dopants_json=?, wavelength=?, instrument_name=?, reference_dataset_id=?,
                           thresholds_json=?, updated_at=?, dirty=?, sync_rev=MAX(sync_rev, ?)
                       WHERE id=?""",
                    (
                        pid, mp["name"], mp.get("family", "high_ni_layered"),
                        mp.get("formula", ""), mp.get("ni_fraction"), mp.get("li_tm_ratio"),
                        mp.get("dopants_json", "{}"), mp.get("wavelength"), mp.get("instrument_name", ""),
                        ref_ds_id, mp.get("thresholds_json", "{}"),
                        mp.get("updated_at") or row["updated_at"],
                        dirty_val, int(mp.get("sync_rev", 0)), row["id"],
                    ),
                )
                counts["updated"] += 1
        else:
            mp_id = db.insert(
                """INSERT INTO material_profiles
                   (uuid, project_id, name, family, formula, ni_fraction, li_tm_ratio, dopants_json,
                    wavelength, instrument_name, reference_dataset_id, thresholds_json,
                    created_at, updated_at, dirty, sync_rev)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    mp["uuid"], pid, mp["name"], mp.get("family", "high_ni_layered"),
                    mp.get("formula", ""), mp.get("ni_fraction"), mp.get("li_tm_ratio"),
                    mp.get("dopants_json", "{}"), mp.get("wavelength"), mp.get("instrument_name", ""),
                    ref_ds_id, mp.get("thresholds_json", "{}"),
                    mp.get("created_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    mp.get("updated_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    dirty_val, int(mp.get("sync_rev", 0)),
                ),
            )
            profile_id_by_uuid[mp["uuid"]] = mp_id
            counts["updated"] += 1

    # 7. Analyses (atomic snapshots with peaks & domain_results)
    for a in payload.get("analyses", []):
        if a["dataset_uuid"] in skipped_ds_uuids:
            continue
        did = ds_id_by_uuid.get(a["dataset_uuid"])
        if did is None:
            dr = db.query_one("SELECT id FROM datasets WHERE uuid = ?", (a["dataset_uuid"],))
            if dr is None:
                continue
            did = dr["id"]
            ds_id_by_uuid[a["dataset_uuid"]] = did
        preset_id = preset_id_by_uuid.get(a["preset_uuid"]) if a.get("preset_uuid") else None
        if a.get("preset_uuid") and preset_id is None:
            pr = db.query_one("SELECT id FROM analysis_presets WHERE uuid = ?", (a["preset_uuid"],))
            preset_id = pr["id"] if pr else None

        existing = db.query_one("SELECT * FROM analyses WHERE uuid = ?", (a["uuid"],))
        if duplicate_policy != "restore" and existing is None and int(a.get("is_active", 1)) == 1:
            existing = db.query_one(
                "SELECT * FROM analyses WHERE dataset_id = ? AND is_active = 1", (did,)
            )
        if existing is not None:
            if duplicate_policy == "skip" and existing["uuid"] != a["uuid"] and existing["pipeline_json"] != "{}":
                continue
            if strict_lww and not _should_apply_incoming(existing, a, mark_dirty=mark_dirty, strict_lww=True):
                continue
            local_snap = {
                "pipeline_json": existing["pipeline_json"],
                "is_active": existing["is_active"],
                "annotation_json": existing["annotation_json"],
                "peaks_pipeline_hash": existing["peaks_pipeline_hash"],
                "peaks": [
                    dict(r)
                    for r in db.query_all(
                        "SELECT * FROM peaks WHERE analysis_id = ? ORDER BY position, id",
                        (existing["id"],),
                    )
                ],
                "domain_results": [
                    dict(r)
                    for r in db.query_all(
                        "SELECT * FROM domain_results WHERE analysis_id = ? ORDER BY domain, id",
                        (existing["id"],),
                    )
                ],
            }
            if existing["uuid"] == a["uuid"] and analysis_content_hash(a) == analysis_content_hash(local_snap):
                continue
            aid = existing["id"]
            with db.transaction() as conn:
                conn.execute("DELETE FROM domain_results WHERE analysis_id = ?", (aid,))
                conn.execute("DELETE FROM peaks WHERE analysis_id = ?", (aid,))
                conn.execute(
                    """UPDATE analyses SET uuid=?, preset_id=?, pipeline_json=?, is_active=?,
                              annotation_json=?, peaks_pipeline_hash=?, updated_at=?,
                              dirty=?, sync_rev=MAX(sync_rev, ?) WHERE id=?""",
                    (
                        a["uuid"], preset_id, a.get("pipeline_json", "{}"), int(a.get("is_active", 1)),
                        a.get("annotation_json"), a.get("peaks_pipeline_hash"),
                        a.get("updated_at") or existing["updated_at"],
                        dirty_val, int(a.get("sync_rev", 0)), aid,
                    ),
                )
            counts["updated"] += 1
        else:
            aid = db.insert(
                """INSERT INTO analyses
                   (uuid, dataset_id, preset_id, pipeline_json, is_active, annotation_json,
                    peaks_pipeline_hash, created_at, updated_at, dirty, sync_rev)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    a["uuid"], did, preset_id, a.get("pipeline_json", "{}"), int(a.get("is_active", 1)),
                    a.get("annotation_json"), a.get("peaks_pipeline_hash"),
                    a.get("created_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    a.get("updated_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    dirty_val, int(a.get("sync_rev", 0)),
                ),
            )
            counts["updated"] += 1

        with db.transaction() as conn:
            for pk in a.get("peaks", []):
                conn.execute(
                    """INSERT INTO peaks
                       (uuid, analysis_id, position, intensity, fwhm, area, left_bound, right_bound,
                        manual_override, hkl, hkl_confidence, dominance, hkl_candidates,
                        created_at, updated_at, dirty, sync_rev)
                       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (
                        pk.get("uuid") or str(uuid4()), aid, pk["position"], pk["intensity"],
                        pk.get("fwhm"), pk.get("area"), pk.get("left_bound"), pk.get("right_bound"),
                        int(pk.get("manual_override", 0)), pk.get("hkl"), pk.get("hkl_confidence"),
                        pk.get("dominance"), pk.get("hkl_candidates"),
                        pk.get("created_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                        pk.get("updated_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                        dirty_val, 0,
                    ),
                )
            for dr in a.get("domain_results", []):
                prof_id = profile_id_by_uuid.get(dr["profile_uuid"]) if dr.get("profile_uuid") else None
                if dr.get("profile_uuid") and prof_id is None:
                    pr = db.query_one("SELECT id FROM material_profiles WHERE uuid = ?", (dr["profile_uuid"],))
                    prof_id = pr["id"] if pr else None
                conn.execute(
                    """INSERT INTO domain_results
                       (uuid, analysis_id, profile_id, domain, result_json, warnings_json,
                        source_hash, created_at, updated_at, dirty, sync_rev)
                       VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                    (
                        dr.get("uuid") or str(uuid4()), aid, prof_id, dr["domain"],
                        dr["result_json"], dr.get("warnings_json", "[]"), dr.get("source_hash", ""),
                        dr.get("created_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                        dr.get("updated_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                        dirty_val, 0,
                    ),
                )

    # 8. Blueware CEX cells + cycles
    for c in payload.get("ec_cells", []):
        sid = samp_id_by_uuid.get(c["sample_uuid"])
        if sid is None:
            sr = db.query_one("SELECT id FROM samples WHERE uuid = ?", (c["sample_uuid"],))
            if sr is None:
                continue
            sid = sr["id"]
            samp_id_by_uuid[c["sample_uuid"]] = sid
        row = db.query_one("SELECT * FROM ec_cells WHERE uuid = ?", (c["uuid"],))
        if row is None and match_project_by_name:
            dup = db.query_one(
                """SELECT c.* FROM ec_cells c
                   JOIN samples s ON s.id = c.sample_id
                   JOIN projects p ON p.id = s.project_id
                   WHERE c.file_hash = ? AND c.deleted_at IS NULL
                     AND s.deleted_at IS NULL AND p.deleted_at IS NULL
                   LIMIT 1""",
                (c["file_hash"],),
            )
            if dup is not None:
                cell_id_by_uuid[c["uuid"]] = dup["id"]
                counts["skipped"] += 1
                continue

        if row is not None:
            cell_id_by_uuid[c["uuid"]] = row["id"]
            if _should_apply_incoming(row, c, mark_dirty=mark_dirty, strict_lww=strict_lww):
                new_stored = row["stored_path"]
                new_hash = row["file_hash"]
                if c.get("file_hash") and c["file_hash"] != row["file_hash"]:
                    blob_path = _local_blob_by_hash(c["file_hash"])
                    if blob_path is not None:
                        srow = db.query_one("SELECT project_id FROM samples WHERE id = ?", (sid,))
                        proj_folder = db.project_storage_folder(srow["project_id"])
                        samp_folder = db.sample_storage_folder(sid)
                        replaced_stored, _ = store.import_sample_cex(blob_path, proj_folder, samp_folder, c["name"])
                        created_stored.append(replaced_stored)
                        new_stored = replaced_stored
                        new_hash = c["file_hash"]
                db.execute(
                    """UPDATE ec_cells SET sample_id=?, name=?, stored_path=?, file_hash=?,
                              active_mass_mg=?, meta_json=?, updated_at=?, deleted_at=?,
                              dirty=?, sync_rev=MAX(sync_rev, ?)
                       WHERE id=?""",
                    (
                        sid, c["name"], new_stored, new_hash, c.get("active_mass_mg"),
                        c.get("meta_json", "{}"), c.get("updated_at") or row["updated_at"],
                        c.get("deleted_at"), dirty_val, int(c.get("sync_rev", 0)), row["id"],
                    ),
                )
                if row["stored_path"] and row["stored_path"] != new_stored:
                    if replaced_stored_out is not None:
                        replaced_stored_out.append(row["stored_path"])
                    else:
                        store.remove_stored(row["stored_path"])
                counts["updated"] += 1
        else:
            blob_path = _local_blob_by_hash(c["file_hash"])
            if blob_path is None:
                raise TransferError(f"缺少蓝电 CEX 文件：{c['original_filename']}")
            srow = db.query_one("SELECT project_id FROM samples WHERE id = ?", (sid,))
            proj_folder = db.project_storage_folder(srow["project_id"])
            samp_folder = db.sample_storage_folder(sid)
            stored, _ = store.import_sample_cex(blob_path, proj_folder, samp_folder, c["name"])
            created_stored.append(stored)
            cid = db.insert(
                """INSERT INTO ec_cells
                   (uuid, sample_id, name, original_filename, source_path, stored_path, file_hash,
                    format, active_mass_mg, meta_json, imported_at, created_at, updated_at,
                    deleted_at, dirty, sync_rev)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    c["uuid"], sid, c["name"], c["original_filename"], c.get("source_path", ""),
                    stored, c["file_hash"], c.get("format", "cex"), c.get("active_mass_mg"),
                    c.get("meta_json", "{}"),
                    c.get("imported_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    c.get("created_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    c.get("updated_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    c.get("deleted_at"), dirty_val, int(c.get("sync_rev", 0)),
                ),
            )
            cell_id_by_uuid[c["uuid"]] = cid
            with db.transaction() as conn:
                conn.executemany(
                    """INSERT OR IGNORE INTO ec_cycles
                       (cell_id, cycle_index, q_charge, q_discharge, ce, i_med_charge,
                        i_med_discharge, v_min, v_max, rate_group, incomplete)
                       VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                    [
                        (
                            cid, cy["cycle_index"], cy.get("q_charge"), cy.get("q_discharge"),
                            cy.get("ce"), cy.get("i_med_charge"), cy.get("i_med_discharge"),
                            cy.get("v_min"), cy.get("v_max"), cy.get("rate_group", "main"),
                            int(cy.get("incomplete", 0)),
                        )
                        for cy in c.get("cycles", [])
                    ],
                )
            counts["ec_cells"] += 1

    # 9. ec_analyses
    for ea in payload.get("ec_analyses", []):
        cid = cell_id_by_uuid.get(ea["cell_uuid"])
        if cid is None:
            cr = db.query_one("SELECT id FROM ec_cells WHERE uuid = ?", (ea["cell_uuid"],))
            if cr is None:
                continue
            cid = cr["id"]
        row = db.query_one("SELECT * FROM ec_analyses WHERE uuid = ?", (ea["uuid"],))
        if row is not None:
            if _should_apply_incoming(row, ea, mark_dirty=mark_dirty, strict_lww=strict_lww):
                db.execute(
                    """UPDATE ec_analyses SET kind=?, params_json=?, params_hash=?, result_json=?,
                              is_active=?, updated_at=?, dirty=?, sync_rev=MAX(sync_rev, ?)
                       WHERE id=?""",
                    (
                        ea["kind"], ea.get("params_json", "{}"), ea.get("params_hash", ""),
                        ea.get("result_json", "{}"), int(ea.get("is_active", 1)),
                        ea.get("updated_at") or row["updated_at"],
                        dirty_val, int(ea.get("sync_rev", 0)), row["id"],
                    ),
                )
                counts["updated"] += 1
        else:
            db.insert(
                """INSERT INTO ec_analyses
                   (uuid, cell_id, kind, params_json, params_hash, result_json, is_active,
                    created_at, updated_at, dirty, sync_rev)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    ea["uuid"], cid, ea["kind"], ea.get("params_json", "{}"),
                    ea.get("params_hash", ""), ea.get("result_json", "{}"),
                    int(ea.get("is_active", 1)),
                    ea.get("created_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    ea.get("updated_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                    dirty_val, int(ea.get("sync_rev", 0)),
                ),
            )
            counts["updated"] += 1

    # 10. CHI datasets
    for h in payload.get("chi_datasets", []):
        sid = samp_id_by_uuid.get(h["sample_uuid"])
        if sid is None:
            sr = db.query_one("SELECT id FROM samples WHERE uuid = ?", (h["sample_uuid"],))
            if sr is None:
                continue
            sid = sr["id"]
            samp_id_by_uuid[h["sample_uuid"]] = sid
        row = db.query_one("SELECT * FROM chi_datasets WHERE uuid = ?", (h["uuid"],))
        if row is None and match_project_by_name:
            dup = db.query_one(
                """SELECT h.* FROM chi_datasets h
                   JOIN samples s ON s.id = h.sample_id
                   JOIN projects p ON p.id = s.project_id
                   WHERE h.sha256 = ? AND h.deleted_at IS NULL
                     AND s.deleted_at IS NULL AND p.deleted_at IS NULL
                   LIMIT 1""",
                (h["sha256"],),
            )
            if dup is not None:
                if duplicate_policy == "overwrite_analysis" and h.get("fit_json"):
                    db.execute(
                        """UPDATE chi_datasets SET fit_json=?, updated_at=?, dirty=?,
                                  sync_rev=MAX(sync_rev, ?) WHERE id=?""",
                        (
                            h["fit_json"],
                            h.get("updated_at") or datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                            dirty_val, int(h.get("sync_rev", 0)), dup["id"],
                        ),
                    )
                    counts["updated"] += 1
                else:
                    counts["skipped"] += 1
                continue

        if row is not None:
            if _should_apply_incoming(row, h, mark_dirty=mark_dirty, strict_lww=strict_lww):
                db.execute(
                    """UPDATE chi_datasets SET sample_id=?, name=?, fit_json=?, updated_at=?,
                              deleted_at=?, dirty=?, sync_rev=MAX(sync_rev, ?) WHERE id=?""",
                    (
                        sid, h["name"], h.get("fit_json"),
                        h.get("updated_at") or row["updated_at"], h.get("deleted_at"),
                        dirty_val, int(h.get("sync_rev", 0)), row["id"],
                    ),
                )
                counts["updated"] += 1
        else:
            blob_path = _local_blob_by_hash(h["sha256"])
            if blob_path is None:
                raise TransferError(f"缺少辰华电化学文件：{h['name']}")
            srow = db.query_one("SELECT project_id FROM samples WHERE id = ?", (sid,))
            proj_folder = db.project_storage_folder(srow["project_id"])
            filename = Path(h.get("source_path") or h["name"]).name or f"{h['name']}.txt"
            stored, _ = store.import_from_blob(
                blob_path,
                filename,
                h.get("source_path") or filename,
                {"technique": h["kind"], "sample_id": sid},
                project_folder=proj_folder,
            )
            created_stored.append(stored)
            db.insert(
                """INSERT INTO chi_datasets
                   (uuid, sample_id, kind, name, source_path, stored_path, sha256, point_count,
                    fit_json, updated_at, deleted_at, dirty, sync_rev)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    h["uuid"], sid, h["kind"], h["name"],
                    filename if h.get("source_path") is None else h["source_path"],
                    stored, h["sha256"], int(h["point_count"]), h.get("fit_json"),
                    h.get("updated_at", datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S")),
                    h.get("deleted_at"), dirty_val, int(h.get("sync_rev", 0)),
                ),
            )
            counts["chi_datasets"] += 1

    return counts
