"""库数据与可迁移 JSON 模型的双向序列化（归档包与增量同步共用）。

设计原则：
1. 全部跨端引用一律使用 UUID，不依赖本地自增整数 ID；
2. 原始文件按 SHA-256（blobs）内容寻址，不依赖源电脑磁盘路径；
3. `analyses` + `peaks` + `domain_results` 作为原子快照打包，避免
   `analysis.commit` 重建 `peaks` 时拆碎中间状态。
"""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from ..database.db import Database


def utc_now_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S")


def parse_ts(value: str | None) -> float:
    """将 SQLite datetime('now') 或 ISO-8601 时间戳解析为可比较的 Unix 秒。"""
    if not value:
        return 0.0
    text = str(value).strip().replace("T", " ")
    if text.endswith("Z"):
        text = text[:-1]
    for fmt in ("%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            dt = datetime.strptime(text[:26], fmt).replace(tzinfo=UTC)
            return dt.timestamp()
        except ValueError:
            continue
    try:
        return datetime.fromisoformat(str(value)).timestamp()
    except ValueError:
        return 0.0


def analysis_content_hash(snap: dict[str, Any]) -> str:
    """计算一条原子分析快照（pipeline + annotation + peaks + domain_results）的内容指纹。"""
    canonical = {
        "pipeline_json": snap.get("pipeline_json") or "{}",
        "is_active": int(snap.get("is_active", 1)),
        "annotation_json": snap.get("annotation_json"),
        "peaks_pipeline_hash": snap.get("peaks_pipeline_hash"),
        "peaks": [
            {
                "position": pk.get("position"),
                "intensity": pk.get("intensity"),
                "fwhm": pk.get("fwhm"),
                "area": pk.get("area"),
                "left_bound": pk.get("left_bound"),
                "right_bound": pk.get("right_bound"),
                "manual_override": int(pk.get("manual_override", 0)),
                "hkl": pk.get("hkl"),
                "hkl_confidence": pk.get("hkl_confidence"),
                "dominance": pk.get("dominance"),
                "hkl_candidates": pk.get("hkl_candidates"),
            }
            for pk in (snap.get("peaks") or [])
        ],
        "domain_results": [
            {
                "domain": dr.get("domain"),
                "result_json": dr.get("result_json"),
                "warnings_json": dr.get("warnings_json"),
                "source_hash": dr.get("source_hash"),
            }
            for dr in (snap.get("domain_results") or [])
        ],
    }
    raw = json.dumps(canonical, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()


def serialize_analysis_snapshot(db: Database, analysis_row: Any) -> dict[str, Any]:
    """将单条 analysis 及其关联 peaks / domain_results 序列化为原子快照。"""
    aid = analysis_row["id"]
    ds_row = db.query_one("SELECT uuid FROM datasets WHERE id = ?", (analysis_row["dataset_id"],))
    preset_uuid = None
    if analysis_row["preset_id"] is not None:
        pr = db.query_one("SELECT uuid FROM analysis_presets WHERE id = ?", (analysis_row["preset_id"],))
        preset_uuid = pr["uuid"] if pr else None

    peaks = db.query_all("SELECT * FROM peaks WHERE analysis_id = ? ORDER BY position, id", (aid,))
    domain_rows = db.query_all(
        """SELECT dr.*, mp.uuid AS profile_uuid
           FROM domain_results dr
           LEFT JOIN material_profiles mp ON mp.id = dr.profile_id
           WHERE dr.analysis_id = ?
           ORDER BY dr.domain, dr.id""",
        (aid,),
    )
    return {
        "uuid": analysis_row["uuid"],
        "dataset_uuid": ds_row["uuid"] if ds_row else None,
        "preset_uuid": preset_uuid,
        "pipeline_json": analysis_row["pipeline_json"],
        "is_active": int(analysis_row["is_active"]),
        "annotation_json": analysis_row["annotation_json"],
        "peaks_pipeline_hash": analysis_row["peaks_pipeline_hash"],
        "created_at": analysis_row["created_at"],
        "updated_at": analysis_row["updated_at"],
        "sync_rev": int(analysis_row["sync_rev"]),
        "peaks": [
            {
                "uuid": pk["uuid"],
                "position": pk["position"],
                "intensity": pk["intensity"],
                "fwhm": pk["fwhm"],
                "area": pk["area"],
                "left_bound": pk["left_bound"],
                "right_bound": pk["right_bound"],
                "manual_override": int(pk["manual_override"]),
                "hkl": pk["hkl"],
                "hkl_confidence": pk["hkl_confidence"],
                "dominance": pk["dominance"],
                "hkl_candidates": pk["hkl_candidates"],
                "created_at": pk["created_at"],
                "updated_at": pk["updated_at"],
            }
            for pk in peaks
        ],
        "domain_results": [
            {
                "uuid": dr["uuid"],
                "profile_uuid": dr["profile_uuid"],
                "domain": dr["domain"],
                "result_json": dr["result_json"],
                "warnings_json": dr["warnings_json"],
                "source_hash": dr["source_hash"],
                "created_at": dr["created_at"],
                "updated_at": dr["updated_at"],
            }
            for dr in domain_rows
        ],
    }


def serialize_ec_cell(db: Database, cell_row: Any, sample_uuid: str) -> dict[str, Any]:
    cycles = db.query_all(
        "SELECT * FROM ec_cycles WHERE cell_id = ? ORDER BY cycle_index",
        (cell_row["id"],),
    )
    return {
        "uuid": cell_row["uuid"],
        "sample_uuid": sample_uuid,
        "name": cell_row["name"],
        "original_filename": cell_row["original_filename"],
        "source_path": cell_row["source_path"],
        "file_hash": cell_row["file_hash"],
        "format": cell_row["format"],
        "active_mass_mg": cell_row["active_mass_mg"],
        "meta_json": cell_row["meta_json"],
        "imported_at": cell_row["imported_at"],
        "created_at": cell_row["created_at"],
        "updated_at": cell_row["updated_at"],
        "deleted_at": cell_row["deleted_at"],
        "sync_rev": int(cell_row["sync_rev"]),
        "cycles": [
            {
                "cycle_index": c["cycle_index"],
                "q_charge": c["q_charge"],
                "q_discharge": c["q_discharge"],
                "ce": c["ce"],
                "i_med_charge": c["i_med_charge"],
                "i_med_discharge": c["i_med_discharge"],
                "v_min": c["v_min"],
                "v_max": c["v_max"],
                "rate_group": c["rate_group"],
                "incomplete": int(c["incomplete"]),
            }
            for c in cycles
        ],
    }


def snapshot_library(
    db: Database,
    *,
    scope: str = "library",
    target_ids: list[int] | None = None,
    include_trash: bool = False,
) -> tuple[dict[str, Any], list[dict[str, str]]]:
    """导出指定范围内的完整结构化数据及需要打包的 blob 引用列表。

    scope: "library" | "project" | "sample"
    返回 (payload_dict, blobs=[{"sha256", "stored_path", "kind", "filename"}])。
    """
    if scope not in ("library", "project", "sample"):
        raise ValueError(f"不支持的导出范围: {scope}")

    trash_cond = "" if include_trash else "AND deleted_at IS NULL"
    ids = [int(x) for x in (target_ids or [])]

    if scope == "library":
        projects = db.query_all(f"SELECT * FROM projects WHERE 1=1 {trash_cond} ORDER BY id")
        project_ids = [r["id"] for r in projects]
        if project_ids:
            ph = ",".join("?" for _ in project_ids)
            samples = db.query_all(
                f"SELECT * FROM samples WHERE project_id IN ({ph}) {trash_cond} ORDER BY id",
                tuple(project_ids),
            )
        else:
            samples = []
    elif scope == "project":
        if not ids:
            raise ValueError("请选择要导出的项目")
        ph = ",".join("?" for _ in ids)
        projects = db.query_all(
            f"SELECT * FROM projects WHERE id IN ({ph}) {trash_cond} ORDER BY id",
            tuple(ids),
        )
        project_ids = [r["id"] for r in projects]
        if project_ids:
            pph = ",".join("?" for _ in project_ids)
            samples = db.query_all(
                f"SELECT * FROM samples WHERE project_id IN ({pph}) {trash_cond} ORDER BY id",
                tuple(project_ids),
            )
        else:
            samples = []
    else:  # sample
        if not ids:
            raise ValueError("请选择要导出的实验")
        ph = ",".join("?" for _ in ids)
        samples = db.query_all(
            f"SELECT * FROM samples WHERE id IN ({ph}) {trash_cond} ORDER BY id",
            tuple(ids),
        )
        project_ids = sorted({r["project_id"] for r in samples})
        if project_ids:
            pph = ",".join("?" for _ in project_ids)
            projects = db.query_all(
                f"SELECT * FROM projects WHERE id IN ({pph}) {trash_cond} ORDER BY id",
                tuple(project_ids),
            )
            valid_pids = {p["id"] for p in projects}
            samples = [s for s in samples if s["project_id"] in valid_pids]
        else:
            projects = []

    proj_uuid_by_id = {p["id"]: p["uuid"] for p in projects}
    samp_uuid_by_id = {s["id"]: s["uuid"] for s in samples}
    sample_ids = [s["id"] for s in samples]
    active_project_ids = [p["id"] for p in projects]

    batches: list[Any] = []
    datasets: list[Any] = []
    ec_cells: list[Any] = []
    ec_analyses: list[Any] = []
    chi_datasets: list[Any] = []
    presets: list[Any] = []
    profiles: list[Any] = []

    if active_project_ids:
        pph = ",".join("?" for _ in active_project_ids)
        presets = db.query_all(
            f"SELECT * FROM analysis_presets WHERE project_id IN ({pph}) ORDER BY id",
            tuple(active_project_ids),
        )
        profiles = db.query_all(
            f"SELECT * FROM material_profiles WHERE project_id IN ({pph}) ORDER BY id",
            tuple(active_project_ids),
        )

    if sample_ids:
        sph = ",".join("?" for _ in sample_ids)
        batches = db.query_all(
            f"SELECT * FROM batches WHERE sample_id IN ({sph}) {trash_cond} ORDER BY id",
            tuple(sample_ids),
        )
        valid_batch_ids = {b["id"] for b in batches}
        raw_datasets = db.query_all(
            f"SELECT * FROM datasets WHERE sample_id IN ({sph}) {trash_cond} ORDER BY id",
            tuple(sample_ids),
        )
        # 若父级批次在回收站而未导出回收站，跳过挂在该批次下的数据集
        datasets = [
            d for d in raw_datasets
            if include_trash or d["batch_id"] is None or d["batch_id"] in valid_batch_ids
        ]
        ec_cells = db.query_all(
            f"SELECT * FROM ec_cells WHERE sample_id IN ({sph}) {trash_cond} ORDER BY id",
            tuple(sample_ids),
        )
        cell_ids = [c["id"] for c in ec_cells]
        if cell_ids:
            cph = ",".join("?" for _ in cell_ids)
            ec_analyses = db.query_all(
                f"SELECT * FROM ec_analyses WHERE cell_id IN ({cph}) ORDER BY id",
                tuple(cell_ids),
            )
        chi_datasets = db.query_all(
            f"SELECT * FROM chi_datasets WHERE sample_id IN ({sph}) {trash_cond} ORDER BY id",
            tuple(sample_ids),
        )

    batch_uuid_by_id = {b["id"]: b["uuid"] for b in batches}
    ds_uuid_by_id = {d["id"]: d["uuid"] for d in datasets}
    cell_uuid_by_id = {c["id"]: c["uuid"] for c in ec_cells}

    analyses_out: list[dict[str, Any]] = []
    dataset_ids = [d["id"] for d in datasets]
    if dataset_ids:
        dph = ",".join("?" for _ in dataset_ids)
        analysis_rows = db.query_all(
            f"SELECT * FROM analyses WHERE dataset_id IN ({dph}) ORDER BY id",
            tuple(dataset_ids),
        )
        analyses_out = [serialize_analysis_snapshot(db, row) for row in analysis_rows]

    blobs_by_hash: dict[str, dict[str, str]] = {}
    for d in datasets:
        if d["file_hash"] and d["stored_path"] and d["file_hash"] not in blobs_by_hash:
            blobs_by_hash[d["file_hash"]] = {
                "sha256": d["file_hash"],
                "stored_path": d["stored_path"],
                "kind": "xrd",
                "filename": d["original_filename"],
            }
    for c in ec_cells:
        if c["file_hash"] and c["stored_path"] and c["file_hash"] not in blobs_by_hash:
            blobs_by_hash[c["file_hash"]] = {
                "sha256": c["file_hash"],
                "stored_path": c["stored_path"],
                "kind": "cex",
                "filename": c["original_filename"],
            }
    for h in chi_datasets:
        if h["sha256"] and h["stored_path"] and h["sha256"] not in blobs_by_hash:
            blobs_by_hash[h["sha256"]] = {
                "sha256": h["sha256"],
                "stored_path": h["stored_path"],
                "kind": "chi",
                "filename": Path(h["source_path"] or h["name"]).name,
            }

    payload = {
        "projects": [
            {
                "uuid": p["uuid"],
                "name": p["name"],
                "description": p["description"],
                "created_at": p["created_at"],
                "updated_at": p["updated_at"],
                "deleted_at": p["deleted_at"],
                "sync_rev": int(p["sync_rev"]),
            }
            for p in projects
        ],
        "samples": [
            {
                "uuid": s["uuid"],
                "project_uuid": proj_uuid_by_id[s["project_id"]],
                "name": s["name"],
                "sample_code": s["sample_code"],
                "batch": s["batch"],
                "material": s["material"],
                "temperature": s["temperature"],
                "duration": s["duration"],
                "preparation_date": s["preparation_date"],
                "radiation_target": s["radiation_target"],
                "wavelength": s["wavelength"],
                "notes": s["notes"],
                "tags": s["tags"],
                "links_json": s["links_json"],
                "created_at": s["created_at"],
                "updated_at": s["updated_at"],
                "deleted_at": s["deleted_at"],
                "sync_rev": int(s["sync_rev"]),
            }
            for s in samples
        ],
        "batches": [
            {
                "uuid": b["uuid"],
                "sample_uuid": samp_uuid_by_id[b["sample_id"]],
                "name": b["name"],
                "source_path": b["source_path"],
                "notes": b["notes"],
                "created_at": b["created_at"],
                "updated_at": b["updated_at"],
                "deleted_at": b["deleted_at"],
                "sync_rev": int(b["sync_rev"]),
            }
            for b in batches
        ],
        "analysis_presets": [
            {
                "uuid": pr["uuid"],
                "project_uuid": proj_uuid_by_id[pr["project_id"]],
                "name": pr["name"],
                "pipeline_json": pr["pipeline_json"],
                "created_at": pr["created_at"],
                "updated_at": pr["updated_at"],
                "sync_rev": int(pr["sync_rev"]),
            }
            for pr in presets
        ],
        "material_profiles": [
            {
                "uuid": mp["uuid"],
                "project_uuid": proj_uuid_by_id[mp["project_id"]],
                "name": mp["name"],
                "family": mp["family"],
                "formula": mp["formula"],
                "ni_fraction": mp["ni_fraction"],
                "li_tm_ratio": mp["li_tm_ratio"],
                "dopants_json": mp["dopants_json"],
                "wavelength": mp["wavelength"],
                "instrument_name": mp["instrument_name"],
                "reference_dataset_uuid": ds_uuid_by_id.get(mp["reference_dataset_id"]),
                "thresholds_json": mp["thresholds_json"],
                "created_at": mp["created_at"],
                "updated_at": mp["updated_at"],
                "sync_rev": int(mp["sync_rev"]),
            }
            for mp in profiles
        ],
        "datasets": [
            {
                "uuid": d["uuid"],
                "sample_uuid": samp_uuid_by_id[d["sample_id"]],
                "batch_uuid": batch_uuid_by_id.get(d["batch_id"]),
                "name": d["name"],
                "original_filename": d["original_filename"],
                "source_path": d["source_path"],
                "file_hash": d["file_hash"],
                "x_axis_type": d["x_axis_type"],
                "acquisition_wavelength": d["acquisition_wavelength"],
                "x_column": d["x_column"],
                "y_column": d["y_column"],
                "x_min": d["x_min"],
                "x_max": d["x_max"],
                "step": d["step"],
                "point_count": d["point_count"],
                "grid": d["grid"],
                "imported_at": d["imported_at"],
                "created_at": d["created_at"],
                "updated_at": d["updated_at"],
                "deleted_at": d["deleted_at"],
                "sync_rev": int(d["sync_rev"]),
            }
            for d in datasets
        ],
        "analyses": analyses_out,
        "ec_cells": [
            serialize_ec_cell(db, c, samp_uuid_by_id[c["sample_id"]])
            for c in ec_cells
        ],
        "ec_analyses": [
            {
                "uuid": ea["uuid"],
                "cell_uuid": cell_uuid_by_id[ea["cell_id"]],
                "kind": ea["kind"],
                "params_json": ea["params_json"],
                "params_hash": ea["params_hash"],
                "result_json": ea["result_json"],
                "is_active": int(ea["is_active"]),
                "created_at": ea["created_at"],
                "updated_at": ea["updated_at"],
                "sync_rev": int(ea["sync_rev"]),
            }
            for ea in ec_analyses
        ],
        "chi_datasets": [
            {
                "uuid": h["uuid"],
                "sample_uuid": samp_uuid_by_id[h["sample_id"]],
                "kind": h["kind"],
                "name": h["name"],
                "source_path": h["source_path"],
                "sha256": h["sha256"],
                "point_count": h["point_count"],
                "fit_json": h["fit_json"],
                "updated_at": h["updated_at"],
                "deleted_at": h["deleted_at"],
                "sync_rev": int(h["sync_rev"]),
            }
            for h in chi_datasets
        ],
    }
    return payload, list(blobs_by_hash.values())
