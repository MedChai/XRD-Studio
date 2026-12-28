"""Local persistence, 3-tier binding, clustering, and snapshot dedup for Item 17 Sample Hub."""

from __future__ import annotations

import contextlib
import json
import math
import re
import sqlite3
import unicodedata
from collections import OrderedDict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from ..database.db import Database
from .cex_protocol import analyze_protocol_from_data
from .ec_cache import Tier1CexAdapter, light_cycles_from_tier1, rate_rows_from_tier1, schema_version
from .folder_scan import path_key
from .folder_watch import (
    FolderWatchError,
    multi_scope_sql,
    normalize_scope_selection,
    parse_scope_params,
)
from .overview import (
    _terminal,
    compute_cell_health,
    compute_measured_voltage_window,
    is_clock_suspicious,
)

_DIGEST_RE = re.compile(r"^[0-9a-f]{64}$")
_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

VALID_XRD_ROLES = ("as_prepared", "retest", "post_cycling", "heated", "other")
VALID_EC_ROLES = ("auto", "cycling", "rate_test", "gitt", "activation", "cv", "eis", "other")
VALID_EC_KINDS = ("cex", "CV", "EIS")
VALID_IGNORE_REASONS = ("no_discharge", "dead_cell", "snapshot_dup", "manual")

LEGACY_MIGRATION_KEY = "hub_legacy_groups_migrated_v1"
LEGACY_SCHEME_NAME = "已迁移配方组"

MAX_NAME_LEN = 80
MAX_TEXT_LEN = 1000
MAX_BATCH = 500
SUMMARY_MEM_CACHE_LIMIT = 5000
HUB_CEX_SUMMARY_VER = 2
_SUPPORTED_KINDS = ("cex", "CV", "EIS")

# ---------- Stem cleaning & conflict hint heuristics (inbox suggestion only) ----------

_EMOTION_PREFIX_RE = re.compile(
    r"^(?:垃圾中的战斗机|垃圾性能|垃圾循环|垃圾|没容量|过冲|冲进去放不出电|放不出来电|"
    r"异常收效\+?|活化完死|初始正常[,，]?之后死掉|首效巨低|首效低|N没容量|死)[Xx]*[\s\-_+]*",
    re.IGNORECASE,
)
_CHANNEL_SUFFIX_RE = re.compile(r"_\d{3}_\d+$")
_EDIT_SUFFIX_RE = re.compile(r"(?:_edit|~\d+)$", re.IGNORECASE)
_PAREN_NOTE_RE = re.compile(r"\([^)]*\)")
_TEST_TAIL_RE = re.compile(
    r"(?:正常装|双隔膜|Ni网|镍网|循环|倍率|gitt|xunhuan\d*|活化\d*圈?|\d+(?:\.\d+)?C)",
    re.IGNORECASE,
)
_SEP_RE = re.compile(r"[\s_\-]+")
_LI_TOKEN_RE = re.compile(r"(\d+(?:\.\d+)?)\s*li(?![a-z])", re.IGNORECASE)
_BI_TOKEN_RE = re.compile(r"(\d+(?:\.\d+)?)\s*bi\s*(\d+(?:\.\d+)?)", re.IGNORECASE)


def _now_iso() -> str:
    # Undo checks the exact write timestamp, including edits within the same millisecond.
    return datetime.now(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _finite_float(value: object) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _norm_digest(raw: object) -> str:
    if not isinstance(raw, str):
        raise FolderWatchError("无效的文件指纹")
    digest = raw.strip().lower()
    if not _DIGEST_RE.match(digest):
        raise FolderWatchError("无效的文件指纹")
    return digest


def _norm_rel_path(raw: object) -> tuple[str, str]:
    if not isinstance(raw, str):
        return "", ""
    cleaned = raw.replace("\\", "/").strip("/")
    if not cleaned:
        return "", ""
    return cleaned, path_key(cleaned)


def _norm_scope_key(raw: object) -> str:
    if raw is None or raw == "":
        return ""
    if not isinstance(raw, str):
        raise FolderWatchError("目录范围参数无效")
    return _norm_rel_path(raw)[1]


def _norm_name(raw: object, *, label: str = "名称") -> str:
    if not isinstance(raw, str):
        raise FolderWatchError(f"{label}须为 1–{MAX_NAME_LEN} 个字符")
    val = raw.strip()
    if not (1 <= len(val) <= MAX_NAME_LEN):
        raise FolderWatchError(f"{label}须为 1–{MAX_NAME_LEN} 个字符")
    return val


def _norm_color(raw: object) -> str | None:
    if raw is None or raw == "":
        return None
    if not isinstance(raw, str):
        raise FolderWatchError("颜色格式无效")
    val = raw.strip()
    if not _COLOR_RE.match(val):
        raise FolderWatchError("颜色格式无效")
    return val.lower()


def _norm_text(raw: object, *, label: str = "备注") -> str:
    if raw is None:
        return ""
    if not isinstance(raw, str):
        raise FolderWatchError(f"{label}必须是文本")
    if len(raw) > MAX_TEXT_LEN:
        raise FolderWatchError(f"{label}过长（最多 {MAX_TEXT_LEN} 字）")
    return raw


def _table_exists(conn, name: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        (name,),
    ).fetchone()
    return row is not None


def _load_json_dict(raw: str | None) -> dict:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except (TypeError, ValueError):
        return {}


def _dump_json(data: dict) -> str:
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"))


def _scheme_dict(row) -> dict:
    return {
        "id": int(row["id"]),
        "uuid": row["uuid"],
        "name": row["name"],
        "color": row["color"],
        "note": row["note"] or "",
        "sortOrder": int(row["sort_order"] or 0),
        "createdAt": row["created_at"] or "",
        "updatedAt": row["updated_at"] or "",
    }


def _sample_dict(row) -> dict:
    return {
        "id": int(row["id"]),
        "uuid": row["uuid"],
        "schemeId": int(row["scheme_id"]),
        "name": row["name"],
        "formula": row["formula"] or "",
        "processNote": row["process_note"] or "",
        "color": row["color"],
        "sortOrder": int(row["sort_order"] or 0),
        "createdAt": row["created_at"] or "",
        "updatedAt": row["updated_at"] or "",
    }


def _ref_dict(row) -> dict:
    return {
        "schemeId": int(row["scheme_id"]),
        "sampleId": int(row["sample_id"]),
        "refLabel": row["ref_label"] or "对照",
        "sortOrder": int(row["sort_order"] or 0),
        "addedAt": row["added_at"] or "",
    }


def _ignore_dict(row) -> dict:
    return {
        "itemKey": row["item_key"],
        "itemKind": row["item_kind"],
        "digest": row["digest"],
        "datasetId": int(row["dataset_id"]) if row["dataset_id"] is not None else None,
        "reasonCode": row["reason_code"] or "manual",
        "reason": row["reason"] or "",
        "lastRelPath": row["last_rel_path"] or "",
        "lastFileName": row["last_file_name"] or "",
        "ignoredAt": row["ignored_at"] or "",
    }


def _change_kind_for(seen_digest: str | None, digest: str | None) -> str:
    """Classify a watched file as new / updated / seen relative to its last seen digest."""
    d = (digest or "").strip().lower()
    s = (seen_digest or "").strip().lower()
    if not s:
        return "new"
    if s == d:
        return "seen"
    return "updated"


def clean_stem_for_cluster(file_name: str) -> str:
    """Strip double extensions, channel suffixes, full-width chars, emotion prefixes, and test tails."""
    s = unicodedata.normalize("NFKC", file_name or "").strip()
    # Strip double or single known extensions.
    low = s.lower()
    for ext in (".cex.cex", ".cex", ".bin", ".txt", ".csv", ".dat"):
        if low.endswith(ext):
            s = s[: -len(ext)]
            low = s.lower()
    s = _EDIT_SUFFIX_RE.sub("", s)
    s = _CHANNEL_SUFFIX_RE.sub("", s)
    s = _EDIT_SUFFIX_RE.sub("", s)
    # Remove parenthetical annotations.
    s = _PAREN_NOTE_RE.sub("", s)
    # Repeatedly strip leading subjective emotion prefixes.
    for _ in range(4):
        s_new = _EMOTION_PREFIX_RE.sub("", s.lstrip(" -_+"))
        if s_new == s:
            break
        s = s_new
    # Strip test-type / rate words.
    s = _TEST_TAIL_RE.sub(" ", s)
    s = _SEP_RE.sub("-", s).strip("- ")
    return s


def _extract_formula_tokens(text: str) -> dict[str, str]:
    """Extract normalized key composition tokens (e.g., Li ratio, Bi ratio) for conflict hints."""
    norm = unicodedata.normalize("NFKC", text or "")
    tokens: dict[str, str] = {}
    m_li = _LI_TOKEN_RE.search(norm)
    if m_li:
        val = float(m_li.group(1))
        tokens["li"] = f"{val:.2f}Li"
    m_bi = _BI_TOKEN_RE.search(norm)
    if m_bi:
        v1, v2 = float(m_bi.group(1)), float(m_bi.group(2))
        tokens["bi"] = f"{v1:g}bi{v2:g}"
    return tokens


def _detect_conflict_hint(folder_path: str, file_names: list[str]) -> str:
    folder_tokens = _extract_formula_tokens(folder_path)
    if not folder_tokens:
        return ""
    for fn in file_names:
        file_tokens = _extract_formula_tokens(fn)
        for kind, folder_tok in folder_tokens.items():
            file_tok = file_tokens.get(kind)
            if file_tok and file_tok.lower() != folder_tok.lower():
                return f"疑似错放：目录为 {folder_tok}，文件名含 {file_tok}"
    return ""


def _health_rank(flag: str | None) -> int:
    return {"ok": 0, "warning": 1, "dead": 2, "no_discharge": 3}.get(flag or "warning", 1)


def _same_physical_test(a: dict, b: dict) -> bool:
    sa = a.get("summary") or {}
    sb = b.get("summary") or {}
    pa = (sa.get("plannedSummary") or "").strip()
    pb = (sb.get("plannedSummary") or "").strip()
    if pa and pb:
        return pa == pb or pa.startswith(pb) or pb.startswith(pa)
    ta = (sa.get("programType") or "").strip()
    tb = (sb.get("programType") or "").strip()
    if ta and tb and ta != "unknown" and tb != "unknown":
        return ta == tb
    return True


def _snapshot_reason_list(item: dict, keeper: dict) -> list[str]:
    reasons: list[str] = []
    fn = (item.get("fileName") or "").lower()
    if ".cex.cex" in fn:
        reasons.append("同通道同启动时间 · 早期快照 (.cex.cex)")
    if "_edit" in fn:
        reasons.append("同通道同启动时间 · 重编辑版本 (_Edit)")
    sa = item.get("summary") or {}
    sk = keeper.get("summary") or {}
    ma = _finite_float(sa.get("massMg"))
    mk = _finite_float(sk.get("massMg"))
    if ma is not None and mk is not None and abs(mk - ma) > 1e-4:
        reasons.append(f"同通道同启动时间 · 质量修正 ({ma:.2f}→{mk:.2f} mg)")
    ca = int(sa.get("totalCycles") or 0)
    ck = int(sk.get("totalCycles") or 0)
    if ck > ca:
        reasons.append(f"同通道同启动时间 · 较早圈数快照 ({ca}→{ck} 圈)")
    if not reasons:
        reasons.append("同通道同启动时间 · 疑似重复快照")
    return reasons


def detect_snapshot_duplicates(ec_items: list[dict]) -> list[str]:
    """Mutate ec_items in-place with snapshotGroupKey/Role/KeeperDigest/Reasons.

    Returns list of duplicate itemKeys (excluding keepers) for prescreen banner.
    """
    for item in ec_items:
        item["snapshotGroupKey"] = None
        item["snapshotRole"] = None
        item["snapshotKeeperDigest"] = None
        item["snapshotReasons"] = []

    by_key: dict[tuple[str, str], list[dict]] = {}
    for item in ec_items:
        summary = item.get("summary")
        if not isinstance(summary, dict):
            continue
        channel = str(summary.get("channel") or "").strip()
        start_time = str(summary.get("startTime") or "").strip()
        # Require non-empty channel and at least minute-precision startTime ("YYYY-MM-DD HH:MM").
        if not channel or len(start_time) < 16:
            continue
        by_key.setdefault((channel, start_time), []).append(item)

    dup_keys: list[str] = []
    for (channel, start_time), group in by_key.items():
        if len(group) < 2:
            continue
        # Partition into connected components of same physical test (guards CMOS clock collisions).
        components: list[list[dict]] = []
        for member in group:
            placed = False
            for comp in components:
                if any(_same_physical_test(member, other) for other in comp):
                    comp.append(member)
                    placed = True
                    break
            if not placed:
                components.append([member])

        group_key = f"{channel}@{start_time}"
        for comp in components:
            if len(comp) < 2:
                continue

            def _keeper_sort_key(it: dict) -> tuple:
                s = it.get("summary") or {}
                fn = it.get("fileName") or ""
                fn_low = fn.lower()
                is_linked = 0 if it.get("state") == "linked" else 1
                h_rank = _health_rank(s.get("healthFlag"))
                neg_cycles = -int(s.get("totalCycles") or 0)
                neg_mtime = -int(it.get("mtimeNs") or 0)
                is_weird_name = 1 if (".cex.cex" in fn_low or "_edit" in fn_low) else 0
                return (is_linked, h_rank, neg_cycles, neg_mtime, is_weird_name, len(fn), fn, it.get("digest") or "")

            ordered = sorted(comp, key=_keeper_sort_key)
            keeper = ordered[0]
            keeper["snapshotGroupKey"] = group_key
            keeper["snapshotRole"] = "keeper"
            keeper["snapshotKeeperDigest"] = keeper["digest"]
            keeper["snapshotReasons"] = []

            for dup in ordered[1:]:
                dup["snapshotGroupKey"] = group_key
                dup["snapshotRole"] = "duplicate"
                dup["snapshotKeeperDigest"] = keeper["digest"]
                dup["snapshotReasons"] = _snapshot_reason_list(dup, keeper)
                dup_keys.append(dup["itemKey"])

    return dup_keys


def build_ec_clusters(ec_items: list[dict]) -> list[dict]:
    """Group ec_items into suggestion cluster cards by (state, direct folder).

    Pending, linked and ignored items of the same folder never share a pack:
    pending packs only contain pending files, so archived files cannot inflate
    their counts or hints. Within one folder all pending files stay together
    regardless of filename prefix. Snapshot duplicate tags are kept only as
    hints (snapshotRole), never used to merge folders.
    """
    if not ec_items:
        return []

    groups: dict[tuple[str, str], list[dict]] = {}
    for item in ec_items:
        state = str(item.get("state") or "pending")
        folder_norm = path_key(item.get("folderPath") or "")
        groups.setdefault((state, folder_norm), []).append(item)

    clusters: list[dict] = []
    for (state, folder_norm), members in groups.items():
        folder_path = members[0].get("folderPath") or ""
        title = folder_path.rpartition("/")[2] if folder_path else "根目录直属文件"
        subtitle = folder_path or "根目录"
        cluster_key = f"{state}::{folder_norm or '__root__'}"

        for m in members:
            m["clusterKey"] = cluster_key

        conflict_hint = _detect_conflict_hint(
            folder_path, [m.get("fileName") or "" for m in members]
        ) if folder_path else ""

        program_counts: dict[str, int] = {}
        rate_set: set[str] = set()
        valid_count = 0
        dead_or_empty = 0
        snap_dup = 0
        for m in members:
            s = m.get("summary") or {}
            pt = str(s.get("programType") or (m["kind"].lower() if m["kind"] in ("CV", "EIS") else "unknown"))
            program_counts[pt] = program_counts.get(pt, 0) + 1
            rl = str(s.get("plannedRateLabel") or "").strip()
            if rl:
                rate_set.add(rl)
            hf = s.get("healthFlag")
            if hf in ("no_discharge", "dead"):
                dead_or_empty += 1
            elif m.get("snapshotRole") != "duplicate":
                valid_count += 1
            if m.get("snapshotRole") == "duplicate":
                snap_dup += 1

        clusters.append({
            "clusterKey": cluster_key,
            "title": title,
            "subtitle": subtitle,
            "itemKeys": [m["itemKey"] for m in members],
            "hasConflictHint": bool(conflict_hint),
            "conflictHint": conflict_hint,
            "programCounts": program_counts,
            "rateLabels": sorted(rate_set),
            "validCount": valid_count,
            "deadOrEmptyCount": dead_or_empty,
            "snapshotDupCount": snap_dup,
        })

    clusters.sort(key=lambda c: (not c["hasConflictHint"], c["subtitle"].lower(), c["title"].lower()))
    return clusters


def sync_renamed_paths(
    conn,
    renamed_files: list[tuple[str, str]],
    *,
    root_path: Path | None = None,
    renamed_dir: tuple[str, str] | None = None,
) -> None:
    """Keep hub_ec_links and hub_inbox_ignores aligned when files/folders are renamed."""
    if root_path is None or not renamed_files:
        return
    has_links = _table_exists(conn, "hub_ec_links")
    has_ignores = _table_exists(conn, "hub_inbox_ignores")
    if not (has_links or has_ignores):
        return

    root_key = path_key(str(root_path))
    for old_abs, new_abs in renamed_files:
        try:
            old_rel = Path(old_abs).relative_to(root_path).as_posix()
            new_rel = Path(new_abs).relative_to(root_path).as_posix()
        except ValueError:
            continue
        _, old_rk = _norm_rel_path(old_rel)
        new_rp, new_rk = _norm_rel_path(new_rel)
        if not old_rk or not new_rk:
            continue
        new_fn = new_rp.rpartition("/")[2]
        if has_links:
            conn.execute(
                """UPDATE hub_ec_links
                   SET last_rel_key = ?, last_rel_path = ?, last_file_name = ?
                   WHERE last_root_key = ? AND last_rel_key = ?""",
                (new_rk, new_rp, new_fn, root_key, old_rk),
            )
        if has_ignores:
            conn.execute(
                """UPDATE hub_inbox_ignores
                   SET last_rel_key = ?, last_rel_path = ?, last_file_name = ?
                   WHERE last_root_key = ? AND last_rel_key = ?""",
                (new_rk, new_rp, new_fn, root_key, old_rk),
            )


def _remember_ignore(conn, key: str, ops: list) -> None:
    row = conn.execute("SELECT * FROM hub_inbox_ignores WHERE item_key = ?", (key,)).fetchone()
    if row:
        ops.append({"kind": "reignore", "itemKey": key, "snapshot": _dump_json(dict(row))})


def _empty_creation() -> dict:
    return {"ok": False, "createdSample": False, "createdScheme": False, "linkedCount": 0,
            "skippedCount": 0, "dedupedCount": 0, "conflicts": [], "missingFileIds": [], "undoOps": []}


def _positive_id(value: object) -> int:
    if not _is_int(value) or value <= 0 or value > 2**63 - 1:
        raise FolderWatchError("无效的数据编号")
    return value


def _batch(values: object) -> list:
    if not isinstance(values, list) or not 1 <= len(values) <= MAX_BATCH:
        raise FolderWatchError(f"请选择 1–{MAX_BATCH} 项")
    return values


def cex_tier1_to_hub_summary(data: dict) -> dict:
    """Compute lightweight hub/inbox summary dict directly from a CEX Tier-1 payload."""
    safe_tier1 = {
        **data,
        "plannedProcedures": data.get("plannedProcedures") or [],
        "testEvents": data.get("testEvents") or [],
        "lightSteps": data.get("lightSteps") or [],
    }
    info = data.get("sessionInfo") or {}
    cycles = data.get("cycles") or {}
    total = int(cycles.get("count") or len(cycles.get("qDischarge") or []))
    mass_mg = _finite_float(data.get("massMg"))
    has_mass = mass_mg is not None and mass_mg > 0
    start_time = str(info.get("startTime") or "")
    channel = str(info.get("channel") or "")
    terminal = _terminal(safe_tier1)

    if total <= 0:
        return {
            "v": HUB_CEX_SUMMARY_VER,
            "programType": "unknown",
            "programTypeLabel": "待核/未分类",
            "plannedSummary": "",
            "plannedRateC": None,
            "plannedRateLabel": "",
            "voltageWindow": "",
            "measuredVoltageWindow": "",
            "channel": channel,
            "startTime": start_time,
            "clockSuspicious": is_clock_suspicious(start_time),
            "massMg": mass_mg if has_mass else None,
            "totalCycles": 0,
            "firstSqCharge": None,
            "firstSqDischarge": None,
            "baseCycle": None,
            "baseSqDischarge": None,
            "endCycle": None,
            "endSqDischarge": None,
            "activationCount": 0,
            "ice": None,
            "retention": None,
            "terminalStatus": "no_discharge",
            "healthFlag": "no_discharge",
            "healthReasons": ["没有循环数据"],
            "pointCount": None,
            "scanRateVs": None,
            "freqRangeHz": None,
        }

    adapter = Tier1CexAdapter(safe_tier1)
    l_cycles = light_cycles_from_tier1(safe_tier1)
    rate_rows = rate_rows_from_tier1(safe_tier1)
    proto = analyze_protocol_from_data(
        light_cycles=l_cycles,
        light_steps=safe_tier1["lightSteps"],
        procedures=safe_tier1["plannedProcedures"],
        events=safe_tier1["testEvents"],
        rate_rows=rate_rows,
        mass_mg=mass_mg if has_mass else None,
    )
    measured_win = compute_measured_voltage_window(adapter, total)

    q_dis_list = [_finite_float(v) for v in (cycles.get("qDischarge") or [])]
    sq_chg_list = [_finite_float(v) for v in (cycles.get("sqCharge") or [])] if has_mass else []
    sq_dis_list = [_finite_float(v) for v in (cycles.get("sqDischarge") or [])] if has_mass else []
    eff_list = [_finite_float(v) for v in (cycles.get("efficiency") or [])]

    first_q_dis = q_dis_list[0] if q_dis_list else None
    first_sq_chg = sq_chg_list[0] if sq_chg_list else None
    first_sq_dis = sq_dis_list[0] if sq_dis_list else None
    ice = eff_list[0] if eff_list else None

    pos_q = [v for v in q_dis_list if v is not None and v > 0]
    max_q_dis = max(pos_q) if pos_q else 0.0
    pos_sq = [v for v in sq_dis_list if v is not None and v > 0]
    max_sq_dis = max(pos_sq) if pos_sq else (0.0 if has_mass else None)

    end_idx = None
    for i in range(total - 1, -1, -1):
        qd = q_dis_list[i] if i < len(q_dis_list) else None
        if qd is not None and qd > 0:
            end_idx = i
            break
    end_cycle = (end_idx + 1) if end_idx is not None else None
    end_sq_dis = (sq_dis_list[end_idx] if (has_mass and end_idx is not None and end_idx < len(sq_dis_list)) else None)

    base_cycle = proto.get("baseCycle")
    base_sq_dis = (
        sq_dis_list[base_cycle - 1]
        if (has_mass and base_cycle is not None and 1 <= base_cycle <= len(sq_dis_list))
        else None
    )
    activation_cycles = proto.get("activationCycles") or []
    activation_count = len(activation_cycles)
    retention = None
    if (
        has_mass
        and base_cycle is not None
        and end_idx is not None
        and base_sq_dis is not None
        and base_sq_dis > 0
        and end_sq_dis is not None
        and (end_idx + 1) >= base_cycle
    ):
        retention = float(end_sq_dis / base_sq_dis * 100.0)

    probe = {
        "totalCycles": total,
        "programType": proto.get("programType", "unknown"),
        "massMg": mass_mg if has_mass else None,
        "firstSqDischarge": first_sq_dis,
        "endSqDischarge": end_sq_dis,
        "firstQDischarge": first_q_dis,
        "ice": ice,
        "gittQuality": proto.get("gittQuality"),
        "leadingAnomalyCycles": proto.get("leadingAnomalyCycles") or [],
    }
    health_flag, health_reasons = compute_cell_health(
        probe,
        terminal,
        max_sq_discharge=max_sq_dis,
        max_q_discharge=max_q_dis,
    )

    return {
        "v": HUB_CEX_SUMMARY_VER,
        "programType": proto.get("programType", "unknown"),
        "programTypeLabel": proto.get("programTypeLabel", "待核/未分类"),
        "plannedSummary": proto.get("plannedSummary", ""),
        "plannedRateC": proto.get("plannedRateC"),
        "plannedRateLabel": proto.get("plannedRateLabel", ""),
        "voltageWindow": proto.get("voltageWindow", ""),
        "measuredVoltageWindow": measured_win,
        "channel": channel,
        "startTime": start_time,
        "clockSuspicious": is_clock_suspicious(start_time),
        "massMg": mass_mg if has_mass else None,
        "totalCycles": total,
        "firstSqCharge": first_sq_chg,
        "firstSqDischarge": first_sq_dis,
        "baseCycle": base_cycle,
        "baseSqDischarge": base_sq_dis,
        "endCycle": end_cycle,
        "endSqDischarge": end_sq_dis,
        "activationCount": activation_count,
        "ice": ice,
        "retention": retention,
        "terminalStatus": terminal,
        "healthFlag": health_flag,
        "healthReasons": health_reasons,
        "pointCount": None,
        "scanRateVs": None,
        "freqRangeHz": None,
    }


def tier1_to_hub_summary(kind: str, data: dict) -> dict | None:
    """Shared pure helper: convert any Tier-1 payload (cex/CV/EIS) into lightweight ec_tier1_summary JSON."""
    if not isinstance(data, dict):
        return None
    if kind == "cex":
        return cex_tier1_to_hub_summary(data)
    if kind == "CV":
        return {
            "v": 1,
            "pointCount": data.get("pointCount"),
            "scanRateVs": _finite_float(data.get("scanRateVs")),
            "freqRangeHz": None,
        }
    if kind == "EIS":
        fmin = _finite_float(data.get("freqMinHz"))
        fmax = _finite_float(data.get("freqMaxHz"))
        freq_range = f"{fmin:g}–{fmax:g} Hz" if (fmin is not None and fmax is not None) else None
        return {
            "v": 1,
            "pointCount": data.get("pointCount"),
            "scanRateVs": None,
            "freqRangeHz": freq_range,
        }
    return None


class HubStore:
    """Backend service for Item 17 Sample Hub (schemes, samples, refs, links, inbox)."""

    def __init__(self, db: Database, cex=None):
        self.db = db
        self.cex = cex
        self._summary_cache: OrderedDict[tuple[str, str], dict] = OrderedDict()
        self._migrated_checked: bool = False

    def _resolve_root(self, root_id: object) -> tuple[int | None, str, str]:
        if root_id is None:
            row = self.db.query_one(
                "SELECT id, path, path_key FROM ec_watch_roots WHERE active = 1 ORDER BY id ASC LIMIT 1"
            )
            if row is None:
                return None, "", ""
            return int(row["id"]), str(row["path_key"]), str(row["path"])
        if not _is_int(root_id) or root_id <= 0:
            raise FolderWatchError("跟踪文件夹不存在")
        row = self.db.query_one("SELECT id, path, path_key FROM ec_watch_roots WHERE id = ?", (root_id,))
        if row is None:
            raise FolderWatchError("跟踪文件夹不存在")
        return int(row["id"]), str(row["path_key"]), str(row["path"])

    def _get_mem_summary(self, digest: str, kind: str) -> dict | None:
        if self.cex is not None and hasattr(self.cex, "get_summary"):
            return self.cex.get_summary(digest, kind)
        key = (digest, kind)
        val = self._summary_cache.get(key)
        if val is not None:
            self._summary_cache.move_to_end(key)
        return val

    def _put_mem_summary(self, digest: str, kind: str, summary: dict) -> None:
        if self.cex is not None and hasattr(self.cex, "put_summary"):
            self.cex.put_summary(digest, summary, kind)
            return
        key = (digest, kind)
        self._summary_cache[key] = summary
        self._summary_cache.move_to_end(key)
        if len(self._summary_cache) > SUMMARY_MEM_CACHE_LIMIT:
            self._summary_cache.popitem(last=False)

    def _summary_from_tier1(self, kind: str, data: dict) -> dict | None:
        return tier1_to_hub_summary(kind, data)

    @staticmethod
    def _is_fresh_summary(kind: str, summary: dict | None) -> bool:
        if not isinstance(summary, dict):
            return False
        if kind == "cex":
            try:
                ver = int(summary.get("v") or 1)
            except (TypeError, ValueError):
                return False
            return ver >= HUB_CEX_SUMMARY_VER
        return True

    def _prefetch_summaries(
        self,
        pairs: list[tuple[str, str]],
        *,
        allow_disk_tier1: bool = True,
    ) -> dict[tuple[str, str], dict]:
        """Resolve lightweight summaries from mem LRU -> ec_tier1_summary -> gap-only Tier 1 backfill."""
        if self.cex is None or not pairs:
            return {}
        unique_pairs = list(dict.fromkeys((d, k) for d, k in pairs if d and k))
        if not unique_pairs:
            return {}

        resolved: dict[tuple[str, str], dict] = {}
        stale_fallbacks: dict[tuple[str, str], dict] = {}
        missing: list[tuple[str, str]] = []
        for digest, kind in unique_pairs:
            mem = self._get_mem_summary(digest, kind)
            if self._is_fresh_summary(kind, mem):
                resolved[(digest, kind)] = mem
            else:
                if isinstance(mem, dict):
                    stale_fallbacks[(digest, kind)] = mem
                missing.append((digest, kind))

        disk_cache = getattr(self.cex, "disk_cache", None)
        if missing and disk_cache is not None and hasattr(disk_cache, "get_summary_batch"):
            try:
                disk_hits = disk_cache.get_summary_batch(missing)
            except Exception:
                disk_hits = {}
            still_missing: list[tuple[str, str]] = []
            for pair in missing:
                summary = disk_hits.get(pair)
                if self._is_fresh_summary(pair[1], summary):
                    self._put_mem_summary(pair[0], pair[1], summary)
                    resolved[pair] = summary
                else:
                    if isinstance(summary, dict):
                        stale_fallbacks[pair] = summary
                    still_missing.append(pair)
            missing = still_missing

        disk_tier1_available: set[tuple[str, str]] | None = None
        if missing and allow_disk_tier1 and disk_cache is not None and hasattr(disk_cache, "existing_tier1_keys"):
            with contextlib.suppress(Exception):
                disk_tier1_available = disk_cache.existing_tier1_keys(missing)

        to_persist: list[tuple[str, str, dict]] = []
        for digest, kind in missing:
            try:
                data = self.cex.get_tier1(digest, kind)
                if data is None and allow_disk_tier1 and disk_cache is not None:
                    if disk_tier1_available is not None and (digest, kind) not in disk_tier1_available:
                        continue
                    ver = schema_version(kind)
                    data = disk_cache.get_tier1(digest, kind, ver)
                if data is None or not isinstance(data, dict):
                    continue
                summary = tier1_to_hub_summary(kind, data)
                if summary is not None:
                    self._put_mem_summary(digest, kind, summary)
                    resolved[(digest, kind)] = summary
                    to_persist.append((digest, kind, summary))
            except Exception:
                continue

        for pair, fallback in stale_fallbacks.items():
            if pair not in resolved:
                resolved[pair] = fallback

        if to_persist and disk_cache is not None and hasattr(disk_cache, "put_summary_batch"):
            with contextlib.suppress(Exception):
                disk_cache.put_summary_batch(to_persist)

        return resolved

    def _read_cached_summary(self, digest: str, kind: str) -> tuple[bool, dict | None]:
        """Read lightweight summary from existing Tier 1 / summary cache without ever invoking LAND DLL."""
        if self.cex is None or not digest:
            return False, None
        hit = self._prefetch_summaries([(digest, kind)], allow_disk_tier1=True).get((digest, kind))
        if hit is None:
            return False, None
        return True, hit

    @staticmethod
    def _summary_from_cex_tier1(data: dict) -> dict:
        return cex_tier1_to_hub_summary(data)

    # ---------- One-shot idempotent migration from Item 15 ec_custom_groups ----------

    def ensure_migrated_from_legacy_groups(self) -> int:
        if self._migrated_checked:
            return 0
        with self.db.transaction() as conn:
            done = conn.execute(
                "SELECT value FROM sync_meta WHERE key = ?",
                (LEGACY_MIGRATION_KEY,),
            ).fetchone()
            if done is not None:
                self._migrated_checked = True
                return 0
            if not _table_exists(conn, "ec_custom_groups"):
                conn.execute(
                    "INSERT OR REPLACE INTO sync_meta(key, value) VALUES (?, '0')",
                    (LEGACY_MIGRATION_KEY,),
                )
                self._migrated_checked = True
                return 0
            groups = conn.execute(
                "SELECT * FROM ec_custom_groups ORDER BY sort_order ASC, id ASC"
            ).fetchall()
            if not groups:
                conn.execute(
                    "INSERT OR REPLACE INTO sync_meta(key, value) VALUES (?, '0')",
                    (LEGACY_MIGRATION_KEY,),
                )
                self._migrated_checked = True
                return 0

            now = _now_iso()
            existing_scheme = conn.execute(
                "SELECT id FROM hub_schemes WHERE name = ? ORDER BY id ASC LIMIT 1",
                (LEGACY_SCHEME_NAME,),
            ).fetchone()
            if existing_scheme is not None:
                scheme_id = int(existing_scheme["id"])
            else:
                cur = conn.execute(
                    """INSERT INTO hub_schemes(uuid, name, color, note, sort_order, created_at, updated_at)
                       VALUES (?, ?, NULL, '由旧自定义配方组自动迁移', 0, ?, ?)""",
                    (str(uuid4()), LEGACY_SCHEME_NAME, now, now),
                )
                scheme_id = int(cur.lastrowid)

            has_members = _table_exists(conn, "ec_group_members")
            has_prefs = _table_exists(conn, "ec_group_prefs")
            migrated = 0
            for g in groups:
                old_id = int(g["id"])
                existing_sample = conn.execute(
                    "SELECT id FROM hub_samples WHERE uuid = ?",
                    (g["uuid"],),
                ).fetchone()
                if existing_sample is not None:
                    sample_id = int(existing_sample["id"])
                else:
                    cur_s = conn.execute(
                        """INSERT INTO hub_samples(uuid, scheme_id, name, formula, process_note, color, sort_order, created_at, updated_at)
                           VALUES (?, ?, ?, '', ?, ?, ?, ?, ?)""",
                        (
                            g["uuid"],
                            scheme_id,
                            g["name"],
                            g["note"] or "",
                            g["color"],
                            int(g["sort_order"] or 0),
                            now,
                            now,
                        ),
                    )
                    sample_id = int(cur_s.lastrowid)
                    migrated += 1

                if has_members:
                    members = conn.execute(
                        "SELECT * FROM ec_group_members WHERE group_id = ?",
                        (old_id,),
                    ).fetchall()
                    for m in members:
                        digest = (m["digest"] or "").strip().lower()
                        if not _DIGEST_RE.match(digest):
                            continue
                        rel_path = m["last_rel_path"] or ""
                        file_name = rel_path.rpartition("/")[2]
                        conn.execute(
                            """INSERT OR IGNORE INTO hub_ec_links(
                                   digest, sample_id, kind, role, is_primary, note,
                                   last_root_key, last_rel_key, last_rel_path, last_file_name,
                                   added_at, updated_at
                               ) VALUES (?, ?, 'cex', 'auto', 0, '', ?, ?, ?, ?, ?, ?)""",
                            (
                                digest,
                                sample_id,
                                m["last_root_key"] or "",
                                m["last_rel_key"] or "",
                                rel_path,
                                file_name,
                                now,
                                now,
                            ),
                        )

                if has_prefs:
                    pref = conn.execute(
                        "SELECT rep_digest, note, updated_at FROM ec_group_prefs WHERE group_key = ?",
                        (f"custom:{old_id}",),
                    ).fetchone()
                    if pref is not None:
                        conn.execute(
                            """INSERT OR IGNORE INTO ec_group_prefs(group_key, rep_digest, note, updated_at)
                               VALUES (?, ?, ?, ?)""",
                            (f"hub:{sample_id}", pref["rep_digest"], pref["note"] or "", pref["updated_at"] or now),
                        )

            conn.execute(
                "INSERT OR REPLACE INTO sync_meta(key, value) VALUES (?, ?)",
                (LEGACY_MIGRATION_KEY, str(migrated)),
            )
            self._migrated_checked = True
            return migrated

    # ---------- 3-tier EC binding resolution ----------

    def _resolve_ec_bindings(
        self,
        root_id: int | None,
        root_key: str,
        root_path: str = "",
        scope_key: str = "",
        file_ids: list[int] | None = None,
        *,
        scope_keys: list[str] | None = None,
        direct_keys: list[str] | None = None,
        out_history: dict[str, list[str]] | None = None,
    ) -> tuple[dict[str, dict], dict[str, dict], list[Any]]:
        """Resolve ec_watch_files against hub_ec_links & hub_inbox_ignores using 3-tier chain.

        Returns (resolved_by_file_id, best_online_by_matched_digest, watch_file_rows).
        """
        link_rows = self.db.query_all("SELECT digest, sample_id, last_root_key, last_rel_key FROM hub_ec_links")
        link_by_digest: dict[str, int] = {}
        link_by_rel: dict[tuple[str, str], tuple[str, int]] = {}
        for r in link_rows:
            d = r["digest"].lower()
            sid = int(r["sample_id"])
            link_by_digest[d] = sid
            rk, relk = r["last_root_key"] or "", r["last_rel_key"] or ""
            if rk and relk and (rk, relk) not in link_by_rel:
                link_by_rel[(rk, relk)] = (d, sid)

        ignore_rows = self.db.query_all(
            "SELECT item_key, digest, reason_code, last_root_key, last_rel_key FROM hub_inbox_ignores WHERE item_kind = 'ec'"
        )
        ignore_by_digest: dict[str, str] = {}
        ignore_by_rel: dict[tuple[str, str], tuple[str, str]] = {}
        for r in ignore_rows:
            d = (r["digest"] or "").strip().lower()
            rc = r["reason_code"] or "manual"
            if d:
                ignore_by_digest[d] = rc
            rk, relk = r["last_root_key"] or "", r["last_rel_key"] or ""
            if rk and relk and (rk, relk) not in ignore_by_rel:
                ignore_by_rel[(rk, relk)] = (d, rc)

        if root_id is None:
            return {}, {}, []

        scope_sql, scope_args = multi_scope_sql(
            scope_keys, direct_keys, fallback_key=scope_key, key_col="key", parent_col="parent",
        )
        hist_scope_sql, hist_scope_args = multi_scope_sql(
            scope_keys, direct_keys, fallback_key=scope_key, key_col="key", parent_col=None,
        )
        if file_ids:
            scope_sql = f"id IN ({','.join('?' for _ in file_ids)})"
            scope_args = tuple(file_ids)
        placeholders = ",".join("?" for _ in _SUPPORTED_KINDS)
        file_rows = self.db.query_all(
            f"""SELECT id, key, path, kind, size, mtime_ns, digest, seen_digest
                FROM ec_watch_files
                WHERE root_id = ? AND key IS NOT NULL AND kind IN ({placeholders}) AND {scope_sql}""",
            (root_id, *_SUPPORTED_KINDS, *scope_args),
        )
        if file_ids:
            if not file_rows:
                return {}, {}, []
            hist_scope_sql = f"key IN ({','.join('?' for _ in file_rows)})"
            hist_scope_args = tuple(row["key"] for row in file_rows)
        history_rows = self.db.query_all(
            f"""SELECT key, digest FROM ec_watch_history
                WHERE root_id = ? AND {hist_scope_sql}
                ORDER BY until_version DESC, since_version DESC""",
            (root_id, *hist_scope_args),
        )
        history_by_key: dict[str, list[str]] = {}
        for h in history_rows:
            hk = h["key"]
            hd = (h["digest"] or "").strip().lower()
            if not hd:
                continue
            bucket = history_by_key.setdefault(hk, [])
            if hd not in bucket:
                bucket.append(hd)
        if out_history is not None:
            out_history.update(history_by_key)

        resolved_by_file_id: dict[str, dict] = {}
        online_by_matched_digest: dict[str, dict] = {}
        root_p = Path(root_path) if root_path else None

        def _record_online(matched_digest: str, source: str, frow, cur_digest: str) -> None:
            rel = frow["path"] or ""
            full_path = str(root_p / rel) if root_p is not None else rel
            # Prefer the linked path's continuation over a copy of the original
            # bytes elsewhere. A path-only fallback has no such evidence.
            saved = link_by_rel.get((root_key, frow["key"]))
            continued = saved and saved[0] == matched_digest and source in ("digest", "history")
            priority = (0 if continued else 1, {"digest": 0, "history": 1, "rel_path": 2}[source],
                        len(rel), rel.casefold(), int(frow["id"]))
            existing = online_by_matched_digest.get(matched_digest)
            if existing is None or priority < existing["_prio"]:
                online_by_matched_digest[matched_digest] = {
                    "_prio": priority,
                    "matchSource": source,
                    "currentFileId": int(frow["id"]),
                    "currentDigest": cur_digest,
                    "currentPath": full_path,
                    "currentRelPath": rel,
                    "online": True,
                    "changeKind": _change_kind_for(frow["seen_digest"], cur_digest),
                }

        for frow in file_rows:
            file_id = int(frow["id"])
            digest = (frow["digest"] or "").strip().lower()
            file_key = frow["key"] or _norm_rel_path(frow["path"])[1]
            change_kind = _change_kind_for(frow["seen_digest"], digest)

            # Tier 1: exact SHA-256
            if digest in link_by_digest:
                resolved_by_file_id[str(file_id)] = {
                    "fileId": file_id,
                    "digest": digest,
                    "matchedDigest": digest,
                    "matchSource": "digest",
                    "sampleId": link_by_digest[digest],
                    "ignored": False,
                    "changeKind": change_kind,
                }
                _record_online(digest, "digest", frow, digest)
                continue
            if digest in ignore_by_digest:
                resolved_by_file_id[str(file_id)] = {
                    "fileId": file_id,
                    "digest": digest,
                    "matchedDigest": digest,
                    "matchSource": "digest",
                    "sampleId": None,
                    "ignored": True,
                    "ignoreReasonCode": ignore_by_digest[digest],
                    "changeKind": change_kind,
                }
                continue

            # Tier 2: ec_watch_history evolution chain
            hist_link = next(
                (old_d for old_d in history_by_key.get(file_key, ()) if old_d in link_by_digest),
                None,
            )
            if hist_link is not None:
                resolved_by_file_id[str(file_id)] = {
                    "fileId": file_id,
                    "digest": digest,
                    "matchedDigest": hist_link,
                    "matchSource": "history",
                    "sampleId": link_by_digest[hist_link],
                    "ignored": False,
                    "changeKind": change_kind,
                }
                _record_online(hist_link, "history", frow, digest)
                continue

            hist_ign = next(
                (old_d for old_d in history_by_key.get(file_key, ()) if old_d in ignore_by_digest),
                None,
            )
            if hist_ign is not None:
                resolved_by_file_id[str(file_id)] = {
                    "fileId": file_id,
                    "digest": digest,
                    "matchedDigest": hist_ign,
                    "matchSource": "history",
                    "sampleId": None,
                    "ignored": True,
                    "ignoreReasonCode": ignore_by_digest[hist_ign],
                    "changeKind": change_kind,
                }
                continue

            # Tier 3: relative path fallback within the same root
            rel_pair = (root_key, file_key)
            if rel_pair in link_by_rel:
                matched_d, sid = link_by_rel[rel_pair]
                resolved_by_file_id[str(file_id)] = {
                    "fileId": file_id,
                    "digest": digest,
                    "matchedDigest": matched_d,
                    "matchSource": "rel_path",
                    "sampleId": sid,
                    "ignored": False,
                    "changeKind": change_kind,
                }
                _record_online(matched_d, "rel_path", frow, digest)
                continue
            if rel_pair in ignore_by_rel:
                matched_d, rc = ignore_by_rel[rel_pair]
                resolved_by_file_id[str(file_id)] = {
                    "fileId": file_id,
                    "digest": digest,
                    "matchedDigest": matched_d or digest,
                    "matchSource": "rel_path",
                    "sampleId": None,
                    "ignored": True,
                    "ignoreReasonCode": rc,
                    "changeKind": change_kind,
                }

        # A copy with no history can share a unique binding from another path.
        # Conflicting evidence stays per-path for review, never picked by path length.
        evidence: dict[str, dict[int | None, dict]] = {}
        for binding in resolved_by_file_id.values():
            evidence.setdefault(binding["digest"], {}).setdefault(binding["sampleId"], binding)
        for row in file_rows:
            fid = str(row["id"])
            matches = evidence.get(row["digest"].lower(), {})
            if fid not in resolved_by_file_id and len(matches) == 1:
                resolved_by_file_id[fid] = {
                    **next(iter(matches.values())),
                    "fileId": int(fid),
                    "changeKind": _change_kind_for(row["seen_digest"], row["digest"]),
                }
        return resolved_by_file_id, online_by_matched_digest, file_rows

    def _query_xrd_links(self) -> list[dict]:
        rows = self.db.query_all(
            """SELECT xl.*,
                      d.name AS dataset_name,
                      d.original_filename,
                      d.point_count,
                      d.imported_at,
                      s.name AS legacy_sample_name,
                      p.name AS legacy_project_name,
                      b.name AS legacy_batch_name
               FROM hub_xrd_links xl
               JOIN datasets d ON xl.dataset_id = d.id
               JOIN samples s ON d.sample_id = s.id
               JOIN projects p ON s.project_id = p.id
               LEFT JOIN batches b ON d.batch_id = b.id AND b.deleted_at IS NULL
               WHERE d.deleted_at IS NULL AND s.deleted_at IS NULL AND p.deleted_at IS NULL
                 AND (d.batch_id IS NULL OR b.id IS NOT NULL)
               ORDER BY xl.is_primary DESC, xl.id ASC"""
        )
        return [
            {
                "id": int(r["id"]),
                "sampleId": int(r["sample_id"]),
                "datasetId": int(r["dataset_id"]),
                "role": r["role"],
                "isPrimary": bool(r["is_primary"]),
                "note": r["note"] or "",
                "datasetName": r["dataset_name"],
                "originalFilename": r["original_filename"],
                "legacyProjectName": r["legacy_project_name"],
                "legacySampleName": r["legacy_sample_name"],
                "legacyBatchName": r["legacy_batch_name"],
                "pointCount": int(r["point_count"]) if r["point_count"] is not None else None,
                "importedAt": r["imported_at"] or "",
                "addedAt": r["added_at"] or "",
                "updatedAt": r["updated_at"] or "",
            }
            for r in rows
        ]

    # ---------- 18 hub.* commands ----------

    def load(self, p: dict) -> dict:
        migrated_count = self.ensure_migrated_from_legacy_groups()
        root_id, root_key, root_path = self._resolve_root(p.get("rootId"))

        scheme_rows = self.db.query_all("SELECT * FROM hub_schemes ORDER BY sort_order ASC, id ASC")
        schemes = [_scheme_dict(r) for r in scheme_rows]
        scheme_by_id = {s["id"]: s for s in schemes}

        sample_rows = self.db.query_all("SELECT * FROM hub_samples ORDER BY sort_order ASC, id ASC")
        samples = [_sample_dict(r) for r in sample_rows]
        sample_by_id = {s["id"]: s for s in samples}

        ref_rows = self.db.query_all(
            "SELECT * FROM hub_scheme_sample_refs ORDER BY scheme_id ASC, sort_order ASC, added_at ASC"
        )
        refs = [_ref_dict(r) for r in ref_rows]

        xrd_links = self._query_xrd_links()
        xrd_tags_by_ds: dict[str, list[dict]] = {}
        for xl in xrd_links:
            sample = sample_by_id.get(xl["sampleId"])
            if sample is None:
                continue
            scheme = scheme_by_id.get(sample["schemeId"])
            xrd_tags_by_ds.setdefault(str(xl["datasetId"]), []).append({
                "sampleId": sample["id"],
                "sampleName": sample["name"],
                "schemeId": sample["schemeId"],
                "schemeName": scheme["name"] if scheme else "",
                "role": xl["role"],
                "isPrimary": xl["isPrimary"],
            })

        history_by_key: dict[str, list[str]] = {}
        resolved_ec_by_fid, online_by_digest, files = self._resolve_ec_bindings(
            root_id, root_key, root_path, out_history=history_by_key,
        )
        # 「已剔除」按全根解析（不受当前共享文件夹范围限制），这样档案/侧栏徽标对范围外文件也能
        # 正确识别剔除站废电池，不依赖前端 replicateMeta 的 scope。
        excluded_full = self._resolve_excluded_by_file_id(
            root_id, root_key, files, "", history_by_key=history_by_key,
        )
        for row in files:
            binding = resolved_ec_by_fid.get(str(row["id"]))
            if binding:
                sample = sample_by_id.get(binding["sampleId"])
                binding.update({
                    "relativePath": row["path"], "kind": row["kind"],
                    "sampleName": sample["name"] if sample else None,
                    # hub_ec_links uses the original digest as its primary key.
                    "linkId": binding["matchedDigest"] if sample else None,
                    "excluded": int(row["id"]) in excluded_full,
                })

        ec_rows = self.db.query_all("SELECT * FROM hub_ec_links ORDER BY added_at ASC, digest ASC")
        excluded_digests = {
            (row["digest"] or "").strip().lower() for row in files if int(row["id"]) in excluded_full
        }
        has_ann_table = self.db.query_one(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ec_cell_annotations'"
        ) is not None
        ann_excluded_by_digest: dict[str, bool] = {}
        if has_ann_table:
            for arow in self.db.query_all(
                "SELECT lower(digest) AS d, excluded FROM ec_cell_annotations ORDER BY updated_at DESC, digest ASC"
            ):
                ad = arow["d"]
                if ad and ad not in ann_excluded_by_digest:
                    ann_excluded_by_digest[ad] = bool(arow["excluded"])
        ec_links: list[dict] = []
        for r in ec_rows:
            d = r["digest"].lower()
            online_info = online_by_digest.get(d)
            if online_info is not None:
                link_excluded = online_info["currentFileId"] in excluded_full
            else:
                link_excluded = d in excluded_digests or bool(ann_excluded_by_digest.get(d))
            ec_links.append({
                "digest": d,
                "sampleId": int(r["sample_id"]),
                "kind": r["kind"],
                "role": r["role"],
                "isPrimary": bool(r["is_primary"]),
                "note": r["note"] or "",
                "lastRootKey": r["last_root_key"] or "",
                "lastRelKey": r["last_rel_key"] or "",
                "lastRelPath": r["last_rel_path"] or "",
                "lastFileName": r["last_file_name"] or "",
                "lastSize": int(r["last_size"]) if r["last_size"] is not None else None,
                "lastMtimeNs": int(r["last_mtime_ns"]) if r["last_mtime_ns"] is not None else None,
                "summary": _load_json_dict(r["summary_json"]),
                "summaryUpdatedAt": r["summary_updated_at"],
                "matchSource": online_info["matchSource"] if online_info else "offline",
                "currentFileId": online_info["currentFileId"] if online_info else None,
                "currentDigest": online_info["currentDigest"] if online_info else None,
                "currentPath": online_info["currentPath"] if online_info else None,
                "currentRelPath": online_info["currentRelPath"] if online_info else None,
                "online": bool(online_info),
                "changeKind": online_info["changeKind"] if online_info else "seen",
                "excluded": bool(link_excluded),
                "addedAt": r["added_at"] or "",
                "updatedAt": r["updated_at"] or "",
            })

        ignore_rows = self.db.query_all("SELECT * FROM hub_inbox_ignores ORDER BY ignored_at DESC, item_key ASC")
        ignores = [_ignore_dict(r) for r in ignore_rows]

        return {
            "rootId": root_id,
            "rootKey": root_key,
            "schemes": schemes,
            "samples": samples,
            "refs": refs,
            "xrdLinks": xrd_links,
            "ecLinks": ec_links,
            "ignores": ignores,
            "xrdTagsByDatasetId": xrd_tags_by_ds,
            "resolvedEcByFileId": resolved_ec_by_fid,
            "migratedLegacyGroupCount": migrated_count,
        }

    def scheme_save(self, p: dict) -> dict:
        scheme_id = p.get("id")
        name = _norm_name(p.get("name"), label="方案名称")
        color = _norm_color(p.get("color"))
        note = _norm_text(p.get("note", ""), label="方案备注")
        raw_sort = p.get("sortOrder")
        now = _now_iso()

        with self.db.transaction() as conn:
            if scheme_id is None:
                if raw_sort is None:
                    row_max = conn.execute("SELECT COALESCE(MAX(sort_order), -1) FROM hub_schemes").fetchone()
                    sort_order = int(row_max[0]) + 1
                elif _is_int(raw_sort):
                    sort_order = raw_sort
                else:
                    raise FolderWatchError("排序值必须是整数")
                cur = conn.execute(
                    """INSERT INTO hub_schemes(uuid, name, color, note, sort_order, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?)""",
                    (str(uuid4()), name, color, note, sort_order, now, now),
                )
                target_id = int(cur.lastrowid)
            else:
                if not _is_int(scheme_id) or scheme_id <= 0:
                    raise FolderWatchError("方案不存在")
                existing = conn.execute("SELECT * FROM hub_schemes WHERE id = ?", (scheme_id,)).fetchone()
                if existing is None:
                    raise FolderWatchError("方案不存在")
                if "color" not in p:
                    color = existing["color"]
                if "note" not in p:
                    note = existing["note"] or ""
                if raw_sort is None:
                    sort_order = int(existing["sort_order"] or 0)
                elif _is_int(raw_sort):
                    sort_order = raw_sort
                else:
                    raise FolderWatchError("排序值必须是整数")
                conn.execute(
                    """UPDATE hub_schemes
                       SET name = ?, color = ?, note = ?, sort_order = ?, updated_at = ?
                       WHERE id = ?""",
                    (name, color, note, sort_order, now, scheme_id),
                )
                target_id = int(scheme_id)
            row = conn.execute("SELECT * FROM hub_schemes WHERE id = ?", (target_id,)).fetchone()
        return {"scheme": _scheme_dict(row)}

    def scheme_delete(self, p: dict) -> dict:
        scheme_id = p.get("id")
        if not _is_int(scheme_id) or scheme_id <= 0:
            raise FolderWatchError("方案不存在")
        with self.db.transaction() as conn:
            existing = conn.execute("SELECT id FROM hub_schemes WHERE id = ?", (scheme_id,)).fetchone()
            if existing is None:
                raise FolderWatchError("方案不存在")
            sample_ids = [
                int(r["id"])
                for r in conn.execute("SELECT id FROM hub_samples WHERE scheme_id = ?", (scheme_id,)).fetchall()
            ]
            if _table_exists(conn, "ec_group_prefs"):
                for sid in sample_ids:
                    conn.execute("DELETE FROM ec_group_prefs WHERE group_key = ?", (f"hub:{sid}",))
            conn.execute("DELETE FROM hub_schemes WHERE id = ?", (scheme_id,))
        return {"deletedId": int(scheme_id), "deletedSamples": len(sample_ids)}

    def scheme_reorder(self, p: dict) -> dict:
        scheme_ids = p.get("schemeIds")
        if not isinstance(scheme_ids, list) or not all(_is_int(i) and i > 0 for i in scheme_ids):
            raise FolderWatchError("方案排序列表无效")
        now = _now_iso()
        with self.db.transaction() as conn:
            for idx, sid in enumerate(scheme_ids):
                conn.execute(
                    "UPDATE hub_schemes SET sort_order = ?, updated_at = ? WHERE id = ?",
                    (idx, now, sid),
                )
        return {"ok": True}

    def sample_save(self, p: dict) -> dict:
        sample_id = p.get("id")
        name = _norm_name(p.get("name"), label="样品名称")
        formula = _norm_text(p.get("formula", ""), label="配方")
        process_note = _norm_text(p.get("processNote", ""), label="工艺备注")
        color = _norm_color(p.get("color"))
        raw_sort = p.get("sortOrder")
        now = _now_iso()

        with self.db.transaction() as conn:
            if sample_id is None:
                scheme_id = p.get("schemeId")
                if not _is_int(scheme_id) or scheme_id <= 0:
                    raise FolderWatchError("所属方案不存在")
                if conn.execute("SELECT 1 FROM hub_schemes WHERE id = ?", (scheme_id,)).fetchone() is None:
                    raise FolderWatchError("所属方案不存在")
                if raw_sort is None:
                    row_max = conn.execute(
                        "SELECT COALESCE(MAX(sort_order), -1) FROM hub_samples WHERE scheme_id = ?",
                        (scheme_id,),
                    ).fetchone()
                    sort_order = int(row_max[0]) + 1
                elif _is_int(raw_sort):
                    sort_order = raw_sort
                else:
                    raise FolderWatchError("排序值必须是整数")
                cur = conn.execute(
                    """INSERT INTO hub_samples(uuid, scheme_id, name, formula, process_note, color, sort_order, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (str(uuid4()), scheme_id, name, formula, process_note, color, sort_order, now, now),
                )
                target_id = int(cur.lastrowid)
            else:
                if not _is_int(sample_id) or sample_id <= 0:
                    raise FolderWatchError("样品不存在")
                existing = conn.execute("SELECT * FROM hub_samples WHERE id = ?", (sample_id,)).fetchone()
                if existing is None:
                    raise FolderWatchError("样品不存在")
                scheme_id = int(existing["scheme_id"])
                if "schemeId" in p and p["schemeId"] is not None:
                    if not _is_int(p["schemeId"]) or p["schemeId"] <= 0:
                        raise FolderWatchError("所属方案不存在")
                    scheme_id = int(p["schemeId"])
                    if conn.execute("SELECT 1 FROM hub_schemes WHERE id = ?", (scheme_id,)).fetchone() is None:
                        raise FolderWatchError("所属方案不存在")
                if "formula" not in p:
                    formula = existing["formula"] or ""
                if "processNote" not in p:
                    process_note = existing["process_note"] or ""
                if "color" not in p:
                    color = existing["color"]
                if raw_sort is None:
                    sort_order = int(existing["sort_order"] or 0)
                elif _is_int(raw_sort):
                    sort_order = raw_sort
                else:
                    raise FolderWatchError("排序值必须是整数")
                conn.execute(
                    """UPDATE hub_samples
                       SET scheme_id = ?, name = ?, formula = ?, process_note = ?, color = ?, sort_order = ?, updated_at = ?
                       WHERE id = ?""",
                    (scheme_id, name, formula, process_note, color, sort_order, now, sample_id),
                )
                # Remove accidental self-reference if schemeId changed.
                conn.execute(
                    "DELETE FROM hub_scheme_sample_refs WHERE scheme_id = ? AND sample_id = ?",
                    (scheme_id, sample_id),
                )
                target_id = int(sample_id)
            row = conn.execute("SELECT * FROM hub_samples WHERE id = ?", (target_id,)).fetchone()
        return {"sample": _sample_dict(row)}

    def sample_delete(self, p: dict) -> dict:
        sample_id = p.get("id")
        if not _is_int(sample_id) or sample_id <= 0:
            raise FolderWatchError("样品不存在")
        with self.db.transaction() as conn:
            if conn.execute("SELECT 1 FROM hub_samples WHERE id = ?", (sample_id,)).fetchone() is None:
                raise FolderWatchError("样品不存在")
            conn.execute("DELETE FROM hub_samples WHERE id = ?", (sample_id,))
            if _table_exists(conn, "ec_group_prefs"):
                conn.execute("DELETE FROM ec_group_prefs WHERE group_key = ?", (f"hub:{sample_id}",))
        return {"deletedId": int(sample_id)}

    def sample_move(self, p: dict) -> dict:
        sample_id = p.get("id")
        target_scheme_id = p.get("targetSchemeId")
        if not _is_int(sample_id) or sample_id <= 0:
            raise FolderWatchError("样品不存在")
        if not _is_int(target_scheme_id) or target_scheme_id <= 0:
            raise FolderWatchError("目标方案不存在")
        now = _now_iso()
        with self.db.transaction() as conn:
            if conn.execute("SELECT 1 FROM hub_samples WHERE id = ?", (sample_id,)).fetchone() is None:
                raise FolderWatchError("样品不存在")
            if conn.execute("SELECT 1 FROM hub_schemes WHERE id = ?", (target_scheme_id,)).fetchone() is None:
                raise FolderWatchError("目标方案不存在")
            row_max = conn.execute(
                "SELECT COALESCE(MAX(sort_order), -1) FROM hub_samples WHERE scheme_id = ?",
                (target_scheme_id,),
            ).fetchone()
            conn.execute(
                "UPDATE hub_samples SET scheme_id = ?, sort_order = ?, updated_at = ? WHERE id = ?",
                (target_scheme_id, int(row_max[0]) + 1, now, sample_id),
            )
            # Clear self-reference in the target scheme if it existed.
            conn.execute(
                "DELETE FROM hub_scheme_sample_refs WHERE scheme_id = ? AND sample_id = ?",
                (target_scheme_id, sample_id),
            )
            row = conn.execute("SELECT * FROM hub_samples WHERE id = ?", (sample_id,)).fetchone()
        return {"sample": _sample_dict(row)}

    def ref_set(self, p: dict) -> dict:
        scheme_id = p.get("schemeId")
        sample_id = p.get("sampleId")
        active = bool(p.get("active"))
        ref_label = _norm_text(p.get("refLabel", "对照"), label="对照标签").strip() or "对照"
        if not _is_int(scheme_id) or scheme_id <= 0:
            raise FolderWatchError("方案不存在")
        if not _is_int(sample_id) or sample_id <= 0:
            raise FolderWatchError("样品不存在")

        now = _now_iso()
        with self.db.transaction() as conn:
            if conn.execute("SELECT 1 FROM hub_schemes WHERE id = ?", (scheme_id,)).fetchone() is None:
                raise FolderWatchError("方案不存在")
            sample = conn.execute("SELECT scheme_id FROM hub_samples WHERE id = ?", (sample_id,)).fetchone()
            if sample is None:
                raise FolderWatchError("样品不存在")
            if active:
                if int(sample["scheme_id"]) == int(scheme_id):
                    raise FolderWatchError("不能引用本方案自有样品作为对照")
                conn.execute(
                    """INSERT INTO hub_scheme_sample_refs(scheme_id, sample_id, ref_label, sort_order, added_at)
                       VALUES (?, ?, ?, 0, ?)
                       ON CONFLICT(scheme_id, sample_id) DO UPDATE SET
                           ref_label = excluded.ref_label""",
                    (scheme_id, sample_id, ref_label, now),
                )
            else:
                conn.execute(
                    "DELETE FROM hub_scheme_sample_refs WHERE scheme_id = ? AND sample_id = ?",
                    (scheme_id, sample_id),
                )
            rows = conn.execute(
                "SELECT * FROM hub_scheme_sample_refs ORDER BY scheme_id ASC, sort_order ASC, added_at ASC"
            ).fetchall()
        return {"refs": [_ref_dict(r) for r in rows]}

    def xrd_link(self, p: dict, *, hydrate: bool = True) -> dict:
        sample_id = p.get("sampleId")
        dataset_ids = p.get("datasetIds")
        role = str(p.get("role") or "as_prepared")
        set_primary = bool(p.get("setPrimary"))
        if not _is_int(sample_id) or sample_id <= 0:
            raise FolderWatchError("样品不存在")
        if role not in VALID_XRD_ROLES:
            raise FolderWatchError("无效的 XRD 角色")
        if not isinstance(dataset_ids, list) or not dataset_ids:
            raise FolderWatchError("请选择要关联的 XRD 数据集")
        if len(dataset_ids) > MAX_BATCH:
            raise FolderWatchError(f"单次最多关联 {MAX_BATCH} 条 XRD 谱图")
        undo_ops = []
        clean_ids: list[int] = []
        for did in dataset_ids:
            if not _is_int(did) or did <= 0:
                raise FolderWatchError("XRD 数据集 ID 无效")
            if did not in clean_ids:
                clean_ids.append(did)

        now = _now_iso()
        with self.db.transaction() as conn:
            if conn.execute("SELECT 1 FROM hub_samples WHERE id = ?", (sample_id,)).fetchone() is None:
                raise FolderWatchError("样品不存在")
            for did in clean_ids:
                exists = conn.execute(
                    """SELECT 1 FROM datasets d JOIN samples s ON s.id = d.sample_id
                       JOIN projects p ON p.id = s.project_id LEFT JOIN batches b ON b.id = d.batch_id
                       WHERE d.id = ? AND d.deleted_at IS NULL AND s.deleted_at IS NULL
                         AND p.deleted_at IS NULL AND b.deleted_at IS NULL""",
                    (did,),
                ).fetchone()
                if exists is None:
                    raise FolderWatchError(f"XRD 数据集不存在或已在回收站中（ID={did}）")
            if set_primary and len(clean_ids) == 1:
                conn.execute(
                    "UPDATE hub_xrd_links SET is_primary = 0, updated_at = ? WHERE sample_id = ? AND is_primary = 1",
                    (now, sample_id),
                )
            for did in clean_ids:
                prior = conn.execute(
                    "SELECT id FROM hub_xrd_links WHERE sample_id = ? AND dataset_id = ?", (sample_id, did)
                ).fetchone()
                if prior and p.get("skipExisting"):
                    continue
                _remember_ignore(conn, f"xrd:{did}", undo_ops)
                make_primary = 1 if (set_primary and len(clean_ids) == 1) else 0
                cur = conn.execute(
                    """INSERT INTO hub_xrd_links(sample_id, dataset_id, role, is_primary, note, added_at, updated_at)
                       VALUES (?, ?, ?, ?, '', ?, ?)
                       ON CONFLICT(sample_id, dataset_id) DO UPDATE SET
                           role = excluded.role,
                           is_primary = CASE WHEN excluded.is_primary = 1 THEN 1 ELSE hub_xrd_links.is_primary END,
                           updated_at = excluded.updated_at""",
                    (sample_id, did, role, make_primary, now, now),
                )
                if not prior:
                    link_id = cur.lastrowid
                    undo_ops.append({"kind": "unlink_xrd", "sampleId": sample_id, "datasetId": did,
                                     "linkId": link_id, "updatedAt": now})
                conn.execute(
                    "DELETE FROM hub_inbox_ignores WHERE item_key = ?",
                    (f"xrd:{did}",),
                )
        if not hydrate:
            return {"undoOps": undo_ops}
        all_links = [xl for xl in self._query_xrd_links() if xl["sampleId"] == sample_id and xl["datasetId"] in clean_ids]
        return {"links": all_links, "undoOps": undo_ops}

    def xrd_update(self, p: dict) -> dict:
        link_id = p.get("id")
        if not _is_int(link_id) or link_id <= 0:
            raise FolderWatchError("XRD 关联记录不存在")
        now = _now_iso()
        with self.db.transaction() as conn:
            existing = conn.execute("SELECT * FROM hub_xrd_links WHERE id = ?", (link_id,)).fetchone()
            if existing is None:
                raise FolderWatchError("XRD 关联记录不存在")
            sample_id = int(existing["sample_id"])
            role = existing["role"]
            if "role" in p and p["role"] is not None:
                role = str(p["role"])
                if role not in VALID_XRD_ROLES:
                    raise FolderWatchError("无效的 XRD 角色")
            note = existing["note"] or ""
            if "note" in p and p["note"] is not None:
                note = _norm_text(p["note"], label="XRD 备注")
            is_primary = int(existing["is_primary"])
            if "isPrimary" in p and p["isPrimary"] is not None:
                is_primary = 1 if p["isPrimary"] else 0
                if is_primary == 1:
                    conn.execute(
                        "UPDATE hub_xrd_links SET is_primary = 0, updated_at = ? WHERE sample_id = ? AND id <> ?",
                        (now, sample_id, link_id),
                    )
            conn.execute(
                """UPDATE hub_xrd_links
                   SET role = ?, is_primary = ?, note = ?, updated_at = ?
                   WHERE id = ?""",
                (role, is_primary, note, now, link_id),
            )
        link = next((xl for xl in self._query_xrd_links() if xl["id"] == link_id), None)
        return {"link": link}

    def xrd_unlink(self, p: dict) -> dict:
        sample_id = p.get("sampleId")
        dataset_id = p.get("datasetId")
        if not _is_int(sample_id) or sample_id <= 0 or not _is_int(dataset_id) or dataset_id <= 0:
            raise FolderWatchError("参数无效")
        with self.db.transaction() as conn:
            cur = conn.execute(
                "DELETE FROM hub_xrd_links WHERE sample_id = ? AND dataset_id = ?",
                (sample_id, dataset_id),
            )
            removed = cur.rowcount > 0
        return {"removed": removed}

    def ec_link(self, p: dict, *, hydrate: bool = True) -> dict:
        if "hydrate" in p and p["hydrate"] is not None:
            hydrate = bool(p["hydrate"])
        sample_id = p.get("sampleId")
        root_id, root_key, root_path = self._resolve_root(p.get("rootId"))
        items = p.get("items")
        if not _is_int(sample_id) or sample_id <= 0:
            raise FolderWatchError("样品不存在")
        if not isinstance(items, list) or not items:
            raise FolderWatchError("请选择要关联的电化学文件")
        if len(items) > MAX_BATCH:
            raise FolderWatchError(f"单次最多关联 {MAX_BATCH} 份电化学文件")

        now = _now_iso()
        undo_ops = []
        evicted_from: set[int] = set()
        linked_digests: list[str] = []

        with self.db.transaction() as conn:
            if conn.execute("SELECT 1 FROM hub_samples WHERE id = ?", (sample_id,)).fetchone() is None:
                raise FolderWatchError("样品不存在")
            for item in items:
                if not isinstance(item, dict):
                    raise FolderWatchError("电化学关联条目格式无效")
                digest = _norm_digest(item.get("digest"))
                kind = str(item.get("kind") or "cex")
                if kind not in VALID_EC_KINDS:
                    raise FolderWatchError("不支持的电化学文件类型")
                role = str(item.get("role") or "auto")
                if role not in VALID_EC_ROLES:
                    raise FolderWatchError("无效的电化学角色")
                rel_path, rel_key = _norm_rel_path(item.get("relativePath"))
                file_name = str(item.get("fileName") or "").strip() or rel_path.rpartition("/")[2]
                size = int(item["size"]) if _is_int(item.get("size")) else None
                mtime_ns = int(item["mtimeNs"]) if _is_int(item.get("mtimeNs")) else None

                summary_in = item.get("summary")
                if isinstance(summary_in, dict) and summary_in:
                    summary_dict = summary_in
                else:
                    ok, cached_summary = self._read_cached_summary(digest, kind)
                    summary_dict = cached_summary if (ok and cached_summary) else {}

                existing = conn.execute(
                    "SELECT * FROM hub_ec_links WHERE digest = ?",
                    (digest,),
                ).fetchone()
                if existing is not None:
                    prev_sid = int(existing["sample_id"])
                    if prev_sid != sample_id:
                        evicted_from.add(prev_sid)
                    if not summary_dict:
                        summary_dict = _load_json_dict(existing["summary_json"])

                _remember_ignore(conn, f"ec:{digest}", undo_ops)
                op = {"kind": "unlink_ec", "digest": digest, "sampleId": sample_id, "updatedAt": now}
                if existing:
                    # Keep nanosecond timestamps inside JSON text across the JS round trip.
                    op.update(kind="relink_ec", snapshot=_dump_json(dict(existing)))
                undo_ops.append(op)
                summary_json = _dump_json(summary_dict)
                summary_updated_at = now if summary_dict else None

                conn.execute(
                    """INSERT INTO hub_ec_links(
                           digest, sample_id, kind, role, is_primary, note,
                           last_root_key, last_rel_key, last_rel_path, last_file_name,
                           last_size, last_mtime_ns, summary_json, summary_updated_at,
                           added_at, updated_at
                       ) VALUES (?, ?, ?, ?, 0, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                       ON CONFLICT(digest) DO UPDATE SET
                           sample_id = excluded.sample_id,
                           kind = excluded.kind,
                           role = excluded.role,
                           last_root_key = CASE WHEN excluded.last_root_key <> '' THEN excluded.last_root_key ELSE hub_ec_links.last_root_key END,
                           last_rel_key = CASE WHEN excluded.last_rel_key <> '' THEN excluded.last_rel_key ELSE hub_ec_links.last_rel_key END,
                           last_rel_path = CASE WHEN excluded.last_rel_path <> '' THEN excluded.last_rel_path ELSE hub_ec_links.last_rel_path END,
                           last_file_name = CASE WHEN excluded.last_file_name <> '' THEN excluded.last_file_name ELSE hub_ec_links.last_file_name END,
                           last_size = COALESCE(excluded.last_size, hub_ec_links.last_size),
                           last_mtime_ns = COALESCE(excluded.last_mtime_ns, hub_ec_links.last_mtime_ns),
                           summary_json = CASE WHEN excluded.summary_json <> '{}' THEN excluded.summary_json ELSE hub_ec_links.summary_json END,
                           summary_updated_at = COALESCE(excluded.summary_updated_at, hub_ec_links.summary_updated_at),
                           updated_at = excluded.updated_at""",
                    (
                        digest, sample_id, kind, role,
                        root_key if item.get("lastRootKey") is None else str(item["lastRootKey"]), rel_key, rel_path, file_name,
                        size, mtime_ns, summary_json, summary_updated_at,
                        now, now,
                    ),
                )
                reassigned = existing is not None and existing["sample_id"] != sample_id
                if "note" in p or reassigned:
                    conn.execute(
                        "UPDATE hub_ec_links SET note = ?, is_primary = CASE WHEN ? THEN 0 ELSE is_primary END WHERE digest = ?",
                        (_norm_text(p.get("note")), reassigned, digest),
                    )
                conn.execute(
                    "DELETE FROM hub_inbox_ignores WHERE item_key = ?",
                    (f"ec:{digest}",),
                )
                if digest not in linked_digests:
                    linked_digests.append(digest)

        if not hydrate:
            return {"evictedFromSamples": sorted(evicted_from), "undoOps": undo_ops}
        _, online_by_digest, _ = self._resolve_ec_bindings(root_id, root_key, root_path)
        placeholders = ",".join("?" for _ in linked_digests)
        rows = self.db.query_all(
            f"SELECT * FROM hub_ec_links WHERE digest IN ({placeholders})",
            tuple(linked_digests),
        )
        links = []
        for r in rows:
            d = r["digest"].lower()
            online_info = online_by_digest.get(d)
            links.append({
                "digest": d,
                "sampleId": int(r["sample_id"]),
                "kind": r["kind"],
                "role": r["role"],
                "isPrimary": bool(r["is_primary"]),
                "note": r["note"] or "",
                "lastRootKey": r["last_root_key"] or "",
                "lastRelKey": r["last_rel_key"] or "",
                "lastRelPath": r["last_rel_path"] or "",
                "lastFileName": r["last_file_name"] or "",
                "lastSize": int(r["last_size"]) if r["last_size"] is not None else None,
                "lastMtimeNs": int(r["last_mtime_ns"]) if r["last_mtime_ns"] is not None else None,
                "summary": _load_json_dict(r["summary_json"]),
                "summaryUpdatedAt": r["summary_updated_at"],
                "matchSource": online_info["matchSource"] if online_info else "offline",
                "currentFileId": online_info["currentFileId"] if online_info else None,
                "currentDigest": online_info["currentDigest"] if online_info else None,
                "currentPath": online_info["currentPath"] if online_info else None,
                "currentRelPath": online_info["currentRelPath"] if online_info else None,
                "online": bool(online_info),
                "changeKind": online_info["changeKind"] if online_info else "seen",
                "addedAt": r["added_at"] or "",
                "updatedAt": r["updated_at"] or "",
            })
        return {"links": links, "evictedFromSamples": sorted(evicted_from), "undoOps": undo_ops}

    def ec_update(self, p: dict) -> dict:
        digest = _norm_digest(p.get("digest"))
        root_id, root_key, root_path = self._resolve_root(p.get("rootId"))
        now = _now_iso()
        with self.db.transaction() as conn:
            existing = conn.execute("SELECT * FROM hub_ec_links WHERE digest = ?", (digest,)).fetchone()
            if existing is None:
                raise FolderWatchError("电化学关联记录不存在")
            role = existing["role"]
            if "role" in p and p["role"] is not None:
                role = str(p["role"])
                if role not in VALID_EC_ROLES:
                    raise FolderWatchError("无效的电化学角色")
            is_primary = int(existing["is_primary"])
            if "isPrimary" in p and p["isPrimary"] is not None:
                is_primary = 1 if p["isPrimary"] else 0
            note = existing["note"] or ""
            if "note" in p and p["note"] is not None:
                note = _norm_text(p["note"], label="电化学备注")
            conn.execute(
                """UPDATE hub_ec_links
                   SET role = ?, is_primary = ?, note = ?, updated_at = ?
                   WHERE digest = ?""",
                (role, is_primary, note, now, digest),
            )
            r = conn.execute("SELECT * FROM hub_ec_links WHERE digest = ?", (digest,)).fetchone()
        _, online_by_digest, _ = self._resolve_ec_bindings(root_id, root_key, root_path)
        online_info = online_by_digest.get(digest)
        return {
            "link": {
                "digest": r["digest"].lower(),
                "sampleId": int(r["sample_id"]),
                "kind": r["kind"],
                "role": r["role"],
                "isPrimary": bool(r["is_primary"]),
                "note": r["note"] or "",
                "lastRootKey": r["last_root_key"] or "",
                "lastRelKey": r["last_rel_key"] or "",
                "lastRelPath": r["last_rel_path"] or "",
                "lastFileName": r["last_file_name"] or "",
                "lastSize": int(r["last_size"]) if r["last_size"] is not None else None,
                "lastMtimeNs": int(r["last_mtime_ns"]) if r["last_mtime_ns"] is not None else None,
                "summary": _load_json_dict(r["summary_json"]),
                "summaryUpdatedAt": r["summary_updated_at"],
                "matchSource": online_info["matchSource"] if online_info else "offline",
                "currentFileId": online_info["currentFileId"] if online_info else None,
                "currentDigest": online_info["currentDigest"] if online_info else None,
                "currentPath": online_info["currentPath"] if online_info else None,
                "currentRelPath": online_info["currentRelPath"] if online_info else None,
                "online": bool(online_info),
                "changeKind": online_info["changeKind"] if online_info else "seen",
                "addedAt": r["added_at"] or "",
                "updatedAt": r["updated_at"] or "",
            }
        }

    def ec_unlink(self, p: dict) -> dict:
        digest = _norm_digest(p.get("digest"))
        with self.db.transaction() as conn:
            cur = conn.execute("DELETE FROM hub_ec_links WHERE digest = ?", (digest,))
            removed = cur.rowcount > 0
        return {"removed": removed}

    def inbox_ignore(self, p: dict) -> dict:
        _root_id, root_key, _root_path = self._resolve_root(p.get("rootId"))
        items = p.get("items")
        if not isinstance(items, list):
            raise FolderWatchError("忽略列表格式无效")
        if len(items) > MAX_BATCH:
            raise FolderWatchError(f"单次最多忽略 {MAX_BATCH} 项")
        if not items:
            return {"ignored": [], "skippedLinked": [], "undoOps": []}

        undo_ops = []

        now = _now_iso()
        ignored_keys: list[str] = []
        skipped_linked: list[str] = []

        with self.db.transaction() as conn:
            for item in items:
                if not isinstance(item, dict):
                    raise FolderWatchError("忽略条目格式无效")
                item_kind = str(item.get("itemKind") or "")
                if item_kind not in ("ec", "xrd"):
                    raise FolderWatchError("忽略条目类型无效")
                reason_code = str(item.get("reasonCode") or "manual")
                if reason_code not in VALID_IGNORE_REASONS:
                    reason_code = "manual"
                reason = _norm_text(item.get("reason", ""), label="忽略原因")
                rel_path, rel_key = _norm_rel_path(item.get("relativePath"))
                file_name = str(item.get("fileName") or "").strip() or rel_path.rpartition("/")[2]

                if item_kind == "ec":
                    digest = _norm_digest(item.get("digest"))
                    item_key = f"ec:{digest}"
                    dataset_id = None
                    if conn.execute("SELECT 1 FROM hub_ec_links WHERE digest = ?", (digest,)).fetchone() is not None:
                        skipped_linked.append(item_key)
                        continue
                else:
                    raw_did = item.get("datasetId")
                    if not _is_int(raw_did) or raw_did <= 0:
                        raise FolderWatchError("XRD 数据集 ID 无效")
                    dataset_id = int(raw_did)
                    digest = None
                    item_key = f"xrd:{dataset_id}"
                    if conn.execute("SELECT 1 FROM hub_xrd_links WHERE dataset_id = ?", (dataset_id,)).fetchone() is not None:
                        skipped_linked.append(item_key)
                        continue

                if item_key in ignored_keys:
                    continue
                _remember_ignore(conn, item_key, undo_ops)
                undo_ops.append({"kind": "restore_ignore", "itemKey": item_key, "ignoredAt": now})
                conn.execute(
                    """INSERT INTO hub_inbox_ignores(
                           item_key, item_kind, digest, dataset_id, reason_code, reason,
                           last_root_key, last_rel_key, last_rel_path, last_file_name, ignored_at
                       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                       ON CONFLICT(item_key) DO UPDATE SET
                           reason_code = excluded.reason_code,
                           reason = excluded.reason,
                           last_root_key = CASE WHEN excluded.last_root_key <> '' THEN excluded.last_root_key ELSE hub_inbox_ignores.last_root_key END,
                           last_rel_key = CASE WHEN excluded.last_rel_key <> '' THEN excluded.last_rel_key ELSE hub_inbox_ignores.last_rel_key END,
                           last_rel_path = CASE WHEN excluded.last_rel_path <> '' THEN excluded.last_rel_path ELSE hub_inbox_ignores.last_rel_path END,
                           last_file_name = CASE WHEN excluded.last_file_name <> '' THEN excluded.last_file_name ELSE hub_inbox_ignores.last_file_name END,
                           ignored_at = excluded.ignored_at""",
                    (
                        item_key, item_kind, digest, dataset_id, reason_code, reason,
                        root_key, rel_key, rel_path, file_name, now,
                    ),
                )
                ignored_keys.append(item_key)

        ignored: list[dict] = []
        if ignored_keys:
            placeholders = ",".join("?" for _ in ignored_keys)
            rows = self.db.query_all(
                f"SELECT * FROM hub_inbox_ignores WHERE item_key IN ({placeholders})",
                tuple(ignored_keys),
            )
            ignored = [_ignore_dict(r) for r in rows]
        return {"ignored": ignored, "skippedLinked": skipped_linked, "undoOps": undo_ops}

    def inbox_restore(self, p: dict) -> dict:
        item_keys = p.get("itemKeys")
        if not isinstance(item_keys, list) or not all(isinstance(k, str) and k for k in item_keys):
            raise FolderWatchError("恢复列表格式无效")
        restored: list[str] = []
        undo_ops = []
        with self.db.transaction() as conn:
            for key in dict.fromkeys(item_keys):
                _remember_ignore(conn, key, undo_ops)
                cur = conn.execute("DELETE FROM hub_inbox_ignores WHERE item_key = ?", (key,))
                if cur.rowcount > 0:
                    restored.append(key)
        return {"restored": restored, "undoOps": undo_ops}

    def _ec_targets(self, p: dict) -> tuple[list, int, list]:
        """Resolve only requested files. A cold Tier 1 cache never requires opening a raw file."""
        root_id, root_key, _ = self._resolve_root(p.get("rootId"))
        missing = []
        raw = []
        if p.get("fileIds") is not None:
            ids = [_positive_id(i) for i in _batch(p["fileIds"])]
            bindings, _, rows = self._resolve_ec_bindings(root_id, root_key, file_ids=ids)
            files = {r["id"]: r for r in rows}
            for fid in ids:
                row = files.get(fid)
                digest = (row["digest"] or "").strip().lower() if row else ""
                expected = p.get("expectedDigests")
                if expected is not None:
                    exp_val = expected.get(str(fid)) if isinstance(expected, dict) else None
                    if not isinstance(exp_val, str) or exp_val.strip().lower() != digest:
                        missing.append(fid)
                        continue
                if not _DIGEST_RE.fullmatch(digest) or not row["path"]:
                    missing.append(fid)
                    continue
                path = row["path"]
                raw.append({
                    "fileId": fid, "digest": digest, "kind": row["kind"], "size": row["size"],
                    "mtimeNs": row["mtime_ns"], "relativePath": path, "fileName": path.rpartition("/")[2],
                    "binding": bindings.get(str(fid)),
                })
        else:
            for item in _batch(p.get("items")):
                if not isinstance(item, dict):
                    raise FolderWatchError("电化学关联条目格式无效")
                raw.append({**item, "binding": None})
        unique = {}
        for item in raw:
            digest = _norm_digest(item.get("digest"))
            if digest not in unique:
                unique[digest] = {**item, "digest": digest, "role": p.get("role") or item.get("role") or "auto"}
        return list(unique.values()), len(raw) - len(unique), list(dict.fromkeys(missing))

    def ec_link_by_files(self, p: dict) -> dict:
        _batch(p.get("fileIds"))
        with self.db.transaction() as conn:
            return self._link_targets(conn, p, _positive_id(p.get("sampleId")))

    def _link_targets(self, conn, p: dict, sid: int) -> dict:
        if not conn.execute("SELECT 1 FROM hub_samples WHERE id = ?", (sid,)).fetchone():
            raise FolderWatchError("样品不存在")
        items, deduped, missing = self._ec_targets(p)
        result = {"linked": 0, "reassigned": 0, "skipped": 0, "dedupedCount": deduped,
                  "missingFileIds": missing, "conflicts": [], "undoOps": []}
        changes = []
        moved = 0
        for item in items:
            binding = item["binding"] or {}
            prior = conn.execute(
                """SELECT s.id, s.name FROM hub_ec_links l JOIN hub_samples s ON l.sample_id = s.id
                   WHERE l.digest = ?""", (binding.get("matchedDigest", item["digest"]),)
            ).fetchone()
            if prior and prior["id"] == sid:
                result["skipped"] += 1
                continue
            if prior:
                moved += 1
                confirmed = p.get("confirmedOwners")
                confirmed_owner = confirmed.get(str(item.get("fileId"))) if isinstance(confirmed, dict) else None
                if p.get("overwriteExisting") is not True or (
                    confirmed is not None and (
                        not isinstance(confirmed, dict)
                        or isinstance(confirmed_owner, bool)
                        or confirmed_owner != prior["id"]
                    )
                ):
                    result["conflicts"].append({
                        "fileId": item.get("fileId"), "digest": item["digest"], "fileName": item.get("fileName", ""),
                        "currentSampleId": prior["id"], "currentSampleName": prior["name"],
                    })
            changes.append(item)
        if result["conflicts"] or not changes:
            return result
        # Preserve a historical digest belonging to a different physical snapshot.
        # A new exact match wins over that fallback until undone.
        data = self.ec_link({**p, "sampleId": sid, "items": changes, "hydrate": False}, hydrate=False)
        result.update(linked=len(changes) - moved, reassigned=moved, undoOps=data["undoOps"])
        return result

    def inbox_ignore_by_files(self, p: dict) -> dict:
        _batch(p.get("fileIds"))
        with self.db.transaction():
            items, deduped, missing = self._ec_targets(p)
            eligible = [
                {**item, "itemKind": "ec", "reason": p.get("reason")}
                for item in items if not (item["binding"] or {}).get("sampleId")
            ]
            data = self.inbox_ignore({"rootId": p.get("rootId"), "items": eligible})
            return {"ignored": len(data["ignored"]),
                    "skippedLinked": len(items) - len(eligible) + len(data["skippedLinked"]),
                    "missingFileIds": missing, "dedupedCount": deduped, "undoOps": data["undoOps"]}

    def create_and_link(self, p: dict) -> dict:
        # Database.transaction joins an existing transaction. Isolate this group even
        # when the caller owns that transaction and handles a failure in place.
        with self.db.transaction() as conn:
            conn.execute("SAVEPOINT hub_create")
            try:
                result = self._create_group(conn, p)
                if not result["ok"]:
                    conn.execute("ROLLBACK TO hub_create")
                return result
            except Exception:
                conn.execute("ROLLBACK TO hub_create")
                raise
            finally:
                conn.execute("RELEASE hub_create")

    def _create_group(self, conn, p: dict) -> dict:
        name = _norm_name(p.get("sampleName"), label="样品名称")
        pool = p.get("pool")
        if pool not in ("ec", "xrd"):
            raise FolderWatchError("请选择电化学或 XRD 数据")
        empty = _empty_creation()
        ops = []
        scheme_id = p.get("schemeId")
        if scheme_id is None:
            scheme_name = _norm_name(p.get("newSchemeName"), label="方案名称")
            row = conn.execute("SELECT * FROM hub_schemes WHERE name = ? ORDER BY id LIMIT 1", (scheme_name,)).fetchone()
        else:
            row = conn.execute("SELECT * FROM hub_schemes WHERE id = ?", (_positive_id(scheme_id),)).fetchone()
            if not row:
                raise FolderWatchError("方案不存在")
        created_scheme = row is None
        if row:
            scheme = _scheme_dict(row)
        else:
            scheme = self.scheme_save({"name": scheme_name})["scheme"]
            ops.append({"kind": "delete_scheme_if_empty", "schemeId": scheme["id"], "uuid": scheme["uuid"]})
        existing = conn.execute(
            "SELECT * FROM hub_samples WHERE scheme_id = ? AND name = ? ORDER BY id LIMIT 1",
            (scheme["id"], name),
        ).fetchone()
        if existing:
            sample = _sample_dict(existing)
            if p.get("reuseExisting") is not True:
                counts = conn.execute(
                    """SELECT (SELECT count(*) FROM hub_ec_links WHERE sample_id = ?),
                              (SELECT count(*) FROM hub_xrd_links WHERE sample_id = ?)""",
                    (sample["id"], sample["id"]),
                ).fetchone()
                return {**empty, "conflict": "duplicate_sample_name", "existingSample": {
                    "id": sample["id"], "name": name, "schemeId": scheme["id"],
                    "ecCount": counts[0], "xrdCount": counts[1],
                }}
        else:
            sample = self.sample_save({
                "schemeId": scheme["id"], "name": name, "formula": p.get("formula"),
                "processNote": p.get("process"), "color": p.get("color"),
            })["sample"]
            ops.append({"kind": "delete_sample_if_empty", "sampleId": sample["id"], "uuid": sample["uuid"]})
        if pool == "ec":
            data = self._link_targets(conn, p, sample["id"])
            if data["missingFileIds"]:
                raise FolderWatchError("部分文件已失效，请刷新后重试")
            if data["conflicts"]:
                return {**empty, "conflict": "linked_elsewhere", "conflicts": data["conflicts"],
                        "dedupedCount": data["dedupedCount"]}
            linked = data["linked"] + data["reassigned"]
            skipped, deduped = data["skipped"], data["dedupedCount"]
        else:
            ids = [_positive_id(i) for i in _batch(p.get("datasetIds"))]
            data = self.xrd_link({"sampleId": sample["id"], "datasetIds": ids,
                                  "role": p.get("role"), "skipExisting": True}, hydrate=False)
            linked = sum(op["kind"] == "unlink_xrd" for op in data["undoOps"])
            skipped, deduped = len(set(ids)) - linked, len(ids) - len(set(ids))
        ops.extend(data["undoOps"])
        return {**empty, "ok": True, "scheme": scheme, "sample": sample, "createdScheme": created_scheme,
                "createdSample": existing is None, "linkedCount": linked, "skippedCount": skipped,
                "dedupedCount": deduped, "undoOps": ops, "undoPayload": {"ops": ops}}

    def batch_create_and_link(self, p: dict) -> dict:
        results = []
        for group in _batch(p.get("groups")):
            try:
                if not isinstance(group, dict) or not isinstance(group.get("clientKey"), str):
                    raise FolderWatchError("缺少分组标识")
                result = self.create_and_link({**group, "rootId": p.get("rootId")})
            except (FolderWatchError, sqlite3.Error, OverflowError, TypeError, ValueError) as exc:
                reason = str(exc) if isinstance(exc, FolderWatchError) else "分组数据无效或写入失败"
                result = {**_empty_creation(), "error": reason}
            results.append({**result, "clientKey": group.get("clientKey", "") if isinstance(group, dict) else ""})
        succeeded = sum(r["ok"] for r in results)
        return {"results": results, "succeededCount": succeeded, "failedCount": len(results) - succeeded}

    def _undo_one(self, conn, op: dict) -> None:
        kind = op["kind"]
        if kind in ("unlink_ec", "relink_ec"):
            digest = _norm_digest(op.get("digest"))
            sid = _positive_id(op.get("sampleId"))
            current = conn.execute("SELECT * FROM hub_ec_links WHERE digest = ?", (digest,)).fetchone()
            if (not current or current["sample_id"] != sid
                    or op.get("updatedAt", current["updated_at"]) != current["updated_at"]):
                raise FolderWatchError("电化学关联已变更或不存在")
            if kind == "unlink_ec":
                conn.execute("DELETE FROM hub_ec_links WHERE digest = ?", (digest,))
                return
            prev = json.loads(op["snapshot"])
            if not isinstance(prev, dict) or prev["digest"] != digest or prev["role"] not in VALID_EC_ROLES:
                raise FolderWatchError("原关联快照无效")
            if not conn.execute("SELECT 1 FROM hub_samples WHERE id = ?", (_positive_id(prev["sample_id"]),)).fetchone():
                raise FolderWatchError("原样品已删除")
            conn.execute(
                """UPDATE hub_ec_links SET sample_id=:sample_id, kind=:kind, role=:role, is_primary=:is_primary,
                   note=:note, last_root_key=:last_root_key, last_rel_key=:last_rel_key, last_rel_path=:last_rel_path,
                   last_file_name=:last_file_name, last_size=:last_size, last_mtime_ns=:last_mtime_ns,
                   summary_json=:summary_json, summary_updated_at=:summary_updated_at, added_at=:added_at,
                   updated_at=:updated_at WHERE digest=:digest""", prev,
            )
            return
        if kind == "unlink_xrd":
            cur = conn.execute(
                """DELETE FROM hub_xrd_links WHERE sample_id = ? AND dataset_id = ?
                   AND id = COALESCE(?, id) AND updated_at = COALESCE(?, updated_at)""",
                (_positive_id(op.get("sampleId")), _positive_id(op.get("datasetId")), op.get("linkId"), op.get("updatedAt")),
            )
            if not cur.rowcount:
                raise FolderWatchError("XRD 关联已变更或不存在")
            return
        if kind == "restore_ignore":
            cur = conn.execute(
                "DELETE FROM hub_inbox_ignores WHERE item_key = ? AND ignored_at = COALESCE(?, ignored_at)",
                (op["itemKey"], op.get("ignoredAt")),
            )
            if not cur.rowcount:
                raise FolderWatchError("忽略记录已变更或不存在")
            return
        if kind == "reignore":
            prev = json.loads(op["snapshot"])
            if not isinstance(prev, dict) or prev["item_key"] != op["itemKey"]:
                raise FolderWatchError("原忽略记录无效")
            if prev["item_kind"] == "ec":
                key = f"ec:{_norm_digest(prev['digest'])}"
            else:
                key = f"xrd:{_positive_id(prev['dataset_id'])}"
            if key != op["itemKey"] or prev["reason_code"] not in VALID_IGNORE_REASONS:
                raise FolderWatchError("原忽略记录无效")
            if conn.execute(
                """SELECT 1 FROM hub_ec_links WHERE digest = ? UNION ALL
                   SELECT 1 FROM hub_xrd_links WHERE dataset_id = ? UNION ALL
                   SELECT 1 FROM hub_inbox_ignores WHERE item_key = ?""",
                (prev["digest"], prev["dataset_id"], prev["item_key"]),
            ).fetchone():
                raise FolderWatchError("该项已归入样品或已重新忽略")
            conn.execute(
                """INSERT INTO hub_inbox_ignores(item_key, item_kind, digest, dataset_id, reason_code, reason,
                   last_root_key, last_rel_key, last_rel_path, last_file_name, ignored_at)
                   VALUES (:item_key, :item_kind, :digest, :dataset_id, :reason_code, :reason,
                   :last_root_key, :last_rel_key, :last_rel_path, :last_file_name, :ignored_at)""", prev,
            )
            return
        if kind == "delete_sample_if_empty":
            sid = _positive_id(op.get("sampleId"))
            cur = conn.execute(
                """DELETE FROM hub_samples WHERE id = ? AND uuid = COALESCE(?, uuid)
                   AND NOT EXISTS (SELECT 1 FROM hub_ec_links WHERE sample_id = ?)
                   AND NOT EXISTS (SELECT 1 FROM hub_xrd_links WHERE sample_id = ?)
                   AND NOT EXISTS (SELECT 1 FROM hub_scheme_sample_refs WHERE sample_id = ?)""",
                (sid, op.get("uuid"), sid, sid, sid),
            )
            if not cur.rowcount:
                raise FolderWatchError("样品仍有关联数据或已不存在")
            if _table_exists(conn, "ec_group_prefs"):
                conn.execute("DELETE FROM ec_group_prefs WHERE group_key = ?", (f"hub:{sid}",))
            return
        if kind == "delete_scheme_if_empty":
            sid = _positive_id(op.get("schemeId"))
            cur = conn.execute(
                """DELETE FROM hub_schemes WHERE id = ? AND uuid = COALESCE(?, uuid)
                   AND NOT EXISTS (SELECT 1 FROM hub_samples WHERE scheme_id = ?)
                   AND NOT EXISTS (SELECT 1 FROM hub_scheme_sample_refs WHERE scheme_id = ?)""",
                (sid, op.get("uuid"), sid, sid),
            )
            if not cur.rowcount:
                raise FolderWatchError("方案仍有样品或对照引用，或已不存在")
            return
        raise FolderWatchError("不支持的撤销操作")

    def undo_batch(self, p: dict) -> dict:
        ops = p.get("ops")
        if not isinstance(ops, list):
            raise FolderWatchError("撤销列表格式无效")
        failed = []
        with self.db.transaction() as conn:
            for index in reversed(range(len(ops))):
                op = ops[index] if isinstance(ops[index], dict) else {"kind": ""}
                conn.execute("SAVEPOINT hub_undo")
                try:
                    self._undo_one(conn, op)
                except (FolderWatchError, KeyError, TypeError, ValueError, OverflowError, sqlite3.Error) as exc:
                    conn.execute("ROLLBACK TO hub_undo")
                    failed.append({"index": index, "kind": op.get("kind", ""),
                                   "reason": str(exc) if isinstance(exc, FolderWatchError) else "撤销数据无效或记录冲突"})
                finally:
                    conn.execute("RELEASE hub_undo")
        return {"ok": not failed, "succeededCount": len(ops) - len(failed), "failed": failed}

    def _resolve_excluded_by_file_id(
        self,
        root_id: int | None,
        root_key: str,
        file_rows: list[Any],
        scope_key: str,
        *,
        scope_keys: list[str] | None = None,
        direct_keys: list[str] | None = None,
        history_by_key: dict[str, list[str]] | None = None,
    ) -> set[int]:
        """Resolve file IDs marked excluded=1 in ec_cell_annotations (3-tier chain matching ec_replicates)."""
        if root_id is None or not file_rows:
            return set()
        has_ann = self.db.query_one(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ec_cell_annotations'"
        )
        if has_ann is None:
            return set()
        ann_rows = self.db.query_all(
            "SELECT digest, excluded, last_root_key, last_rel_key FROM ec_cell_annotations ORDER BY updated_at DESC, digest ASC"
        )
        if not any(bool(r["excluded"]) for r in ann_rows):
            return set()

        ann_excluded_by_digest: dict[str, bool] = {}
        ann_by_rel: dict[tuple[str, str], bool] = {}
        for row in ann_rows:
            d = (row["digest"] or "").strip().lower()
            is_ex = bool(row["excluded"])
            if d:
                ann_excluded_by_digest[d] = is_ex
            rk = row["last_root_key"] or ""
            relk = row["last_rel_key"] or ""
            if rk and relk and (rk, relk) not in ann_by_rel:
                ann_by_rel[(rk, relk)] = is_ex

        if history_by_key is None:
            hist_scope_sql, hist_scope_args = multi_scope_sql(
                scope_keys, direct_keys, fallback_key=scope_key, key_col="key", parent_col=None,
            )
            history_rows = self.db.query_all(
                f"""SELECT key, digest FROM ec_watch_history
                    WHERE root_id = ? AND {hist_scope_sql}
                    ORDER BY until_version DESC, since_version DESC""",
                (root_id, *hist_scope_args),
            )
            history_by_key = {}
            for h in history_rows:
                hk = h["key"]
                hd = (h["digest"] or "").strip().lower()
                if not hd:
                    continue
                bucket = history_by_key.setdefault(hk, [])
                if hd not in bucket:
                    bucket.append(hd)

        evidence: dict[str, set[bool]] = {}
        excluded_fids: set[int] = set()
        for frow in file_rows:
            digest = (frow["digest"] or "").strip().lower()
            file_key = frow["key"] or _norm_rel_path(frow["path"])[1]
            # Explicit False is evidence of restoration, distinct from no annotation.
            state = next((ann_excluded_by_digest[d] for d in (digest, *history_by_key.get(file_key, ()))
                          if d in ann_excluded_by_digest), ann_by_rel.get((root_key, file_key)))
            if state is not None:
                evidence.setdefault(digest, set()).add(state)
                if state:
                    excluded_fids.add(int(frow["id"]))
        excluded_fids.update(int(r["id"]) for r in file_rows if evidence.get(r["digest"].lower()) == {True})
        return excluded_fids

    def _compute_ec_ledger(
        self,
        root_id: int | None,
        root_key: str,
        root_path: str,
        scope_key: str,
        ignore_by_key: dict[str, dict] | None = None,
        *,
        scope_keys: list[str] | None = None,
        direct_keys: list[str] | None = None,
        allow_disk_tier1: bool = True,
    ) -> tuple[list[dict], dict[str, list[str]], dict[str, int]]:
        """Shared EC inbox & unlinked_count ledger computation (100% single source of truth)."""
        history_by_key: dict[str, list[str]] = {}
        resolved_ec_by_fid, _, file_rows = self._resolve_ec_bindings(
            root_id, root_key, root_path, scope_key,
            scope_keys=scope_keys, direct_keys=direct_keys,
            out_history=history_by_key,
        )
        excluded_fids = self._resolve_excluded_by_file_id(
            root_id, root_key, file_rows, scope_key,
            scope_keys=scope_keys, direct_keys=direct_keys,
            history_by_key=history_by_key,
        )

        root_p = Path(root_path) if root_path else None
        by_digest: dict[str, list[Any]] = {}
        for frow in file_rows:
            d = (frow["digest"] or "").strip().lower()
            if not d:
                continue
            by_digest.setdefault(d, []).append(frow)

        sorted_groups: list[tuple[str, list[Any], Any]] = []
        summary_pairs: list[tuple[str, str]] = []
        for digest, group in by_digest.items():
            # Pick representative row (prefer shortest path, then stable alpha order).
            group_sorted = sorted(group, key=lambda r: (len(r["path"] or ""), (r["path"] or "").lower(), int(r["id"])))
            rep = group_sorted[0]
            sorted_groups.append((digest, group_sorted, rep))
            summary_pairs.append((digest, rep["kind"]))

        prefetched_summaries = self._prefetch_summaries(summary_pairs, allow_disk_tier1=allow_disk_tier1)

        ec_items: list[dict] = []
        ec_pending = ec_linked = ec_ignored = ec_excluded_unlinked = 0
        ec_physical_pending = 0
        for digest, group_sorted, rep in sorted_groups:
            fid = int(rep["id"])
            rel = rep["path"] or ""
            folder_path, _, file_name = rel.rpartition("/")
            full_paths = [str(root_p / (r["path"] or "")) if root_p else (r["path"] or "") for r in group_sorted]

            bindings = [resolved_ec_by_fid[str(r["id"])] for r in group_sorted
                        if str(r["id"]) in resolved_ec_by_fid]
            owners = {binding["sampleId"] for binding in bindings}
            res = bindings[0] if len(owners) == 1 else None
            linked_sample_id = res["sampleId"] if res else None
            is_ignored = bool(res and res.get("ignored"))
            is_excluded = all(int(r["id"]) in excluded_fids for r in group_sorted)
            matched_d = res["matchedDigest"] if res else digest
            ignore_info = (
                (ignore_by_key.get(f"ec:{matched_d}") or ignore_by_key.get(f"ec:{digest}"))
                if (is_ignored and ignore_by_key is not None)
                else None
            )

            if linked_sample_id is not None:
                state = "linked"
                ec_linked += 1
            elif is_ignored:
                state = "ignored"
                ec_ignored += 1
            elif is_excluded:
                # Manually excluded unlinked cells stay in ec_cell_annotations (trash bin),
                # never auto-written to hub_inbox_ignores, and stop counting as pending.
                state = "excluded"
                ec_excluded_unlinked += 1
            else:
                state = "pending"
                ec_pending += 1
                ec_physical_pending += len(group_sorted)

            summary = prefetched_summaries.get((digest, rep["kind"]))
            cache_ready = summary is not None
            change_kind = _change_kind_for(rep["seen_digest"], digest)

            ec_items.append({
                "itemKey": f"ec:{digest}",
                "fileId": fid,
                "digest": digest,
                "kind": rep["kind"],
                "path": full_paths[0],
                "relativePath": rel,
                "folderPath": folder_path,
                "fileName": file_name,
                "size": int(rep["size"]),
                "mtimeNs": int(rep["mtime_ns"]),
                "dupFileCount": len(group_sorted),
                "dupPaths": full_paths,
                "state": state,
                "linkedSampleId": linked_sample_id,
                "ignoreInfo": ignore_info,
                "changeKind": change_kind,
                "cacheReady": cache_ready,
                "summary": summary,
                "snapshotGroupKey": None,
                "snapshotRole": None,
                "snapshotKeeperDigest": None,
                "snapshotReasons": [],
                "clusterKey": "",
            })

        ec_items.sort(key=lambda x: ((x["folderPath"] or "").lower(), (x["fileName"] or "").lower()))

        active_ec_items = [it for it in ec_items if it["state"] != "excluded"]
        snapshot_dup_keys = detect_snapshot_duplicates(active_ec_items)
        snap_dup_set = set(snapshot_dup_keys)

        no_discharge_keys: list[str] = []
        dead_cell_keys: list[str] = []
        snap_dup_all_pending_keys: list[str] = []
        snap_dup_healthy_pending = 0
        ec_valid_pending = 0

        for it in ec_items:
            if it["state"] != "pending":
                continue
            hf = (it.get("summary") or {}).get("healthFlag")
            is_snap_dup = it["itemKey"] in snap_dup_set
            if is_snap_dup:
                snap_dup_all_pending_keys.append(it["itemKey"])
            if hf == "no_discharge":
                no_discharge_keys.append(it["itemKey"])
            elif hf == "dead":
                dead_cell_keys.append(it["itemKey"])
            elif is_snap_dup:
                snap_dup_healthy_pending += 1
            else:
                ec_valid_pending += 1

        ec_sha_dup_skipped = ec_physical_pending - ec_pending
        prescreen = {
            "noDischargeKeys": no_discharge_keys,
            "deadCellKeys": dead_cell_keys,
            "snapshotDupKeys": snap_dup_all_pending_keys,
        }
        ledger = {
            "ecPhysicalPending": ec_physical_pending,
            "ecShaDupSkipped": ec_sha_dup_skipped,
            "ecPending": ec_pending,
            "ecLinked": ec_linked,
            "ecIgnored": ec_ignored,
            "ecExcludedUnlinked": ec_excluded_unlinked,
            "ecNoDischargePending": len(no_discharge_keys),
            "ecDeadPending": len(dead_cell_keys),
            "ecSnapshotDupPending": snap_dup_healthy_pending,
            "ecSnapshotDupAllPending": len(snap_dup_all_pending_keys),
            "ecValidPending": ec_valid_pending,
        }
        return ec_items, prescreen, ledger

    def inbox_load(self, p: dict) -> dict:
        self.ensure_migrated_from_legacy_groups()
        root_id, root_key, root_path = self._resolve_root(p.get("rootId"))
        scope_keys, direct_keys, raw_scope_key = parse_scope_params(p, fallback_field="scopeKey")
        scope_key = _norm_scope_key(raw_scope_key)
        is_legacy, norm_scopes, norm_directs = normalize_scope_selection(scope_keys, direct_keys, scope_key)

        root_version = 0
        if root_id is not None:
            vrow = self.db.query_one("SELECT version FROM ec_watch_roots WHERE id = ?", (root_id,))
            root_version = int(vrow["version"]) if vrow is not None else 0

        ignore_rows = self.db.query_all("SELECT * FROM hub_inbox_ignores")
        ignore_by_key = {r["item_key"]: _ignore_dict(r) for r in ignore_rows}

        ec_items, prescreen, ledger = self._compute_ec_ledger(
            root_id, root_key, root_path, scope_key, ignore_by_key=ignore_by_key,
            scope_keys=scope_keys, direct_keys=direct_keys,
        )
        ec_clusters = build_ec_clusters([it for it in ec_items if it["state"] != "excluded"])

        # XRD inbox items
        xrd_link_rows = self.db.query_all("SELECT dataset_id, sample_id FROM hub_xrd_links")
        xrd_samples_by_ds: dict[int, list[int]] = {}
        for lr in xrd_link_rows:
            xrd_samples_by_ds.setdefault(int(lr["dataset_id"]), []).append(int(lr["sample_id"]))

        ds_rows = self.db.query_all(
            """SELECT d.id, d.name, d.original_filename, d.point_count, d.imported_at,
                      s.name AS legacy_sample_name, p.name AS legacy_project_name,
                      b.name AS legacy_batch_name
               FROM datasets d
               JOIN samples s ON d.sample_id = s.id
               JOIN projects p ON s.project_id = p.id
               LEFT JOIN batches b ON d.batch_id = b.id AND b.deleted_at IS NULL
               WHERE d.deleted_at IS NULL AND s.deleted_at IS NULL AND p.deleted_at IS NULL
                 AND (d.batch_id IS NULL OR b.id IS NOT NULL)
               ORDER BY d.imported_at DESC, d.id DESC"""
        )
        xrd_items: list[dict] = []
        xrd_pending = xrd_linked = xrd_ignored = 0
        for dr in ds_rows:
            did = int(dr["id"])
            item_key = f"xrd:{did}"
            sids = xrd_samples_by_ds.get(did, [])
            ign = ignore_by_key.get(item_key)
            if sids:
                state = "linked"
                xrd_linked += 1
            elif ign is not None:
                state = "ignored"
                xrd_ignored += 1
            else:
                state = "pending"
                xrd_pending += 1
            xrd_items.append({
                "itemKey": item_key,
                "datasetId": did,
                "name": dr["name"],
                "originalFilename": dr["original_filename"],
                "legacyProjectName": dr["legacy_project_name"],
                "legacySampleName": dr["legacy_sample_name"],
                "legacyBatchName": dr["legacy_batch_name"],
                "pointCount": int(dr["point_count"]) if dr["point_count"] is not None else None,
                "importedAt": dr["imported_at"] or "",
                "state": state,
                "linkedSampleIds": sids,
                "ignoreInfo": ign if state == "ignored" else None,
            })

        out = {
            "rootId": root_id,
            "rootPath": root_path,
            "rootVersion": root_version,
            "scopeKey": scope_key,
            "ecItems": ec_items,
            "ecClusters": ec_clusters,
            "xrdItems": xrd_items,
            "prescreen": prescreen,
            "counts": {
                **ledger,
                "excludedUnlinkedEcCount": ledger["ecExcludedUnlinked"],
                "xrdPending": xrd_pending,
                "xrdLinked": xrd_linked,
                "xrdIgnored": xrd_ignored,
            },
        }
        if not is_legacy:
            out["scopeKeys"] = norm_scopes
            out["directKeys"] = norm_directs
        return out

    def unlinked_count(self, p: dict) -> dict:
        root_id, root_key, root_path = self._resolve_root(p.get("rootId"))
        scope_keys, direct_keys, raw_scope_key = parse_scope_params(p, fallback_field="scopeKey")
        scope_key = _norm_scope_key(raw_scope_key)
        is_legacy, norm_scopes, norm_directs = normalize_scope_selection(scope_keys, direct_keys, scope_key)

        _, _, ledger = self._compute_ec_ledger(
            root_id, root_key, root_path, scope_key,
            scope_keys=scope_keys, direct_keys=direct_keys,
            allow_disk_tier1=True,
        )

        pending_xrd_row = self.db.query_one(
            """SELECT COUNT(*) FROM datasets d
               JOIN samples s ON d.sample_id = s.id
               JOIN projects p ON s.project_id = p.id
               LEFT JOIN batches b ON d.batch_id = b.id AND b.deleted_at IS NULL
               WHERE d.deleted_at IS NULL AND s.deleted_at IS NULL AND p.deleted_at IS NULL
                 AND (d.batch_id IS NULL OR b.id IS NOT NULL)
                 AND NOT EXISTS (SELECT 1 FROM hub_xrd_links xl WHERE xl.dataset_id = d.id)
                 AND NOT EXISTS (SELECT 1 FROM hub_inbox_ignores hi WHERE hi.item_key = 'xrd:' || d.id)"""
        )
        pending_xrd = int(pending_xrd_row[0]) if pending_xrd_row else 0

        strict_valid = ledger["ecValidPending"]
        out = {
            "rootId": root_id,
            "rootPath": root_path,
            "physicalPendingEcCount": ledger["ecPhysicalPending"],
            "shaDupSkippedCount": ledger["ecShaDupSkipped"],
            "totalPendingEcCount": ledger["ecPending"],
            "noDischargePendingCount": ledger["ecNoDischargePending"],
            "deadPendingCount": ledger["ecDeadPending"],
            "snapshotDupPendingCount": ledger["ecSnapshotDupPending"],
            "snapshotDupAllPendingCount": ledger["ecSnapshotDupAllPending"],
            "strictValidPendingEcCount": strict_valid,
            "validPendingEcCount": strict_valid,
            "pendingXrdCount": pending_xrd,
            "ignoredEcCount": ledger["ecIgnored"],
            "excludedUnlinkedEcCount": ledger["ecExcludedUnlinked"],
        }
        if not is_legacy:
            out["scopeKeys"] = norm_scopes
            out["directKeys"] = norm_directs
        return out
