"""Electrochemistry folder performance overview (LAND CEX + CHI CV/EIS)."""

from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import sqlite3
import threading
import time
from collections import OrderedDict
from concurrent.futures import FIRST_COMPLETED, Future, wait
from concurrent.futures.process import BrokenProcessPool
from contextlib import ExitStack, contextmanager, nullcontext
from copy import deepcopy
from dataclasses import dataclass, field, replace
from pathlib import Path

import numpy as np

from ..database.db import Database
from ..services.data_store import sha256_of_file
from .cex_native import CYCLE_COLUMNS, RECORD_COLUMNS, REST_MODE, STEP_COLUMNS, CexError, CexFile
from .cex_pool import Candidate, CexPool, signature
from .cex_viewer import (
    DISCHARGE_MODES,
    CexViewer,
    _csv_value,
    _cycle_rate_rows,
    _step_current_ma,
    _write_table,
    pack_first_view,
    resolve_base_cycle,
    summarize_cycling_metrics,
)
from .chi import ChiData, ChiError
from .chi_workspace import ChiWorkspace
from .ec_cache import (
    Tier1CexAdapter,
    extract_cex_tier1,
    normalize_path_key,
    quick_fingerprint,
    rate_rows_from_tier1,
    schema_version,
    step_current_from_light_step,
)
from .folder_scan import is_reparse
from .folder_watch import (
    FolderWatchError,
    multi_scope_sql,
    normalize_scope_selection,
    parse_scope_params,
    watch_root_id,
)

_LOG = logging.getLogger(__name__)

OVERVIEW_ALGO_VERSION = "ec-overview-4"
OVERVIEW_CACHE_LIMIT = 512
DEFAULT_LIST_LIMIT = 200
MAX_LIST_LIMIT = 500
MAX_BATCH_IDS = 200
DEFAULT_RATE_TOLERANCE_PCT = 5.0
V50_SUM_REL_TOL = 0.05
_SUPPORTED_KINDS = ("cex", "CV", "EIS")


def _finite_float(value: object) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _safe_mean(values: list[float]) -> float | None:
    return float(np.mean(values)) if values else None


def _format_cycle_ranges(numbers: list[int]) -> str:
    """Format sorted 1-based cycle numbers compactly, e.g. [1,2,3,5] -> '1-3, 5'."""
    if not numbers:
        return ""
    ordered = sorted(set(numbers))
    parts: list[str] = []
    start = prev = ordered[0]
    for n in ordered[1:]:
        if n == prev + 1:
            prev = n
            continue
        parts.append(f"{start}" if start == prev else f"{start}-{prev}")
        start = prev = n
    parts.append(f"{start}" if start == prev else f"{start}-{prev}")
    return ", ".join(parts)


def is_clock_suspicious(start_time: object) -> bool:
    """Return True when startTime is missing or predates 2018 (e.g. reset CMOS 2012-xx-xx)."""
    if not isinstance(start_time, str):
        return True
    s = start_time.strip()
    if len(s) < 4 or not s[:4].isdigit():
        return True
    return int(s[:4]) < 2018


def compute_measured_voltage_window(file: CexFile, total: int) -> str:
    """Diagnostic-only measured voltage window string (e.g. '2.70–4.30V', '3.74–3.85V')."""
    if total <= 0:
        return ""
    dis_vs: list[float] = []
    chg_vs: list[float] = []
    dis_col = CYCLE_COLUMNS.get("dischargeEndV")
    chg_col = CYCLE_COLUMNS.get("chargeEndV")
    if dis_col is not None and chg_col is not None:
        for i in range(total):
            try:
                vd = file.value(dis_col, i)
                vc = file.value(chg_col, i)
            except (KeyError, IndexError, TypeError, AttributeError):
                dis_vs.clear()
                chg_vs.clear()
                break
            vd_f = _finite_float(vd)
            vc_f = _finite_float(vc)
            if vd_f is not None and 0.0 < vd_f < 10.0:
                dis_vs.append(vd_f)
            if vc_f is not None and 0.0 < vc_f < 10.0:
                chg_vs.append(vc_f)

    # Fallback to step startV/endV when cycle end voltages are missing (e.g. GITT pulse segments).
    if not dis_vs or not chg_vs:
        step_vs: list[float] = []
        steps = getattr(file, "steps", None)
        if isinstance(steps, list):
            for st in steps:
                if not isinstance(st, dict):
                    continue
                for k in ("startV", "endV"):
                    vf = _finite_float(st.get(k))
                    if vf is not None and 0.0 < vf < 10.0:
                        step_vs.append(vf)
        if len(step_vs) >= 2:
            v_lo = float(np.percentile(step_vs, 5))
            v_hi = float(np.percentile(step_vs, 95))
            if v_lo < v_hi:
                return f"{v_lo:.2f}–{v_hi:.2f}V"
        return ""

    v_lo = float(np.median(dis_vs))
    v_hi = float(np.median(chg_vs))
    if v_lo >= v_hi:
        all_vs = dis_vs + chg_vs
        v_lo, v_hi = min(all_vs), max(all_vs)
    if v_lo < v_hi:
        return f"{v_lo:.2f}–{v_hi:.2f}V"
    return ""


def compute_cell_health(
    summary: dict,
    terminal: str | None = None,
    *,
    max_sq_discharge: float | None = None,
    max_q_discharge: float | None = None,
) -> tuple[str, list[str]]:
    """Classify cell health per Item 17 blueprint §2.3 (with GITT anti-false-positive guard).

    Returns (healthFlag, healthReasons) where healthFlag in {"ok", "no_discharge", "dead", "warning"}.
    """
    total_cycles = int(summary.get("totalCycles") or 0)
    if total_cycles <= 0:
        return "no_discharge", ["没有循环数据"]
    if terminal == "no_discharge" or (max_q_discharge is not None and max_q_discharge <= 0):
        return "no_discharge", ["未完成放电"]

    program_type = str(summary.get("programType") or "unknown")
    mass_mg = _finite_float(summary.get("massMg"))
    has_mass = mass_mg is not None and mass_mg > 0
    first_sq = _finite_float(summary.get("firstSqDischarge"))
    end_sq = _finite_float(summary.get("endSqDischarge"))
    first_q = _finite_float(summary.get("firstQDischarge"))
    max_sq = _finite_float(max_sq_discharge)
    max_q = _finite_float(max_q_discharge)

    dead_reasons: list[str] = []
    if has_mass:
        if program_type == "gitt":
            # Guard against false-positive dead flags on GITT cells with 0 first-cycle discharge.
            if max_sq is not None and max_sq < 20.0:
                dead_reasons.append(f"GITT 全程放电比容量极低（最高 {max_sq:.1f} mAh/g）")
        else:
            if first_sq is not None and first_sq < 20.0:
                dead_reasons.append(f"首放比容量极低（{first_sq:.1f} mAh/g）")
            if program_type == "cycling" and end_sq is not None and end_sq < 1.0 and total_cycles >= 5:
                dead_reasons.append(f"中途衰减至极低容量（末圈 {end_sq:.1f} mAh/g）")
    else:
        if program_type == "gitt":
            if max_q is not None and max_q < 0.01:
                dead_reasons.append(f"GITT 全程放电容量极低（最高 {max_q:.4f} mAh）")
        else:
            if first_q is not None and first_q < 0.01:
                dead_reasons.append(f"首放容量极低（{first_q:.4f} mAh）")
    if dead_reasons:
        return "dead", dead_reasons

    warn_reasons: list[str] = []
    if not has_mass:
        warn_reasons.append("缺少活性物质质量")
    ice = _finite_float(summary.get("ice"))
    if ice is not None and (ice < 20.0 or ice > 120.0):
        warn_reasons.append(f"首效异常（{ice:.1f}%）")
    if summary.get("gittQuality") == "abnormal":
        warn_reasons.append("GITT 脉冲质量异常")
    if summary.get("leadingAnomalyCycles"):
        warn_reasons.append("存在前置异常半圈")
    if terminal == "protected_or_abnormal":
        warn_reasons.append("保护停止或异常结束")
    if warn_reasons:
        return "warning", warn_reasons

    return "ok", []


@dataclass(frozen=True)
class OverviewOptions:
    base_cycle: int | None = None
    exclude_last_cycle: bool = False
    rate_tolerance_pct: float = DEFAULT_RATE_TOLERANCE_PCT
    ref_1c_ma_g: float | None = None

    activation_limit_ma_g: float | None = None
    cutoff_cycle: int | None = None
    base_cycle_overrides: dict[str, int] = field(default_factory=dict)

    def for_file(self, rel: str) -> OverviewOptions:
        # Project only this file's effective base into the LRU key.
        return replace(self, base_cycle=self.base_cycle_overrides.get(rel, self.base_cycle), base_cycle_overrides={})

    @classmethod
    def parse(cls, raw: dict | None) -> OverviewOptions:
        if raw is None:
            return cls()
        if not isinstance(raw, dict):
            raise CexError("总览计算选项格式无效")

        def cycle_number(value: object, label: str) -> int:
            parsed = _finite_float(value)
            if parsed is None or not parsed.is_integer() or parsed < 1:
                raise CexError(f"{label}必须是正整数")
            return int(parsed)

        base = raw.get("baseCycle")
        cutoff = raw.get("cutoffCycle")
        limit = raw.get("activationLimitMaG", raw.get("activationSpecCurrentMaG"))
        activation_limit = _finite_float(limit)
        if limit not in (None, "") and (activation_limit is None or activation_limit <= 0):
            raise CexError("活化上限须为正数（mA/g）")
        overrides = raw.get("baseCycleOverrides", {})
        if not isinstance(overrides, dict) or not all(isinstance(k, str) and k for k in overrides):
            raise CexError("单行循环起始圈映射无效")

        exclude_last = raw.get("excludeLastCycle") is True

        raw_tol = raw.get("rateTolerancePct", DEFAULT_RATE_TOLERANCE_PCT)
        tol = _finite_float(raw_tol)
        if tol is None or not (0.0 < tol <= 50.0):
            raise CexError("倍率电流容差须在 0–50% 之间")

        raw_1c = raw.get("ref1cMaG")
        ref_1c: float | None = None
        if raw_1c not in (None, ""):
            parsed = _finite_float(raw_1c)
            if parsed is None or parsed < 0:
                raise CexError("1C 参考比电流须为非负数值（mA/g）")
            ref_1c = parsed if parsed > 0 else None

        return cls(
            base_cycle=cycle_number(base, "循环起始圈") if base not in (None, "") else None,
            cutoff_cycle=cycle_number(cutoff, "截止圈") if cutoff not in (None, "") else None,
            activation_limit_ma_g=activation_limit,
            base_cycle_overrides={k.replace("\\", "/"): cycle_number(v, "单行循环起始圈") for k, v in overrides.items()},
            exclude_last_cycle=exclude_last,
            rate_tolerance_pct=tol,
            ref_1c_ma_g=ref_1c,
        )

    @property
    def cache_key_part(self) -> tuple:
        return (
            self.base_cycle, self.exclude_last_cycle, self.rate_tolerance_pct, self.ref_1c_ma_g,
            self.activation_limit_ma_g, self.cutoff_cycle, tuple(sorted(self.base_cycle_overrides.items())),
        )


# ---------- V50 中值电压 & 均压 ----------


def _step_local_capacity(
    q_raw: np.ndarray,
    step_cap_native: float | None,
) -> tuple[np.ndarray, float, str | None]:
    """Normalize one discharge step's raw capacity array to start at 0 with reset handling.

    Returns (local_capacity, step_total_capacity, error_reason).
    """
    if q_raw.size < 2:
        return np.empty(0, dtype=np.float64), 0.0, "放电工步原始记录不足"

    q_start = float(q_raw[0])
    q_end = float(q_raw[-1])
    delta = q_end - q_start

    # Decide whether q_raw starts near zero (first recorded increment after reset)
    # or continues cumulatively from a previous step.
    use_absolute = False
    if (
        step_cap_native is not None
        and step_cap_native > 0
        and q_start >= 0
        and q_end > 0
        and q_start <= 0.1 * step_cap_native
        and abs(q_end - step_cap_native) < abs(delta - step_cap_native)
    ):
        use_absolute = True

    q_local = q_raw.copy() if use_absolute else (q_raw - q_start)
    total = float(q_local[-1])
    if total <= 0:
        return q_local, 0.0, "放电工步容量非正"

    # Guard against unexpected mid-step capacity drops / resets.
    drop_tol = max(1e-6, 0.01 * total)
    diffs = np.diff(q_local)
    if np.any(diffs < -drop_tol):
        return q_local, 0.0, "放电工步内部存在容量复位或倒退"

    return q_local, total, None


def _has_time_gap(t_arr: np.ndarray, left: int, right: int) -> bool:
    """Detect abnormal time jump or reversal across the interpolation bracket [left, right]."""
    if left < 0 or right >= t_arr.size:
        return False
    t0, t1 = t_arr[left], t_arr[right]
    if not (math.isfinite(t0) and math.isfinite(t1)):
        return False
    dt_pair = float(t1 - t0)
    if dt_pair < 0:
        return True
    dts = np.diff(t_arr)
    pos = dts[np.isfinite(dts) & (dts > 0)]
    if pos.size >= 3:
        typical_dt = float(np.median(pos))
        if typical_dt > 0 and dt_pair > 10.0 * typical_dt:
            return True
    return False


def compute_cycle_v50(file: CexFile, cycle_idx: int) -> tuple[float | None, str | None]:
    """Compute discharge median voltage V50 (V) strictly from raw discharge step records.

    Algorithm:
      1. Iterate `cycle_span(cycle_idx, "discharge")`, skip `REST_MODE`.
      2. Read raw `capacity`, `voltage`, `time` records per step via `step_span`.
      3. Handle per-step vs cumulative capacity origins and detect mid-step resets.
      4. Cross-check summed step capacity against cycle `qDischarge` (<= 5% tolerance).
      5. Locate the step containing 50% of cycle discharge capacity and linearly
         interpolate between adjacent raw records without crossing gaps/missing rows.
    """
    cycle_num = cycle_idx + 1
    if not 0 <= cycle_idx < file.counts["cycles"]:
        return None, f"第 {cycle_num} 圈超出循环范围"

    cycle_q = file.value(CYCLE_COLUMNS["qDischarge"], cycle_idx)
    if cycle_q is None or cycle_q <= 0:
        return None, f"第 {cycle_num} 圈放电容量缺失或非正，无法计算 V50"

    first_step, end_step = file.cycle_span(cycle_idx, "discharge")
    if first_step >= end_step:
        return None, f"第 {cycle_num} 圈无放电工步，无法计算 V50"

    cap_col = RECORD_COLUMNS["capacity"]
    volt_col = RECORD_COLUMNS["voltage"]
    time_col = RECORD_COLUMNS["time"]

    steps_data: list[tuple[int, float, float, np.ndarray, np.ndarray, np.ndarray, np.ndarray, bool]] = []
    # Each entry: (step_idx, cum_start, cum_end, q_local, v_valid, t_valid, valid_indices, used_absolute)
    cum_q = 0.0
    for step_idx in range(first_step, end_step):
        mode = file.step_mode(step_idx)
        if mode == REST_MODE:
            continue
        if mode not in DISCHARGE_MODES:
            return None, f"第 {cycle_num} 圈放电范围含非放电工步（模式 0x{mode:02X}），未计算 V50"
        rec_start, rec_end = file.step_span(step_idx)
        if rec_start >= rec_end:
            continue

        n = rec_end - rec_start
        q_raw = np.empty(n, dtype=np.float64)
        v_raw = np.empty(n, dtype=np.float64)
        t_raw = np.empty(n, dtype=np.float64)
        for offset in range(n):
            r = rec_start + offset
            qv = file.value(cap_col, r)
            vv = file.value(volt_col, r)
            tv = file.value(time_col, r)
            q_raw[offset] = np.nan if qv is None else qv
            v_raw[offset] = np.nan if vv is None else vv
            t_raw[offset] = np.nan if tv is None else tv

        valid_mask = np.isfinite(q_raw) & np.isfinite(v_raw)
        valid_indices = np.flatnonzero(valid_mask)
        if valid_indices.size < 2:
            return None, f"第 {cycle_num} 圈工步 {step_idx + 1} 有效原始记录不足，无法可靠计算 V50"

        q_valid = q_raw[valid_indices]
        v_valid = v_raw[valid_indices]
        t_valid = t_raw[valid_indices]
        step_cap_native = file.value(STEP_COLUMNS["capacity"], step_idx)
        q_local, step_total, step_err = _step_local_capacity(q_valid, step_cap_native)
        if step_err is not None:
            return None, f"第 {cycle_num} 圈工步 {step_idx + 1} {step_err}，未计算 V50"

        used_abs = bool(q_valid[0] == q_local[0] and q_valid[0] > 0)
        steps_data.append((step_idx, cum_q, cum_q + step_total, q_local, v_valid, t_valid, valid_indices, used_abs))
        cum_q += step_total

    if not steps_data or cum_q <= 0:
        return None, f"第 {cycle_num} 圈没有有效放电工步数据，无法计算 V50"

    rel_diff = abs(cum_q - cycle_q) / cycle_q
    if rel_diff > V50_SUM_REL_TOL:
        return (
            None,
            f"第 {cycle_num} 圈工步放电容量合计 ({cum_q:.4g} mAh) 与圈容量 ({cycle_q:.4g} mAh) 偏差 {rel_diff * 100:.1f}%，未计算 V50",
        )

    target = 0.5 * cycle_q
    if target > cum_q + max(1e-9, 1e-4 * cycle_q):
        return None, f"第 {cycle_num} 圈 50% 容量超出工步累计容量，未计算 V50"

    for step_idx, cum_start, cum_end, q_local, v_valid, t_valid, valid_indices, used_abs in steps_data:
        eps = max(1e-12, 1e-9 * cum_q)
        if target < cum_start - eps or target > cum_end + eps:
            continue
        local_target = max(0.0, min(target - cum_start, float(q_local[-1])))

        # If target sits before the very first positive sample in a step that started from 0
        # (no explicit q=0 record), do not extrapolate backwards across missing start.
        if used_abs and local_target < float(q_local[0]) - eps:
            return None, f"第 {cycle_num} 圈工步 {step_idx + 1} 起点缺少 0 容量记录，未外推 V50"

        pos = int(np.searchsorted(q_local, local_target, side="left"))
        if pos == 0:
            val = float(v_valid[0])
            return (val, None) if math.isfinite(val) else (None, f"第 {cycle_num} 圈 V50 电压非有限值")
        if pos >= q_local.size:
            val = float(v_valid[-1])
            return (val, None) if math.isfinite(val) else (None, f"第 {cycle_num} 圈 V50 电压非有限值")

        left, right = pos - 1, pos
        # Exact match on the right sample
        if abs(float(q_local[right]) - local_target) <= eps:
            val = float(v_valid[right])
            return (val, None) if math.isfinite(val) else (None, f"第 {cycle_num} 圈 V50 电压非有限值")
        # Exact match on the left sample
        if abs(float(q_local[left]) - local_target) <= eps:
            val = float(v_valid[left])
            return (val, None) if math.isfinite(val) else (None, f"第 {cycle_num} 圈 V50 电压非有限值")

        # Never interpolate across dropped/missing raw record indices or abnormal time gaps.
        if int(valid_indices[right]) != int(valid_indices[left]) + 1:
            return None, f"第 {cycle_num} 圈工步 {step_idx + 1} 的 V50 区间存在缺失记录，未跨间断插值"
        if _has_time_gap(t_valid, left, right):
            return None, f"第 {cycle_num} 圈工步 {step_idx + 1} 的 V50 区间存在采样时间间断，未跨间断插值"

        q0, q1 = float(q_local[left]), float(q_local[right])
        v0, v1 = float(v_valid[left]), float(v_valid[right])
        if q1 <= q0:
            val = 0.5 * (v0 + v1)
        else:
            frac = (local_target - q0) / (q1 - q0)
            val = v0 + frac * (v1 - v0)
        if not math.isfinite(val):
            return None, f"第 {cycle_num} 圈 V50 插值结果无效"
        return float(val), None

    return None, f"第 {cycle_num} 圈未定位到 50% 放电容量工步"


def compute_mean_discharge_voltage(file: CexFile, cycle_idx: int) -> float | None:
    """Mean discharge voltage (V) = eDischarge (mWh) / qDischarge (mAh)."""
    if not 0 <= cycle_idx < file.counts["cycles"]:
        return None
    e_dis = file.value(CYCLE_COLUMNS["eDischarge"], cycle_idx)
    q_dis = file.value(CYCLE_COLUMNS["qDischarge"], cycle_idx)
    if e_dis is None or q_dis is None or e_dis <= 0 or q_dis <= 0:
        return None
    val = e_dis / q_dis
    return float(val) if math.isfinite(val) else None


# ---------- 倍率性能分段 ----------


def _format_rate_key_base(
    current_ma: float,
    spec_current_ma_g: float | None,
    c_rate: float | None,
) -> str:
    if c_rate is not None:
        if 0.01 <= c_rate < 100.0:
            rounded = round(c_rate, 2)
            text = f"{rounded:.2f}".rstrip("0").rstrip(".")
        else:
            text = f"{c_rate:.2g}"
        return f"{text}C"
    if spec_current_ma_g is not None:
        if spec_current_ma_g >= 10.0 and abs(spec_current_ma_g - round(spec_current_ma_g)) < 0.05 * spec_current_ma_g:
            return f"{round(spec_current_ma_g):.0f} mA/g"
        return f"{spec_current_ma_g:.3g} mA/g"
    return f"{current_ma:.3g} mA"


def _is_mixed_or_pulse_discharge_cycle(
    file: CexFile,
    cycle_idx: int,
    tol_frac: float,
    *,
    step_current_fn=None,
) -> bool:
    """Check if a cycle's discharge steps contain mixed currents or non-CC/non-rate modes."""
    first_step, end_step = file.cycle_span(cycle_idx, "discharge")
    if first_step >= end_step:
        first_step, end_step = file.cycle_span(cycle_idx, "steps")
        in_discharge_span = False
    else:
        in_discharge_span = True

    currents: list[float] = []
    for step_idx in range(first_step, end_step):
        mode = file.step_mode(step_idx)
        if mode == REST_MODE:
            continue
        if in_discharge_span and mode not in DISCHARGE_MODES:
            return True
        if mode in DISCHARGE_MODES:
            curr = (step_current_fn or _step_current_ma)(file, step_idx)
            if curr is not None and curr > 0:
                currents.append(curr)

    if len(currents) >= 2:
        med = float(np.median(currents))
        if med > 0 and any(abs(c - med) > tol_frac * med for c in currents):
            return True
    return False


def compute_rate_stages(
    file: CexFile,
    indices: list[int],
    rate_rows: list[dict],
    options: OverviewOptions,
    *,
    step_current_fn=None,
) -> tuple[list[dict], list[int], list[str]]:
    """Segment contiguous discharge current steps preserving revisit order.

    Returns (stages, mixed_cycle_numbers, warnings).
    """
    tol_frac = options.rate_tolerance_pct / 100.0
    mass_mg = file.mass_mg if (file.mass_mg is not None and file.mass_mg > 0) else None
    has_mass = mass_mg is not None
    sq_col = CYCLE_COLUMNS["sqDischarge"]
    q_col = CYCLE_COLUMNS["qDischarge"]

    raw_stages: list[dict] = []
    mixed_cycles: list[int] = []
    current_stage: dict | None = None

    for idx in indices:
        row = rate_rows[idx]
        q_dis = row.get("qDischarge")
        i_dis = row.get("iDischarge")
        if q_dis is None or q_dis <= 0 or i_dis is None or i_dis <= 0:
            continue

        if _is_mixed_or_pulse_discharge_cycle(file, idx, tol_frac, step_current_fn=step_current_fn):
            mixed_cycles.append(idx + 1)
            if current_stage is not None:
                raw_stages.append(current_stage)
                current_stage = None
            continue

        sq_dis = file.value(sq_col, idx) if has_mass else None
        q_val = file.value(q_col, idx)
        if current_stage is not None:
            med = float(np.median(current_stage["currents"]))
            if med > 0 and abs(i_dis - med) <= tol_frac * med:
                current_stage["currents"].append(i_dis)
                current_stage["cycles"].append(idx + 1)
                if sq_dis is not None and math.isfinite(sq_dis):
                    current_stage["sq"].append(sq_dis)
                if q_val is not None and math.isfinite(q_val):
                    current_stage["q"].append(q_val)
                continue
            raw_stages.append(current_stage)

        current_stage = {
            "currents": [i_dis],
            "cycles": [idx + 1],
            "sq": [sq_dis] if (sq_dis is not None and math.isfinite(sq_dis)) else [],
            "q": [q_val] if (q_val is not None and math.isfinite(q_val)) else [],
        }

    if current_stage is not None:
        raw_stages.append(current_stage)

    warnings: list[str] = []
    if mixed_cycles:
        warnings.append(f"第 {_format_cycle_ranges(mixed_cycles)} 圈为混流或脉冲放电，已从倍率阶梯分段中单独分离")

    visit_counts: dict[str, int] = {}
    stages: list[dict] = []
    for stage_idx, st in enumerate(raw_stages, 1):
        med_ma = float(np.median(st["currents"]))
        spec_i = (1000.0 * med_ma / mass_mg) if mass_mg is not None else None
        c_rate = (spec_i / options.ref_1c_ma_g) if (spec_i is not None and options.ref_1c_ma_g) else None
        base_key = _format_rate_key_base(med_ma, spec_i, c_rate)
        visit = visit_counts.get(base_key, 0) + 1
        visit_counts[base_key] = visit
        rate_key = f"{base_key}#{visit}"
        label = f"{base_key} (回访{visit})" if visit > 1 else base_key
        sq_vals = st["sq"]
        q_vals = st["q"]
        stages.append({
            "stageIndex": stage_idx,
            "rateKey": rate_key,
            "label": label,
            "currentMa": med_ma,
            "specificCurrentMaG": spec_i,
            "cRate": c_rate,
            "startCycle": st["cycles"][0],
            "endCycle": st["cycles"][-1],
            "cycleCount": len(st["cycles"]),
            "meanDischargeSq": float(np.mean(sq_vals)) if sq_vals else None,
            "stdDischargeSq": float(np.std(sq_vals, ddof=0)) if sq_vals else None,
            "meanDischargeQ": float(np.mean(q_vals)) if q_vals else None,
        })

    return stages, mixed_cycles, warnings


# ---------- CEX 单文件性能汇总 ----------


def summarize_cex_file(
    file: CexFile,
    *,
    auto_base: int | None,
    auto_reason: str,
    options: OverviewOptions,
    session_info: dict | None = None,
    rate_rows: list[dict] | None = None,
    name: str = "",
    protocol: dict | None = None,
    v50_fn=None,
    step_current_fn=None,
    terminal_status: str | None = None,
) -> dict:
    """Summarize cycling, activation, V50, mean voltage, and rate stages for one CexFile."""
    total = file.counts["cycles"]
    mass_mg = file.mass_mg if (file.mass_mg is not None and file.mass_mg > 0) else None
    has_mass = mass_mg is not None
    warnings: list[str] = []
    proto = protocol or {}
    start_time = (session_info or {}).get("startTime", "")
    clock_suspicious = is_clock_suspicious(start_time)

    if not has_mass:
        warnings.append("活性物质质量缺失，比容量与质量电流密度无法计算，已保留绝对容量 (mAh)")

    if total <= 0:
        warnings.append("当前 CEX 文件没有循环数据")
        return {
            "channel": (session_info or {}).get("channel", ""),
            "barcode": (session_info or {}).get("barcode", ""),
            "batch": (session_info or {}).get("batch", ""),
            "startTime": start_time,
            "endTime": (session_info or {}).get("endTime", ""),
            "clockSuspicious": clock_suspicious,
            "massMg": None,
            "totalCycles": 0,
            "cutoffCycle": options.cutoff_cycle,
            "cutoffReached": False if options.cutoff_cycle else None,
            "cutoffNote": f"不足 {options.cutoff_cycle} 圈（实测 0 圈）" if options.cutoff_cycle else None,
            "excludeLastCycle": options.exclude_last_cycle,
            "lastCycleExcluded": False,
            "lastCycleMayBeRunning": False,
            "baseCycle": None,
            "autoBaseCycle": None,
            "isBaseAuto": True,
            "baseReason": "当前文件没有循环数据",
            "endCycle": None,
            "firstQCharge": None,
            "firstQDischarge": None,
            "firstSqCharge": None,
            "firstSqDischarge": None,
            "ice": None,
            "firstV50": None,
            "activationCount": 0,
            "activationRange": None,
            "activationLastDischargeSq": None,
            "activationLastDischargeQ": None,
            "activationAvgDischargeSq": None,
            "activationAvgDischargeQ": None,
            "activationAvgCe": None,
            "activationCycles": [],
            "activationCycleNumbers": [],
            "leadingAnomalyCycles": [],
            "programType": proto.get("programType", "unknown"),
            "programTypeLabel": proto.get("programTypeLabel", "待核/未分类"),
            "plannedSummary": proto.get("plannedSummary", ""),
            "plannedRateC": proto.get("plannedRateC"),
            "plannedRateLabel": proto.get("plannedRateLabel", ""),
            "plannedVoltageMinV": proto.get("plannedVoltageMinV"),
            "plannedVoltageMaxV": proto.get("plannedVoltageMaxV"),
            "voltageWindow": proto.get("voltageWindow", ""),
            "measuredVoltageWindow": "",
            "healthFlag": "no_discharge",
            "healthReasons": ["没有循环数据"],
            "protocolEvidence": proto.get("evidence", ""),
            "gittFirstPulseStep": None,
            "gittFirstPulseCycle": None,
            "gittQuality": None,
            "baseSqDischarge": None,
            "baseQDischarge": None,
            "endSqDischarge": None,
            "endQDischarge": None,
            "retention": None,
            "meanEfficiency": None,
            "ceCount": 0,
            "baseV50": None,
            "lastV50": None,
            "voltageDecayMv": None,
            "baseMeanDischargeVoltage": None,
            "lastMeanDischargeVoltage": None,
            "rateStages": [],
            "mixedCycles": [],
            "warnings": warnings,
        }

    rows = rate_rows if rate_rows is not None else _cycle_rate_rows(file)
    base_cycle, base_reason, is_base_auto = resolve_base_cycle(
        total, auto_base, auto_reason, options.base_cycle, name=name,
    )

    proto_warnings = list((protocol or {}).get("warnings") or [])
    for pw in proto_warnings:
        if pw and pw not in warnings:
            warnings.append(pw)
    leading_anomaly = [
        int(c) for c in ((protocol or {}).get("leadingAnomalyCycles") or [])
        if 1 <= int(c) <= total
    ]
    program_type = (protocol or {}).get("programType", "unknown")
    program_type_label = (protocol or {}).get("programTypeLabel", "待核/未分类")
    planned_summary = (protocol or {}).get("plannedSummary", "")
    protocol_evidence = (protocol or {}).get("evidence", "")
    gitt_first_step = (protocol or {}).get("gittFirstPulseStep")
    gitt_first_cycle = (protocol or {}).get("gittFirstPulseCycle")
    gitt_quality = (protocol or {}).get("gittQuality")

    last_excluded = options.exclude_last_cycle and total > 1
    if options.exclude_last_cycle and total == 1:
        warnings.append("文件仅有 1 圈，无法排除末圈")
    available = total - int(last_excluded)
    cutoff = options.cutoff_cycle
    cutoff_note = None
    if cutoff and base_cycle and cutoff < base_cycle:
        cutoff_note = f"截止第 {cutoff} 圈早于循环起始圈 C{base_cycle}，按实际末圈计算"
    elif cutoff:
        available = min(available, cutoff)
    indices = list(range(available))

    summary = summarize_cycling_metrics(
        file,
        indices,
        base_cycle=base_cycle,
        auto_base=auto_base,
        base_reason=base_reason,
    )
    end_cycle = summary["endCycle"]
    if cutoff and not cutoff_note and end_cycle != cutoff:
        if last_excluded and cutoff >= total:
            cutoff_note = f"排除在测末圈后不足 {cutoff} 圈（有效至 C{end_cycle or 0}）"
        elif total < cutoff:
            cutoff_note = f"不足 {cutoff} 圈（实测 {total} 圈）"
        else:
            cutoff_note = f"第 {cutoff} 圈无有效放电数据（有效至 C{end_cycle or 0}）"
    if cutoff_note:
        warnings.append(cutoff_note)
    last_may_be_running = (not last_excluded) and (end_cycle is not None) and (end_cycle == total)
    if end_cycle is not None and base_cycle is not None and end_cycle < base_cycle:
        warnings.append(f"所选范围末圈（第 {end_cycle} 圈）早于循环起始圈（第 {base_cycle} 圈），未计算循环圈容量保持率")

    # Always output first-cycle (cycle 1) metrics regardless of activation.
    q_chg_col = CYCLE_COLUMNS["qCharge"]
    q_dis_col = CYCLE_COLUMNS["qDischarge"]
    sq_chg_col = CYCLE_COLUMNS["sqCharge"]
    sq_dis_col = CYCLE_COLUMNS["sqDischarge"]
    eff_col = CYCLE_COLUMNS["efficiency"]

    first_q_chg = file.value(q_chg_col, 0)
    first_q_dis = file.value(q_dis_col, 0)
    first_sq_chg = file.value(sq_chg_col, 0) if has_mass else None
    first_sq_dis = file.value(sq_dis_col, 0) if has_mass else None
    ice = summary["ice"]

    # Activation cycles: strictly separated from leading anomalies, GITT start, and retention base.
    anomaly_set = set(leading_anomaly)
    if protocol is not None and is_base_auto:
        act_cycle_nums = sorted({
            int(c) for c in (protocol.get("activationCycles") or [])
            if 1 <= int(c) <= available and int(c) not in anomaly_set
        })
    elif base_cycle is not None and base_cycle > 1:
        act_cycle_nums = [c for c in range(1, min(base_cycle, available + 1)) if c not in anomaly_set]
    else:
        act_cycle_nums = []

    if act_cycle_nums:
        act_count = len(act_cycle_nums)
        act_range = _format_cycle_ranges(act_cycle_nums)
        act_cycles: list[dict] = []
        act_dis_sq_vals: list[float] = []
        act_dis_q_vals: list[float] = []
        act_ce_vals: list[float] = []
        for cyc_num in act_cycle_nums:
            idx = cyc_num - 1
            qc = file.value(q_chg_col, idx)
            qd = file.value(q_dis_col, idx)
            sqc = file.value(sq_chg_col, idx) if has_mass else None
            sqd = file.value(sq_dis_col, idx) if has_mass else None
            ce = file.value(eff_col, idx)
            i_ma = rows[idx].get("iDischarge") if idx < len(rows) else None
            spec_i = (1000.0 * i_ma / mass_mg) if (i_ma is not None and mass_mg is not None) else None
            act_cycles.append({
                "cycle": cyc_num,
                "qCharge": qc,
                "qDischarge": qd,
                "sqCharge": sqc,
                "sqDischarge": sqd,
                "ce": ce,
                "specificCurrentMaG": spec_i,
                "currentMa": i_ma,
            })
            if sqd is not None and math.isfinite(sqd) and sqd > 0:
                act_dis_sq_vals.append(sqd)
            if qd is not None and math.isfinite(qd) and qd > 0:
                act_dis_q_vals.append(qd)
            if ce is not None and math.isfinite(ce) and 0 < ce <= 200:
                act_ce_vals.append(ce)
        last_act = act_cycles[-1]
        act_last_sq = last_act["sqDischarge"]
        act_last_q = last_act["qDischarge"]
        act_avg_sq = _safe_mean(act_dis_sq_vals)
        act_avg_q = _safe_mean(act_dis_q_vals)
        act_avg_ce = _safe_mean(act_ce_vals)
    else:
        act_count = 0
        act_range = None
        act_last_sq = None
        act_last_q = None
        act_avg_sq = None
        act_avg_q = None
        act_avg_ce = None
        act_cycles = []

    # V50 median discharge voltage (first, base, last) — cache per cycle index to avoid duplicate reads.
    v50_cache: dict[int, tuple[float | None, str | None]] = {}

    def _get_v50(cycle_num: int | None) -> float | None:
        if cycle_num is None or not 1 <= cycle_num <= total:
            return None
        c_idx = cycle_num - 1
        if c_idx not in v50_cache:
            v50_cache[c_idx] = (v50_fn or compute_cycle_v50)(file, c_idx)
            err = v50_cache[c_idx][1]
            if err:
                warnings.append(err)
        return v50_cache[c_idx][0]

    first_v50 = _get_v50(1)
    base_v50 = _get_v50(base_cycle)
    last_v50 = _get_v50(end_cycle)
    voltage_decay_mv = (
        float((base_v50 - last_v50) * 1000.0)
        if (base_cycle is not None and base_v50 is not None and last_v50 is not None and end_cycle is not None and end_cycle >= base_cycle)
        else None
    )

    base_mean_v = (
        compute_mean_discharge_voltage(file, base_cycle - 1) if base_cycle is not None else None
    )
    last_mean_v = (
        compute_mean_discharge_voltage(file, end_cycle - 1) if end_cycle is not None else None
    )

    rate_stages, mixed_cycles, rate_warnings = compute_rate_stages(
        file, indices, rows, options, step_current_fn=step_current_fn,
    )
    warnings.extend(rate_warnings)

    measured_voltage_window = compute_measured_voltage_window(file, total)
    q_dis_all = [
        v for i in range(total) if (v := _finite_float(file.value(q_dis_col, i))) is not None
    ]
    max_q_dis = max(q_dis_all) if q_dis_all else 0.0
    if has_mass:
        sq_dis_all = [
            v for i in range(total) if (v := _finite_float(file.value(sq_dis_col, i))) is not None
        ]
        max_sq_dis = max(sq_dis_all) if sq_dis_all else 0.0
    else:
        max_sq_dis = None

    effective_terminal = terminal_status
    if effective_terminal is None and max_q_dis <= 0:
        effective_terminal = "no_discharge"

    info = session_info or {}
    out = {
        "channel": info.get("channel", ""),
        "barcode": info.get("barcode", ""),
        "batch": info.get("batch", ""),
        "startTime": start_time,
        "endTime": info.get("endTime", ""),
        "clockSuspicious": clock_suspicious,
        "massMg": mass_mg,
        "totalCycles": total,
        "cutoffCycle": cutoff,
        "cutoffReached": cutoff_note is None if cutoff else None,
        "cutoffNote": cutoff_note,
        "excludeLastCycle": options.exclude_last_cycle,
        "lastCycleExcluded": last_excluded,
        "lastCycleMayBeRunning": last_may_be_running,
        "baseCycle": summary["baseCycle"],
        "autoBaseCycle": summary["autoBaseCycle"],
        "isBaseAuto": is_base_auto,
        "baseReason": summary["baseReason"],
        "endCycle": end_cycle,
        "firstQCharge": first_q_chg,
        "firstQDischarge": first_q_dis,
        "firstSqCharge": first_sq_chg,
        "firstSqDischarge": first_sq_dis,
        "ice": ice,
        "firstV50": first_v50,
        "activationCount": act_count,
        "activationRange": act_range,
        "activationLastDischargeSq": act_last_sq,
        "activationLastDischargeQ": act_last_q,
        "activationAvgDischargeSq": act_avg_sq,
        "activationAvgDischargeQ": act_avg_q,
        "activationAvgCe": act_avg_ce,
        "activationCycles": act_cycles,
        "activationCycleNumbers": act_cycle_nums,
        "leadingAnomalyCycles": leading_anomaly,
        "programType": program_type,
        "programTypeLabel": program_type_label,
        "plannedSummary": planned_summary,
        "plannedRateC": proto.get("plannedRateC"),
        "plannedRateLabel": proto.get("plannedRateLabel", ""),
        "plannedVoltageMinV": proto.get("plannedVoltageMinV"),
        "plannedVoltageMaxV": proto.get("plannedVoltageMaxV"),
        "voltageWindow": proto.get("voltageWindow", ""),
        "measuredVoltageWindow": measured_voltage_window,
        "protocolEvidence": protocol_evidence,
        "gittFirstPulseStep": gitt_first_step,
        "gittFirstPulseCycle": gitt_first_cycle,
        "gittQuality": gitt_quality,
        "baseSqDischarge": summary["baseSqDischarge"] if has_mass else None,
        "baseQDischarge": summary["baseQDischarge"],
        "endSqDischarge": summary["endSqDischarge"] if has_mass else None,
        "endQDischarge": summary["endQDischarge"],
        "retention": summary["retention"],
        "meanEfficiency": summary["meanEfficiency"],
        "ceCount": summary["ceCount"],
        "baseV50": base_v50,
        "lastV50": last_v50,
        "voltageDecayMv": voltage_decay_mv,
        "baseMeanDischargeVoltage": base_mean_v,
        "lastMeanDischargeVoltage": last_mean_v,
        "rateStages": rate_stages,
        "mixedCycles": mixed_cycles,
        "warnings": warnings,
    }
    health_flag, health_reasons = compute_cell_health(
        out,
        effective_terminal,
        max_sq_discharge=max_sq_dis,
        max_q_discharge=max_q_dis,
    )
    out["healthFlag"] = health_flag
    out["healthReasons"] = health_reasons
    return out


# ---------- CHI CV / EIS 汇总 ----------


def summarize_chi_data(data: ChiData) -> dict:
    """Summarize parsed CHI CV or EIS data without modifying session state or auto-fitting."""
    warnings = list(data.warnings)
    instrument = data.metadata.get("instrument")
    raw_date = data.metadata.get("date")
    point_count = len(data.points)

    if data.kind == "CV":
        potentials = data.points[:, 0]
        currents_ma = data.points[:, 1] * 1000.0
        max_idx = int(np.argmax(currents_ma))
        min_idx = int(np.argmin(currents_ma))
        planned = data.metadata.get("plannedSegments")
        seg_extrema: list[dict] = []
        for idx, seg in enumerate(data.segments, 1):
            s_start, s_end = int(seg["start"]), int(seg["end"])
            if s_end <= s_start:
                continue
            seg_v = potentials[s_start:s_end]
            seg_i = currents_ma[s_start:s_end]
            s_max = int(np.argmax(seg_i))
            s_min = int(np.argmin(seg_i))
            seg_extrema.append({
                "segment": idx,
                "direction": int(seg["direction"]),
                "start": s_start,
                "end": s_end,
                "maxCurrentMa": float(seg_i[s_max]),
                "maxCurrentPotentialV": float(seg_v[s_max]),
                "minCurrentMa": float(seg_i[s_min]),
                "minCurrentPotentialV": float(seg_v[s_min]),
            })
        return {
            "pointCount": point_count,
            "potentialMinV": float(np.min(potentials)),
            "potentialMaxV": float(np.max(potentials)),
            "scanRateVs": _finite_float(data.metadata.get("scanRate")),
            "measuredSegments": len(data.segments),
            "plannedSegments": int(planned) if _finite_float(planned) is not None else None,
            "maxCurrentMa": float(currents_ma[max_idx]),
            "maxCurrentPotentialV": float(potentials[max_idx]),
            "minCurrentMa": float(currents_ma[min_idx]),
            "minCurrentPotentialV": float(potentials[min_idx]),
            "segmentExtrema": seg_extrema,
            "instrument": instrument,
            "rawDate": raw_date,
            "warnings": warnings,
        }

    # EIS
    freqs = data.points[:, 0]
    z_real = data.points[:, 1]
    z_imag = data.points[:, 2]
    z_mag = data.points[:, 3]
    phase = data.points[:, 4]
    hi_idx = int(np.argmax(freqs))
    lo_idx = int(np.argmin(freqs))
    neg_idx = int(np.argmin(z_imag))
    return {
        "pointCount": point_count,
        "freqMinHz": float(np.min(freqs)),
        "freqMaxHz": float(np.max(freqs)),
        "highFreqZRealOhm": float(z_real[hi_idx]),
        "lowFreqZMagOhm": float(z_mag[lo_idx]),
        "maxNegZImagOhm": float(-z_imag[neg_idx]),
        "maxNegZImagFreqHz": float(freqs[neg_idx]),
        "phaseMinDeg": float(np.min(phase)),
        "phaseMaxDeg": float(np.max(phase)),
        "zMagMinOhm": float(np.min(z_mag)),
        "zMagMaxOhm": float(np.max(z_mag)),
        "instrument": instrument,
        "rawDate": raw_date,
        "warnings": warnings,
        "fitModel": None,
        "fitCircuit": None,
        "fitSource": None,
        "fitRsOhm": None,
        "fitR1Ohm": None,
        "fitR2Ohm": None,
        "fitRelRmse": None,
        "fitAmbiguous": False,
        "fitWarnings": [],
    }


def _extract_fit_param(fit: dict, name: str) -> float | None:
    for param in fit.get("parameters") or []:
        if param.get("name") == name:
            return _finite_float(param.get("value"))
    return None


def resolve_eis_fit(chi: ChiWorkspace, digest: str) -> tuple[dict, str | None]:
    """Attach active-session or unique archived EIS fit by SHA-256 digest.

    Never auto-fits and never mis-associates when multiple fits conflict.
    Returns (fit_fields_dict, optional_warning).
    """
    empty = {
        "fitModel": None,
        "fitCircuit": None,
        "fitSource": None,
        "fitRsOhm": None,
        "fitR1Ohm": None,
        "fitR2Ohm": None,
        "fitRelRmse": None,
        "fitAmbiguous": False,
        "fitWarnings": [],
    }

    def _fields(fit: dict, source: str) -> dict:
        return {
            "fitModel": fit.get("model"),
            "fitCircuit": fit.get("circuit"),
            "fitSource": source,
            "fitRsOhm": _extract_fit_param(fit, "Rₛ"),
            "fitR1Ohm": _extract_fit_param(fit, "R₁"),
            "fitR2Ohm": _extract_fit_param(fit, "R₂"),
            "fitRelRmse": _finite_float(fit.get("relativeRmse")),
            "fitAmbiguous": False,
            "fitWarnings": list(fit.get("warnings") or []),
        }

    # 1. Active session documents matching this digest.
    session_fits: list[dict] = []
    for doc in chi.documents.values():
        if doc.digest == digest and doc.data.kind == "EIS" and isinstance(doc.fit, dict):
            session_fits.append(doc.fit)
    if session_fits:
        # Treat identical fits as a single consistent fit; refuse ambiguous conflicting fits.
        canonical = {
            json.dumps(
                {k: f.get(k) for k in ("model", "range", "relativeRmse", "parameters")},
                sort_keys=True,
                ensure_ascii=False,
            )
            for f in session_fits
        }
        if len(canonical) > 1:
            return {**empty, "fitAmbiguous": True}, "当前打开的同摘要 EIS 文档存在多个不同拟合结果，未自动关联"
        return _fields(session_fits[0], "session"), None

    # 2. Unique valid archived record in chi_datasets.
    archived = chi.archived_by_hash(digest)
    if len(archived) > 1:
        return {**empty, "fitAmbiguous": True}, "库中存在多条同摘要归档记录，未自动关联 EIS 拟合结果"
    if len(archived) == 1 and archived[0].get("fit_json"):
        try:
            parsed = json.loads(archived[0]["fit_json"])
        except (TypeError, json.JSONDecodeError):
            return empty, "归档的 EIS 拟合记录无法解析，已忽略"
        if isinstance(parsed, dict):
            return _fields(parsed, "archive"), None
    return empty, None


# ---------- 导出辅助 ----------


def export_overview_table(target: Path, fmt: str, columns: object, rows: object) -> dict:
    """Validate and export overview table as streaming XLSX or UTF-8 BOM CSV."""
    suffix = fmt.strip().lower()
    if suffix not in ("xlsx", "csv"):
        raise CexError("导出格式须为 xlsx 或 csv")
    if target.suffix.lower() != f".{suffix}":
        raise CexError("保存文件的扩展名与导出格式不一致")
    if not isinstance(columns, list) or not columns or not all(isinstance(c, str) for c in columns):
        raise CexError("导出列名列表无效")
    if not isinstance(rows, list):
        raise CexError("导出行数据无效")

    ncols = len(columns)
    sanitized_rows: list[list] = []
    for row in rows:
        if not isinstance(row, list) or len(row) != ncols:
            raise CexError("导出行列数量不一致")
        out_row = []
        for value in row:
            if value is None or isinstance(value, (bool, int)):
                out_row.append(value)
            elif isinstance(value, float):
                out_row.append(value if math.isfinite(value) else None)
            elif isinstance(value, str):
                out_row.append(_csv_value(value))
            else:
                raise CexError("导出单元格仅支持文本、数值、布尔或空值")
        sanitized_rows.append(out_row)

    safe_headers = [_csv_value(col) for col in columns]
    try:
        written = _write_table(target, suffix, safe_headers, sanitized_rows)
    except OSError as exc:
        raise CexError(f"无法保存总览导出文件：{exc}") from exc
    return {"path": str(target), "rows": written}


# ---------- 服务封装（LRU 缓存 + DLL 句柄安全）----------


def _watch_fields(row) -> dict:
    seen = row["seen_digest"]
    return {
        "changeKind": "new" if not seen else "seen" if seen == row["digest"] else "updated",
        "seenRevision": row["seen_version"],
        "firstSeenAt": row["first_seen_at"],
    }


@contextmanager
def _read_snapshot(db):
    """Consistent read-only SQLite snapshot without acquiring a write lock."""
    conn = db._conn()
    if conn.in_transaction:
        yield
        return
    conn.execute("BEGIN")
    try:
        yield
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    else:
        if conn.in_transaction:
            conn.execute("COMMIT")


def _terminal(data: dict) -> str:
    # Full-file absolute capacity, independent of mass, cutoff and selected baseline.
    cycles = data.get("cycles") or {}
    if not any((q or 0) > 0 for q in (cycles.get("qDischarge") or [])):
        return "no_discharge"
    for event in reversed(data.get("testEvents") or []):
        kind = event.get("category")
        if kind == "complete":
            return "completed"
        if kind == "user_stop":
            return "user_stopped"
        if kind in {"voltage_protect", "safety_protect", "pc_protect", "abnormal_exit", "cv_inherit_fail"}:
            return "protected_or_abnormal"
        if kind == "abnormal_end":
            # Code 1 explicitly means either interrupted OR still acquiring. 1028 is a stop.
            return "protected_or_abnormal" if event.get("code") == 1028 else "unknown"
        if kind in {"start", "restart_info", "channel_recover"}:
            break
    return "unknown"


@dataclass
class _PendingCache:
    candidates: dict[Path, Candidate] = field(default_factory=dict)
    extracted: dict[str, tuple[dict, bytes | None]] = field(default_factory=dict)
    errors: dict[Path, str] = field(default_factory=dict)
    displays: dict[str, bytes] = field(default_factory=dict)
    indices: list[tuple] = field(default_factory=list)
    contents: list[tuple] = field(default_factory=list)
    paths: set[str] = field(default_factory=set)
    hits: set[tuple] = field(default_factory=set)
    from_disk: set[tuple] = field(default_factory=set)
    v50_updates: dict[str, list[tuple]] = field(default_factory=dict)

    def touch(self, path: str, digest: str, kind: str, version: int) -> None:
        self.paths.add(path)
        self.hits.add((digest, kind, version))


class ElectrochemOverview:
    def __init__(self, db: Database, cex: CexViewer, chi: ChiWorkspace):
        self.db = db
        self.cex = cex
        self.disk_cache = cex.disk_cache
        self._cex_lock = threading.Lock()  # Only the command thread accesses native viewer handles.
        self.pool = CexPool(cex.directory)
        self._prewarm_lock = threading.Lock()
        self._cancel = threading.Event()
        self._threads: set[threading.Thread] = set()
        self.chi = chi
        self._cache: OrderedDict[tuple, dict] = OrderedDict()

    def clear_cache(self) -> None:
        self._cache.clear()

    def _hint(self, source: Path, row=None) -> str:
        try:
            st = source.stat()
            fp = quick_fingerprint(source, st)
            idx = self.disk_cache.lookup_index(normalize_path_key(source), st.st_size, st.st_mtime_ns, fp)
            if not idx and row and (row["digest"], row["kind"]) in self.cex.tier1_cache and any(
                doc.source == source and doc.digest == row["digest"] and doc.quick_fp == fp
                and doc.stamp == (st.st_size, st.st_mtime_ns) for doc in self.cex.documents.values()
            ):
                return "memory"
        except OSError:
            return "none"
        if not idx:
            return "none"
        digest, kind = idx["content_sha256"], idx["kind"]
        if row and (row["kind"] != kind or (row["size"] == st.st_size and row["mtime_ns"] == st.st_mtime_ns
                                              and row["digest"] != digest)):
            return "none"
        if (digest, kind) in self.cex.tier1_cache:
            return "memory"
        return "disk" if self.disk_cache.has_tier1(digest, kind) else "none"

    def list_folders(self, p: dict) -> dict:
        """Return the full monitored directory tree with direct/subtree cex/CV/EIS counts."""
        raw_root_id = p.get("rootId")
        if raw_root_id is None or raw_root_id == "":
            root = self.db.query_one(
                "SELECT id, path, version FROM ec_watch_roots WHERE active = 1 ORDER BY id ASC LIMIT 1"
            )
            if root is None:
                raise FolderWatchError("尚未选择跟踪文件夹")
        else:
            if isinstance(raw_root_id, str) and raw_root_id.strip().isdigit():
                raw_root_id = int(raw_root_id.strip())
            if type(raw_root_id) is not int or raw_root_id <= 0:
                raise FolderWatchError("缺少有效的跟踪文件夹 ID")
            root = self.db.query_one(
                "SELECT id, path, version FROM ec_watch_roots WHERE id = ?",
                (raw_root_id,),
            )
            if root is None:
                raise FolderWatchError("跟踪文件夹不存在")

        root_id = int(root["id"])
        root_path_str = str(root["path"])
        root_name = Path(root_path_str).name or root_path_str

        def _empty_counts() -> dict[str, int]:
            return {"total": 0, "cex": 0, "cv": 0, "eis": 0}

        def _inc(bucket: dict[str, int], kind_field: str) -> None:
            bucket["total"] += 1
            bucket[kind_field] += 1

        def _ensure_node(dir_key: str, rel_dir: str) -> dict:
            node = folders_by_key.get(dir_key)
            if node is None:
                parent_key = dir_key.rpartition("/")[0]
                name = rel_dir.rpartition("/")[2] if rel_dir else dir_key.rpartition("/")[2]
                node = {
                    "key": dir_key,
                    "name": name,
                    "parent": parent_key,
                    "depth": dir_key.count("/") + 1,
                    "directCounts": _empty_counts(),
                    "subtreeCounts": _empty_counts(),
                }
                folders_by_key[dir_key] = node
            return node

        folders_by_key: dict[str, dict] = {}
        dir_rows = self.db.query_all(
            "SELECT key, parent, path FROM ec_watch_dirs WHERE root_id = ?",
            (root_id,),
        )
        for drow in dir_rows:
            d_key = str(drow["key"] or "")
            if not d_key:
                continue
            d_path = str(drow["path"] or d_key)
            _ensure_node(d_key, d_path)
            # Defensively ensure missing intermediate ancestors exist.
            cur_key, cur_rel = d_key, d_path
            while "/" in cur_key:
                cur_key = cur_key.rpartition("/")[0]
                cur_rel = cur_rel.rpartition("/")[0]
                _ensure_node(cur_key, cur_rel)

        kind_map = {"cex": "cex", "CV": "cv", "EIS": "eis"}
        root_direct = _empty_counts()
        total_counts = _empty_counts()

        file_rows = self.db.query_all(
            """SELECT key, parent, path, kind FROM ec_watch_files
               WHERE root_id = ? AND key IS NOT NULL AND kind IN ('cex', 'CV', 'EIS')""",
            (root_id,),
        )
        for frow in file_rows:
            kind_field = kind_map.get(str(frow["kind"]))
            if kind_field is None:
                continue
            _inc(total_counts, kind_field)
            f_key = str(frow["key"] or "")
            parent_key = str(frow["parent"] if frow["parent"] is not None else f_key.rpartition("/")[0])
            if not parent_key:
                _inc(root_direct, kind_field)
                continue
            rel_dir = str(frow["path"] or "").rpartition("/")[0]
            cur_key = parent_key
            cur_rel = rel_dir
            is_direct = True
            while cur_key:
                node = _ensure_node(cur_key, cur_rel)
                _inc(node["subtreeCounts"], kind_field)
                if is_direct:
                    _inc(node["directCounts"], kind_field)
                    is_direct = False
                if "/" not in cur_key:
                    break
                cur_key = cur_key.rpartition("/")[0]
                cur_rel = cur_rel.rpartition("/")[0]

        folders = sorted(folders_by_key.values(), key=lambda item: (item["depth"], item["key"].lower()))
        return {
            "rootId": root_id,
            "rootName": root_name,
            "version": int(root["version"]),
            "rootDirectCounts": root_direct,
            "totalCounts": total_counts,
            "folders": folders,
        }

    def _watch_root(self, p: dict):
        root_id = watch_root_id(p.get("rootId"))
        root = self.db.query_one(
            "SELECT id, path, path_key, version, seen_revision FROM ec_watch_roots WHERE id = ?", (root_id,)
        )
        if root is None:
            raise FolderWatchError("跟踪文件夹不存在")
        return root

    def _unread_counts(self, root, scopes, directs, key, *, split: bool = False) -> dict:
        # Reuse only the SQLite resolvers, never hub.load (migration) or inbox (summaries).
        from .hub_store import HubStore

        hub = HubStore(self.db)
        rid, rk = root["id"], root["path_key"]
        bindings, _, files = hub._resolve_ec_bindings(
            rid, rk, scope_key=key, scope_keys=scopes, direct_keys=directs,
        )
        excluded = hub._resolve_excluded_by_file_id(
            rid, rk, files, key, scope_keys=scopes, direct_keys=directs,
        )
        new = updated = inactive = 0
        pending_new = linked_new = linked_updated = 0
        for row in files:
            seen = row["seen_digest"]
            if seen and seen == row["digest"]:
                continue
            is_updated = bool(seen)
            if is_updated:
                updated += 1
            else:
                new += 1
            binding = bindings.get(str(row["id"]), {})
            is_ignored_unlinked = bool(binding.get("ignored")) and binding.get("sampleId") is None
            is_excluded = row["id"] in excluded
            if is_excluded or is_ignored_unlinked:
                inactive += 1
            is_linked = binding.get("sampleId") is not None
            # 已剔除（剔除站废电池）不计入「已归档变化」；已忽略/已剔除的未链接项也不计入「未归类新数据」，
            # 与 hub.inbox_load 的 pending 集合严格一致（待归类集合只剩真正的 pending）。
            if is_excluded:
                continue
            if is_updated:
                if is_linked:
                    linked_updated += 1
            elif is_linked:
                linked_new += 1
            elif not is_ignored_unlinked:
                pending_new += 1
        counts = {"total": new + updated, "newCount": new, "updatedCount": updated,
                  "excludedOrIgnoredCount": inactive}
        if split:
            counts.update({
                "pendingNewCount": pending_new,
                "linkedNewCount": linked_new,
                "linkedUpdatedCount": linked_updated,
            })
        return counts

    def unread_summary(self, p: dict) -> dict:
        scopes, directs, key = parse_scope_params(p, fallback_field="scopeKey", alt_fallback_field="key")
        with _read_snapshot(self.db):
            root = self._watch_root(p)
            counts = self._unread_counts(root, scopes, directs, key, split=True)
        return {"rootId": root["id"], "version": root["version"], "seenRevision": root["seen_revision"],
                **counts, "activeCount": counts["total"] - counts["excludedOrIgnoredCount"]}

    def list_files(self, p: dict) -> dict:
        with _read_snapshot(self.db):
            return self._list_files(p)

    def _list_files(self, p: dict) -> dict:
        root = self._watch_root(p)
        root_id = root["id"]
        root_path = Path(root["path"])

        scope_keys, direct_keys, key = parse_scope_params(
            p, fallback_field="key", alt_fallback_field="scopeKey",
        )
        is_legacy, norm_scopes, norm_directs = normalize_scope_selection(scope_keys, direct_keys, key)

        cursor_raw = p.get("cursor", 0)
        if cursor_raw is None:
            cursor = 0
        elif type(cursor_raw) is not int or cursor_raw < 0:
            raise FolderWatchError("分页游标无效")
        else:
            cursor = cursor_raw

        limit_raw = p.get("limit", DEFAULT_LIST_LIMIT)
        if type(limit_raw) is not int or not (1 <= limit_raw <= MAX_LIST_LIMIT):
            raise FolderWatchError(f"每页数量须在 1–{MAX_LIST_LIMIT} 之间")

        req_version = p.get("version")
        if req_version is not None and type(req_version) is not int:
            raise FolderWatchError("快照版本参数无效")
        if cursor > 0 and req_version is not None and req_version != root["version"]:
            raise FolderWatchError("目录快照已更新，请重新刷新总览列表")

        scope_sql, scope_args = multi_scope_sql(
            scope_keys, direct_keys, fallback_key=key, key_col="key", parent_col="parent",
        )
        where_sql = f"root_id = ? AND kind IN ('cex', 'CV', 'EIS') AND {scope_sql}"
        params = (root_id, *scope_args)

        change = p.get("changeFilter")
        if change == "new":
            where_sql += " AND coalesce(seen_digest, '') = ''"
        elif change == "updated":
            where_sql += " AND seen_digest <> '' AND seen_digest <> digest"
        elif change == "new_or_updated":
            where_sql += " AND (coalesce(seen_digest, '') = '' OR seen_digest <> digest)"
        elif change is not None:
            raise FolderWatchError("文件变动筛选条件无效")
        total = int(self.db.query_one(f"SELECT count(*) FROM ec_watch_files WHERE {where_sql}", params)[0])
        rows = self.db.query_all(
            f"""SELECT id, path, kind, digest, size, mtime_ns, seen_digest, seen_version, first_seen_at
                FROM ec_watch_files
                WHERE {where_sql}
                ORDER BY path COLLATE NOCASE, id
                LIMIT ? OFFSET ?""",
            (*params, limit_raw, cursor),
        )
        items = []
        for row in rows:
            rel = row["path"]
            folder_path, _, file_name = rel.rpartition("/")
            items.append({
                "fileId": row["id"],
                "path": str(root_path / rel),
                "relativePath": rel,
                "folderPath": folder_path,
                "fileName": file_name,
                "kind": row["kind"],
                "digest": row["digest"],
                "size": row["size"],
                "mtimeNs": row["mtime_ns"],
                **_watch_fields(row),
                "cacheHint": self._hint(root_path / rel, row),
            })
        next_cursor = cursor + len(items)
        out = {
            "version": root["version"],
            "rootId": root_id,
            "scopeKey": key,
            "seenRevision": root["seen_revision"],
            "unreadCounts": self._unread_counts(root, scope_keys, direct_keys, key),
            "total": total,
            "items": items,
            "rows": items,
            "next": next_cursor if next_cursor < total else None,
        }
        if not is_legacy:
            out["scopeKeys"] = norm_scopes
            out["directKeys"] = norm_directs
        return out

    def _cache_get(self, key: tuple) -> dict | None:
        hit = self._cache.get(key)
        if hit is not None:
            self._cache.move_to_end(key)
            return deepcopy(hit)
        return None

    def _cache_put(self, key: tuple, value: dict) -> None:
        self._cache[key] = deepcopy(value)
        self._cache.move_to_end(key)
        while len(self._cache) > OVERVIEW_CACHE_LIMIT:
            self._cache.popitem(last=False)

    def cancel_prewarm(self) -> None:
        with self._prewarm_lock:
            self._cancel.set()

    def close(self) -> None:
        self.cancel_prewarm()
        with self._prewarm_lock:
            threads = list(self._threads)
        for thread in threads:
            thread.join()
        self.pool.close()
        self.clear_cache()

    def prewarm(self, p: dict) -> dict:
        self.cancel_prewarm()
        result = {"started": False, "queued": 0, "alreadyCached": 0}
        if p.get("cancel") is True:
            return {**result, "cancelled": True}
        paths = p.get("paths")
        if paths is not None and (not isinstance(paths, list) or not all(isinstance(x, str) for x in paths)):
            raise FolderWatchError("预热文件列表无效")
        if any(not isinstance(p.get(k, ""), str) for k in ("rootPath", "folder")):
            raise FolderWatchError("预热目录无效")
        root = Path(p["rootPath"]).resolve() if p.get("rootPath") else None
        folder = ((root or Path()) / p["folder"]).resolve() if p.get("folder") else root
        if root and not folder.is_relative_to(root):
            raise FolderWatchError("预热目录不在选定的文件夹内")
        if paths is None:
            if not folder or folder == Path(folder.anchor) or not folder.is_dir():
                return result
            # Prefer the existing snapshot. An explicit selection can precede the first scan.
            snapshot = self.db.query_one("SELECT id, path, version FROM ec_watch_roots WHERE active=1")
            if snapshot and snapshot["version"] and folder.is_relative_to(Path(snapshot["path"])):
                paths = [str(Path(snapshot["path"]) / r["path"]) for r in self.db.query_all(
                    "SELECT path FROM ec_watch_files WHERE root_id=? AND key IS NOT NULL AND kind='cex'",
                    (snapshot["id"],),
                )]
            else:
                paths = []
                for directory, dirs, files in os.walk(folder):
                    dirs[:] = [name for name in dirs if not is_reparse((Path(directory) / name).lstat())]
                    paths.extend(str(Path(directory) / name) for name in files if name.lower().endswith(".cex"))
        todo = {}
        cached = 0
        for raw in dict.fromkeys(paths):
            if not raw.lower().endswith(".cex"):
                continue
            try:
                path = Path(raw)
                if not path.is_absolute():
                    if not folder:
                        continue
                    path = folder / path
                if is_reparse(path.lstat()) or not path.is_file():
                    continue
                path = path.resolve()
                if folder and not path.is_relative_to(folder):
                    continue
                if self._hint(path) != "none":
                    cached += 1
                else:
                    todo[path] = path.stat().st_size
            except OSError:
                continue
        result["alreadyCached"] = cached
        if not todo:
            return result
        dll, _ = self.cex.resolve_dll()
        if dll is None:
            return result
        with self._prewarm_lock:
            self._cancel.set()
            self._cancel = threading.Event()
            thread = threading.Thread(target=self._warm, args=(sorted(todo, key=todo.get), dll, self._cancel),
                                      name="cex-prewarm", daemon=True)
            self._threads.add(thread)
            thread.start()
        return {**result, "started": True, "queued": len(todo)}

    def _warm(self, paths: list[Path], dll: Path, cancel: threading.Event) -> None:
        # Never share viewer handles or mutable LRUs with the command thread. Native
        # calls already in progress finish on private copies; only queue bounded work.
        pending: dict[Future, list[Candidate]] = {}
        in_flight: dict[str, Future] = {}
        todo = iter(paths)
        try:
            while not cancel.is_set():
                if not self.pool.available.wait(0.1):
                    continue
                while len(pending) < self.pool.background and self.pool.available.is_set() and not cancel.is_set():
                    path = next(todo, None)
                    if path is None:
                        break
                    try:
                        candidate = Candidate.read(path)
                        while not self.pool.available.wait(0.1):
                            if cancel.is_set():
                                return
                        with self._prewarm_lock:
                            if cancel.is_set():
                                return
                            if self.disk_cache.has_tier1(candidate.digest, "cex"):
                                candidate.validate()
                                self.disk_cache.put_batch([candidate.index], [])
                                continue
                            if candidate.digest not in in_flight:
                                in_flight[candidate.digest] = self.pool.submit(candidate, dll)
                            pending.setdefault(in_flight[candidate.digest], []).append(candidate)
                    except (OSError, CexError):
                        continue
                if not pending:
                    if self.pool.available.is_set():
                        break
                    continue
                done, _ = wait(pending, timeout=0.1, return_when=FIRST_COMPLETED)
                if not done or not self.pool.available.is_set():
                    continue
                batch = _PendingCache()
                for future in done:
                    candidates = pending.pop(future)
                    digest = candidates[0].digest
                    in_flight.pop(digest)
                    try:
                        data, display = future.result()
                    except Exception:
                        _LOG.warning("CEX prewarm extraction failed", exc_info=True)
                        continue
                    before = len(batch.indices)
                    for item in candidates:
                        try:
                            item.validate()
                        except (CexError, OSError):
                            continue
                        batch.indices.append(item.index)
                    if len(batch.indices) > before and not self.disk_cache.has_tier1(digest, "cex"):
                        batch.contents.append((digest, "cex", schema_version("cex"), data))
                        if display:
                            batch.displays[digest] = display
                summaries = self._summaries_for_contents(batch.contents)
                with self._prewarm_lock:
                    if not cancel.is_set():
                        self.disk_cache.put_batch(
                            batch.indices,
                            batch.contents,
                            displays=batch.displays,
                            summaries=summaries,
                        )
        except Exception:
            _LOG.warning("CEX prewarm stopped", exc_info=True)
        finally:
            self.disk_cache.release_thread()
            with self._prewarm_lock:
                self._threads.discard(threading.current_thread())

    def _prepare_batch(self, paths: list[Path], batch: _PendingCache) -> None:
        if len(paths) <= 2 or self.pool.workers == 1:
            return
        cold = {}
        for path in paths:
            try:
                item = Candidate.read(path)
                batch.candidates[path] = item
                if ((item.digest, "cex") not in self.cex.tier1_cache
                        and not self.disk_cache.has_tier1(item.digest, "cex")):
                    cold.setdefault(item.digest, item)
            except (OSError, CexError) as exc:
                batch.errors[path] = str(exc)
        if len(cold) <= 2:
            return
        dll, _ = self.cex.resolve_dll()
        if dll is None:
            return  # Serial path supplies the usual localized SDK error.
        try:
            futures = self.pool.submit_batch(sorted(cold.values(), key=lambda item: item.stamp[2]), dll)
        except BrokenProcessPool:
            futures = {}
        except (OSError, RuntimeError):
            _LOG.warning("CEX pool unavailable, falling back to serial extraction", exc_info=True)
            return
        errors = {}
        retry = [] if futures else list(cold)
        for digest, future in futures.items():
            try:
                batch.extracted[digest] = future.result()
            except BrokenProcessPool:
                retry.append(digest)
            except Exception as exc:
                errors[digest] = str(exc) or "蓝电文件解析失败"
        if retry:
            # A native crash also fails unrelated futures. Retry those one at a time
            # in a fresh child so a damaged file can never crash the command loop.
            self.pool.reset_broken()
            for digest in retry:
                try:
                    batch.extracted[digest] = self.pool.submit(cold[digest], dll).result()
                except BrokenProcessPool:
                    self.pool.reset_broken()
                    errors[digest] = "蓝电解析进程已退出，请检查文件后重试"
                except Exception as exc:
                    errors[digest] = str(exc) or "蓝电文件解析失败"
        for path, candidate in batch.candidates.items():
            if candidate.digest in errors:
                batch.errors[path] = errors[candidate.digest]

    @staticmethod
    def _summaries_for_contents(contents: list[tuple]) -> list[tuple[str, str, dict]]:
        if not contents:
            return []
        from .hub_store import tier1_to_hub_summary

        out: list[tuple[str, str, dict]] = []
        for sha, kind, _ver, data in contents:
            try:
                summary = tier1_to_hub_summary(kind, data)
            except Exception:
                continue
            if summary is not None:
                out.append((sha, kind, summary))
        return out

    def batch_summaries(self, p: dict) -> dict:
        with self.pool.foreground():
            return self._batch_summaries(p)

    def _previous_cex(self, digest: str) -> tuple[int | None, float | None]:
        try:
            data = self.disk_cache.get_tier1(digest, "cex", read_only=True)
            if data is not None:
                count = data["counts"]["cycles"]
                mass = data["massMg"]
                if mass and mass > 0 and math.isfinite(mass):
                    for value in reversed(data["cycles"]["sqDischarge"]):
                        if value and value > 0 and math.isfinite(value):
                            return count, value
                return count, None
        except (sqlite3.Error, ValueError, KeyError, TypeError, OverflowError):
            _LOG.debug("Previous CEX snapshot unavailable", exc_info=True)
        return None, None

    def _batch_summaries(self, p: dict) -> dict:
        root = self._watch_root(p)
        root_id = root["id"]
        root_path = Path(root["path"])

        req_version = p.get("version")
        if req_version is not None and type(req_version) is not int:
            raise FolderWatchError("快照版本参数无效")
        version_mismatch = req_version is not None and req_version != root["version"]

        raw_ids = p.get("ids")
        if not isinstance(raw_ids, list) or not raw_ids:
            raise FolderWatchError("请提供需要汇总的文件 ID 列表")
        if len(raw_ids) > MAX_BATCH_IDS:
            raise FolderWatchError(f"单批最多汇总 {MAX_BATCH_IDS} 个文件")
        ids: list[int] = []
        for fid in raw_ids:
            if type(fid) is not int or fid < 1:
                raise FolderWatchError("文件 ID 列表包含无效项")
            ids.append(fid)
        ids = list(dict.fromkeys(ids))

        options = OverviewOptions.parse(p.get("options"))
        placeholders = ",".join("?" for _ in ids)
        rows = self.db.query_all(
            f"""SELECT id, key, path, kind, digest, size, mtime_ns, seen_digest, seen_version, first_seen_at
                FROM ec_watch_files
                WHERE root_id = ? AND key IS NOT NULL AND id IN ({placeholders})""",
            (root_id, *ids),
        )
        by_id = {row["id"]: row for row in rows}

        batch = _PendingCache()
        cold = []
        ready = {}
        for fid in ids:
            row = by_id.get(fid)
            if row and row["kind"] == "cex" and self._hint(root_path / row["path"], row) == "none":
                cold.append(fid)
            else:
                ready[fid] = self._summarize_one(root_path, fid, row, options, batch)
        self._prepare_batch([root_path / by_id[fid]["path"] for fid in cold], batch)
        for fid in cold:
            ready[fid] = self._summarize_one(root_path, fid, by_id[fid], options, batch)
        items = [ready[fid] for fid in ids]
        for fid, item in zip(ids, items, strict=True):
            row = by_id.get(fid)
            if row and row["kind"] == "cex" and row["seen_digest"] and row["seen_digest"] != row["digest"]:
                count, last = self._previous_cex(row["seen_digest"])
                item.update(prevCycleCount=count, prevLastDischargeSpecific=last)
        summaries = self._summaries_for_contents(batch.contents)
        self.disk_cache.put_batch(
            batch.indices,
            batch.contents,
            v50_updates=batch.v50_updates,
            displays=batch.displays,
            summaries=summaries,
        )
        for sha, kind, summary in summaries:
            if hasattr(self.cex, "put_summary"):
                self.cex.put_summary(sha, summary, kind)
        self.disk_cache.touch_hits(batch.paths, batch.hits, time.time())
        return {
            "rootId": root_id,
            "version": root["version"],
            "seenRevision": root["seen_revision"],
            "stale": version_mismatch or any(item.get("stale") for item in items),
            "items": items,
        }

    def _summarize_one(self, root_path: Path, fid: int, row, options: OverviewOptions, batch: _PendingCache) -> dict:
        meta = {"terminalStatus": "unknown", "hasNoDischarge": False, "firstSeenAt": None}
        if row is None:
            return {
                **meta,
                "fileId": fid,
                "cached": False,
                "cacheSource": "none",
                "status": "error",
                "stale": True,
                "error": "文件已不在当前目录快照中，请重新扫描",
            }
        rel = row["path"]
        folder_path, _, file_name = rel.rpartition("/")
        kind = row["kind"]
        source = root_path / rel
        base_meta = {
            **meta,
            **_watch_fields(row),
            "fileId": fid,
            "cached": False,
            "cacheSource": "none",
            "path": str(source),
            "relativePath": rel,
            "folderPath": folder_path,
            "fileName": file_name,
            "kind": kind,
            "digest": row["digest"],
            "size": row["size"],
            "mtimeNs": row["mtime_ns"],
        }
        if kind not in _SUPPORTED_KINDS:
            return {**base_meta, "status": "error", "stale": False, "error": f"不支持的文件类型：{kind}"}

        try:
            st = source.stat()
        except OSError:
            return {**base_meta, "status": "error", "stale": True, "error": "文件已不存在或无法读取，请重新扫描"}

        disk_changed = st.st_size != row["size"] or st.st_mtime_ns != row["mtime_ns"]
        try:
            with self._cex_lock if kind == "cex" else nullcontext():
                if source in batch.errors:
                    raise CexError(batch.errors[source])
                summary, actual_digest, cached, cache_source, terminal = self._summarize_cached(
                    source, st, row, disk_changed, options.for_file(rel), batch,
                )
        except (CexError, ChiError, OSError, ValueError) as exc:
            return {
                **base_meta,
                "status": "error",
                "stale": disk_changed,
                "error": str(exc),
            }
        except Exception as exc:
            return {
                **base_meta,
                "status": "error",
                "stale": disk_changed,
                "error": f"解析失败：{exc}",
            }

        stale = disk_changed or (actual_digest != row["digest"])
        if kind == "EIS":
            fit_fields, fit_warn = resolve_eis_fit(self.chi, actual_digest)
            summary.update(fit_fields)
            if fit_warn:
                summary["warnings"] = [*summary.get("warnings", []), fit_warn]

        if kind == "cex":
            out_top = {
                "channel": summary.get("channel", ""),
                "startTime": summary.get("startTime", ""),
                "clockSuspicious": summary.get("clockSuspicious", True),
                "plannedRateC": summary.get("plannedRateC"),
                "plannedRateLabel": summary.get("plannedRateLabel", ""),
                "plannedVoltageMinV": summary.get("plannedVoltageMinV"),
                "plannedVoltageMaxV": summary.get("plannedVoltageMaxV"),
                "voltageWindow": summary.get("voltageWindow", ""),
                "measuredVoltageWindow": summary.get("measuredVoltageWindow", ""),
                "healthFlag": summary.get("healthFlag", "ok"),
                "healthReasons": list(summary.get("healthReasons") or []),
            }
        else:
            out_top = {}

        return {
            **base_meta,
            **out_top,
            "digest": actual_digest,
            "size": st.st_size,
            "mtimeNs": st.st_mtime_ns,
            "status": "ok",
            "stale": stale,
            "cached": cached,
            "cacheSource": cache_source,
            "terminalStatus": terminal,
            "hasNoDischarge": terminal == "no_discharge",
            "summary": summary,
        }

    def _summarize_cached(
        self, source: Path, st: os.stat_result, row, disk_changed: bool,
        options: OverviewOptions, batch: _PendingCache,
    ) -> tuple[dict, str, bool, str, str]:
        candidate = batch.candidates.get(source)
        if candidate:
            candidate.validate()
            if signature(st) != candidate.stamp:
                raise CexError("文件已变更，请重新扫描")
        kind = row["kind"]
        stamp = (st.st_size, st.st_mtime_ns)
        index_key = (normalize_path_key(source), *stamp, quick_fingerprint(source, st))
        version = schema_version(kind)
        params = options.cache_key_part if kind == "cex" else None
        key = (*index_key, kind, version, OVERVIEW_ALGO_VERSION, params)
        latest = source.stat()
        stable = stamp == (latest.st_size, latest.st_mtime_ns)
        if stable and not disk_changed:
            hit = self._cache_get((*key, row["digest"]))
            if hit is not None:
                batch.touch(index_key[0], row["digest"], kind, version)
                return hit["summary"], row["digest"], True, "memory", hit["terminalStatus"]

        idx = self.disk_cache.lookup_index(*index_key)
        # An explicit rescan can discover a new digest even if an edit spared both ends.
        if idx and (idx["kind"] != kind or (not disk_changed and idx["content_sha256"] != row["digest"])):
            idx = None
        digest = idx["content_sha256"] if idx else None
        if stable and digest is None and kind == "cex":
            digest = candidate.digest if candidate else sha256_of_file(source)
            latest = source.stat()
            stable = stamp == (latest.st_size, latest.st_mtime_ns)
        if not stable:
            digest = None  # Never trust a hash read across an append. Take a snapshot below.

        data = self.cex.get_tier1(digest, kind) if digest else None
        origin = "memory" if data is not None else "none"
        if data is None and digest:
            data = self.disk_cache.get_tier1(digest, kind, version)
            if data is not None:
                origin = "disk"

        terminal = "unknown"
        display = None
        if kind == "cex":
            if data is None and digest in batch.extracted:
                data, display = batch.extracted[digest]
            summary, data, digest, updates, local_display = self._summarize_cex_cached(source, digest, data, options)
            display = display or local_display
            terminal = _terminal(data)
        else:
            data, digest = self._summarize_chi_cached(source, kind, digest, data)
            summary = deepcopy(data)  # EIS fits are attached only to this response.
            updates = []

        # Publish only successful, stable snapshots. In particular, never index a newly
        # opened document under a stamp or quick fingerprint from a previous revision.
        if not idx or origin == "none" or updates:
            final = source.stat()
            if stamp != (final.st_size, final.st_mtime_ns) or quick_fingerprint(source, final) != index_key[-1]:
                raise CexError("文件正在写入，暂未能获得一致的快照，请稍后重新扫描")
            batch.indices.append((*index_key, digest, kind))
        if updates:
            cycles = data["cycles"]
            for i, val, err in updates:
                cycles["v50"][str(i)], cycles["v50Err"][str(i)] = val, err
        if origin == "none" or (origin == "memory" and not idx and not self.disk_cache.has_tier1(digest, kind)
                                and not any(entry[0] == digest for entry in batch.contents)):
            batch.contents.append((digest, kind, version, data))
            if display:
                batch.displays[digest] = display
        else:
            batch.touch(index_key[0], digest, kind, version)
            if origin == "disk":
                batch.from_disk.add((digest, kind))
            if updates:
                batch.v50_updates.setdefault(digest, []).extend(updates)
        self.cex.put_tier1(digest, data, kind)
        self._cache_put((*key, digest), {"summary": summary, "terminalStatus": terminal})
        # Duplicate paths in a warm batch share one decompression. A new parameter
        # combination served solely from memory keeps the legacy cached=False.
        return summary, digest, (digest, kind) in batch.from_disk, origin, terminal

    def _summarize_cex_cached(
        self, source: Path, digest: str | None, data: dict | None, options: OverviewOptions,
    ) -> tuple[dict, dict, str, list, bytes | None]:
        with ExitStack() as cleanup:
            doc = None
            display = None

            def snapshot():
                nonlocal doc
                if doc is None:
                    before = set(self.cex.documents)
                    info = self.cex.open({"path": str(source), "_expected_digest": digest})
                    if info["id"] not in before:
                        cleanup.callback(self.cex.close_document, info["id"])
                    doc = self.cex._document(info["id"])
                    if digest and doc.digest != digest:
                        raise CexError("CEX 正在写入，请稍后重新扫描")
                return self.cex._file(doc)

            if data is None:
                native = snapshot()
                digest = doc.digest
                data = extract_cex_tier1(native, session_info=doc.info, v50_fn=compute_cycle_v50)
                display = pack_first_view(native)
            safe_tier1 = {
                **data,
                "plannedProcedures": data.get("plannedProcedures") or [],
                "testEvents": data.get("testEvents") or [],
                "lightSteps": data.get("lightSteps") or [],
            }
            file = Tier1CexAdapter(safe_tier1)
            rows = rate_rows_from_tier1(safe_tier1)
            protocol = self.cex.protocol_for_digest(digest, file, rows, options.activation_limit_ma_g, safe_tier1)
            cycles = data["cycles"]
            updates = []

            def read_v50(_, i):
                if cycles["v50Mode"] == "all":
                    return cycles["v50"][i], cycles["v50Err"][i]
                if str(i) in cycles["v50"]:
                    return cycles["v50"][str(i)], cycles["v50Err"][str(i)]
                val, err = compute_cycle_v50(snapshot(), i)
                updates.append((i, val, err))
                return val, err

            summary = summarize_cex_file(
                file, auto_base=protocol["baseCycle"], auto_reason=protocol["reason"],
                options=options, session_info=data.get("sessionInfo") or {}, rate_rows=rows,
                name=source.stem, protocol=protocol, v50_fn=read_v50,
                step_current_fn=lambda f, i: step_current_from_light_step(f.steps[i]),
                terminal_status=_terminal(safe_tier1),
            )
            return summary, data, digest, updates, display

    def _summarize_chi_cached(
        self, source: Path, expected_kind: str, digest: str | None, data: dict | None,
    ) -> tuple[dict, str]:
        if data is not None:
            return data, digest
        blob, parsed = self.chi.load_path(source)
        if parsed.kind != expected_kind:
            raise ChiError(f"文件内容类型已变更（原为 {expected_kind}，现为 {parsed.kind}），请重新扫描")
        summary = summarize_chi_data(parsed)
        return {k: v for k, v in summary.items() if not k.startswith("fit")}, hashlib.sha256(blob).hexdigest()
