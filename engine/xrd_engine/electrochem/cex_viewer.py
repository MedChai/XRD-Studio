"""CEX viewing sessions, native-curve queries and sample-library archival."""

from __future__ import annotations

import csv
import hashlib
import json
import math
import os
import re
import shutil
import struct
import time
import zlib
from collections import OrderedDict
from contextlib import suppress
from copy import deepcopy
from dataclasses import dataclass
from itertools import chain, pairwise
from pathlib import Path
from typing import Any
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

import numpy as np

from ..database.db import Database
from ..processing.downsample import select_minmax_indices
from ..services.data_store import DataStore, sha256_of_file
from .cex_dqdv import ALGORITHM, DqdvSettings, calculate_cycle
from .cex_gitt import GITT_ALGORITHM, GittSettings, detect_gitt, fit_gitt, pulse_detail
from .cex_native import (
    CEX_HEADER_BYTES,
    CYCLE_COLUMNS,
    DLL_SHA256,
    RECORD_COLUMNS,
    REST_MODE,
    STEP_COLUMNS,
    CexError,
    CexFile,
    LandCex,
    _resolve_dll_candidate,
    find_land_dll,
    patch_cex_mass_header,
)
from .cex_pool import copy_snapshot
from .cex_protocol import analyze_cex_protocol, build_procedure_payload, extract_rate_profile
from .ec_cache import (
    EcDiskCache,
    Tier1CexAdapter,
    build_procedure_from_tier1,
    extract_cex_tier1,
    quick_fingerprint,
    rate_rows_from_tier1,
    schema_version,
    step_current_ma,
)
from .folder_scan import path_key

PROTOCOL_ALGO_VERSION = "cex-protocol-2"

EXPORT_COLUMNS = {
    "cycles": {"number": "循环序号", **{key: c.heading for key, c in CYCLE_COLUMNS.items()}},
    "steps": {
        "number": "工步序号", "cycle": "循环序号", "mode": "工步模式",
        **{key: c.heading for key, c in STEP_COLUMNS.items()},
    },
    "records": {"number": "记录序号", **{key: c.heading for key, c in RECORD_COLUMNS.items()}},
}
CYCLE_TERM = re.compile(r"(r?\d+)(?:\s*-\s*(r?\d+))?(?:\s*s(\d+))?", re.IGNORECASE)
CHARGE_MODES = {0x03, 0x76}
DISCHARGE_MODES = {0x02, 0x75}
XL_DATA_ROWS = 1_048_575
DISPLAY_POINTS = 4000
DRAG_POINTS = 600
AUTO_OVERLAY_LIMIT = 12
MAX_OVERLAY_CYCLES = 60
DQDV_COLUMNS = [
    "sample", "filename", "source_sha256", "channel", "cycle", "direction", "step", "segment",
    "record_first", "record_last", "current_mA", "sample_interval_mV", "charge_CV_mAh",
    "capacity_source", "mass_mg", "mass_source", "has_both_directions", "algorithm", "voltage_grid_mV",
    "smoothing_FWHM_mV", "unit", "voltage_V", "dQdV", "unsmoothed_dQdV", "source_record", "discharge_sign",
]
GITT_EXPORT_COLUMNS = [
    "sample", "filename", "source_sha256", "channel", "protocol_style", "segment_id", "segment_label",
    "direction", "cycle", "step", "pulse_index", "valid", "issues",
    "tau_s", "pre_rest_s", "post_rest_s", "sample_dt_s", "current_mA",
    "cum_capacity_mAh", "cum_specific_capacity_mAh_g", "soc_pct",
    "E0_V", "E_start_V", "E_end_V", "E_post_start_V", "E_ocv_V",
    "dEs_mV", "dEt_mV", "dEt_fit_mV", "dEt_two_point_mV", "R2",
    "D_Li_cm2_s", "log10_D", "D_Li_two_point_cm2_s",
    "IR_on_mV", "IR_off_mV", "R_IR_ohm", "overpotential_mV", "tail_drift_mV_h",
    "geometry_mode", "L_char_cm", "mass_mg", "mass_source", "method", "fit_skip_s", "algorithm",
    "fit_id", "capacity_axis_unit", "capacity_axis_value",
]


def cycle_indices(expression: str, size: int) -> list[int]:
    """Select zero-based native cycles by number, range, stride or reverse position."""
    expr = expression.strip().lower().replace("，", ",").replace("+", ",")
    if not expr or expr == "全部":
        return list(range(size))

    def index(text: str) -> int:
        number = int(text.removeprefix("r"))
        if not 1 <= number <= size:
            raise CexError(f"循环 {text} 超出文件范围（共 {size} 圈）")
        return size - number if text.startswith("r") else number - 1

    parts = [part.strip() for part in expr.split(",") if part.strip()]
    if not parts:
        raise CexError("循环范围格式无效，可输入 1、1-20、1-5+10-20 或 r2")

    result = {}
    for term in parts:
        match = CYCLE_TERM.fullmatch(term)
        if match is None:
            raise CexError("循环范围格式无效，可输入 1、1-20、1-5+10-20 或 r2")
        first, last, stride = match.groups()
        start, end = index(first), index(last or first)
        step = int(stride or "1")
        if step < 1:
            raise CexError("循环步长必须大于 0")
        direction = 1 if start <= end else -1
        result.update(dict.fromkeys(range(start, end + direction, step * direction)))
    return list(result)


@dataclass
class Document:
    id: str
    path: Path
    source: Path
    stamp: tuple[int, int]
    digest: str
    info: dict
    quick_fp: str | None = None


def pack_first_view(file: CexFile) -> bytes | None:
    """Store only the default full time trace and the first cycle table page."""
    if not isinstance(file, CexFile) or not file.counts["cycles"]:
        return None
    try:
        view = {
            "version": 1,
            "series": _time_series(file, 0, file.counts["records"]),
            "rows": [file.cycle_row(i) for i in range(min(60, file.counts["cycles"]))],
        }
        return zlib.compress(json.dumps(view, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode(), 1)
    except (ValueError, OSError, OverflowError):
        # The optional display columns may be unavailable even for a valid summary.
        return None


@dataclass(frozen=True)
class _PlotQuery:
    digest: str
    kind: str
    first: int
    last: int
    cycles: str
    cycle: int | None  # 兼容旧版单圈请求
    direction: str
    ignore_rest: bool
    base_cycle: int | None
    record_start: int | None
    record_end: int | None


PLOT_CACHE_LIMIT = 48
PROTOCOL_CACHE_LIMIT = 512
PROCEDURE_CACHE_LIMIT = 256
TIER1_CACHE_LIMIT = 256
SUMMARY_CACHE_LIMIT = 5000


def _stamp(path: Path) -> tuple[int, int]:
    stat = path.stat()
    return stat.st_size, stat.st_mtime_ns


class CexViewer:
    def __init__(self, store: DataStore, db: Database, disk_cache: EcDiskCache | None = None):
        self._owns_disk_cache = disk_cache is None
        self.disk_cache = disk_cache if disk_cache is not None else EcDiskCache(store.root / "cache")
        self.tier1_cache: OrderedDict[tuple[str, str], dict] = OrderedDict()
        self.summary_cache: OrderedDict[tuple[str, str], dict] = OrderedDict()
        self.store = store
        self.db = db
        self.directory = store.root / "cache" / f"cex-{uuid4().hex}"
        self.documents: dict[str, Document] = {}
        self._handles: OrderedDict[str, tuple[CexFile, float]] = OrderedDict()
        self._first_views: OrderedDict[str, dict] = OrderedDict()
        self.api: LandCex | None = None
        self.dqdv_cache: OrderedDict[tuple[str, str, int, DqdvSettings], dict] = OrderedDict()
        self.gitt_cache: OrderedDict[tuple[str, str], dict] = OrderedDict()
        self.gitt_last: dict[str, tuple[dict, str, dict]] = {}
        self.plot_cache: OrderedDict[_PlotQuery, dict] = OrderedDict()
        self.activation_cache: OrderedDict[tuple[str, str, float | None, float | None], tuple[int | None, str]] = OrderedDict()
        self.protocol_cache: OrderedDict[tuple[str, str, float | None, float | None], dict] = OrderedDict()
        self.procedure_cache: OrderedDict[tuple[str, str], dict] = OrderedDict()

    def _document(self, key: str) -> Document:
        if key not in self.documents:
            raise CexError("CEX 查看会话已结束，请重新打开文件")
        return self.documents[key]

    def resolve_dll(self) -> tuple[Path | None, str]:
        configured = self.db.get_meta("land_dll_path")
        return find_land_dll(configured_path=configured, extra_dirs=[self.store.root])

    def get_dll_info(self) -> dict:
        configured = self.db.get_meta("land_dll_path") or ""
        path, source = self.resolve_dll()
        verified = False
        if path is not None and path.is_file():
            try:
                verified = sha256_of_file(path) == DLL_SHA256
            except OSError:
                verified = False
        return {
            "configuredPath": configured,
            "resolvedPath": str(path) if path is not None else None,
            "source": source,
            "available": path is not None,
            "verified": verified,
        }

    def set_dll_path(self, raw_path: str | None) -> dict:
        text = (raw_path or "").strip()
        if not text:
            self._close_file()
            self.api = None
            self.db.set_meta("land_dll_path", "")
            return self.get_dll_info()
        candidate = _resolve_dll_candidate(text)
        if candidate is None:
            raise CexError("所选路径不存在或目录中未找到 LANDCex_x64.dll")
        # 立即校验可加载且导出 ABI 完整，防止保存无效/32 位 DLL
        loaded = LandCex(candidate)
        self._close_file()
        self.api = loaded
        self.db.set_meta("land_dll_path", str(loaded.path))
        return self.get_dll_info()

    def _file(self, doc: Document) -> CexFile:
        # SDK handles belong to immutable private snapshots. Sweep only between SDK calls.
        now = time.monotonic()
        for key, (_, used) in list(self._handles.items()):
            if now - used >= 120:
                self._close_file(key)
        if doc.id in self._handles:
            file, _ = self._handles.pop(doc.id)
            self._handles[doc.id] = (file, now)
            return file
        if self.api is None:
            dll_path, _ = self.resolve_dll()
            if dll_path is None:
                raise CexError(
                    "未找到蓝电 LANDCex_x64.dll，请在「设置 → 数据」中指定蓝电安装位置（或设置环境变量 XRD_LAND_DLL）"
                )
            self.api = LandCex(dll_path)
        if len(self._handles) >= 4:
            self._close_file(next(iter(self._handles)))
        file = self.api.open(doc.path)
        self._handles[doc.id] = (file, time.monotonic())
        return file

    def _close_file(self, key: str | None = None) -> None:
        for doc_id in list(self._handles) if key is None else [key]:
            entry = self._handles.pop(doc_id, None)
            if entry:
                entry[0].close()

    def _first_view(self, doc: Document) -> dict | None:
        if doc.digest not in self._first_views:
            view = self.disk_cache.first_view(doc.digest)
            if view is None:
                return None
            self._first_views[doc.digest] = view
            if len(self._first_views) > 4:
                self._first_views.popitem(last=False)
        self._first_views.move_to_end(doc.digest)
        return self._first_views[doc.digest]

    @staticmethod
    def scan_folder(p: dict) -> dict:
        if not p.get("root"):
            raise CexError("请选择蓝电数据文件夹")
        try:
            root = Path(p["root"]).resolve(strict=True)
            folder = Path(p.get("folder") or root).resolve(strict=True)
            if not folder.is_relative_to(root):
                raise CexError("子文件夹不在选定的蓝电数据目录内")
            entries = []
            with os.scandir(folder) as listing:
                for entry in listing:
                    path = Path(entry.path)
                    if entry.is_dir(follow_symlinks=False) and path.resolve() == path:
                        kind = "folder"
                    elif path.suffix.casefold() == ".cex" and entry.is_file(follow_symlinks=False):
                        kind = "cex"
                    else:
                        continue
                    entries.append({"path": str(path), "name": entry.name, "kind": kind})
        except CexError:
            raise
        except (OSError, ValueError, RuntimeError) as exc:
            raise CexError(f"无法读取蓝电数据文件夹：{exc}") from exc
        entries.sort(key=lambda row: (row["kind"] != "folder", row["name"].casefold(), row["name"]))
        return {"path": str(folder), "name": folder.name or str(folder), "entries": entries}

    def open(self, p: dict) -> dict:
        cell_id = p.get("cell_id")
        sample_id = None
        if cell_id is None:
            if not p.get("path"):
                raise CexError("请选择 CEX 文件")
            source = Path(os.path.abspath(p["path"]))
            filename = source.name
            name = source.stem
        else:
            row = self.db.query_one(
                """SELECT c.* FROM ec_cells c JOIN samples s ON s.id=c.sample_id
                   JOIN projects p ON p.id=s.project_id
                   WHERE c.id=? AND c.format='cex' AND c.deleted_at IS NULL
                     AND s.deleted_at IS NULL AND p.deleted_at IS NULL""", (cell_id,),
            )
            if row is None:
                raise CexError("样品中的 CEX 数据不存在或已在回收站中")
            source = self.store.abs_path(row["stored_path"])
            filename, name, sample_id = row["original_filename"], row["name"], row["sample_id"]
        if source.suffix.lower() != ".cex" or not source.is_file():
            raise CexError("找不到原始 CEX 文件，请选择 .cex 文件")
        try:
            before = source.stat()
            stamp = (before.st_size, before.st_mtime_ns)
            fp = quick_fingerprint(source, before)
            for doc in self.documents.values():
                if (doc.source == source and doc.stamp == stamp and doc.quick_fp == fp and doc.info["cellId"] == cell_id
                        and doc.digest == p.get("_expected_digest", doc.digest)):
                    return doc.info
            self.directory.mkdir(parents=True, exist_ok=True)
            key = uuid4().hex
            working_copy = self.directory / f"{key}.cex"
            doc = Document(key, working_copy, source, stamp, "", {
                "id": key, "name": name, "filename": filename, "path": str(source),
                "cellId": cell_id, "sampleId": sample_id,
            })
            try:
                doc.quick_fp = fp
                doc.digest = copy_snapshot(source, working_copy, before, p.get("_expected_digest"))
                if quick_fingerprint(source, source.stat()) != fp or stamp != _stamp(source):
                    raise CexError("CEX 正在写入，暂未能获得一致的快照，请稍后重新打开")
                # A verified working copy still backs the tab. Defer the SDK until a
                # raw curve/page is requested when overview already extracted its metadata.
                data = self._session_tier1(doc.digest)
                if data is None:
                    file = self._file(doc)
                    doc.info.update(counts=file.counts, sha256=doc.digest, **file.session_info())
                    # Overview owns its own extraction and transaction. Interactive tabs
                    # can reuse the current SDK load for procedure and subsequent overview.
                    if "_expected_digest" not in p:
                        # Optional columns must not prevent opening a readable tab.
                        with suppress(OSError, ValueError):
                            self.put_tier1(doc.digest, extract_cex_tier1(file, session_info=doc.info, cycle_limit=8))
                else:
                    doc.info.update(counts=dict(data["counts"]), sha256=doc.digest, **deepcopy(data["sessionInfo"]))
                self.documents[key] = doc
                return doc.info
            except Exception:
                self.close_document(key)
                working_copy.unlink(missing_ok=True)
                raise
        except OSError as exc:
            raise CexError(f"无法读取 CEX 文件：{exc}") from exc

    def set_mass(self, p: dict) -> dict:
        doc = self._document(p.get("id"))
        raw = p.get("massMg")
        if raw is None or raw == "":
            mass_mg = None
            new_mass_g = 0.0
        else:
            if isinstance(raw, bool) or type(raw) not in (int, float):
                try:
                    raw = float(raw)
                except (TypeError, ValueError) as exc:
                    raise CexError("请输入有效的活性物质质量（mg）") from exc
            mass_mg = float(raw)
            if not math.isfinite(mass_mg) or mass_mg < 0 or mass_mg > 1e9:
                raise CexError("活性物质质量必须是 0 或正数")
            if mass_mg == 0:
                mass_mg = None
                new_mass_g = 0.0
            else:
                new_mass_g = mass_mg / 1000.0

        if doc.source.suffix.lower() != ".cex" or not doc.source.is_file():
            raise CexError("找不到当前 CEX 文件，无法保存修改")
        try:
            if _stamp(doc.source) != doc.stamp:
                raise CexError("当前 CEX 文件已被外部修改，请重新打开后再保存")
            with doc.path.open("rb") as work_stream:
                old_work_header = work_stream.read(CEX_HEADER_BYTES)
            with doc.source.open("rb") as src_stream:
                old_src_header = src_stream.read(CEX_HEADER_BYTES)
        except OSError as exc:
            raise CexError(f"无法读取当前 CEX 文件：{exc}") from exc

        if old_work_header != old_src_header:
            raise CexError("当前 CEX 文件已被外部修改，请重新打开后再保存")

        old_file = self._file(doc)
        current_mass_g = old_file.mass_mg / 1000.0 if old_file.mass_mg is not None else None
        new_header = patch_cex_mass_header(old_work_header, current_mass_g, new_mass_g)
        expected_counts = dict(old_file.counts)

        # Close native handle before patching working copy, then re-open via DLL to verify.
        self._close_file(doc.id)
        try:
            with doc.path.open("r+b") as work_stream:
                work_stream.seek(0)
                work_stream.write(new_header)
                work_stream.flush()
            verified = self._file(doc)
            if verified.counts != expected_counts:
                raise CexError("修改后的 CEX 校验失败，已取消保存")
            verified_g = 0.0 if verified.mass_mg is None else verified.mass_mg / 1000.0
            expected_written_g = struct.unpack_from("<f", new_header, 0x1C)[0]
            if abs(verified_g - expected_written_g) > max(1e-5, abs(expected_written_g) * 1e-4):
                raise CexError("修改后的活性物质校验不一致，已取消保存")
        except Exception as exc:
            self._close_file(doc.id)
            with doc.path.open("r+b") as work_stream:
                work_stream.seek(0)
                work_stream.write(old_work_header)
                work_stream.flush()
            if isinstance(exc, CexError):
                raise
            raise CexError(f"修改后的 CEX 校验失败：{exc}") from exc

        try:
            with doc.source.open("r+b") as src_stream:
                src_stream.seek(0)
                src_stream.write(new_header)
                src_stream.flush()
        except OSError as exc:
            self._close_file(doc.id)
            with doc.path.open("r+b") as work_stream:
                work_stream.seek(0)
                work_stream.write(old_work_header)
                work_stream.flush()
            raise CexError(f"无法写入当前 CEX 文件：{exc}") from exc

        old_digest = doc.digest
        doc.stamp = _stamp(doc.source)
        doc.quick_fp = quick_fingerprint(doc.source, doc.source.stat())
        doc.digest = sha256_of_file(doc.path)
        self._first_views.pop(old_digest, None)
        doc.info.update(massMg=verified.mass_mg, sha256=doc.digest)
        self.gitt_last.pop(doc.id, None)
        self.tier1_cache.pop((old_digest, "cex"), None)
        self.summary_cache.pop((old_digest, "cex"), None)
        self.disk_cache.invalidate_path(doc.source)
        for cache_key in [k for k in self.gitt_cache if k[0] == old_digest]:
            self.gitt_cache.pop(cache_key, None)
        for cache_key in [k for k in self.procedure_cache if k[0] == old_digest]:
            self.procedure_cache.pop(cache_key, None)
        for cache_key in [k for k in self.protocol_cache if k[0] == old_digest]:
            self.protocol_cache.pop(cache_key, None)
        for cache_key in [k for k in self.activation_cache if k[0] == old_digest]:
            self.activation_cache.pop(cache_key, None)

        with self.db.transaction() as conn:
            cell_id = doc.info.get("cellId")
            if cell_id is not None:
                conn.execute(
                    """UPDATE ec_cells
                       SET active_mass_mg = ?, file_hash = ?, updated_at = datetime('now'),
                           dirty = 1, sync_rev = sync_rev + 1
                       WHERE id = ?""",
                    (verified.mass_mg, doc.digest, cell_id),
                )
                if old_digest != doc.digest:
                    # Keep historical parameters/results intact, including the old source hash.
                    conn.execute(
                        """UPDATE ec_analyses SET is_active = 0, dirty = 1, sync_rev = sync_rev + 1
                           WHERE cell_id = ? AND kind = 'gitt' AND is_active = 1""",
                        (cell_id,),
                    )
            else:
                resolved_src = doc.source.resolve()
                for wroot in conn.execute("SELECT id, path FROM ec_watch_roots").fetchall():
                    try:
                        rel = resolved_src.relative_to(Path(wroot["path"]).resolve()).as_posix()
                    except ValueError:
                        continue
                    conn.execute(
                        """UPDATE ec_watch_files
                           SET size = ?, mtime_ns = ?, digest = ?,
                               seen_digest = CASE WHEN seen_digest = ? THEN ? ELSE seen_digest END
                           WHERE root_id = ? AND key = ?""",
                        (doc.stamp[0], doc.stamp[1], doc.digest, old_digest, doc.digest, wroot["id"], path_key(rel)),
                    )
                abs_key = path_key(str(resolved_src))
                conn.execute(
                    """UPDATE ec_copy_records SET digest = ?
                       WHERE (target_path_key = ? OR source_path_key = ?) AND digest = ?""",
                    (doc.digest, abs_key, abs_key, old_digest),
                )
        return dict(doc.info)

    def close_document(self, key: str) -> None:
        self._close_file(key)
        self.gitt_last.pop(key, None)
        if key in self.documents:
            self.documents.pop(key).path.unlink(missing_ok=True)

    def close(self) -> None:
        self._close_file()
        self.documents.clear()
        self.dqdv_cache.clear()
        self.gitt_cache.clear()
        self.gitt_last.clear()
        self.clear_summary_caches()
        if self._owns_disk_cache:
            self.disk_cache.close()
        self.plot_cache.clear()
        if self.directory.is_dir():
            shutil.rmtree(self.directory, ignore_errors=True)

    def page(self, p: dict) -> dict:
        doc = self._document(p.get("id"))
        kind = p.get("level")
        if kind == "cycles" and int(p.get("start", 0)) == 0 and 1 <= int(p.get("count", 100)) <= 500:
            count = int(p.get("count", 100))
            total = doc.info["counts"][kind]
            view = self._first_view(doc) if min(count, total) <= 60 else None
            if view and len(view["rows"]) == min(total, 60):
                return {"start": 0, "total": total, "rows": deepcopy(view["rows"][:count])}
        file = self._file(doc)
        readers = {"cycles": file.cycle_row, "steps": file.step_row, "records": file.record_row}
        if kind not in readers:
            raise CexError("请选择循环、工步或记录")
        start = int(p.get("start", 0))
        count = int(p.get("count", 100))
        total = file.counts[kind]
        if start < 0 or start > total or not 1 <= count <= 500:
            raise CexError("CEX 表格分页范围无效")
        return {
            "start": start, "total": total,
            "rows": [readers[kind](row) for row in range(start, min(start + count, total))],
        }

    def locate(self, p: dict) -> dict:
        file = self._file(self._document(p.get("id")))
        record = int(p["number"]) - 1
        if not 0 <= record < file.counts["records"]:
            raise CexError("记录序号超出文件范围")
        return {"record": file.record_row(record), **file.locate(record)}

    def dqdv(self, p: dict) -> dict:
        doc = self._document(p.get("id"))
        settings = DqdvSettings.read(p.get("settings"))
        cycles = cycle_indices(str(p.get("cycles") or ""), doc.info["counts"]["cycles"])
        try:
            offset = int(p.get("offset", 0))
            limit = int(p.get("limit", 1))
        except (TypeError, ValueError) as exc:
            raise CexError("dQ/dV 循环分页无效") from exc
        if not 0 <= offset <= len(cycles) or not 1 <= limit <= 8:
            raise CexError("dQ/dV 循环分页无效")
        return {
            "algorithm": ALGORITHM, "sha256": doc.digest, "total": len(cycles),
            "offset": offset,
            "results": [self._dqdv_cycle(doc, index, settings) for index in cycles[offset:offset + limit]],
        }

    def _dqdv_cycle(self, doc: Document, index: int, settings: DqdvSettings) -> dict:
        key = (doc.digest, ALGORITHM, index, settings)
        result = self.dqdv_cache.get(key)
        if result is not None:
            self.dqdv_cache.move_to_end(key)
            return result
        result = calculate_cycle(self._file(doc), index, settings)
        if sum(len(curve["values"]) for curve in result["curves"]) <= 8000:
            self.dqdv_cache[key] = result
            if len(self.dqdv_cache) > 96:
                self.dqdv_cache.popitem(last=False)
        return result

    def dqdv_source(self, p: dict) -> dict:
        doc = self._document(p.get("id"))
        file = self._file(doc)
        number = int(p.get("record", 0))
        if not 1 <= number <= file.counts["records"]:
            raise CexError("原始记录序号超出文件范围")
        location = file.locate(number - 1)
        step = location["step"]
        if step is None:
            raise CexError("该记录没有可定位的工步")
        first, last = file.step_span(step["number"] - 1)
        return {
            **location,
            "record": file.record_row(number - 1),
            "points": _record_points(file, first, last, "capacity", "voltage"),
        }

    @staticmethod
    def export_dqdv(target: Path, columns: list, rows: list) -> dict:
        if target.suffix.lower() != ".csv":
            raise CexError("dQ/dV 表格须保存为 CSV 文件")
        if (not isinstance(columns, list) or not columns or not isinstance(rows, list)
                or any(not isinstance(row, list) or len(row) != len(columns) for row in rows)):
            raise CexError("dQ/dV 导出行列不一致")

        try:
            written = _write_table(target, "csv", columns, ([_csv_value(value) for value in row] for row in rows))
        except OSError as exc:
            raise CexError(f"无法保存 dQ/dV 表格：{exc}") from exc
        return {"path": str(target), "rows": written}

    def export_dqdv_curves(self, p: dict, target: Path) -> dict:
        if target.suffix.lower() != ".csv":
            raise CexError("dQ/dV 曲线须保存为 CSV 文件")
        settings = DqdvSettings.read(p.get("settings"))
        absolute = p.get("absolute") is True
        normalized = p.get("normalized") is True
        allowed = p.get("direction", "both")
        if allowed not in {"both", "charge", "discharge"}:
            raise CexError("请选择充电、放电或充放电")
        selections = []
        for source in p.get("sources") or []:
            doc = self._document(source.get("id"))
            if source.get("sha256") != doc.digest:
                raise CexError("CEX 快照已变更，请重新计算后再导出")
            cycles = source.get("cycles")
            if not isinstance(cycles, list) or any(
                type(cycle) is not int or not 1 <= cycle <= doc.info["counts"]["cycles"] for cycle in cycles
            ):
                raise CexError("选择的 dQ/dV 导出循环无效")
            override = source.get("massOverrideMg")
            if override is not None and (type(override) not in {float, int} or not math.isfinite(override) or override <= 0):
                raise CexError("归一化质量必须是大于零的有限数值")
            mass = override if override is not None else doc.info.get("massMg")
            mass_source = "manual" if override is not None else "cex" if mass else "missing"
            label = str(source.get("displayName") or doc.info["name"])
            selections.append((doc, list(dict.fromkeys(cycles)), mass, mass_source, label))
        if not selections:
            raise CexError("请先计算需要导出的 CEX 循环")

        def rows():
            for doc, cycles, mass, mass_source, label in selections:
                if normalized and not mass:
                    continue
                scale = 1000 / mass if normalized else 1
                unit = "mAh/g/V" if normalized else "mAh/V"
                for cycle in cycles:
                    result = self._dqdv_cycle(doc, cycle - 1, settings)
                    for curve in result["curves"]:
                        if allowed not in {"both", curve["direction"]}:
                            continue
                        factor = -scale if absolute and curve["direction"] == "discharge" else scale
                        prefix = [
                            _csv_value(label), _csv_value(doc.info["filename"]), doc.digest,
                            _csv_value(doc.info["channel"]), cycle, curve["direction"], curve["step"], curve["part"],
                            curve["firstRecord"], curve["lastRecord"], curve["currentMa"], curve["sampleMv"],
                            result["cvCapacityMah"], curve["capacitySource"], mass, mass_source, int(result["paired"]),
                            ALGORITHM, settings.grid_mv, settings.smoothing_mv, unit,
                        ]
                        raw = curve["rawValues"]
                        for i, y in enumerate(curve["values"]):
                            voltage = (curve["startBin"] + i + 0.5) * settings.grid_mv / 1000
                            yield [*prefix, voltage, factor * y, None if raw is None else factor * raw[i],
                                   curve["records"][i], "absolute" if absolute else "signed"]

        try:
            written = _write_table(target, "csv", DQDV_COLUMNS, rows())
        except OSError as exc:
            raise CexError(f"无法保存 dQ/dV 曲线：{exc}") from exc
        return {"path": str(target), "rows": written}

    def export_dqdv_origin(self, p: dict, target: Path) -> dict:
        """导出公共电压轴对齐的 dQ/dV Origin 3 行表头宽表 CSV（Long Name / Units / Comments）。"""
        if target.suffix.lower() != ".csv":
            raise CexError("Origin 宽表须保存为 CSV 文件")
        settings = DqdvSettings.read(p.get("settings"))
        absolute = p.get("absolute") is True
        normalized = p.get("normalized") is True
        allowed = p.get("direction", "both")
        if allowed not in {"both", "charge", "discharge"}:
            raise CexError("请选择充电、放电或充放电")
        unit = "mAh/g/V" if normalized else "mAh/V"

        columns_data: list[tuple[str, str, int, list[float]]] = []
        min_bin: int | None = None
        max_bin: int | None = None

        for source in p.get("sources") or []:
            doc = self._document(source.get("id"))
            if source.get("sha256") and source.get("sha256") != doc.digest:
                raise CexError("CEX 快照已变更，请重新计算后再导出")
            cycles = source.get("cycles")
            if not isinstance(cycles, list) or any(
                type(cycle) is not int or not 1 <= cycle <= doc.info["counts"]["cycles"] for cycle in cycles
            ):
                raise CexError("选择的 dQ/dV 导出循环无效")
            override = source.get("massOverrideMg")
            if override is not None and (type(override) not in {float, int} or not math.isfinite(override) or override <= 0):
                raise CexError("归一化质量必须是大于零的有限数值")
            mass = override if override is not None else doc.info.get("massMg")
            if normalized and not mass:
                continue
            scale = 1000 / mass if normalized else 1
            label = str(source.get("displayName") or doc.info["name"])
            for cycle in dict.fromkeys(cycles):
                result = self._dqdv_cycle(doc, cycle - 1, settings)
                for curve in result["curves"]:
                    if allowed not in {"both", curve["direction"]}:
                        continue
                    factor = -scale if absolute and curve["direction"] == "discharge" else scale
                    start_bin = int(curve["startBin"])
                    vals = [factor * y for y in curve["values"]]
                    if not vals:
                        continue
                    end_bin = start_bin + len(vals)
                    min_bin = start_bin if min_bin is None else min(min_bin, start_bin)
                    max_bin = end_bin if max_bin is None else max(max_bin, end_bin)
                    dir_short = "Chg" if curve["direction"] == "charge" else "Dis"
                    col_name = f"{label}_C{cycle}_{dir_short}"
                    comment = f"{doc.info['filename']} · Cycle {cycle} · {curve['direction']}"
                    columns_data.append((col_name, comment, start_bin, vals))

        if not columns_data or min_bin is None or max_bin is None:
            raise CexError("没有可导出的 dQ/dV 曲线")

        n_rows = max_bin - min_bin
        long_names = ["Voltage", *[c[0] for c in columns_data]]
        units = ["V", *([unit] * len(columns_data))]
        comments = [
            f"grid={settings.grid_mv}mV smooth={settings.smoothing_mv}mV",
            *[c[1] for c in columns_data],
        ]

        def row_iter():
            for i in range(n_rows):
                bin_idx = min_bin + i
                v = round((bin_idx + 0.5) * settings.grid_mv / 1000, 6)
                row: list[Any] = [v]
                for _, _, start_bin, vals in columns_data:
                    offset = bin_idx - start_bin
                    row.append(vals[offset] if 0 <= offset < len(vals) else "")
                yield row

        try:
            written = _write_origin_csv(target, long_names, units, comments, row_iter())
        except OSError as exc:
            raise CexError(f"无法保存 dQ/dV Origin 宽表：{exc}") from exc
        return {"path": str(target), "rows": written, "unit": unit, "columns": len(long_names)}

    def dqdv_peaks(self, p: dict) -> dict:
        """复用 electrochem/peaks.py 在给定电压窗口集合上检出相变峰。"""
        from .dqdv import DQDVResult
        from .peaks import PeakParams, PeakWindow, detect_window_peaks

        doc = self._document(p.get("id"))
        settings = DqdvSettings.read(p.get("settings"))
        cycle = int(p.get("cycle", 1))
        total = doc.info["counts"]["cycles"]
        if not 1 <= cycle <= total:
            raise CexError("循环序号超出文件范围")
        raw_windows = p.get("windows") or []
        windows = [
            PeakWindow(
                key=str(w.get("key") or f"W{i + 1}"),
                label=str(w.get("label") or f"Peak {i + 1}"),
                v_lo=float(w["from"]),
                v_hi=float(w["to"]),
            )
            for i, w in enumerate(raw_windows)
            if isinstance(w, dict) and float(w.get("to", 0)) > float(w.get("from", 0))
        ]
        if not windows:
            return {"peaks": []}
        result = self._dqdv_cycle(doc, cycle - 1, settings)
        params = PeakParams(windows=windows)
        peaks_out: list[dict] = []
        for curve in result["curves"]:
            vals = np.asarray(curve["values"], dtype=np.float64)
            if vals.size < 10:
                continue
            v = (int(curve["startBin"]) + np.arange(vals.size, dtype=np.float64) + 0.5) * settings.grid_mv / 1000.0
            dqdv_arr = np.abs(vals)
            dqdv_res = DQDVResult(
                direction=str(curve["direction"]),
                v=v,
                dqdv=dqdv_arr,
                q_grid=np.zeros_like(v),
                per_gram=False,
                q_total=float(curve.get("capacityMah") or 0.0),
                n_records=int(curve["count"]),
                n_monotonic=int(vals.size),
            )
            for win in windows:
                found = detect_window_peaks(dqdv_res, win, params=params, cycle=cycle)
                if found:
                    best = found[0]
                    peaks_out.append({
                        **best.to_dict(),
                        "label": win.label,
                        "step": curve["step"],
                    })
        return {"peaks": peaks_out}

    def export_vq_origin(self, p: dict, target: Path) -> dict:
        """导出原始全分辨率（不降采样）成对 (Q, V) Origin 3 行表头宽表 CSV。"""
        if target.suffix.lower() != ".csv":
            raise CexError("Origin 宽表须保存为 CSV 文件")
        sources = p.get("sources") or []
        if not sources:
            raise CexError("请选择需要导出的蓝电文件")
        direction_filter = str(p.get("direction") or "both")
        if direction_filter not in {"both", "charge", "discharge"}:
            raise CexError("请选择充电、放电或充放电")
        directions = ("charge", "discharge") if direction_filter == "both" else (direction_filter,)
        ignore_rest = bool(p.get("ignoreRest", True))

        pairs: list[tuple[str, str, list[float], list[float | None]]] = []
        for source in sources:
            doc = self._document(source["id"])
            file = self._file(doc)
            total = file.counts["cycles"]
            if total <= 0:
                continue
            raw_expr = str(source.get("cycles") or p.get("cycles") or "1").strip()
            if raw_expr.lower() == "base":
                auto_base, _ = self._activation_base(doc, file)
                indices = [(auto_base - 1) if auto_base and 1 <= auto_base <= total else 0]
            else:
                indices = cycle_indices(raw_expr, total)
            label = str(source.get("label") or doc.info["name"])
            for idx in indices:
                for direction in directions:
                    first, end = file.cycle_span(idx, direction)
                    if ignore_rest:
                        while end > first and file.step_mode(end - 1) == REST_MODE:
                            end -= 1
                    spans = [span for step in range(first, end) if (span := file.step_span(step))[0] < span[1]]
                    if not spans:
                        continue
                    start, stop = spans[0][0], spans[-1][1]
                    q_col = RECORD_COLUMNS["specificCapacity"]
                    v_col = RECORD_COLUMNS["voltage"]
                    qs: list[float] = []
                    vs: list[float | None] = []
                    for rec_idx in range(start, stop):
                        qv = file.value(q_col, rec_idx)
                        if qv is None:
                            continue
                        qs.append(qv)
                        vs.append(file.value(v_col, rec_idx))
                    if not qs:
                        continue
                    dir_short = "Chg" if direction == "charge" else "Dis"
                    tag = f"{label}_C{idx + 1}_{dir_short}"
                    comment = f"{doc.info['filename']} · Cycle {idx + 1} · {direction}"
                    pairs.append((tag, comment, qs, vs))

        if not pairs:
            raise CexError("所选文件没有可导出的全分辨率比容量–电压数据（请确认已设置活性物质质量）")

        max_rows = max(len(item[2]) for item in pairs)
        long_names: list[str] = []
        units: list[str] = []
        comments: list[str] = []
        for tag, comment, _, _ in pairs:
            long_names.extend([f"Q_{tag}", f"V_{tag}"])
            units.extend(["mAh/g", "V"])
            comments.extend([comment, comment])

        def row_iter():
            for i in range(max_rows):
                row: list[Any] = []
                for _, _, qs, vs in pairs:
                    if i < len(qs):
                        row.append(qs[i])
                        row.append("" if vs[i] is None else vs[i])
                    else:
                        row.extend(["", ""])
                yield row

        try:
            written = _write_origin_csv(target, long_names, units, comments, row_iter())
        except OSError as exc:
            raise CexError(f"无法保存 V-Q Origin 宽表：{exc}") from exc
        return {"path": str(target), "rows": written, "columns": len(long_names)}

    def export_compare_origin(self, p: dict, target: Path) -> dict:
        """导出循环性能对比逐圈宽表 Origin CSV（Cycle, SampleA_DisCap, SampleA_CE, ...）。"""
        if target.suffix.lower() != ".csv":
            raise CexError("Origin 宽表须保存为 CSV 文件")
        sources = p.get("sources") or []
        if not sources:
            raise CexError("请选择需要导出的对比文件")
        rendered = self._compare_cycling(sources, p, full_resolution=True)
        # 按输入项消歧，同一电池的各指标共用前缀，同一文件选择不同圈段也能区分。
        labels = _disambiguate_labels([
            str(source.get("label") or self._document(source["id"]).info["name"]) for source in sources
        ])
        cycle_set: set[int] = set()
        for s in rendered["series"]:
            for pt in s["points"]:
                cycle_set.add(int(pt[0]))
        cycles = sorted(cycle_set)
        if not cycles:
            raise CexError("没有可导出的循环对比数据")

        align = bool(rendered.get("alignFromBase"))
        hide_act = bool(rendered.get("hideActivation"))
        long_names = ["Formal Cycle" if align else "Cycle"]
        units = [""]
        comments = ["Aligned formal cycle" if align else ("Activation hidden" if hide_act else "Cycle number")]
        series_maps: list[dict[int, Any]] = []
        for s in rendered["series"]:
            base_label = labels[s["sourceIndex"]]
            metric = s["metric"]
            suffix = "CE" if metric == "efficiency" and s["axis"] == 1 else metric
            long_names.append(f"{base_label}_{suffix}")
            use_ah = p.get("baseUnits") and s["metricUnit"] == "mAh"
            units.append("Ah" if use_ah else s["metricUnit"])
            desc = "Coulombic Efficiency" if metric == "efficiency" else s["metricLabel"]
            comments.append(f"{base_label} · {desc}")
            series_maps.append({
                int(x): y / 1000 if use_ah and y is not None else y for x, y, _ in s["points"]
            })

        def row_iter():
            for cyc in cycles:
                row: list[Any] = [cyc]
                for mp in series_maps:
                    val = mp.get(cyc)
                    row.append("" if val is None else val)
                yield row

        try:
            written = _write_origin_csv(target, long_names, units, comments, row_iter())
        except OSError as exc:
            raise CexError(f"无法保存循环对比 Origin 宽表：{exc}") from exc
        return {"path": str(target), "rows": written, "columns": len(long_names)}

    def _linked_cell_id(self, doc: Document) -> int | None:
        cell_id = doc.info.get("cellId")
        if cell_id is not None:
            return int(cell_id)
        row = self.db.query_one(
            """SELECT c.id FROM ec_cells c JOIN samples s ON s.id = c.sample_id
               JOIN projects p ON p.id = s.project_id
               WHERE c.file_hash = ? AND c.format = 'cex' AND c.deleted_at IS NULL
                 AND s.deleted_at IS NULL AND p.deleted_at IS NULL
               ORDER BY c.id LIMIT 1""",
            (doc.digest,),
        )
        return int(row["id"]) if row is not None else None

    @staticmethod
    def _gitt_params(result: dict) -> dict:
        return {
            "settings": result["settings"],
            "segments": [s["id"] for s in result["segments"]],
            "stepSpans": [s["stepSpan"] for s in result["segments"]],
            "massOverrideMg": result["massMg"] if result["massSource"] == "manual" else None,
            "massMg": result["massMg"],
            "massSource": result["massSource"],
            "algorithm": result["algorithm"],
            "sha256": result["sha256"],
        }

    @staticmethod
    def _gitt_fit_id(result: dict) -> str:
        # Bind the displayed pulses as well as the applied inputs to the export.
        body = {k: v for k, v in result.items() if k != "fitId"}
        return hashlib.sha256(json.dumps(body, sort_keys=True, allow_nan=False).encode()).hexdigest()

    def _remember_gitt(self, doc: Document, result: dict, params: dict, key: str | None = None) -> None:
        if key is None:
            key = GittSettings.read(params["settings"]).stable_hash(params["massOverrideMg"], params["segments"])
        self.gitt_cache[doc.digest, key] = result
        self.gitt_cache.move_to_end((doc.digest, key))
        if len(self.gitt_cache) > 32:
            self.gitt_cache.popitem(last=False)
        self.gitt_last[doc.id] = (params, result["fitId"], result)

    def _load_saved_gitt(self, doc: Document) -> dict | None:
        cell_id = self._linked_cell_id(doc)
        if cell_id is None:
            return None
        row = self.db.query_one(
            """SELECT params_json, params_hash, result_json, updated_at, is_active
               FROM ec_analyses WHERE cell_id = ? AND kind = 'gitt'
               ORDER BY is_active DESC, id DESC LIMIT 1""",
            (cell_id,),
        )
        if row is None:
            return None
        try:
            params = json.loads(row["params_json"] or "{}")
            if not isinstance(params, dict):
                raise ValueError("GITT 参数格式无效")
            settings = GittSettings.read(params.get("settings"))
            override = self._parse_mass_override(params.get("massOverrideMg"))
        except (ValueError, TypeError, OverflowError):
            return {
                "params": {"settings": GittSettings().to_dict()},
                "result": None,
                "staleReason": "旧版 GITT 参数无法读取，已恢复默认设置，请核对参数和拟合结果。",
                "updatedAt": row["updated_at"],
                "cellId": cell_id,
            }
        file_mass = doc.info.get("massMg")
        expected_mass = override if override is not None else file_mass
        expected_source = "manual" if override is not None else ("cex" if file_mass else "missing")
        try:
            result = json.loads(row["result_json"] or "null")
            valid = (
                row["is_active"] and isinstance(result, dict) and result.get("segments")
                and params.get("sha256") == doc.digest and params.get("algorithm") == GITT_ALGORITHM
                and params.get("massSource") == expected_source and params.get("massMg") == expected_mass
                and params["settings"] == settings.to_dict() and params == self._gitt_params(result)
                and row["params_hash"] == result.get("fitId") == self._gitt_fit_id(result)
            )
        except (ValueError, TypeError, KeyError):
            valid = False
        if not valid:
            # Only return typed fit inputs. Legacy metadata must never fill a new snapshot.
            segments = params.get("segments")
            params = {
                "settings": settings.to_dict(),
                "massOverrideMg": override,
                "segments": segments if isinstance(segments, list) and all(isinstance(s, str) for s in segments) else None,
            }
        return {
            "params": params,
            "result": result if valid else None,
            "staleReason": None if valid else "已存 GITT 结果缺少有效指纹，或文件、质量、算法已变化。仅恢复参数，请复核重新拟合的结果。",
            "updatedAt": row["updated_at"],
            "cellId": cell_id,
        }

    def _save_gitt(self, cell_id: int, params: dict, params_hash: str, result: dict) -> None:
        params_text = json.dumps(params, ensure_ascii=False, allow_nan=False)
        result_text = json.dumps(result, ensure_ascii=False, allow_nan=False)
        with self.db.transaction() as conn:
            conn.execute(
                """UPDATE ec_analyses SET is_active = 0, dirty = 1, sync_rev = sync_rev + 1
                   WHERE cell_id = ? AND kind = 'gitt' AND is_active = 1
                     AND (params_hash <> ? OR params_json <> ? OR result_json <> ?)""",
                (cell_id, params_hash, params_text, result_text),
            )
            conn.execute(
                """INSERT INTO ec_analyses
                   (uuid, cell_id, kind, params_json, params_hash, result_json, is_active, dirty, sync_rev)
                   SELECT ?, ?, 'gitt', ?, ?, ?, 1, 1, 1 WHERE NOT EXISTS (
                       SELECT 1 FROM ec_analyses WHERE cell_id = ? AND kind = 'gitt' AND is_active = 1
                   )""",
                (str(uuid4()), cell_id, params_text, params_hash, result_text, cell_id),
            )

    @staticmethod
    def _parse_mass_override(raw) -> float | None:
        if raw is None or raw == "":
            return None
        if isinstance(raw, bool):
            raise CexError("活性物质质量覆盖值无效")
        try:
            value = float(raw)
        except (TypeError, ValueError) as exc:
            raise CexError("活性物质质量覆盖值无效") from exc
        if not math.isfinite(value) or value <= 0 or value > 1e9:
            raise CexError("活性物质质量覆盖值必须是大于零的有限数值")
        return value

    def clear_summary_caches(self) -> None:
        self.tier1_cache.clear()
        self.summary_cache.clear()
        self._first_views.clear()
        self.activation_cache.clear()
        self.protocol_cache.clear()
        self.procedure_cache.clear()

    def get_summary(self, digest: str, kind: str = "cex") -> dict | None:
        key = (digest, kind)
        data = self.summary_cache.get(key)
        if data is not None:
            self.summary_cache.move_to_end(key)
        return data

    def put_summary(self, digest: str, summary: dict, kind: str = "cex") -> None:
        key = (digest, kind)
        self.summary_cache[key] = summary
        self.summary_cache.move_to_end(key)
        if len(self.summary_cache) > SUMMARY_CACHE_LIMIT:
            self.summary_cache.popitem(last=False)

    def get_tier1(self, digest: str, kind: str = "cex") -> dict | None:
        key = (digest, kind)
        data = self.tier1_cache.get(key)
        if data is not None:
            self.tier1_cache.move_to_end(key)
        return data

    def put_tier1(self, digest: str, tier1: dict, kind: str = "cex") -> None:
        key = (digest, kind)
        self.tier1_cache[key] = tier1
        self.tier1_cache.move_to_end(key)
        self.summary_cache.pop(key, None)
        if len(self.tier1_cache) > TIER1_CACHE_LIMIT:
            self.tier1_cache.popitem(last=False)

    def _session_tier1(self, digest: str) -> dict | None:
        data = self.get_tier1(digest)
        if data is None:
            data = self.disk_cache.get_tier1(digest, "cex")
            if data is not None:
                self.put_tier1(digest, data)
                self.disk_cache.touch_hits([], [(digest, "cex", schema_version("cex"))], time.time())
        return data

    def procedure(self, p: dict) -> dict:
        """Lazy-load planned Format 55 procedures, collapsed execution summary, test events, and analysis."""
        doc = self._document(p.get("id"))
        key = (doc.digest, PROTOCOL_ALGO_VERSION)
        cached = self.procedure_cache.get(key)
        if cached is not None:
            self.procedure_cache.move_to_end(key)
            return deepcopy(cached)
        data = self._session_tier1(doc.digest)
        payload = (deepcopy(build_procedure_from_tier1(data)) if data is not None
                   else build_procedure_payload(self._file(doc), doc.info))
        self.procedure_cache[key] = deepcopy(payload)
        if len(self.procedure_cache) > PROCEDURE_CACHE_LIMIT:
            self.procedure_cache.popitem(last=False)
        return payload

    def _protocol_analysis(
        self,
        doc: Document,
        file: CexFile,
        *,
        rate_rows: list[dict] | None = None,
        activation_limit_ma_g: float | None = None,
    ) -> dict:
        return self.protocol_for_digest(doc.digest, file, rate_rows, activation_limit_ma_g)

    def protocol_for_digest(
        self, digest: str, file, rate_rows: list[dict] | None,
        activation_limit_ma_g: float | None, tier1: dict | None = None,
    ) -> dict:
        mass = file.mass_mg if activation_limit_ma_g is not None else None
        key = (digest, PROTOCOL_ALGO_VERSION, activation_limit_ma_g, mass)
        cached = self.protocol_cache.get(key)
        if cached is not None:
            self.protocol_cache.move_to_end(key)
            return deepcopy(cached)
        result = analyze_cex_protocol(
            file,
            light_steps=tier1["lightSteps"] if tier1 is not None else None,
            procedures=tier1["plannedProcedures"] if tier1 is not None else None,
            events=tier1["testEvents"] if tier1 is not None else None,
            rate_rows=rate_rows,
            activation_limit_ma_g=activation_limit_ma_g,
        )
        self.protocol_cache[key] = deepcopy(result)
        if len(self.protocol_cache) > PROTOCOL_CACHE_LIMIT:
            self.protocol_cache.popitem(last=False)
        self.activation_cache[key] = (result["baseCycle"], result["reason"])
        self.activation_cache.move_to_end(key)
        if len(self.activation_cache) > PROTOCOL_CACHE_LIMIT:
            self.activation_cache.popitem(last=False)
        return result

    def gitt_detect(self, p: dict) -> dict:
        doc = self._document(p.get("id"))
        saved = self._load_saved_gitt(doc)
        settings = GittSettings.read(p.get("settings", saved["params"]["settings"] if saved else None))
        file = self._file(doc)
        hint = self._protocol_analysis(doc, file)
        result = detect_gitt(file, settings, protocol_hint=hint)
        if saved and saved["result"]:
            fitted = saved["result"]
            spans = {s["id"]: s["stepSpan"] for s in result["segments"]}
            if (any(spans.get(s["id"]) != s["stepSpan"] for s in fitted["segments"])
                    or (fitted["massSource"] != "manual" and fitted["massMg"] != file.mass_mg)):
                saved.update(result=None, staleReason="GITT 工步范围或质量已变化，请复核重新拟合的结果。")
            else:
                self._remember_gitt(doc, fitted, saved["params"])
                saved["result"] = {**fitted, "saved": True, "canSave": True}
        return {
            **result,
            "sha256": doc.digest,
            "canSave": saved is not None or self._linked_cell_id(doc) is not None,
            "saved": saved,
        }

    def gitt_fit(self, p: dict) -> dict:
        doc = self._document(p.get("id"))
        settings = GittSettings.read(p.get("settings"))
        mass_override = self._parse_mass_override(p.get("massOverrideMg"))
        raw_segments = p.get("segments")
        segment_ids: list[str] | None = None
        if raw_segments is not None:
            if not isinstance(raw_segments, list) or not all(isinstance(x, str) for x in raw_segments):
                raise CexError("所选 GITT 半周段参数无效")
            segment_ids = list(dict.fromkeys(raw_segments))
        params_hash = settings.stable_hash(mass_override, segment_ids)
        cache_key = (doc.digest, params_hash)
        fitted = self.gitt_cache.get(cache_key)
        if fitted is None or (mass_override is None and fitted["massMg"] != doc.info.get("massMg")):
            fitted = fit_gitt(
                self._file(doc),
                settings,
                segment_ids=segment_ids,
                mass_override_mg=mass_override,
            )
            fitted = {**fitted, "sha256": doc.digest}
            fitted["fitId"] = self._gitt_fit_id(fitted)

        params_record = self._gitt_params(fitted)
        self._remember_gitt(doc, fitted, params_record, params_hash)
        cell_id = self._linked_cell_id(doc)
        saved = False
        if cell_id is not None and p.get("save", True) is not False:
            self._save_gitt(cell_id, params_record, fitted["fitId"], fitted)
            saved = True
        return {
            **fitted,
            "saved": saved,
            "canSave": cell_id is not None,
        }

    def gitt_pulse(self, p: dict) -> dict:
        doc = self._document(p.get("id"))
        settings = GittSettings.read(p.get("settings"))
        mass_override = self._parse_mass_override(p.get("massOverrideMg"))
        try:
            step = int(p["step"])
        except (KeyError, TypeError, ValueError) as exc:
            raise CexError("请指定有效的 GITT 脉冲工步序号") from exc
        return pulse_detail(self._file(doc), step, settings, mass_override_mg=mass_override)

    def export_gitt(self, p: dict, target: Path) -> dict:
        if target.suffix.lower() != ".csv":
            raise CexError("GITT 结果表须保存为 CSV 文件")
        settings = GittSettings.read(p.get("settings"))
        sources = p.get("sources") or []
        if not isinstance(sources, list) or not sources:
            raise CexError("请先完成 GITT 拟合后再导出")
        prepared = []
        for src in sources:
            doc = self._document(src.get("id"))
            mass_override = self._parse_mass_override(src.get("massOverrideMg"))
            seg_ids = src.get("segments")
            if seg_ids is not None and (not isinstance(seg_ids, list) or not all(isinstance(x, str) for x in seg_ids)):
                raise CexError("导出的 GITT 半周段参数无效")
            last = self.gitt_last.get(doc.id)
            fitted = last[2] if last and last[1] == src.get("fitId") else self.gitt_cache.get(
                (doc.digest, settings.stable_hash(mass_override, seg_ids))
            )
            if (not fitted or fitted["fitId"] != src.get("fitId")
                    or fitted["sha256"] != doc.digest or src.get("sha256") != doc.digest
                    or fitted["settings"] != settings.to_dict()
                    or self._gitt_params(fitted)["massOverrideMg"] != mass_override
                    or [s["id"] for s in fitted["segments"]] != seg_ids
                    or (mass_override is None and fitted["massMg"] != doc.info.get("massMg"))):
                raise CexError("GITT 拟合快照已失效或参数不一致，请重新拟合后再导出")
            label = str(src.get("displayName") or doc.info["name"])
            prepared.append((doc, label, fitted))

        specific = all(f["massMg"] is not None and f["massMg"] > 0 for _, _, f in prepared)
        unit = "mAh/g" if specific else "mAh"
        if p.get("capacityUnit", unit) != unit:
            raise CexError("GITT 容量轴单位与拟合结果不一致，请重新拟合后再导出")

        def rows():
            for doc, label, fitted in prepared:
                for seg in fitted["segments"]:
                    for pulse in seg["pulses"]:
                        yield [
                            _csv_value(label), _csv_value(doc.info["filename"]), doc.digest,
                            _csv_value(doc.info["channel"]), fitted["protocolStyle"],
                            seg["id"], _csv_value(seg["label"]),
                            pulse["direction"], pulse["cycle"], pulse["step"], pulse["pulseIndex"],
                            int(pulse["valid"]), ";".join(pulse["issues"]),
                            pulse["tauSec"], pulse["preRestSec"], pulse["postRestSec"], pulse["sampleDtSec"],
                            pulse["currentMa"], pulse["cumCapacityMah"], pulse["cumSpecificCapacity"],
                            pulse["socPct"], pulse["e0V"], pulse["eStartV"], pulse["eEndV"],
                            pulse["ePostStartV"], pulse["eOcvV"],
                            pulse["dEsMv"], pulse["dEtMv"], pulse["dEtFitMv"], pulse["dEtTwoPointMv"],
                            pulse["r2"], pulse["dLi"], pulse["log10D"], pulse["dLiTwoPoint"],
                            pulse["irOnMv"], pulse["irOffMv"], pulse["rIrOhm"], pulse["overpotentialMv"],
                            pulse["tailDriftMvH"],
                            settings.geometry_mode, fitted["lCharCm"], fitted["massMg"],
                            fitted["massSource"], settings.method, settings.fit_skip_s, GITT_ALGORITHM,
                            fitted["fitId"], unit, pulse["cumSpecificCapacity" if specific else "cumCapacityMah"],
                        ]

        try:
            written = _write_table(target, "csv", GITT_EXPORT_COLUMNS, rows())
        except OSError as exc:
            raise CexError(f"无法保存 GITT 拟合结果：{exc}") from exc
        return {"path": str(target), "rows": written}

    def cells(self, p: dict) -> dict:
        sample_id = p.get("sample_id")
        rows = self.db.query_all(
            """SELECT id, name, original_filename, active_mass_mg,
                      (SELECT COUNT(*) FROM ec_cycles WHERE cell_id = ec_cells.id) AS cycle_count
               FROM ec_cells WHERE sample_id = ? AND deleted_at IS NULL AND format = 'cex'
               ORDER BY name""",
            (sample_id,),
        )
        history = self._legacy_rows(sample_id)
        return {"cells": [
            {"id": row["id"], "name": row["name"], "filename": row["original_filename"],
             "massMg": row["active_mass_mg"], "cycleCount": row["cycle_count"]}
            for row in rows
        ], "historyCount": len(history)}

    def _legacy_rows(self, sample_id: int | None):
        return self.db.query_all(
            """SELECT * FROM ec_cells WHERE sample_id = ? AND deleted_at IS NULL
               AND LOWER(COALESCE(format, '')) <> 'cex' ORDER BY id""",
            (sample_id,),
        )

    def backup_legacy(self, sample_id: int, target: Path) -> dict:
        if target.suffix.lower() != ".zip":
            raise CexError("历史备份须保存为 ZIP 文件")
        rows = self._legacy_rows(sample_id)
        if not rows:
            raise CexError("这个样品没有历史表格数据")
        staging = target.with_name(f".{target.name}.{uuid4().hex}.tmp")
        entries = []
        try:
            with ZipFile(staging, "x", compression=ZIP_DEFLATED) as archive:
                for row in rows:
                    cell_id = row["id"]
                    folder = f"cell-{cell_id}"
                    source = self.store.abs_path(row["stored_path"])
                    files = []
                    if source.is_file():
                        archive.write(source, f"{folder}/source/{source.name}")
                        files.append(f"{folder}/source/{source.name}")
                    for cache in [source.with_name("records.npz"), *source.parent.glob("dqdv_*.npz")]:
                        if cache.is_file() and not cache.is_symlink():
                            archive.write(cache, f"{folder}/cache/{cache.name}")
                            files.append(f"{folder}/cache/{cache.name}")
                    cycles = self.db.query_all("SELECT * FROM ec_cycles WHERE cell_id = ?", (cell_id,))
                    analyses = self.db.query_all("SELECT * FROM ec_analyses WHERE cell_id = ?", (cell_id,))
                    entries.append({"cell": dict(row), "files": files, "sourceMissing": not source.is_file(),
                                    "cycles": list(map(dict, cycles)), "analyses": list(map(dict, analyses))})
                archive.writestr("manifest.json", json.dumps(entries, ensure_ascii=False, indent=2))
            staging.replace(target)
        except OSError as exc:
            raise CexError(f"无法保存历史备份：{exc}") from exc
        finally:
            staging.unlink(missing_ok=True)
        return {"path": str(target), "count": len(entries),
                "missing": sum(entry["sourceMissing"] for entry in entries)}

    def plot(self, p: dict) -> dict:
        doc = self._document(p.get("id"))
        kind = p.get("kind", "time")
        if kind not in {"time", "voltageCapacity", "cycles", "specificCycles", "steps"}:
            raise CexError("未知的 CEX 曲线类型")
        # 文档元数据来自同一份只读快照。命中缓存时无需切换唯一的 DLL 句柄。
        size = doc.info["counts"]["cycles"]
        first = int(p.get("first", 1))
        last = int(p.get("last", size or 1))
        if not 1 <= first <= last <= max(size, 1):
            raise CexError("曲线的循环范围无效")
        overlay = kind == "voltageCapacity"
        direction = p.get("direction", "both") if overlay else "both"
        if direction not in {"both", "charge", "discharge"}:
            raise CexError("请选择充电、放电或充放电")
        cycles = str(p.get("cycles") or "").strip() if overlay else ""
        base = p.get("baseCycle") if kind in {"cycles", "specificCycles"} else None
        if base is not None and (type(base) is not int or not 1 <= base <= size):
            raise CexError("保持率基准圈序号无效")
        query = _PlotQuery(
            doc.digest, kind, first, last, cycles,
            int(p["cycle"]) if overlay and not cycles and p.get("cycle") is not None else None,
            direction, overlay and bool(p.get("ignoreRest")), base,
            int(p["recordStart"]) if kind == "time" and p.get("recordStart") is not None else None,
            int(p["recordEnd"]) if kind == "time" and p.get("recordEnd") is not None else None,
        )
        if p.get("preview") is True:
            return self._render_plot(doc, query, preview=True)
        if query in self.plot_cache:
            self.plot_cache.move_to_end(query)
            return deepcopy(self.plot_cache[query])
        result = self._render_plot(doc, query, preview=False)
        self.plot_cache[query] = deepcopy(result)
        if len(self.plot_cache) > PLOT_CACHE_LIMIT:
            self.plot_cache.popitem(last=False)
        return result

    def _render_plot(self, doc: Document, query: _PlotQuery, *, preview: bool) -> dict:
        kind, first, last = query.kind, query.first, query.last
        if (not preview and kind == "time" and first == 1 and last == doc.info["counts"]["cycles"]
                and query.record_start is None and query.record_end is None):
            view = self._first_view(doc)
            if view is not None:
                return {"series": deepcopy(view["series"])}
        data = self._session_tier1(doc.digest) if kind in {"cycles", "specificCycles"} else None
        file = Tier1CexAdapter(data) if data is not None else self._file(doc)
        size = file.counts["cycles"]
        indices = range(first - 1, last) if size else range(0)
        if kind == "voltageCapacity":
            directions = ("charge", "discharge") if query.direction == "both" else (query.direction,)
            ignore_rest = query.ignore_rest
            cycles_expr = query.cycles
            if size == 0:
                return {
                    "series": [],
                    "overlay": {"cycles": [], "totalInRange": 0, "sampled": False, "custom": False},
                }
            if cycles_expr:
                selected_indices = cycle_indices(cycles_expr, size)
                if len(selected_indices) > MAX_OVERLAY_CYCLES:
                    raise CexError(
                        f"单次最多叠加 {MAX_OVERLAY_CYCLES} 圈（当前 {len(selected_indices)} 圈），"
                        "请使用步长如 1-100s5 或缩小范围"
                    )
                sampled, custom, total_in_range = False, True, len(selected_indices)
            elif query.cycle is not None:
                selected = query.cycle - 1
                if not 0 <= selected < size:
                    return {
                        "series": [],
                        "overlay": {"cycles": [], "totalInRange": 0, "sampled": False, "custom": False},
                    }
                selected_indices = [selected]
                sampled, custom, total_in_range = False, False, 1
            else:
                span = last - first + 1
                total_in_range, custom = span, False
                if span <= AUTO_OVERLAY_LIMIT:
                    selected_indices = list(range(first - 1, last))
                    sampled = False
                else:
                    selected_indices = list(dict.fromkeys(
                        int(i) for i in np.linspace(first - 1, last - 1, AUTO_OVERLAY_LIMIT, dtype=np.int64)
                    ))
                    sampled = True

            render_indices = selected_indices
            if preview and len(render_indices) > AUTO_OVERLAY_LIMIT:
                picks = np.linspace(0, len(render_indices) - 1, AUTO_OVERLAY_LIMIT, dtype=np.int64)
                render_indices = [render_indices[int(i)] for i in dict.fromkeys(map(int, picks))]

            count = max(1, len(render_indices))
            point_limit = (
                min(DRAG_POINTS, max(40, 2400 // count))
                if preview
                else min(DISPLAY_POINTS, max(80, 24000 // count))
            )
            series = []
            cycle_rows = []
            for idx in render_indices:
                title = f"第 {idx + 1} 圈"
                curves, row = _cycle_series(
                    file, idx, title, ignore_rest, point_limit, preview=preview, directions=directions,
                )
                series.extend({**s, "id": f"{idx}:{s['name']}"} for s in curves)
                cycle_rows.append(row)
            return {
                "series": series,
                "cycleRows": cycle_rows,
                "overlay": {
                    "cycles": [idx + 1 for idx in render_indices],
                    "totalInRange": total_in_range,
                    "sampled": sampled,
                    "custom": custom,
                },
            }
        if kind == "time":
            a, b = _section(file, indices, "records")
            if query.record_start is not None:
                a = max(0, query.record_start)
            if query.record_end is not None:
                b = min(file.counts["records"], query.record_end)
            return {"series": _time_series(file, a, b, preview=preview)}
        if kind == "steps":
            a, b = _section(file, indices, "steps")
            return {"series": [
                _scalar_series(file, range(a, b), STEP_COLUMNS["capacity"], "工步容量", 0, preview=preview),
                _scalar_series(file, range(a, b), STEP_COLUMNS["energy"], "工步能量", 1, preview=preview),
            ]}
        charge, discharge = ("sqCharge", "sqDischarge") if kind == "specificCycles" else (
            "qCharge", "qDischarge",
        )
        base_param = query.base_cycle
        protocol = (self.protocol_for_digest(doc.digest, file, rate_rows_from_tier1(data), None, data)
                    if data is not None else self._protocol_analysis(doc, file))
        auto_base_cycle = protocol["baseCycle"]
        auto_reason = protocol["reason"]
        base_cycle = base_param if base_param is not None else auto_base_cycle
        is_auto = base_param is None or base_param == auto_base_cycle
        reason = auto_reason if is_auto else f"已手动指定基准第 {base_cycle} 圈"
        retention_series, retention_info = _cycle_retention(
            file, indices, discharge, kind=kind,
            auto_base_cycle=auto_base_cycle, base_cycle=base_cycle, is_auto=is_auto, reason=reason,
            preview=preview,
            activation_cycles=protocol.get("activationCycles") if is_auto else None,
        )
        return {
            "series": [
                _scalar_series(file, indices, CYCLE_COLUMNS[charge], "充电", 0, preview=preview),
                _scalar_series(file, indices, CYCLE_COLUMNS[discharge], "放电", 0, preview=preview),
                _scalar_series(file, indices, CYCLE_COLUMNS["efficiency"], "库仑效率", 1, preview=preview),
                *([retention_series] if retention_info["baseCapacity"] is not None else []),
            ],
            "retention": retention_info,
        }

    def _activation_base(
        self, doc: Document, file: CexFile, *, rate_rows: list[dict] | None = None,
        activation_limit_ma_g: float | None = None,
    ) -> tuple[int | None, str]:
        mass = file.mass_mg if activation_limit_ma_g is not None else None
        key = (doc.digest, PROTOCOL_ALGO_VERSION, activation_limit_ma_g, mass)
        cached = self.activation_cache.get(key)
        if cached is not None:
            self.activation_cache.move_to_end(key)
            return cached
        analysis = self._protocol_analysis(
            doc, file, rate_rows=rate_rows, activation_limit_ma_g=activation_limit_ma_g,
        )
        result = (analysis["baseCycle"], analysis["reason"])
        self.activation_cache[key] = result
        if len(self.activation_cache) > PROTOCOL_CACHE_LIMIT:
            self.activation_cache.popitem(last=False)
        return result

    def compare(self, p: dict) -> dict:
        sources = p.get("sources") or []
        if not sources:
            raise CexError("请选中参加循环对比的文件")
        mode = str(p.get("mode") or "voltageCapacity")
        if mode not in {"voltageCapacity", "cycling"}:
            raise CexError("未知的循环对比模式")

        if mode == "cycling":
            return self._compare_cycling(sources, p)

        direction_filter = str(p.get("direction") or "both")
        if direction_filter not in {"both", "charge", "discharge"}:
            raise CexError("请选择充电、放电或充放电")
        directions = ("charge", "discharge") if direction_filter == "both" else (direction_filter,)
        selected = []
        for source in sources:
            doc = self._document(source["id"])
            total = doc.info["counts"]["cycles"]
            raw_expr = str(source.get("cycles") or p.get("cycles") or "1").strip()
            if raw_expr.lower() == "base":
                file = self._file(doc)
                auto_base, _ = self._activation_base(doc, file)
                indices = [(auto_base - 1) if auto_base and 1 <= auto_base <= total else 0] if total > 0 else []
            else:
                indices = cycle_indices(raw_expr, total)
            selected.extend((doc, index) for index in indices)
        if not selected:
            raise CexError("选中的文件没有可对比的循环")
        ignore_rest = bool(p.get("ignoreRest"))
        series, rows = [], []
        point_limit = min(DISPLAY_POINTS, max(4, 24000 // len(selected)))
        for doc, index in selected:
            file = self._file(doc)
            name = f"{doc.info['name']} · 第 {index + 1} 圈"
            curves, row = _cycle_series(file, index, name, ignore_rest, point_limit, directions=directions)
            series.extend({**s, "id": f"{doc.id}:{index}:{s['name']}"} for s in curves)
            rows.append({
                **row, "id": doc.id, "filename": doc.info["filename"],
                "channel": doc.info["channel"], "barcode": doc.info["barcode"],
                "startTime": doc.info["startTime"],
            })
        return {"mode": "voltageCapacity", "series": series, "rows": rows}

    def _compare_cycling(self, sources: list[dict], p: dict, *, full_resolution: bool = False) -> dict:
        metric = str(p.get("metric") or "specificDischarge")
        metric_map = {
            "specificDischarge": ("sqDischarge", "放电比容量", "mAh/g"),
            "specificCharge": ("sqCharge", "充电比容量", "mAh/g"),
            "discharge": ("qDischarge", "放电容量", "mAh"),
            "charge": ("qCharge", "充电容量", "mAh"),
            "retention": ("retention", "容量保持率", "%"),
            "efficiency": ("efficiency", "库仑效率", "%"),
        }
        if metric not in metric_map:
            raise CexError("未知的循环性能对比指标")
        _, metric_label, metric_unit = metric_map[metric]
        show_efficiency = bool(p.get("showEfficiency")) and metric_unit != "%"
        show_retention = bool(p.get("showRetention")) and metric_unit != "%"
        show_charge = bool(p.get("showCharge")) and metric in {"specificDischarge", "discharge"}
        # 按指标标识系列，右轴可同时包含 CE 和保持率。未传开关的旧客户端仍只得到主指标。
        metrics = [(metric, 0)]
        if show_charge:
            metrics.append(("specificCharge" if metric == "specificDischarge" else "charge", 0))
        if show_efficiency:
            metrics.append(("efficiency", 1))
        if show_retention:
            metrics.append(("retention", 1))
        align_from_base = bool(p.get("alignFromBase"))
        hide_activation = bool(p.get("hideActivation")) and not align_from_base
        global_expr = str(p.get("cycles") or "").strip()

        series: list[dict] = []
        summary_rows: list[dict] = []
        for source_index, source in enumerate(sources):
            doc = self._document(source["id"])
            file = self._file(doc)
            total = file.counts["cycles"]
            if total <= 0:
                continue
            expr = str(source.get("cycles") or global_expr or "").strip()
            indices = cycle_indices(expr, total) if expr else list(range(total))
            if not indices:
                continue

            auto_base, auto_reason = self._activation_base(doc, file)
            base_cycle, base_reason, _ = resolve_base_cycle(
                total, auto_base, auto_reason, source.get("baseCycle"), name=doc.info["name"],
            )

            base_idx = base_cycle - 1 if base_cycle is not None else None
            x_offset = base_idx if align_from_base and base_idx is not None else 0
            min_idx = base_idx if (align_from_base or hide_activation) and base_idx is not None else 0
            filtered_indices = [idx for idx in indices if idx >= min_idx]
            if not filtered_indices:
                base_reason = f"所选圈均早于正式基准 C{base_cycle}，跳过活化后无可绘制的循环。{base_reason}"

            summary = summarize_cycling_metrics(
                file,
                filtered_indices,
                base_cycle=base_cycle,
                auto_base=auto_base,
                base_reason=base_reason,
            )
            ret_col = CYCLE_COLUMNS["sqDischarge" if summary["hasMass"] else "qDischarge"]
            base_ret_cap = summary["baseRetCap"]
            valid_base = summary["validBase"]

            positions = np.asarray([idx - x_offset for idx in filtered_indices], dtype=np.int64)
            label = doc.info["name"]
            for key, axis in metrics:
                col_key, title, unit = metric_map[key]
                if key == "retention":
                    vals = np.fromiter(
                        (
                            v / base_ret_cap * 100.0
                            if (valid_base and base_idx is not None and idx >= base_idx
                                and (v := file.value(ret_col, idx)) is not None and v > 0)
                            else np.nan
                            for idx in filtered_indices
                        ),
                        dtype=np.float64, count=len(filtered_indices),
                    )
                else:
                    column = CYCLE_COLUMNS[col_key]
                    vals = np.fromiter(
                        (file.value(column, idx) for idx in filtered_indices),
                        dtype=np.float64, count=len(filtered_indices),
                    )
                if not np.any(np.isfinite(vals)):
                    continue
                ce = key == "efficiency" and axis == 1
                line = _series_from_values(
                    positions, vals, label if key == metric else f"{label} · {title}", axis,
                    dashed=ce, filter_nan_for_downsample=True, full_resolution=full_resolution,
                )
                series.append({
                    **line, "id": f"{doc.id}:{'ce' if ce else key}", "group": doc.id, "sourceIndex": source_index,
                    "metric": key, "metricLabel": title, "metricUnit": unit,
                })

            summary_rows.append({
                "id": doc.id,
                "filename": doc.info["filename"],
                "name": label,
                "channel": doc.info["channel"],
                "totalCycles": total,
                "massMg": doc.info.get("massMg"),
                "baseCycle": summary["baseCycle"],
                "autoBaseCycle": summary["autoBaseCycle"],
                "baseReason": summary["baseReason"],
                "ice": summary["ice"],
                "baseSqDischarge": summary["baseSqDischarge"],
                "baseQDischarge": summary["baseQDischarge"],
                "endCycle": summary["endCycle"],
                "endSqDischarge": summary["endSqDischarge"],
                "endQDischarge": summary["endQDischarge"],
                "retention": summary["retention"],
                "meanEfficiency": summary["meanEfficiency"],
            })

        return {
            "mode": "cycling",
            "metric": metric,
            "metricLabel": metric_label,
            "metricUnit": metric_unit,
            "showEfficiency": show_efficiency,
            "showCharge": show_charge,
            "showRetention": show_retention,
            "alignFromBase": align_from_base,
            "hideActivation": hide_activation,
            "series": series,
            "summaryRows": summary_rows,
        }

    def rate_profile(self, p: dict) -> dict:
        sources = p.get("sources") or []
        if not sources:
            raise CexError("请选中需要查看倍率性能的电池文件")
        metric = str(p.get("metric") or "specificDischarge")
        if metric not in {"specificDischarge", "discharge", "relative"}:
            raise CexError("未知的倍率指标类型")
        disconnect = p.get("disconnect", True) is not False

        source_profiles: list[dict] = []
        series: list[dict] = []
        stage_bands: list[dict] = []
        reference_sig: list[tuple[str, int, int]] | None = None
        reference_name = ""
        protocol_mismatch = False

        for source in sources:
            doc = self._document(source["id"])
            file = self._file(doc)
            label = str(source.get("label") or doc.info["name"])
            prof = extract_rate_profile(file)
            source_profiles.append({
                "id": doc.id,
                "name": label,
                "filename": doc.info["filename"],
                "channel": doc.info["channel"],
                "massMg": doc.info.get("massMg"),
                "hasMass": prof["hasMass"],
                "hasRateProfile": prof["hasRateProfile"],
                "reason": prof["reason"],
                "stages": prof["stages"],
            })
            if not prof["hasRateProfile"]:
                continue

            cur_sig = [
                (str(st["label"]), int(st["cycleStart"]), int(st["cycleEnd"]))
                for st in prof["stages"]
            ]
            if reference_sig is None:
                reference_sig = cur_sig
                reference_name = label
            elif cur_sig != reference_sig:
                protocol_mismatch = True

            if not stage_bands:
                stage_bands = [
                    {
                        "stageIndex": st["stageIndex"],
                        "stageKey": st["stageKey"],
                        "label": st["label"],
                        "rateC": st["rateC"],
                        "cycleStart": st["cycleStart"],
                        "cycleEnd": st["cycleEnd"],
                        "midCycle": st["midCycle"],
                    }
                    for st in prof["stages"]
                ]

            base_sq = prof.get("baselineSq")
            base_q = prof.get("baselineQ")
            points: list[list[Any]] = []
            for st_idx, st in enumerate(prof["stages"]):
                if disconnect and st_idx > 0 and points:
                    prev_x = points[-1][0]
                    next_x = st["cycles"][0]["cycle"]
                    gap_x = (prev_x + next_x) / 2.0
                    points.append([gap_x, None, None])
                for pt in st["cycles"]:
                    if metric == "specificDischarge":
                        val = pt["sqDischarge"]
                    elif metric == "discharge":
                        val = pt["qDischarge"]
                    else:
                        if pt["sqDischarge"] is not None and base_sq and base_sq > 0:
                            val = pt["sqDischarge"] / base_sq * 100.0
                        elif pt["qDischarge"] is not None and base_q and base_q > 0:
                            val = pt["qDischarge"] / base_q * 100.0
                        else:
                            val = None
                    points.append([pt["cycle"], val, None])

            if any(pt[1] is not None for pt in points):
                series.append({
                    "id": f"{doc.id}:rate",
                    "group": doc.id,
                    "name": label,
                    "axis": 0,
                    "dashed": False,
                    "points": points,
                })

        unit = "mAh/g" if metric == "specificDischarge" else ("mAh" if metric == "discharge" else "%")
        metric_label = (
            "放电比容量" if metric == "specificDischarge"
            else ("放电容量" if metric == "discharge" else "相对首档保持率")
        )
        warning = (
            f"所选多颗倍率电池的阶梯倍率或圈段结构不一致，图顶 C 档标注与导出表 Rate_Stage 列暂按首颗有效电池（{reference_name}）对齐，请结合右侧分阶梯摘要核对。"
            if protocol_mismatch
            else ""
        )
        return {
            "metric": metric,
            "metricLabel": metric_label,
            "metricUnit": unit,
            "disconnect": disconnect,
            "hasAnyRate": any(sp["hasRateProfile"] for sp in source_profiles),
            "protocolMismatch": protocol_mismatch,
            "warning": warning,
            "stageBands": stage_bands,
            "sources": source_profiles,
            "series": series,
        }

    def export_rate_origin(self, p: dict, target: Path) -> dict:
        if target.suffix.lower() != ".csv":
            raise CexError("Origin 宽表须保存为 CSV 文件")
        data = self.rate_profile({**p, "disconnect": False})
        valid_sources = [sp for sp in data["sources"] if sp["hasRateProfile"]]
        if not valid_sources:
            raise CexError("当前选中文件中没有可导出的多档原生倍率阶梯数据")

        metric = data["metric"]
        unit = data["metricUnit"]
        cycle_rate: dict[int, str] = {}
        per_source_vals: list[tuple[dict, dict[int, float | None]]] = []

        for sp in valid_sources:
            first_stage = sp["stages"][0] if sp["stages"] else None
            base_sq = first_stage.get("meanSqDischarge") if first_stage else None
            base_q = first_stage.get("meanQDischarge") if first_stage else None
            val_map: dict[int, float | None] = {}
            for st in sp["stages"]:
                for pt in st["cycles"]:
                    cyc = int(pt["cycle"])
                    cycle_rate.setdefault(cyc, st["label"])
                    if metric == "specificDischarge":
                        val = pt["sqDischarge"]
                    elif metric == "discharge":
                        val = pt["qDischarge"]
                    else:
                        if pt["sqDischarge"] is not None and base_sq and base_sq > 0:
                            val = pt["sqDischarge"] / base_sq * 100.0
                        elif pt["qDischarge"] is not None and base_q and base_q > 0:
                            val = pt["qDischarge"] / base_q * 100.0
                        else:
                            val = None
                    val_map[cyc] = val
            per_source_vals.append((sp, val_map))

        cycles = sorted(cycle_rate)
        unique_labels = _disambiguate_labels([str(sp["name"]) for sp, _ in per_source_vals])
        long_names = ["Cycle", "Rate_Stage"] + [f"{lbl}_Rate" for lbl in unique_labels]
        units = ["", "C"] + [unit for _ in per_source_vals]
        comments = ["Original cycle order", "Native C-rate stage"] + [
            f"{sp['filename']} · {data['metricLabel']}" for sp, _ in per_source_vals
        ]

        rows = []
        for cyc in cycles:
            row = [cyc, cycle_rate.get(cyc, "")]
            for _, vmap in per_source_vals:
                v = vmap.get(cyc)
                row.append("" if v is None else f"{v:.6g}")
            rows.append(row)

        try:
            written = _write_origin_csv(target, long_names, units, comments, rows)
        except OSError as exc:
            raise CexError(f"无法保存 Origin 倍率宽表：{exc}") from exc
        return {
            "path": str(target),
            "rows": written,
            "protocolMismatch": bool(data.get("protocolMismatch")),
            "warning": str(data.get("warning") or ""),
        }

    def archive(self, p: dict) -> dict:
        keys = list(dict.fromkeys(p.get("ids") or []))
        if not keys:
            raise CexError("请选择需要归档的 CEX 文件")
        sample_id = p.get("sample_id")
        if self._active_sample(self.db, sample_id) is None:
            raise CexError("目标样品不存在或已在回收站中")
        names = p.get("names") or {}
        if not isinstance(names, dict):
            raise CexError("数据名称参数无效")
        result: dict[str, list] = {"imported": [], "duplicates": [], "failures": []}
        for key in keys:
            try:
                doc = self._document(key)
                kind, row = self._archive_one(doc, sample_id, names.get(key, Path(doc.info["filename"]).stem))
                result[kind].append({"id": key, **row})
            except (OSError, ValueError) as exc:
                result["failures"].append({"id": key, "reason": str(exc)})
        return result

    @staticmethod
    def _active_sample(db: Database, sample_id: int | None):
        return db.query_one(
            """SELECT s.id, s.name, s.project_id, p.name AS project
               FROM samples s JOIN projects p ON p.id=s.project_id
               WHERE s.id=? AND s.deleted_at IS NULL AND p.deleted_at IS NULL""", (sample_id,),
        )

    def _archive_one(self, doc: Document, sample_id: int, name: str) -> tuple[str, dict]:
        stored = ""
        try:
            with self.db.transaction() as conn:
                target = self._active_sample(self.db, sample_id)
                if target is None:
                    raise CexError("目标样品不存在或已在回收站中")
                existing = conn.execute(
                    """SELECT c.id AS cellId, c.name, s.id AS sampleId, s.name AS sample,
                              p.name AS project
                       FROM ec_cells c JOIN samples s ON s.id=c.sample_id
                       JOIN projects p ON p.id=s.project_id
                       WHERE c.file_hash=? AND c.deleted_at IS NULL AND s.deleted_at IS NULL
                         AND p.deleted_at IS NULL ORDER BY c.id LIMIT 1""", (doc.digest,),
                ).fetchone()
                if existing:
                    return "duplicates", dict(existing)
                file = self._file(doc)
                project_folder = self.db.project_storage_folder(target["project_id"])
                sample_folder = self.db.sample_storage_folder(sample_id)
                stored, digest = self.store.import_sample_cex(doc.path, project_folder, sample_folder, name)
                if digest != doc.digest:
                    raise CexError("CEX 快照校验失败，请重新打开源文件")
                name = Path(stored).stem
                session = {
                    "channel": doc.info["channel"], "start_time": doc.info["startTime"],
                    "end_time": doc.info["endTime"], "test_name": doc.info["name"],
                    "program": [p["name"] for p in doc.info["programs"]],
                }
                cursor = conn.execute(
                    """INSERT INTO ec_cells
                       (sample_id, name, original_filename, source_path, stored_path,
                        file_hash, format, active_mass_mg, meta_json)
                       VALUES (?,?,?,?,?,?,'cex',?,?)""",
                    (sample_id, name, doc.info["filename"], str(doc.source), stored,
                     digest, file.mass_mg, json.dumps({"session": session}, ensure_ascii=False)),
                )
                cell_id = cursor.lastrowid
                conn.executemany(
                    """INSERT INTO ec_cycles (cell_id, cycle_index, q_charge, q_discharge, ce)
                       VALUES (?,?,?,?,?)""", _cycle_summaries(file, cell_id),
                )
                if doc.id in self.gitt_last:
                    params_rec, params_hash, fitted = self.gitt_last[doc.id]
                    conn.execute(
                        """INSERT INTO ec_analyses
                           (uuid, cell_id, kind, params_json, params_hash, result_json, is_active, dirty, sync_rev)
                           VALUES (?, ?, 'gitt', ?, ?, ?, 1, 1, 1)""",
                        (
                            str(uuid4()), cell_id,
                            json.dumps(params_rec, ensure_ascii=False, allow_nan=False),
                            params_hash,
                            json.dumps(fitted, ensure_ascii=False, allow_nan=False),
                        ),
                    )
            return "imported", {
                "cellId": cell_id, "sampleId": sample_id, "name": name,
                "sample": target["name"], "project": target["project"],
            }
        except Exception:
            if stored:
                self.store.remove_stored(stored)
            raise

    def export(self, p: dict) -> dict:
        doc = self._document(p.get("id"))
        file = self._file(doc)
        level = p.get("level")
        if level not in EXPORT_COLUMNS:
            raise CexError("请选择要导出的数据表")
        headings = EXPORT_COLUMNS[level]
        columns = p.get("columns", list(headings))
        if not columns or any(key not in headings for key in columns):
            raise CexError("选择了不属于该数据表的导出列")
        suffix = str(p.get("format", "csv")).lower()
        if suffix not in ("csv", "txt", "xlsx"):
            raise CexError("导出格式须为 Excel、CSV 或 TXT")
        target = Path(p["path"]) if p.get("path") else self.store.export_path(
            f"{doc.info['name']}-{level}.{suffix}",
        )
        if target.suffix.lower() != f".{suffix}":
            raise CexError("保存文件的扩展名与导出格式不一致")
        readers = {"cycles": file.cycle_row, "steps": file.step_row, "records": file.record_row}
        rows = _export_indices(file, level, str(p.get("cycles") or ""))
        try:
            written = _write_table(target, suffix, [headings[key] for key in columns], (
                [row[key] for key in columns]
                for row in (readers[level](index) for index in rows)
            ))
        except OSError as exc:
            raise CexError(f"无法保存导出文件：{exc}") from exc
        return {"path": str(target), "rows": written}


def _cycle_summaries(file: CexFile, cell_id: int):
    charge, discharge, ce = (CYCLE_COLUMNS[key] for key in ("qCharge", "qDischarge", "efficiency"))
    for index in range(file.counts["cycles"]):
        efficiency = file.value(ce, index)
        yield (
            cell_id, index + 1, file.value(charge, index), file.value(discharge, index),
            efficiency / 100 if efficiency is not None else None,
        )


def _section(file: CexFile, indices: range, level: str) -> tuple[int, int]:
    if not indices or len(indices) == file.counts["cycles"]:
        return (0, file.counts[level])
    start, end = None, 0
    for index in indices:
        a, b = file.cycle_span(index, level)
        if a < b:
            start = a if start is None else min(a, start)
            end = max(b, end)
    return (start or 0, end)


def _series(name: str, points: list, axis: int, *, dashed: bool = False) -> dict:
    return {"id": name, "name": name, "points": points, "axis": axis, "dashed": dashed}


def _drag_indices(start: int, end: int):
    """Keep both ends of the range and bound the native reads during a drag."""
    if end - start <= DRAG_POINTS:
        return range(start, end)
    return map(int, np.linspace(start, end - 1, DRAG_POINTS, dtype=np.int64))


def _series_from_values(
    positions: np.ndarray,
    values: np.ndarray,
    name: str,
    axis: int,
    *,
    dashed: bool = False,
    filter_nan_for_downsample: bool = False,
    full_resolution: bool = False,
) -> dict:
    if not full_resolution and positions.size > DISPLAY_POINTS:
        if filter_nan_for_downsample:
            finite = np.isfinite(values)
            positions = positions[finite]
            values = values[finite]
        if positions.size > DISPLAY_POINTS:
            kept = select_minmax_indices(positions, values, DISPLAY_POINTS)
            positions = positions[kept]
            values = values[kept]
    return _series(
        name,
        [[int(p) + 1, float(v) if np.isfinite(v) else None, None] for p, v in zip(positions, values, strict=True)],
        axis,
        dashed=dashed,
    )


def _scalar_series(file: CexFile, indices: range, column, name: str, axis: int, *, preview: bool = False) -> dict:
    if preview:
        return _series(name, [[i + 1, file.value(column, i), None] for i in _drag_indices(indices.start, indices.stop)], axis)
    positions = np.asarray(indices, dtype=np.int64)
    values = np.fromiter(
        (file.value(column, int(index)) for index in positions), dtype=np.float64, count=positions.size,
    )
    return _series_from_values(positions, values, name, axis)


def _step_current_ma(file: CexFile, step_idx: int) -> float | None:
    return step_current_ma(lambda name: file.value(STEP_COLUMNS[name], step_idx))


def _weighted_direction_current(file: CexFile, cycle_idx: int, modes: set[int]) -> float | None:
    first_step, end_step = file.cycle_span(cycle_idx, "steps")
    total_weight = 0.0
    weighted_sum = 0.0
    for step_idx in range(first_step, end_step):
        if file.step_mode(step_idx) not in modes:
            continue
        curr = _step_current_ma(file, step_idx)
        if curr is None:
            continue
        secs = file.value(STEP_COLUMNS["seconds"], step_idx)
        weight = secs if secs is not None and secs > 0 else 1.0
        weighted_sum += curr * weight
        total_weight += weight
    return weighted_sum / total_weight if total_weight > 0 else None


def _cycle_rate_rows(file: CexFile) -> list[dict]:
    q_chg_col = CYCLE_COLUMNS["qCharge"]
    q_dis_col = CYCLE_COLUMNS["qDischarge"]
    eff_col = CYCLE_COLUMNS["efficiency"]
    rows = []
    for index in range(file.counts["cycles"]):
        rows.append({
            "index": index,
            "number": index + 1,
            "qCharge": file.value(q_chg_col, index),
            "qDischarge": file.value(q_dis_col, index),
            "efficiency": file.value(eff_col, index),
            "iCharge": _weighted_direction_current(file, index, CHARGE_MODES),
            "iDischarge": _weighted_direction_current(file, index, DISCHARGE_MODES),
        })
    return rows


def _activation_current(row: dict) -> float | None:
    for key in ("iDischarge", "iCharge"):
        current = row.get(key)
        if current is not None and math.isfinite(current) and current > 0:
            return current
    return None


def detect_post_activation_cycle(
    cycles: list[dict], *, mass_mg: float | None = None, activation_limit_ma_g: float | None = None,
) -> tuple[int | None, str]:
    """Use the first one or two low-current plateaus, never a capacity peak, as activation."""
    valid = [c for c in cycles if (c.get("qDischarge") or 0) > 0]
    if not valid:
        return None, "当前文件没有有效放电循环"
    # Some files contain only discharge records. Otherwise skip incomplete pairs.
    candidates = [c for c in valid if (c.get("qCharge") or 0) > 0] or valid
    first = candidates[0]["number"]
    note = f"已跳过前 {first - 1} 圈半循环，" if first > 1 else ""
    if activation_limit_ma_g is not None:
        if mass_mg is not None and mass_mg > 0:
            threshold = activation_limit_ma_g * 1.02 * mass_mg / 1000
            for row in candidates:
                current = _activation_current(row)
                number = row["number"]
                if current is None:
                    return number, f"{note}第 {number} 圈电流缺失，停止按活化上限跳过"
                if current > threshold and not math.isclose(current, threshold):
                    return number, f"{note}按活化上限 {activation_limit_ma_g:g} mA/g，正式循环从第 {number} 圈开始"
            return first, f"{note}全部有效圈均未超过活化上限，保留第 {first} 圈"
        note += "缺少活性物质质量，已回退至自适应识别，"

    # Only the first three transitions matter. Four successive rising plateaus
    # indicate a rate test. Do not require a long final plateau in a running test.
    levels: list[tuple[int, float]] = []
    for pos, row in enumerate(candidates):
        current = _activation_current(row)
        if current is None:
            break
        if not levels:
            levels.append((pos, current))
        elif current >= 1.5 * levels[-1][1]:
            levels.append((pos, current))
            if len(levels) == 4:
                return first, f"{note}检测到持续多阶梯倍率测试，保留第 {first} 圈"
        elif current < 0.85 * levels[-1][1]:
            break
    for pos, _ in reversed(levels[1:]):
        if pos <= 10:
            number = candidates[pos]["number"]
            return number, f"{note}电流升档，已跳过 {pos} 圈活化，正式循环从第 {number} 圈开始"
    return first, f"{note}未检测到前置活化，正式循环从第 {first} 圈开始"


def resolve_base_cycle(
    total: int,
    auto_base: int | None,
    auto_reason: str,
    raw_override: object,
    *,
    name: str = "",
) -> tuple[int | None, str, bool]:
    """Resolve manual vs auto baseline cycle (1-based). Returns (base_cycle, reason, is_auto)."""
    if raw_override in (None, ""):
        return auto_base, auto_reason, True
    if isinstance(raw_override, bool):
        raise CexError("基准圈序号无效")
    if isinstance(raw_override, float) and not raw_override.is_integer():
        raise CexError("基准圈序号无效")
    try:
        override = int(raw_override)
    except (TypeError, ValueError) as exc:
        raise CexError("基准圈序号无效") from exc
    if not 1 <= override <= total:
        target = f" {name} 的" if name else ""
        raise CexError(f"基准圈 {override} 超出{target}循环范围（共 {total} 圈）")
    return override, f"手动指定第 {override} 圈", False


def summarize_cycling_metrics(
    file: CexFile,
    indices: list[int] | range,
    *,
    base_cycle: int | None,
    auto_base: int | None,
    base_reason: str,
    discharge_key: str | None = None,
    preview: bool = False,
) -> dict:
    """Measured first/last cycles exist independently of the formal cycling baseline."""
    total = file.counts["cycles"]
    base_idx = base_cycle - 1 if base_cycle is not None and 1 <= base_cycle <= total else None
    has_mass = file.mass_mg is not None and file.mass_mg > 0
    specific = discharge_key == "sqDischarge" if discharge_key else has_mass
    base_sq = file.value(CYCLE_COLUMNS["sqDischarge"], base_idx) if has_mass and base_idx is not None else None
    base_q = file.value(CYCLE_COLUMNS["qDischarge"], base_idx) if base_idx is not None else None
    base_ret_cap = base_sq if specific else base_q
    valid_base = base_ret_cap is not None and base_ret_cap > 0

    end_cycle = None
    end_sq = None
    end_q = None
    retention_val = None
    for idx in reversed(indices):
        q_val = file.value(CYCLE_COLUMNS["qDischarge"], idx)
        sq_val = file.value(CYCLE_COLUMNS["sqDischarge"], idx) if has_mass else None
        val_for_ret = sq_val if specific else q_val
        if val_for_ret is not None and val_for_ret > 0:
            end_cycle = idx + 1
            end_q = q_val
            end_sq = sq_val
            if valid_base and base_idx is not None and idx >= base_idx:
                retention_val = val_for_ret / base_ret_cap * 100.0
            break

    formal_ce = [
        v for idx in indices
        if idx >= base_idx
        and (v := file.value(CYCLE_COLUMNS["efficiency"], idx)) is not None
        and 0 < v <= 200
    ] if base_idx is not None and not preview else []
    ice = file.value(CYCLE_COLUMNS["efficiency"], 0) if total > 0 else None

    return {
        "hasMass": has_mass,
        "baseIdx": base_idx,
        "baseRetCap": base_ret_cap if valid_base else None,
        "validBase": valid_base,
        "baseCycle": base_cycle,
        "autoBaseCycle": auto_base,
        "baseReason": base_reason,
        "ice": ice,
        "baseSqDischarge": base_sq,
        "baseQDischarge": base_q,
        "endCycle": end_cycle,
        "endSqDischarge": end_sq,
        "endQDischarge": end_q,
        "retention": retention_val,
        "meanEfficiency": float(np.mean(formal_ce)) if formal_ce else None,
        "ceCount": len(formal_ce),
    }


def _cycle_retention(
    file: CexFile,
    indices: range,
    discharge_key: str,
    *,
    kind: str,
    auto_base_cycle: int | None,
    base_cycle: int | None,
    is_auto: bool,
    reason: str,
    preview: bool = False,
    activation_cycles: list[int] | None = None,
) -> tuple[dict, dict]:
    column = CYCLE_COLUMNS[discharge_key]
    unit = "mAh/g" if kind == "specificCycles" else "mAh"
    summary = summarize_cycling_metrics(
        file, indices, base_cycle=base_cycle, auto_base=auto_base_cycle,
        base_reason=reason, discharge_key=discharge_key, preview=preview,
    )
    base_idx = summary["baseIdx"]
    base_cap = summary["baseRetCap"]
    valid_base = summary["validBase"]

    def retention_at(idx: int) -> float | None:
        if not valid_base or base_idx is None or idx < base_idx:
            return None
        val = file.value(column, idx)
        if val is None or val <= 0:
            return None
        return val / base_cap * 100.0

    if preview:
        points = [[i + 1, retention_at(i), None] for i in _drag_indices(indices.start, indices.stop)]
        series = _series("容量保持率", points, 1, dashed=True)
    else:
        positions = np.asarray(indices, dtype=np.int64)
        values = np.fromiter(
            (retention_at(int(idx)) for idx in positions), dtype=np.float64, count=positions.size,
        )
        series = _series_from_values(
            positions, values, "容量保持率", 1, dashed=True, filter_nan_for_downsample=True,
        )

    skipped = len(activation_cycles) if activation_cycles is not None else (max(0, base_cycle - 1) if base_cycle is not None else 0)
    info = {
        "autoBaseCycle": auto_base_cycle,
        "baseCycle": base_cycle,
        "isAuto": is_auto,
        "reason": reason,
        "ice": summary["ice"],
        "meanEfficiency": summary["meanEfficiency"],
        "endCycle": summary["endCycle"],
        "baseCapacity": base_cap,
        "endCapacity": summary["endSqDischarge" if discharge_key == "sqDischarge" else "endQDischarge"],
        "value": summary["retention"],
        "unit": unit,
        "skippedCycles": skipped,
    }
    return series, info


def _record_points(
    file: CexFile, start: int, end: int, x: str, y: str, limit: int = DISPLAY_POINTS,
    *, preview: bool = False,
) -> list:
    if end <= start:
        return []
    x_column, y_column = RECORD_COLUMNS[x], RECORD_COLUMNS[y]
    if preview:
        return [
            [x_value, file.value(y_column, i), i + 1]
            for i in _drag_indices(start, end) if (x_value := file.value(x_column, i)) is not None
        ]
    multiplier = file.multiplier(y_column)
    read = file.dll.GetDataAsDouble
    handle = file.handle
    # Keep the scan bounded in memory. Each plot contains source record numbers, even after decimation.
    chunks = min(max(1, limit // 4), math.ceil((end - start) / 65536))
    edges = np.linspace(start, end, chunks + 1, dtype=np.int64)
    points = []
    for lo, hi in pairwise(map(int, edges)):
        values = np.fromiter(
            (read(handle, y_column.code, index) for index in range(lo, hi)),
            dtype=np.float64, count=hi - lo,
        )
        mask = select_minmax_indices(np.arange(hi - lo), values, max(4, limit // chunks))
        for offset in map(int, mask):
            index = lo + offset
            x_value = file.value(x_column, index)
            y_value = float(values[offset]) * multiplier if np.isfinite(values[offset]) else None
            if x_value is not None:
                points.append([x_value, y_value, index + 1])
    return points


def _time_series(file: CexFile, start: int, end: int, *, preview: bool = False) -> list[dict]:
    # Both axes use the same record indices so the time cursor reads a voltage/current pair.
    fields = ("voltage", "current")
    points = {
        field: {
            point[2]: point for point in _record_points(file, start, end, "time", field, DISPLAY_POINTS // 2, preview=preview)
        }
        for field in fields
    }
    coordinates = {
        number: point[0] for data in points.values() for number, point in data.items()
    }
    output = []
    for axis, (field, label) in enumerate(zip(fields, ("电压", "电流"), strict=True)):
        saved = points[field]
        column = RECORD_COLUMNS[field]
        combined = [
            saved[number] if number in saved else [coordinates[number], file.value(column, number - 1), number]
            for number in sorted(coordinates)
        ]
        output.append(_series(label, combined, axis))
    return output


def _cycle_series(
    file: CexFile, index: int, title: str, ignore_rest: bool, limit: int = DISPLAY_POINTS,
    *, preview: bool = False, directions: tuple[str, ...] = ("charge", "discharge"),
) -> tuple[list[dict], dict]:
    row = file.cycle_row(index)
    curves = []
    for direction, name, suffix in (("charge", "充电", "Charge"), ("discharge", "放电", "Discharge")):
        if direction not in directions:
            continue
        first, end = file.cycle_span(index, direction)
        if ignore_rest:
            while end > first and file.step_mode(end - 1) == REST_MODE:
                end -= 1
        spans = [span for step in range(first, end) if (span := file.step_span(step))[0] < span[1]]
        if not spans:
            continue
        start, stop = spans[0][0], spans[-1][1]
        if ignore_rest:
            row[f"q{suffix}"] = file.value(RECORD_COLUMNS["capacity"], stop - 1)
            row[f"sq{suffix}"] = file.value(RECORD_COLUMNS["specificCapacity"], stop - 1)
        points = _record_points(file, start, stop, "specificCapacity", "voltage", limit, preview=preview)
        if points:
            curves.append({
                **_series(f"{title} · {name}", points, 0, dashed=False),
                "group": title,
                "direction": direction,
                "cycle": index + 1,
            })
    if ignore_rest and row["qCharge"] and row["qDischarge"] is not None:
        row["efficiency"] = row["qDischarge"] / row["qCharge"] * 100
    return curves, row


def _export_indices(file: CexFile, level: str, expression: str):
    if not expression.strip() or expression.strip() == "全部":
        return range(file.counts[level])
    indices = cycle_indices(expression, file.counts["cycles"])
    if level == "cycles":
        return indices
    return chain.from_iterable(range(*file.cycle_span(index, level)) for index in indices)


def _disambiguate_labels(names: list[str]) -> list[str]:
    """为导出宽表中的重名样品标签消歧（首次保持原名，重复项依次追加 _2 / _3）。"""
    counts: dict[str, int] = {}
    used: set[str] = set()
    out: list[str] = []
    for raw in names:
        base = raw.strip() or "Sample"
        counts[base] = counts.get(base, 0) + 1
        if counts[base] == 1 and base not in used:
            cand = base
        else:
            suffix = max(2, counts[base])
            while f"{base}_{suffix}" in used:
                suffix += 1
            cand = f"{base}_{suffix}"
        used.add(cand)
        out.append(cand)
    return out


def _origin_csv_cell(value):
    """防护 CSV 公式注入：非合法有限数值且以 =/+/-/@/\\t/\\r 开头的文本统一前置单引号。"""
    if value is None:
        return ""
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value if math.isfinite(float(value)) else ""
    if isinstance(value, str):
        if not value:
            return ""
        if value[0] in ("\t", "\r"):
            return "'" + value
        stripped = value.lstrip()
        if stripped.startswith(("=", "+", "-", "@")):
            try:
                parsed = float(stripped)
            except ValueError:
                return "'" + value
            if not math.isfinite(parsed):
                return "'" + value
        return value
    return value


def _write_origin_csv(
    target: Path,
    long_names: list[str],
    units: list[str],
    comments: list[str],
    rows,
) -> int:
    """原子写出标准 Origin 3 行表头 CSV（Long Name / Units / Comments，UTF-8 BOM，含公式注入防护）。"""
    staging = target.with_name(f".{target.name}.{uuid4().hex}.tmp")
    written = 0
    try:
        with staging.open("x", encoding="utf-8-sig", newline="") as stream:
            writer = csv.writer(stream, delimiter=",")
            writer.writerow([_origin_csv_cell(v) for v in long_names])
            writer.writerow([_origin_csv_cell(v) for v in units])
            writer.writerow([_origin_csv_cell(v) for v in comments])
            for row in rows:
                writer.writerow([_origin_csv_cell(v) for v in row])
                written += 1
        staging.replace(target)
        return written
    finally:
        with suppress(OSError):
            staging.unlink(missing_ok=True)


def _write_table(target: Path, suffix: str, header: list[str], rows) -> int:
    staging = target.with_name(f".{target.name}.{uuid4().hex}.tmp")
    written = 0
    try:
        if suffix == "xlsx":
            from openpyxl import Workbook

            book = Workbook(write_only=True)
            sheet = book.create_sheet("数据")
            sheet.append(header)
            try:
                for written, row in enumerate(rows, 1):
                    if written > 1 and (written - 1) % XL_DATA_ROWS == 0:
                        sheet = book.create_sheet(f"数据{(written - 1) // XL_DATA_ROWS + 1}")
                        sheet.append(header)
                    sheet.append(row)
                book.save(staging)
            finally:
                book.close()
        else:
            with staging.open("x", encoding="utf-8-sig", newline="") as stream:
                writer = csv.writer(stream, delimiter="," if suffix == "csv" else "\t")
                writer.writerow(header)
                for row in rows:
                    writer.writerow(row)
                    written += 1
        staging.replace(target)
        return written
    finally:
        staging.unlink(missing_ok=True)


def _csv_value(value):
    if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
        return "'" + value
    return value
