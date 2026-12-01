"""辰华(CHI)工作站数据的文档会话:原位打开、拟合、导出、显式归档。

与 CEX 的会话模型一致:
- 按路径打开(磁盘上的原文件)或按已归档 id 打开(库内副本),都得到一个
  文档 id,后续拟合/导出都针对文档;
- 文档在内存里保留**打开时读到的原始字节**。归档写入的就是这份字节,而不是
  重新从源文件复制 —— 打开与归档之间源文件可能已被辰华软件改写,库里的数据
  必须是用户刚才看过、拟合过的那份;
- 从文件夹打开一个已经归档过的文件时,按 SHA-256 关联到库里那一行:显示已保存
  的拟合结果,重新拟合后写回;
- 同一个文件全局只能归档一次(与 CEX 一致)。

文件上限 10 MB,整份放在内存里没有问题。
"""

from __future__ import annotations

import csv
import hashlib
import json
import os
from dataclasses import dataclass, field
from pathlib import Path
from uuid import uuid4

from ..database.db import Database
from ..services.data_store import DataStore
from .chi import FIT_MODELS, ChiData, ChiError, fit_eis, parse_chi
from .classify import CHI_SUFFIXES

_MAX_BYTES = 10 * 1024 * 1024
_MAX_DOCUMENTS = 64
_ALIVE = """FROM chi_datasets h JOIN samples s ON s.id = h.sample_id
            JOIN projects p ON p.id = s.project_id
            WHERE h.deleted_at IS NULL AND s.deleted_at IS NULL AND p.deleted_at IS NULL"""


@dataclass
class ChiDocument:
    id: str
    source: str
    filename: str
    blob: bytes
    digest: str
    data: ChiData
    stamp: tuple[int, int] | None
    name: str
    chi_id: int | None = None
    sample_id: int | None = None
    fit: dict | None = None
    extra: dict = field(default_factory=dict)


def read_limited(path: Path) -> bytes:
    with path.open("rb") as source:
        blob = source.read(_MAX_BYTES + 1)
    if len(blob) > _MAX_BYTES:
        raise ChiError("文件超过 10 MB，请在辰华软件分段导出文本")
    return blob


def _stamp(path: Path) -> tuple[int, int] | None:
    try:
        stat = path.stat()
    except OSError:
        return None
    return stat.st_size, stat.st_mtime_ns


def _sample_row(db: Database, sample_id) -> dict | None:
    row = db.query_one(
        """SELECT s.id, s.name, s.project_id, p.name AS project
           FROM samples s JOIN projects p ON p.id = s.project_id
           WHERE s.id = ? AND s.deleted_at IS NULL AND p.deleted_at IS NULL""",
        (sample_id,),
    )
    return dict(row) if row else None


class ChiWorkspace:
    def __init__(self, store: DataStore, db: Database):
        self.store = store
        self.db = db
        self.documents: dict[str, ChiDocument] = {}

    # ---------- 查询 ----------

    def archived_by_hash(self, digest: str) -> list[dict]:
        rows = self.db.query_all(
            f"""SELECT h.id AS chiId, h.name, h.sample_id AS sampleId, s.name AS sample,
                       p.name AS project, h.fit_json
                {_ALIVE} AND h.sha256 = ? ORDER BY h.id""",
            (digest,),
        )
        return [dict(row) for row in rows]

    def items(self, sample_id) -> list[dict]:
        rows = self.db.query_all(
            f"""SELECT h.id, h.kind, h.name, h.source_path, h.point_count,
                       h.fit_json IS NOT NULL AS fitted
                {_ALIVE} AND h.sample_id = ? ORDER BY h.name, h.id""",
            (sample_id,),
        )
        return [{
            "table": "chi_datasets", "id": row["id"], "kind": row["kind"], "name": row["name"],
            "filename": Path(row["source_path"]).name, "pointCount": row["point_count"],
            "fitted": bool(row["fitted"]),
        } for row in rows]

    # ---------- 会话 ----------

    def _document(self, key: str) -> ChiDocument:
        if key not in self.documents:
            raise ChiError("工作站数据的查看会话已结束，请重新打开文件")
        return self.documents[key]

    @staticmethod
    def load_path(path: Path) -> tuple[bytes, ChiData]:
        if path.suffix.casefold() not in CHI_SUFFIXES:
            raise ChiError("请选择辰华导出的 TXT 或 CSV 文件")
        if not path.is_file():
            raise ChiError("找不到文件，可能已被移动或删除")
        try:
            blob = read_limited(path)
        except OSError as exc:
            raise ChiError(f"无法读取文件：{exc}") from exc
        return blob, parse_chi(blob)

    def open(self, payload: dict) -> dict:
        chi_id = payload.get("chi_id")
        if chi_id is not None:
            return self._open_archived(int(chi_id))
        if not payload.get("path"):
            raise ChiError("请选择工作站数据文件")
        path = Path(os.path.abspath(payload["path"]))
        stamp = _stamp(path)
        for doc in self.documents.values():
            if doc.stamp is not None and doc.source == str(path) and doc.stamp == stamp:
                return self._info(doc)
        blob, data = self.load_path(path)
        doc = ChiDocument(uuid4().hex, str(path), path.name, blob, hashlib.sha256(blob).hexdigest(),
                          data, stamp, path.stem)
        archived = self.archived_by_hash(doc.digest)
        if len(archived) == 1:
            self._link(doc, archived[0])
        doc.extra["archivedCount"] = len(archived)
        return self._register(doc)

    def _open_archived(self, chi_id: int) -> dict:
        for doc in self.documents.values():
            if doc.chi_id == chi_id and doc.stamp is None:
                return self._info(doc)
        row = self.db.query_one(
            f"""SELECT h.*, s.name AS sample, p.name AS project {_ALIVE} AND h.id = ?""", (chi_id,),
        )
        if row is None:
            raise ChiError("样品中的工作站数据不存在或已在回收站中")
        try:
            blob = read_limited(self.store.abs_path(row["stored_path"]))
        except (OSError, ValueError) as exc:
            raise ChiError("读取项目中的数据副本失败") from exc
        if hashlib.sha256(blob).hexdigest() != row["sha256"]:
            raise ChiError("项目副本内容已改变，请从原始文件重新归档")
        doc = ChiDocument(uuid4().hex, row["source_path"], Path(row["source_path"]).name, blob,
                          row["sha256"], parse_chi(blob), None, row["name"])
        self._link(doc, {"chiId": row["id"], "name": row["name"], "sampleId": row["sample_id"],
                         "sample": row["sample"], "project": row["project"], "fit_json": row["fit_json"]})
        return self._register(doc)

    def _link(self, doc: ChiDocument, row: dict) -> None:
        doc.chi_id, doc.sample_id, doc.name = row["chiId"], row["sampleId"], row["name"]
        doc.extra.update(sampleName=row["sample"], projectName=row["project"])
        doc.fit = json.loads(row["fit_json"]) if row.get("fit_json") else None

    def _register(self, doc: ChiDocument) -> dict:
        if len(self.documents) >= _MAX_DOCUMENTS:
            raise ChiError(f"同时打开的工作站数据不能超过 {_MAX_DOCUMENTS} 个，请先关闭一些")
        self.documents[doc.id] = doc
        return self._info(doc)

    def _info(self, doc: ChiDocument) -> dict:
        data = doc.data
        return {
            "id": doc.id, "kind": data.kind, "name": doc.name, "filename": doc.filename,
            "path": doc.source, "chiId": doc.chi_id, "sampleId": doc.sample_id,
            "sampleName": doc.extra.get("sampleName"), "projectName": doc.extra.get("projectName"),
            "archivedCount": doc.extra.get("archivedCount", 1 if doc.chi_id else 0),
            "pointCount": len(data.points), "metadata": data.metadata, "sha256": doc.digest,
            "points": data.points.tolist(), "segments": data.segments, "warnings": data.warnings,
            "fit": doc.fit, "models": {key: model[0] for key, model in FIT_MODELS.items()},
        }

    def close_document(self, key: str) -> None:
        self.documents.pop(key, None)

    def close(self) -> None:
        self.documents.clear()

    # ---------- 拟合 / 导出 ----------

    def fit(self, payload: dict) -> dict:
        doc = self._document(payload.get("id"))
        try:
            lower = float(payload["min_hz"])
            upper = float(payload["max_hz"])
        except (KeyError, ValueError, TypeError) as exc:
            raise ChiError("请输入有效的拟合频段（Hz）") from exc
        fit = fit_eis(doc.data, payload.get("model"), lower, upper, payload.get("weighting"))
        doc.fit = fit
        if doc.chi_id is not None:
            self.db.execute(
                """UPDATE chi_datasets SET fit_json = ?, updated_at = datetime('now'),
                          dirty = 1, sync_rev = sync_rev + 1
                   WHERE id = ?""",
                (json.dumps(fit, allow_nan=False), doc.chi_id),
            )
        return {**fit, "saved": doc.chi_id is not None}

    def export(self, key: str, target: Path) -> dict:
        doc = self._document(key)
        data = doc.data
        try:
            with target.open("x", encoding="utf-8-sig", newline="") as output:
                writer = csv.writer(output)
                writer.writerow(("# CHI source", doc.digest, data.kind))
                for name, value in data.metadata.items():
                    if isinstance(value, str) and value.startswith(("=", "+", "-", "@")):
                        value = "'" + value
                    writer.writerow(("# " + name, value))
                if data.kind == "CV":
                    writer.writerow(("record", "potential_V", "current_A"))
                    for index, point in enumerate(data.points, 1):
                        writer.writerow((index, *point))
                else:
                    _export_eis(writer, data, doc.fit)
        except OSError as exc:
            raise ChiError("无法写入导出文件，请选择其他位置") from exc
        return {"path": str(target), "rows": len(data.points)}

    # ---------- 归档 ----------

    def archive_document(self, key: str, sample_id: int, name: str | None) -> tuple[str, dict]:
        doc = self._document(key)
        kind, row = self._archive(doc.blob, doc.data, doc.source, doc.digest, sample_id,
                                  name or doc.name, doc.fit)
        if kind == "imported":
            self._link(doc, {**row, "fit_json": json.dumps(doc.fit) if doc.fit else None})
            doc.extra["archivedCount"] = 1
        return kind, row

    def archive_path(self, path: Path, sample_id: int, name: str | None) -> tuple[str, dict]:
        path = Path(os.path.abspath(path))
        blob, data = self.load_path(path)
        return self._archive(blob, data, str(path), hashlib.sha256(blob).hexdigest(), sample_id,
                             name or path.stem, None)

    def _archive(self, blob: bytes, data: ChiData, source: str, digest: str, sample_id: int,
                 name: str, fit: dict | None) -> tuple[str, dict]:
        name = (name or "").strip()
        if not name:
            raise ChiError("请输入数据名称")
        if len(name) > 200:
            raise ChiError("名称过长(最多 200 字)")
        stored = ""
        try:
            with self.db.transaction() as conn:
                target = _sample_row(self.db, sample_id)
                if target is None:
                    raise ChiError("目标样品不存在或已在回收站中")
                existing = self.archived_by_hash(digest)
                if existing:
                    first = existing[0]
                    first.pop("fit_json", None)
                    return "duplicates", first
                project_folder = self.db.project_storage_folder(target["project_id"])
                stored, _ = self.store.import_bytes(
                    blob, Path(source).name, source, {"technique": data.kind, "sample_id": sample_id},
                    project_folder=project_folder,
                )
                chi_id = conn.execute(
                    """INSERT INTO chi_datasets
                       (sample_id, kind, name, source_path, stored_path, sha256, point_count,
                        fit_json, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))""",
                    (sample_id, data.kind, name, source, stored, digest, len(data.points),
                     json.dumps(fit, allow_nan=False) if fit else None),
                ).lastrowid
        except Exception:
            if stored:
                self.store.remove_stored(stored)
            raise
        return "imported", {"chiId": chi_id, "name": name, "sampleId": sample_id,
                            "sample": target["name"], "project": target["project"]}

    # ---------- 旧版导入、未归档的数据 ----------

    def legacy(self) -> dict:
        """0.4.5 「导入即复制」且未选样品的数据:sample_id 为空、已有库内副本。"""
        rows = self.db.query_all(
            """SELECT id, kind, name, source_path, point_count, fit_json IS NOT NULL AS fitted
               FROM chi_datasets WHERE sample_id IS NULL AND deleted_at IS NULL ORDER BY id"""
        )
        return {"items": [{
            "id": row["id"], "kind": row["kind"], "name": row["name"],
            "path": row["source_path"], "pointCount": row["point_count"], "fitted": bool(row["fitted"]),
        } for row in rows]}

    def legacy_archive(self, chi_id: int, sample_id: int, name: str | None) -> tuple[str, dict]:
        """把旧数据挂到样品下:副本移入项目目录,拟合结果随行保留。"""
        row = self.db.query_one(
            "SELECT * FROM chi_datasets WHERE id = ? AND sample_id IS NULL AND deleted_at IS NULL",
            (chi_id,),
        )
        if row is None:
            raise ChiError("这条数据已经归档或已删除")
        target = _sample_row(self.db, sample_id)
        if target is None:
            raise ChiError("目标样品不存在或已在回收站中")
        existing = self.archived_by_hash(row["sha256"])
        if existing:
            first = existing[0]
            first.pop("fit_json", None)
            return "duplicates", first
        name = (name or row["name"]).strip()
        if not name:
            raise ChiError("请输入数据名称")
        try:
            blob = read_limited(self.store.abs_path(row["stored_path"]))
        except (OSError, ValueError) as exc:
            raise ChiError("读取库内副本失败") from exc
        if hashlib.sha256(blob).hexdigest() != row["sha256"]:
            raise ChiError("库内副本内容已改变，无法归档")
        stored = ""
        try:
            stored, _ = self.store.import_bytes(
                blob, Path(row["source_path"]).name, row["source_path"],
                {"technique": row["kind"], "sample_id": sample_id},
                project_folder=self.db.project_storage_folder(target["project_id"]),
            )
            with self.db.transaction() as conn:
                changed = conn.execute(
                    """UPDATE chi_datasets SET sample_id = ?, name = ?, stored_path = ?,
                              updated_at = datetime('now'), dirty = 1, sync_rev = sync_rev + 1
                       WHERE id = ? AND sample_id IS NULL""",
                    (sample_id, name, stored, chi_id),
                ).rowcount
                if not changed:
                    raise ChiError("这条数据已经归档或已删除")
        except Exception:
            if stored:
                self.store.remove_stored(stored)
            raise
        self.store.remove_stored(row["stored_path"])
        for doc in self.documents.values():
            if doc.chi_id == chi_id:
                self._link(doc, {"chiId": chi_id, "name": name, "sampleId": sample_id,
                                 "sample": target["name"], "project": target["project"],
                                 "fit_json": row["fit_json"]})
        return "imported", {"chiId": chi_id, "name": name, "sampleId": sample_id,
                            "sample": target["name"], "project": target["project"]}

    def legacy_delete(self, ids: list) -> dict:
        """永久删除未归档的旧数据。它们没有样品,进不了按层级列出的回收站。"""
        removed = 0
        for chi_id in dict.fromkeys(ids):
            row = self.db.query_one(
                "SELECT stored_path FROM chi_datasets WHERE id = ? AND sample_id IS NULL", (chi_id,),
            )
            if row is None:
                continue
            self.db.execute("DELETE FROM chi_datasets WHERE id = ? AND sample_id IS NULL", (chi_id,))
            if self.store.remove_stored(row["stored_path"]):
                removed += 1
            for key in [key for key, doc in self.documents.items() if doc.chi_id == chi_id]:
                self.documents.pop(key)
        return {"removedFiles": removed}


def _export_eis(writer, data: ChiData, fit: dict | None) -> None:
    matched = {}
    if fit:
        writer.writerow(("# circuit", fit["circuit"], fit["weighting"]))
        writer.writerow(("# fitted_range_Hz", *fit["range"]))
        writer.writerow(("# relative_RMSE_pct", fit["relativeRmse"], "RMSE_ohm", fit["rmse"]))
        for parameter in fit["parameters"]:
            writer.writerow(("# fit_parameter", parameter["name"], parameter["value"], parameter["unit"]))
        for warning in fit["warnings"]:
            writer.writerow(("# warning", warning))
        matched = {int(index): (real, imag) for index, real, imag in fit["matched"]}
    writer.writerow(("frequency_Hz", "real_ohm", "imag_ohm", "modulus_ohm", "phase_deg",
                     "used_in_fit", "fit_real_ohm", "fit_imag_ohm", "residual_real_ohm", "residual_imag_ohm"))
    for index, point in enumerate(data.points):
        if index in matched:
            real, imag = matched[index]
            writer.writerow((*point, 1, real, imag, real - point[1], imag - point[2]))
        else:
            writer.writerow((*point, 0, "", "", "", ""))
