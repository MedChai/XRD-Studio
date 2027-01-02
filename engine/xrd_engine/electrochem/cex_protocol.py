"""Unified CEX protocol, activation-cycle, GITT boundary, and rate-test analysis.

Single source of truth shared by:
- cex.procedure (Work Info dialog: planned Format 55 procedures + collapsed execution summary + test events + analysis)
- cex_viewer.py (single-file retention baseline & cycle compare)
- cex_gitt.py (GITT pre-conditioning cycle count & pulse quality diagnostics)
- overview.py (folder performance overview)
"""

from __future__ import annotations

import math
from collections import Counter, defaultdict
from itertools import groupby, pairwise
from typing import Any

import numpy as np

from .cex_native import (
    CYCLE_COLUMNS,
    REST_MODE,
    STEP_COLUMNS,
    CexFile,
    _fmt_num,
)

CHARGE_MODES = frozenset({0x03, 0x76})
DISCHARGE_MODES = frozenset({0x02, 0x75})
RATE_MODES = frozenset({0x75, 0x76})
CV_MODES = frozenset({0x04, 0x05})
CONVENTIONAL_MODES = frozenset({0x02, 0x03, 0x70, 0x75, 0x76})

PROGRAM_TYPE_LABELS = {
    "cycling": "常规循环",
    "rate_test": "倍率测试",
    "gitt": "GITT",
    "standalone_activation": "纯活化",
    "special_activation": "专项激活",
    "unknown": "待核/未分类",
}


def format_cycle_ranges(numbers: list[int]) -> str:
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


def _format_c_list(numbers: list[int]) -> str:
    """Format sorted 1-based cycle numbers with 'C' prefix, e.g. [1,2,3] -> 'C1–C3'."""
    if not numbers:
        return "无"
    ordered = sorted(set(numbers))
    parts: list[str] = []
    start = prev = ordered[0]
    for n in ordered[1:]:
        if n == prev + 1:
            prev = n
            continue
        parts.append(f"C{start}" if start == prev else f"C{start}–C{prev}")
        start = prev = n
    parts.append(f"C{start}" if start == prev else f"C{start}–C{prev}")
    return "、".join(parts)


def _proc_signature(proc: dict) -> list[tuple]:
    """Compare executable step/jump structure across procedure versions, ignoring rest durations."""
    sig: list[tuple] = []
    for e in proc.get("entries") or []:
        if not e.get("withinExecutable") or e.get("kind") not in (2, 11):
            continue
        if e.get("kind") == 2 and e.get("mode") == REST_MODE:
            continue
        conds = tuple(
            (c.get("kindCode"), c.get("comparisonCode"), None if c.get("value") is None else round(c["value"], 5))
            for c in (e.get("conditions") or [])
        )
        jcond = e.get("condition")
        jkey = (
            (jcond.get("kindCode"), jcond.get("comparisonCode"), None if jcond.get("value") is None else round(jcond["value"], 5))
            if jcond
            else None
        )
        param = e.get("parameter")
        sig.append((
            e.get("kind"),
            e.get("mode"),
            None if param is None else round(param, 5),
            e.get("target"),
            conds,
            jkey,
        ))
    return sig


def _step_direction(mode: int) -> str | None:
    if mode in CHARGE_MODES:
        return "charge"
    if mode in DISCHARGE_MODES:
        return "discharge"
    return None


def _read_light_steps(file: CexFile) -> list[dict]:
    """Read compact step metadata directly from CEX step table (fast, no record scan)."""
    n_steps = file.counts["steps"]
    dll = getattr(file, "dll", None)
    if dll is None:
        # Mock/FakeCexFile without native DLL handle: map steps via cycle_span.
        step_to_cycle: dict[int, int] = {}
        for c_idx in range(file.counts["cycles"]):
            s0, s1 = file.cycle_span(c_idx, "steps")
            for s in range(s0, s1):
                step_to_cycle[s] = c_idx + 1
        has_mock_abs = callable(getattr(file, "step_abs_parameters", None))
        steps_mock: list[dict] = []
        for s in range(n_steps):
            mode = file.step_mode(s)
            r0, r1 = file.step_span(s)
            sec = file.value(STEP_COLUMNS["seconds"], s)
            si = file.value(STEP_COLUMNS["startI"], s)
            ei = file.value(STEP_COLUMNS["endI"], s)
            cap = file.value(STEP_COLUMNS["capacity"], s)
            abs_params = file.step_abs_parameters(s) if has_mock_abs else None
            steps_mock.append({
                "number": s + 1,
                "index": s,
                "cycle": step_to_cycle.get(s),
                "mode": mode,
                "modeLabel": str(mode),
                "firstRecord": r0,
                "recordCount": r1 - r0,
                "seconds": float(sec) if sec is not None and math.isfinite(sec) else 0.0,
                "capacity": float(cap) if cap is not None and math.isfinite(cap) else None,
                "startV": file.value(STEP_COLUMNS["startV"], s),
                "endV": file.value(STEP_COLUMNS["endV"], s),
                "startI": float(si) if si is not None and math.isfinite(si) else None,
                "endI": float(ei) if ei is not None and math.isfinite(ei) else None,
                "cRate": abs_params.get("cRate") if abs_params else None,
                "absCurrentA": abs_params.get("currentA") if abs_params else None,
                "voltageSetV": abs_params.get("voltageV") if abs_params else None,
                "planStepId": None,
                "hasPlanStepId": False,
            })
        return steps_mock

    steps: list[dict] = []
    has_abs = callable(getattr(file, "_has_export", None)) and file._has_export("GetAbsParametersOfStep")
    has_ids = callable(getattr(file, "_has_export", None)) and file._has_export("GetStepIdAndDesc")
    for s in range(n_steps):
        mode = file.step_mode(s)
        cyc_raw = dll.GetCycleFromStep(file.handle, s)
        cyc = cyc_raw + 1 if cyc_raw >= 0 else None
        r0, r1 = file.step_span(s)
        sec = file.value(STEP_COLUMNS["seconds"], s)
        sv = file.value(STEP_COLUMNS["startV"], s)
        ev = file.value(STEP_COLUMNS["endV"], s)
        si = file.value(STEP_COLUMNS["startI"], s)
        ei = file.value(STEP_COLUMNS["endI"], s)
        cap = file.value(STEP_COLUMNS["capacity"], s)
        abs_params = file.step_abs_parameters(s) if has_abs else None
        id_info = file.step_id_and_desc(s) if has_ids else {"planStepId": None, "description": "", "available": False}
        steps.append({
            "number": s + 1,
            "index": s,
            "cycle": cyc,
            "mode": mode,
            "modeLabel": file.api.mode_name(mode),
            "firstRecord": r0,
            "recordCount": r1 - r0,
            "seconds": float(sec) if sec is not None and math.isfinite(sec) else 0.0,
            "capacity": float(cap) if cap is not None and math.isfinite(cap) else None,
            "startV": float(sv) if sv is not None and math.isfinite(sv) else None,
            "endV": float(ev) if ev is not None and math.isfinite(ev) else None,
            "startI": float(si) if si is not None and math.isfinite(si) else None,
            "endI": float(ei) if ei is not None and math.isfinite(ei) else None,
            "cRate": abs_params.get("cRate") if abs_params else None,
            "absCurrentA": abs_params.get("absCurrentA") if abs_params else None,
            "voltageSetV": abs_params.get("voltageV") if abs_params else None,
            "planStepId": id_info.get("planStepId"),
            "hasPlanStepId": bool(id_info.get("available")),
        })
    return steps


def _read_light_cycles(file: CexFile) -> list[dict]:
    q_chg = CYCLE_COLUMNS["qCharge"]
    q_dis = CYCLE_COLUMNS["qDischarge"]
    rows: list[dict] = []
    for idx in range(file.counts["cycles"]):
        rows.append({
            "index": idx,
            "number": idx + 1,
            "qCharge": file.value(q_chg, idx),
            "qDischarge": file.value(q_dis, idx),
        })
    return rows


def _leading_anomaly_cycles(
    light_steps: list[dict],
    by_cycle: dict[int, list[dict]],
    pairs: list[int],
    valid_discharges: list[int],
) -> list[int]:
    """Identify leading single-direction anomaly half-cycles before the first valid charge+discharge pair.

    Covers cases like #74/#80 where C1 is a single 0.30s 50 mA CC discharge pulse (0x02)
    followed by valid 0.2C charge+discharge pairs starting at C2.
    """
    if not pairs:
        return []
    first_pair = pairs[0]
    anomalies: set[int] = set()
    # Any leading cycle with raw CC discharge (0x02) and no charge step (0x03/0x76)
    for cyc in sorted(by_cycle):
        if cyc >= first_pair:
            break
        csteps = by_cycle[cyc]
        has_cc_dis = any(s["mode"] == 0x02 for s in csteps)
        has_any_chg = any(s["mode"] in CHARGE_MODES for s in csteps)
        if has_cc_dis and not has_any_chg:
            anomalies.add(cyc)
    # Also catch any earlier single-direction discharge cycle before first_pair when valid pairs follow.
    for cyc in valid_discharges:
        if cyc < first_pair:
            csteps = by_cycle.get(cyc, [])
            if csteps and not any(s["mode"] in CHARGE_MODES for s in csteps):
                anomalies.add(cyc)
    return sorted(anomalies)


def _evaluate_pulse_region(
    light_steps: list[dict],
    start_step_number: int,
    expected_pulse_s: float | None,
    expected_rest_s: float | None,
) -> dict[str, Any]:
    """Evaluate pulse quality globally from the first pulse step onward (never reset by native cycle)."""
    tail = light_steps[start_step_number - 1:]
    on_steps = [s for s in tail if s["mode"] in (CHARGE_MODES | DISCHARGE_MODES)]
    if not on_steps:
        return {
            "pulseCount": 0,
            "longRestCount": 0,
            "maxSameDirRun": 0,
            "sameDirPaired": 0,
            "quality": "abnormal",
            "warnings": ["已定位脉冲起点但后续无有效充放脉冲步"],
        }

    # Count same-direction pulse pairs separated by a rest step >= expected pulse duration.
    min_pair_rest = expected_pulse_s if (expected_pulse_s and expected_pulse_s > 0) else 60.0
    same_dir_paired = 0
    for a, b in pairwise(on_steps):
        if _step_direction(a["mode"]) == _step_direction(b["mode"]) and b["number"] == a["number"] + 2:
            mid = light_steps[a["number"]]  # 0-based index of step (a["number"] + 1)
            if mid["mode"] == REST_MODE and mid["seconds"] >= min_pair_rest:
                same_dir_paired += 1

    max_same_dir_run = max(
        (len(list(g)) for _, g in groupby(_step_direction(s["mode"]) for s in on_steps)),
        default=0,
    )
    long_rest_threshold = (
        max(3500.0, expected_rest_s * 0.9)
        if (expected_rest_s and expected_rest_s >= 3000.0)
        else ((expected_rest_s * 0.8) if (expected_rest_s and expected_rest_s > 0) else 3500.0)
    )
    long_rest_count = sum(1 for s in tail if s["mode"] == REST_MODE and s["seconds"] >= long_rest_threshold)

    warnings: list[str] = []
    # Require sustained same-direction pulsing and meaningful rest pairing (not rapid reversal).
    is_normal = max_same_dir_run >= 3 and same_dir_paired >= 0.45 * len(on_steps)
    if expected_rest_s and expected_rest_s >= 3000.0 and long_rest_count == 0:
        is_normal = False
    if not is_normal:
        if expected_rest_s and expected_rest_s >= 3000.0 and long_rest_count == 0:
            warnings.append(f"脉冲区缺少完整长静置（≥{int(long_rest_threshold)} s），不自动拟合扩散系数")
        elif max_same_dir_run < 3:
            warnings.append(f"脉冲换向过快（最长连续同向仅 {max_same_dir_run} 步），不自动拟合扩散系数")
        else:
            warnings.append("有效同向脉冲–静置配对不足，请先检查电压曲线与终止事件，不自动拟合扩散系数")

    return {
        "pulseCount": len(on_steps),
        "longRestCount": long_rest_count,
        "maxSameDirRun": max_same_dir_run,
        "sameDirPaired": same_dir_paired,
        "quality": "normal" if is_normal else "abnormal",
        "warnings": warnings,
    }


def _fallback_gitt_start(light_steps: list[dict], min_pulse_s: float = 5.0, max_pulse_s: float = 3600.0) -> dict | None:
    """Cross-cycle fallback pulse detector when no Format 55 procedure is available."""
    raw_runs: list[dict] = []
    cur: dict | None = None
    for s in light_steps:
        if s["mode"] == REST_MODE:
            continue
        direction = _step_direction(s["mode"])
        is_short = (
            direction is not None
            and min_pulse_s <= s["seconds"] <= max_pulse_s
            and s["recordCount"] > 0
        )
        if is_short:
            if cur is not None and cur["direction"] == direction and (s["index"] - cur["lastIndex"] <= 2):
                gap_ok = (s["index"] == cur["lastIndex"] + 1) or (light_steps[s["index"] - 1]["mode"] == REST_MODE)
                if gap_ok:
                    cur["steps"].append(s)
                    cur["lastIndex"] = s["index"]
                    continue
            if cur is not None:
                raw_runs.append(cur)
            cur = {"direction": direction, "steps": [s], "lastIndex": s["index"]}
        else:
            if cur is not None:
                raw_runs.append(cur)
                cur = None
    if cur is not None:
        raw_runs.append(cur)

    for run in raw_runs:
        steps = run["steps"]
        if len(steps) < 3:
            continue
        internal_rests = sum(
            1 for a, b in pairwise(steps)
            if b["index"] - a["index"] == 2 and light_steps[a["index"] + 1]["mode"] == REST_MODE
        )
        if internal_rests >= max(1, (len(steps) - 1) // 2):
            pulse_durs = [s["seconds"] for s in steps]
            rest_durs = [
                light_steps[a["index"] + 1]["seconds"]
                for a, b in pairwise(steps)
                if b["index"] - a["index"] == 2 and light_steps[a["index"] + 1]["mode"] == REST_MODE
            ]
            return {
                "firstStep": steps[0]["number"],
                "firstCycle": steps[0]["cycle"],
                "expectedPulseSec": float(np.median(pulse_durs)) if pulse_durs else None,
                "expectedRestSec": float(np.median(rest_durs)) if rest_durs else None,
            }
    return None


def _valid_rate(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    return num if (math.isfinite(num) and num > 0) else None


def _valid_voltage(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    return num if (math.isfinite(num) and 0.0 < num < 10.0) else None


def _pick_mode_or_median(values: list[float]) -> float | None:
    if not values:
        return None
    rounded_counts = Counter(round(v, 4) for v in values)
    top_count = max(rounded_counts.values())
    modes = [v for v, c in rounded_counts.items() if c == top_count]
    if len(modes) == 1:
        return float(modes[0])
    return float(np.median(values))


def _extract_planned_fields(plan: dict | None, program_type: str) -> dict[str, Any]:
    """Extract pure planned C-rate and cutoff voltage window from Format 55 plan structure.

    Strictly ignores plan["name"] so contradictory procedure names never pollute buckets.
    """
    empty = {
        "plannedRateC": None,
        "plannedRateLabel": "",
        "plannedVoltageMinV": None,
        "plannedVoltageMaxV": None,
        "voltageWindow": "",
    }
    if not isinstance(plan, dict) or not plan.get("available"):
        return empty

    blocks = [b for b in (plan.get("blocks") or []) if isinstance(b, dict)]
    pulse_info = plan.get("pulseInfo") if isinstance(plan.get("pulseInfo"), dict) else None

    planned_rate_c: float | None = None
    planned_rate_label = ""
    if program_type == "cycling":
        target_block = blocks[1] if len(blocks) >= 2 else (blocks[0] if len(blocks) == 1 else None)
        if target_block is not None:
            planned_rate_c = _valid_rate(target_block.get("rateC"))
        if planned_rate_c is not None:
            planned_rate_label = f"{_fmt_num(planned_rate_c, 3)}C"
    elif program_type == "standalone_activation":
        if blocks:
            planned_rate_c = _valid_rate(blocks[0].get("rateC"))
        if planned_rate_c is not None:
            planned_rate_label = f"{_fmt_num(planned_rate_c, 3)}C"
    elif program_type == "rate_test":
        planned_rate_c = None
        block_rates = [r for b in blocks if (r := _valid_rate(b.get("rateC"))) is not None]
        if block_rates:
            lo = min(block_rates)
            hi = max(block_rates)
            if abs(lo - hi) < 1e-6:
                planned_rate_label = f"{_fmt_num(lo, 3)}C"
            else:
                planned_rate_label = f"{_fmt_num(lo, 3)}–{_fmt_num(hi, 3)}C"
    elif program_type == "gitt":
        prate = _valid_rate(pulse_info.get("rateC")) if pulse_info else None
        planned_rate_c = prate
        planned_rate_label = f"{_fmt_num(prate, 3)}C脉冲" if prate is not None else "GITT"
    elif program_type == "special_activation":
        planned_rate_c = None
        planned_rate_label = "专项激活"

    # Planned cutoff voltage window: prefer formal block, fallback to mode/median across blocks.
    formal_block = (
        blocks[1]
        if (program_type == "cycling" and len(blocks) >= 2)
        else (blocks[0] if blocks else None)
    )
    vmin = _valid_voltage(formal_block.get("lowerVoltageV")) if formal_block is not None else None
    vmax = _valid_voltage(formal_block.get("upperVoltageV")) if formal_block is not None else None
    if vmin is None:
        all_mins = [v for b in blocks if (v := _valid_voltage(b.get("lowerVoltageV"))) is not None]
        vmin = _pick_mode_or_median(all_mins)
    if vmax is None:
        all_maxs = [v for b in blocks if (v := _valid_voltage(b.get("upperVoltageV"))) is not None]
        vmax = _pick_mode_or_median(all_maxs)

    # For special_activation (e.g. CC-CV blocks without linear jump blocks), inspect executable steps.
    if (vmin is None or vmax is None) and program_type == "special_activation":
        entries = [e for e in (plan.get("entries") or []) if isinstance(e, dict) and e.get("withinExecutable")]
        if vmin is None:
            dis_vs = [
                v
                for e in entries
                if e.get("kind") == 2 and e.get("mode") in (DISCHARGE_MODES | {0x04})
                for c in (e.get("conditions") or [])
                if isinstance(c, dict) and c.get("kindCode") == 2 and (v := _valid_voltage(c.get("value"))) is not None
            ]
            vmin = _pick_mode_or_median(dis_vs)
        if vmax is None:
            chg_vs = [
                v
                for e in entries
                if e.get("kind") == 2 and e.get("mode") in (CHARGE_MODES | {0x05})
                for c in (e.get("conditions") or [])
                if isinstance(c, dict) and c.get("kindCode") == 2 and (v := _valid_voltage(c.get("value"))) is not None
            ]
            vmax = _pick_mode_or_median(chg_vs)

    voltage_window = ""
    if vmin is not None and vmax is not None and vmin < vmax:
        voltage_window = f"{_fmt_num(vmin, 2)}–{_fmt_num(vmax, 2)}V"

    return {
        "plannedRateC": planned_rate_c,
        "plannedRateLabel": planned_rate_label,
        "plannedVoltageMinV": vmin,
        "plannedVoltageMaxV": vmax,
        "voltageWindow": voltage_window,
    }


def analyze_protocol_from_data(
    *,
    light_cycles: list[dict],
    light_steps: list[dict],
    procedures: list[dict] | None = None,
    events: list[dict] | None = None,
    rate_rows: list[dict] | None = None,
    mass_mg: float | None = None,
    activation_limit_ma_g: float | None = None,
) -> dict[str, Any]:
    """Pure, testable protocol/activation/GITT/rate analyzer operating on extracted metadata."""
    procs = [p for p in (procedures or []) if isinstance(p, dict) and p.get("available")]
    result = _analyze_protocol_core(
        light_cycles=light_cycles,
        light_steps=light_steps,
        procedures=procedures,
        events=events,
        rate_rows=rate_rows,
        mass_mg=mass_mg,
        activation_limit_ma_g=activation_limit_ma_g,
    )
    planned = _extract_planned_fields(procs[-1] if procs else None, result.get("programType", "unknown"))
    result.update(planned)
    return result


def _analyze_protocol_core(
    *,
    light_cycles: list[dict],
    light_steps: list[dict],
    procedures: list[dict] | None = None,
    events: list[dict] | None = None,
    rate_rows: list[dict] | None = None,
    mass_mg: float | None = None,
    activation_limit_ma_g: float | None = None,
) -> dict[str, Any]:
    procs = [p for p in (procedures or []) if isinstance(p, dict) and p.get("available")]
    all_procs = procedures or []
    ev_list = events or []

    by_cycle: dict[int, list[dict]] = defaultdict(list)
    for s in light_steps:
        if s["cycle"] is not None:
            by_cycle[s["cycle"]].append(s)

    valid_discharges = [c["number"] for c in light_cycles if (c.get("qDischarge") or 0) > 0]
    pairs = [
        c["number"]
        for c in light_cycles
        if (c.get("qCharge") or 0) > 0 and (c.get("qDischarge") or 0) > 0
    ]
    # When procedure is rate-mode, require rate modes for clean pair check if present.
    leading_anomaly = _leading_anomaly_cycles(light_steps, by_cycle, pairs, valid_discharges)
    clean_pairs = [c for c in pairs if c not in leading_anomaly]

    first_active_rec = next(
        (s["firstRecord"] for s in light_steps if s["mode"] != REST_MODE),
        None,
    )
    forced_jump_after_start = (
        first_active_rec is not None
        and any(ev.get("category") == "force_jump" and ev.get("recordIndex", -1) >= first_active_rec for ev in ev_list)
    )

    version_mismatch = False
    if len(procs) >= 2:
        base_sig = _proc_signature(procs[0])
        version_mismatch = any(_proc_signature(p) != base_sig for p in procs[1:])

    title = (all_procs[-1].get("name") or "") if all_procs else ""
    title_marks_activation = ("活化" in title) or ("激活" in title)

    result: dict[str, Any] = {
        "programType": "unknown",
        "programTypeLabel": PROGRAM_TYPE_LABELS["unknown"],
        "activationCycles": [],
        "leadingAnomalyCycles": leading_anomaly,
        "baseCycle": None,
        "gittFirstPulseStep": None,
        "gittFirstPulseCycle": None,
        "gittPulseCount": 0,
        "gittLongRestCount": 0,
        "gittMaxSameDirRun": 0,
        "gittQuality": None,
        "rateHasLeadingBlock": False,
        "rateDefaultFirstTwoActivation": False,
        "reason": "",
        "evidence": "",
        "warnings": [],
        "plannedSummary": procs[-1].get("summaryText", "") if procs else "",
        "protocolVersionMismatch": version_mismatch,
        "hasUnverifiedCodes": any(bool(p.get("hasUnverifiedCodes")) for p in procs),
        "forcedJumpAfterStart": forced_jump_after_start,
        "source": "native_v55" if procs else "executed_fallback",
    }

    if version_mismatch:
        result["warnings"].append("不同工艺版本的充放电或循环结构存在变化，请按版本核对")

    # ---- Path A: Native Format 55 procedure available ----
    if procs:
        plan = procs[-1]
        family = plan.get("family", "unknown")
        blocks = plan.get("blocks") or []
        pulse_info = plan.get("pulseInfo")
        has_plan_ids = any(s.get("hasPlanStepId") for s in light_steps)
        evidence = "原始程序 + 计划步号校验" if has_plan_ids else "原始程序 + 原生计数/倍率匹配"
        result["evidence"] = evidence

        if plan.get("hasUnverifiedCodes"):
            result["warnings"].append("程序含未验证的特殊模式或条件码（已保留原码未强译）")

        # 1. Special / CV modes (e.g. #85/#86 混排激活; standard CC-CV cycling falls through safely to Path B)
        if family == "special":
            if title_marks_activation:
                result["programType"] = "special_activation"
                result["programTypeLabel"] = PROGRAM_TYPE_LABELS["special_activation"]
                result["activationCycles"] = list(clean_pairs) if valid_discharges else []
                result["baseCycle"] = None
                result["reason"] = "含恒压/特殊工步且工艺名明示激活/活化，标记为专项激活，保持率基准留空"
                return result
            # Fall through to Path B (executed-step & current-plateau detection) while keeping the CV warning.
            result["warnings"].append("程序含恒压或未验证工步模式，已回退至执行工步识别")

        # Check user override-free forced jump (e.g. #35)
        if forced_jump_after_start:
            if family == "pulse_rest":
                result["programType"] = "gitt"
            elif family == "rate_test":
                result["programType"] = "rate_test"
            elif family == "cycling":
                result["programType"] = "cycling"
            elif family == "single_stage" and blocks and blocks[0]["cycles"] <= 5 and title_marks_activation:
                result["programType"] = "standalone_activation"
            result["programTypeLabel"] = PROGRAM_TYPE_LABELS[result["programType"]]
            result["baseCycle"] = None
            result["activationCycles"] = []
            result["reason"] = "进入充放电后发生强制跳转，仅展示计划与当前进度，保持率基准留空"
            result["warnings"].append("检测到进入充放电后的强制跳转事件，未自动认定正式循环基准")
            return result

        # 2. GITT / pulse_rest
        if family == "pulse_rest" and pulse_info is not None:
            result["programType"] = "gitt"
            result["programTypeLabel"] = PROGRAM_TYPE_LABELS["gitt"]
            n_pre = blocks[-1]["endCycle"] if blocks else 0
            # Strict rule: only complete CC/rate charge+discharge pairs strictly in 1..n_pre.
            # Any pre-charge step in cycle n_pre+1 (sharing cycle with first pulse) is NEVER counted!
            act_cycles = [c for c in clean_pairs if c <= n_pre]
            result["activationCycles"] = act_cycles if valid_discharges else []
            result["baseCycle"] = None

            if not valid_discharges:
                result["reason"] = "GITT 程序尚未完成放电，保持率基准留空"
                result["warnings"].append("当前文件尚无有效放电循环")
                return result

            pid = pulse_info["firstStep"]
            pmode = pulse_info["mode"]
            prate = pulse_info.get("rateC")
            expected_p_s = pulse_info["pulseSeconds"][0] if pulse_info.get("pulseSeconds") else None
            expected_r_s = max(pulse_info["restSeconds"]) if pulse_info.get("restSeconds") else None

            matched_start = None
            for s in light_steps:
                if s["cycle"] is None or s["cycle"] <= n_pre:
                    continue
                if s["mode"] != pmode:
                    continue
                if prate is not None and s.get("cRate") is not None and abs(s["cRate"] - prate) > 1e-4:
                    continue
                if s.get("hasPlanStepId"):
                    if s.get("planStepId") == pid:
                        matched_start = s
                        break
                elif expected_p_s is not None and abs(s["seconds"] - expected_p_s) < max(2.0, expected_p_s * 0.03):
                    matched_start = s
                    break

            if matched_start is not None:
                p_eval = _evaluate_pulse_region(light_steps, matched_start["number"], expected_p_s, expected_r_s)
                result.update(
                    gittFirstPulseStep=matched_start["number"],
                    gittFirstPulseCycle=matched_start["cycle"],
                    gittPulseCount=p_eval["pulseCount"],
                    gittLongRestCount=p_eval["longRestCount"],
                    gittMaxSameDirRun=p_eval["maxSameDirRun"],
                    gittQuality=p_eval["quality"],
                )
                result["warnings"].extend(p_eval["warnings"])
                if n_pre > 0:
                    result["reason"] = (
                        f"GITT 程序：前 {n_pre} 圈为常规活化（{_format_c_list(act_cycles)}），"
                        f"首脉冲位于 C{matched_start['cycle']} 第 {matched_start['number']} 步（同圈预充不另计活化）"
                    )
                else:
                    result["reason"] = (
                        f"GITT 程序：无前置活化，首脉冲直接从 C{matched_start['cycle']} 第 {matched_start['number']} 步开始"
                    )
                if p_eval["quality"] == "abnormal":
                    result["reason"] += "（脉冲质量异常，不自动拟合）"
            else:
                result["reason"] = (
                    f"GITT 程序：计划前置 {n_pre} 圈活化，暂未检测到已执行的定时脉冲步"
                )
                result["warnings"].append("计划包含脉冲–静置段，但当前执行工步中尚未定位到首个脉冲")
            return result

        # 3. Rate test (len(blocks) >= 3)
        if family == "rate_test" and len(blocks) >= 3:
            result["programType"] = "rate_test"
            result["programTypeLabel"] = PROGRAM_TYPE_LABELS["rate_test"]

            if not valid_discharges:
                result["activationCycles"] = []
                result["baseCycle"] = None
                result["reason"] = "倍率测试仅记录充电，尚未完成放电，保持率基准留空"
                result["warnings"].append("当前文件没有有效放电循环")
                return result

            # Check for an independent short leading block (1 or 2 blocks, <=5 cycles) before equal-length ladder.
            leading_choice: int | None = None
            if len({b["cycles"] for b in blocks}) != 1:
                choices = [
                    k for k in (1, 2)
                    if len(blocks) - k >= 3
                    and sum(b["cycles"] for b in blocks[:k]) <= 5
                    and len({b["cycles"] for b in blocks[k:]}) == 1
                    and blocks[0]["cycles"] < blocks[k]["cycles"]
                    and blocks[k - 1]["rateC"] is not None
                    and blocks[k]["rateC"] is not None
                    and blocks[k - 1]["rateC"] < blocks[k]["rateC"]
                    and blocks[k]["rateC"] == blocks[-1]["rateC"]
                ]
                if len(choices) == 1:
                    leading_choice = choices[0]

            if leading_choice is not None:
                n_pre = blocks[leading_choice - 1]["endCycle"]
                act_cycles = [c for c in clean_pairs if c <= n_pre]
                base = next((c for c in clean_pairs if c > n_pre), None)
                result.update(
                    rateHasLeadingBlock=True,
                    rateDefaultFirstTwoActivation=False,
                    activationCycles=act_cycles,
                    baseCycle=base,
                    reason=(
                        f"倍率程序含独立前导短循环块（{_format_c_list(act_cycles)}），"
                        + (f"正式起始 C{base}" if base is not None else "尚未进入正式阶梯，保持率基准留空")
                    ),
                )
            else:
                # User-confirmed rule 1: Pure rate test without independent leading block -> default first 2 valid cycles.
                act_cycles = clean_pairs[:2]
                base = clean_pairs[2] if len(clean_pairs) >= 3 else None
                result.update(
                    rateHasLeadingBlock=False,
                    rateDefaultFirstTwoActivation=True,
                    activationCycles=act_cycles,
                    baseCycle=base,
                    reason=(
                        f"纯倍率程序（无独立前导块），默认前 2 圈为活化（{_format_c_list(act_cycles)}），"
                        + (f"正式起始 C{base}，保留全部倍率阶梯列" if base is not None else "有效充放 ≤ 2 圈，保持率基准留空")
                    ),
                )
            return result

        # 4. Conventional cycling (2 blocks)
        if family == "cycling" and len(blocks) == 2:
            result["programType"] = "cycling"
            result["programTypeLabel"] = PROGRAM_TYPE_LABELS["cycling"]
            b0, b1 = blocks[0], blocks[1]

            if not valid_discharges:
                result["activationCycles"] = []
                result["baseCycle"] = None
                result["reason"] = "常规循环仅记录充电，尚未完成放电，保持率基准留空"
                result["warnings"].append("当前文件没有有效放电循环")
                return result

            if b0["cycles"] <= 5 and b1["cycles"] >= 3 * b0["cycles"]:
                n_pre = b0["endCycle"]
                act_cycles = [c for c in clean_pairs if c <= n_pre]
                base = next((c for c in clean_pairs if c > n_pre), None)
                same_rate = (
                    b0.get("rateC") is not None
                    and b1.get("rateC") is not None
                    and abs(b0["rateC"] - b1["rateC"]) < 1e-6
                )
                extra = f"（已排除前置异常半圈 {_format_c_list(leading_anomaly)}）" if leading_anomaly else ""
                if same_rate:
                    desc = f"同倍率双循环块（{_fmt_num(b0['rateC'], 4)}C×{b0['cycles']} → {_fmt_num(b1['rateC'], 4)}C×{b1['cycles']}），按前导短块切分活化 {_format_c_list(act_cycles)}{extra}"
                else:
                    desc = f"独立前导短循环块后进入长循环，活化 {_format_c_list(act_cycles)}{extra}"
                result.update(
                    activationCycles=act_cycles,
                    baseCycle=base,
                    reason=desc + (f"，正式起始 C{base}" if base is not None else "，尚未进入正式段，保持率基准留空"),
                )
                return result

            if b0["cycles"] <= 10 and b1["cycles"] >= 3 * b0["cycles"]:
                n_pre = b0["endCycle"]
                act_cycles = [c for c in clean_pairs if c <= n_pre]
                base = next((c for c in clean_pairs if c > n_pre), None)
                result.update(
                    activationCycles=act_cycles,
                    baseCycle=base,
                    reason=f"前导循环块（{_format_c_list(act_cycles)}）后进入长循环" + (f"，正式起始 C{base}" if base is not None else "，保持率基准留空"),
                )
                return result

            result["activationCycles"] = []
            result["baseCycle"] = clean_pairs[0] if clean_pairs else (valid_discharges[0] if valid_discharges else None)
            result["reason"] = "双循环块长度差异不足，未自动剥离活化圈"
            result["warnings"].append("双循环块长度相近，保留全部有效圈并建议人工核对起始圈")
            return result

        # 5. Single-stage block (len(blocks) == 1)
        if family == "single_stage" and len(blocks) == 1:
            b0 = blocks[0]
            if b0["cycles"] <= 5 and title_marks_activation:
                result["programType"] = "standalone_activation"
                result["programTypeLabel"] = PROGRAM_TYPE_LABELS["standalone_activation"]
                result["activationCycles"] = [c for c in clean_pairs if c <= b0["endCycle"]] if valid_discharges else []
                result["baseCycle"] = None
                result["reason"] = (
                    f"独立短程序（{b0['cycles']} 圈）且工艺名明示活化/激活，标记为纯活化，"
                    "正式循环保持率基准留空（不混入普通循环比较）"
                )
                return result
            result["programType"] = "cycling"
            result["programTypeLabel"] = PROGRAM_TYPE_LABELS["cycling"]
            result["activationCycles"] = []
            result["baseCycle"] = (clean_pairs[0] if clean_pairs else valid_discharges[0]) if valid_discharges else None
            result["reason"] = "单一循环块且无独立活化标记，保留首个有效循环"
            return result

        if family == "rest_only":
            result["reason"] = "纯静置程序"
            result["warnings"].append("当前文件为纯静置程序，无有效充放循环")
            return result

    # ---- Path B: Graceful fallback without Format 55 procedure (synthetic / older DLL) ----
    result["evidence"] = "执行工步与跨圈脉冲回退"
    if not valid_discharges:
        result["activationCycles"] = []
        result["baseCycle"] = None
        result["reason"] = "当前文件没有有效放电循环"
        return result

    gitt_fb = _fallback_gitt_start(light_steps)
    if gitt_fb is not None:
        first_p_step = gitt_fb["firstStep"]
        first_p_cyc = gitt_fb["firstCycle"] or 1
        # Complete conventional CC/rate charge+discharge pairs strictly BEFORE first_p_cyc.
        act_cycles = [c for c in clean_pairs if c < first_p_cyc]
        p_eval = _evaluate_pulse_region(
            light_steps, first_p_step, gitt_fb["expectedPulseSec"], gitt_fb["expectedRestSec"],
        )
        result.update(
            programType="gitt",
            programTypeLabel=PROGRAM_TYPE_LABELS["gitt"],
            activationCycles=act_cycles,
            baseCycle=None,
            gittFirstPulseStep=first_p_step,
            gittFirstPulseCycle=first_p_cyc,
            gittPulseCount=p_eval["pulseCount"],
            gittLongRestCount=p_eval["longRestCount"],
            gittMaxSameDirRun=p_eval["maxSameDirRun"],
            gittQuality=p_eval["quality"],
            reason=(
                f"检测到跨圈定时脉冲–静置序列（首脉冲 C{first_p_cyc} 第 {first_p_step} 步），"
                + (f"前置常规活化 {_format_c_list(act_cycles)}" if act_cycles else "无前置活化")
            ),
        )
        result["warnings"].extend(p_eval["warnings"])
        return result

    # Fallback cycling / rate current-plateau detection
    from .cex_viewer import detect_post_activation_cycle

    def _weighted_i_from_steps(csteps: list[dict], modes: frozenset[int]) -> float | None:
        wsum = 0.0
        wtot = 0.0
        for st in csteps:
            if st["mode"] not in modes:
                continue
            curr = None
            for val in (st.get("startI"), st.get("endI")):
                if val is not None and math.isfinite(val) and abs(val) > 0:
                    curr = abs(float(val))
                    break
            if curr is None:
                cap = st.get("capacity")
                secs = st.get("seconds") or 0.0
                if cap is not None and secs > 0 and abs(cap) > 0:
                    curr = abs(float(cap)) * 3600.0 / secs
            if curr is None:
                continue
            w = st["seconds"] if (st.get("seconds") or 0.0) > 0 else 1.0
            wsum += curr * w
            wtot += w
        return wsum / wtot if wtot > 0 else None

    rows = rate_rows if rate_rows is not None else [
        {
            "index": c["index"],
            "number": c["number"],
            "qCharge": c["qCharge"],
            "qDischarge": c["qDischarge"],
            "iCharge": _weighted_i_from_steps(by_cycle.get(c["number"], []), CHARGE_MODES),
            "iDischarge": _weighted_i_from_steps(by_cycle.get(c["number"], []), DISCHARGE_MODES),
        }
        for c in light_cycles
    ]
    base, reason = detect_post_activation_cycle(
        rows, mass_mg=mass_mg, activation_limit_ma_g=activation_limit_ma_g,
    )
    if "持续多阶梯倍率测试" in reason:
        act_cycles = clean_pairs[:2]
        eff_base = clean_pairs[2] if len(clean_pairs) >= 3 else None
        result.update(
            programType="rate_test",
            programTypeLabel=PROGRAM_TYPE_LABELS["rate_test"],
            rateDefaultFirstTwoActivation=True,
            activationCycles=act_cycles,
            baseCycle=eff_base,
            reason=(
                f"纯倍率程序（回退识别），默认前 2 圈为活化（{_format_c_list(act_cycles)}），"
                + (f"正式起始 C{eff_base}" if eff_base is not None else "有效充放 ≤ 2 圈，保持率基准留空")
            ),
        )
        return result

    act_cycles = [c for c in clean_pairs if base is not None and c < base]
    result.update(
        programType="cycling",
        programTypeLabel=PROGRAM_TYPE_LABELS["cycling"],
        activationCycles=act_cycles,
        baseCycle=base,
        reason=reason,
    )
    return result


def analyze_cex_protocol(
    file: CexFile,
    *,
    rate_rows: list[dict] | None = None,
    procedures: list[dict] | None = None,
    events: list[dict] | None = None,
    activation_limit_ma_g: float | None = None,
    light_steps: list[dict] | None = None,
    light_cycles: list[dict] | None = None,
) -> dict[str, Any]:
    """Run unified protocol analysis directly on a CexFile instance."""
    read_procs = getattr(file, "read_procedures", None)
    procs = procedures if procedures is not None else (read_procs() if callable(read_procs) else [])
    read_ev = getattr(file, "test_events", None)
    ev = events if events is not None else (read_ev() if callable(read_ev) else [])
    steps = light_steps if light_steps is not None else _read_light_steps(file)
    cycles = light_cycles if light_cycles is not None else _read_light_cycles(file)
    return analyze_protocol_from_data(
        light_cycles=cycles,
        light_steps=steps,
        procedures=procs,
        events=ev,
        rate_rows=rate_rows,
        mass_mg=file.mass_mg,
        activation_limit_ma_g=activation_limit_ma_g,
    )


def build_execution_summary(
    light_steps: list[dict],
    *,
    mass_mg: float | None = None,
    gitt_first_pulse_step: int | None = None,
) -> list[dict]:
    """Collapse executed steps into concise cycle-range blocks (and fold GITT pulse regions)."""
    if not light_steps:
        return []

    has_mass = mass_mg is not None and mass_mg > 0

    def _current_ma_of_step(s: dict) -> float | None:
        for val in (s.get("startI"), s.get("endI")):
            if val is not None and math.isfinite(val) and abs(val) > 0:
                return abs(float(val))
        return None

    def _summarize_step_group(steps: list[dict], label_override: str | None = None) -> dict:
        cycs = [s["cycle"] for s in steps if s.get("cycle") is not None]
        mode_seq: list[str] = []
        for s in steps:
            lbl = s["modeLabel"]
            if not mode_seq or mode_seq[-1] != lbl:
                mode_seq.append(lbl)
        chg_i = [v for s in steps if s["mode"] in CHARGE_MODES and (v := _current_ma_of_step(s)) is not None]
        dis_i = [v for s in steps if s["mode"] in DISCHARGE_MODES and (v := _current_ma_of_step(s)) is not None]
        c_rates = sorted({round(s["cRate"], 4) for s in steps if s.get("cRate") is not None and s["cRate"] > 0})
        end_vs = [s["endV"] for s in steps if s.get("endV") is not None and math.isfinite(s["endV"])]
        durs = [s["seconds"] for s in steps if s["seconds"] >= 0]
        med_dis_ma = float(np.median(dis_i)) if dis_i else None
        med_chg_ma = float(np.median(chg_i)) if chg_i else None
        rep_ma = med_dis_ma if med_dis_ma is not None else med_chg_ma
        spec_ma_g = (1000.0 * rep_ma / mass_mg) if (has_mass and rep_ma is not None) else None
        return {
            "kind": label_override or "steps",
            "cycleStart": min(cycs) if cycs else None,
            "cycleEnd": max(cycs) if cycs else None,
            "cycleCount": len(set(cycs)) if cycs else 0,
            "stepStart": steps[0]["number"],
            "stepEnd": steps[-1]["number"],
            "stepCount": len(steps),
            "modes": mode_seq[:8],
            "plannedCRates": c_rates[:4],
            "currentMa": rep_ma,
            "chargeCurrentMa": med_chg_ma,
            "dischargeCurrentMa": med_dis_ma,
            "specificCurrentMaG": spec_ma_g,
            "totalSeconds": float(sum(durs)),
            "medianStepSeconds": float(np.median(durs)) if durs else 0.0,
            "endVMin": min(end_vs) if end_vs else None,
            "endVMax": max(end_vs) if end_vs else None,
        }

    # Split at GITT start if detected.
    if gitt_first_pulse_step is not None and 1 <= gitt_first_pulse_step <= len(light_steps):
        head_steps = light_steps[:gitt_first_pulse_step - 1]
        tail_steps = light_steps[gitt_first_pulse_step - 1:]
    else:
        head_steps = light_steps
        tail_steps = []

    blocks: list[dict] = []

    # Group head steps by cycle, then merge consecutive cycles sharing identical mode sequence + rounded C rate/current.
    head_by_cycle: dict[int, list[dict]] = defaultdict(list)
    orphan_steps: list[dict] = []
    for s in head_steps:
        if s.get("cycle") is None:
            orphan_steps.append(s)
        else:
            head_by_cycle[s["cycle"]].append(s)

    if orphan_steps:
        blocks.append(_summarize_step_group(orphan_steps))

    current_sig = None
    current_steps: list[dict] = []
    for cyc in sorted(head_by_cycle):
        csteps = head_by_cycle[cyc]
        modes = tuple(s["mode"] for s in csteps)
        rates = tuple(round(s["cRate"], 3) for s in csteps if s.get("cRate") is not None and s["cRate"] > 0)
        if not rates:
            # Round measured discharge/charge current to 2 significant digits for grouping fallback.
            currs = [v for s in csteps if s["mode"] in (CHARGE_MODES | DISCHARGE_MODES) and (v := _current_ma_of_step(s))]
            rates = (round(float(np.median(currs)), 4),) if currs else ()
        sig = (modes, rates)
        if current_sig is not None and sig == current_sig:
            current_steps.extend(csteps)
        else:
            if current_steps:
                blocks.append(_summarize_step_group(current_steps))
            current_sig = sig
            current_steps = list(csteps)
    if current_steps:
        blocks.append(_summarize_step_group(current_steps))

    if tail_steps:
        p_steps = [s for s in tail_steps if s["mode"] in (CHARGE_MODES | DISCHARGE_MODES)]
        r_steps = [s for s in tail_steps if s["mode"] == REST_MODE]
        summary = _summarize_step_group(tail_steps, label_override="gitt_pulse")
        summary.update(
            pulseCount=len(p_steps),
            restCount=len(r_steps),
            typicalPulseSeconds=float(np.median([s["seconds"] for s in p_steps])) if p_steps else None,
            typicalRestSeconds=float(np.median([s["seconds"] for s in r_steps])) if r_steps else None,
            modes=["脉冲", "静置"] if (p_steps and r_steps) else ["脉冲"],
        )
        blocks.append(summary)

    return blocks


def summarize_test_events(events: list[dict]) -> dict[str, Any]:
    """Summarize event list into terminal status and grouped counts."""
    counts = Counter(ev.get("category", "other") for ev in events)
    terminal_label = "未提供"
    if events:
        if counts.get("complete"):
            terminal_label = "测试完成"
        elif counts.get("user_stop"):
            terminal_label = "用户终止"
        elif counts.get("voltage_protect"):
            terminal_label = "电压/安全保护停止"
        elif counts.get("cv_inherit_fail"):
            terminal_label = "恒压参数继承失败"
        elif counts.get("abnormal_end"):
            terminal_label = "非正常结束或仍在测"
        else:
            terminal_label = events[-1].get("message") or "未知"

    highlight_order = [
        ("complete", "测试完成"),
        ("user_stop", "用户终止"),
        ("voltage_protect", "电压/安全保护"),
        ("abnormal_end", "非正常结束/仍在测"),
        ("abnormal_exit", "非正常退出"),
        ("pc_protect", "卡机保护停止"),
        ("channel_recover", "通道恢复运行"),
        ("force_jump", "强制跳转"),
        ("mass_changed", "测试中改质量"),
        ("cv_inherit_fail", "恒压继承失败"),
        ("time_error", "记录时间异常"),
        ("ignored_record", "忽略不可识别记录"),
    ]
    badges = [
        {"category": cat, "label": label, "count": counts[cat]}
        for cat, label in highlight_order
        if counts.get(cat, 0) > 0
    ]
    return {"terminalStatus": terminal_label, "total": len(events), "badges": badges}


def build_procedure_payload(file: CexFile, doc_info: dict | None = None) -> dict[str, Any]:
    """Build full lazy-loaded payload for the `cex.procedure` command."""
    procedures = file.read_procedures()
    events = file.test_events()
    light_steps = _read_light_steps(file)
    light_cycles = _read_light_cycles(file)
    return build_procedure_from_data(procedures, events, light_steps, light_cycles, file.mass_mg)


def build_procedure_from_data(
    procedures: list[dict], events: list[dict], light_steps: list[dict],
    light_cycles: list[dict], mass_mg: float | None,
) -> dict[str, Any]:
    """Use identical analysis and presentation for native and persisted step data."""
    analysis = analyze_protocol_from_data(
        procedures=procedures, events=events, light_steps=light_steps,
        light_cycles=light_cycles, mass_mg=mass_mg,
    )
    exec_summary = build_execution_summary(
        light_steps,
        mass_mg=mass_mg,
        gitt_first_pulse_step=analysis.get("gittFirstPulseStep"),
    )
    event_summary = summarize_test_events(events)
    return {
        "source": analysis["source"],
        "massMg": mass_mg,
        "hasPlanStepMapping": any(s.get("hasPlanStepId") for s in light_steps),
        "plannedProcedures": procedures,
        "executionSummary": exec_summary,
        "testEvents": events,
        "eventSummary": event_summary,
        "analysisSummary": analysis,
    }


def _format_c_rate_label(rate_c: float) -> str:
    if 0.01 <= rate_c < 100.0:
        rounded = round(rate_c, 3)
        text = f"{rounded:.3f}".rstrip("0").rstrip(".")
    else:
        text = f"{rate_c:.3g}"
    return f"{text}C"


def _native_discharge_c_rate_for_cycle(
    cycle_num: int,
    csteps: list[dict],
    planned_blocks: list[dict],
) -> float | None:
    """Resolve native C-rate for a cycle strictly from recorded step C-rate or Format 55 plan.

    Never estimates/guesses C-rate from measured current when nominal capacity is missing.
    """
    step_rates = [
        float(s["cRate"])
        for s in csteps
        if s["mode"] in DISCHARGE_MODES
        and s.get("cRate") is not None
        and math.isfinite(float(s["cRate"]))
        and float(s["cRate"]) > 0
    ]
    if step_rates:
        return round(float(np.median(step_rates)), 4)

    for block in planned_blocks:
        start_c = block.get("startCycle")
        end_c = block.get("endCycle")
        rate_c = block.get("rateC")
        if (
            start_c is not None
            and end_c is not None
            and start_c <= cycle_num <= end_c
            and rate_c is not None
            and math.isfinite(float(rate_c))
            and float(rate_c) > 0
        ):
            return round(float(rate_c), 4)
    return None


def extract_rate_profile_from_data(
    *,
    light_cycles: list[dict],
    light_steps: list[dict],
    procedures: list[dict] | None = None,
    mass_mg: float | None = None,
) -> dict[str, Any]:
    """Extract sequential native C-rate stages in original cycle order (never merging revisits)."""
    has_mass = mass_mg is not None and math.isfinite(mass_mg) and mass_mg > 0
    procs = [p for p in (procedures or []) if p.get("available")]
    planned_blocks = (procs[-1].get("blocks") or []) if procs else []

    steps_by_cycle: dict[int, list[dict]] = defaultdict(list)
    for st in light_steps:
        if st.get("cycle") is not None:
            steps_by_cycle[int(st["cycle"])].append(st)

    # Group consecutive valid discharge cycles sharing the same native C-rate.
    raw_stages: list[dict[str, Any]] = []
    visit_counts: Counter[float] = Counter()
    for row in light_cycles:
        cyc_num = int(row["number"])
        q_dis = row.get("qDischarge")
        sq_dis = row.get("sqDischarge")
        if sq_dis is None and has_mass and q_dis is not None:
            sq_dis = float(q_dis) * 1000.0 / float(mass_mg)
        if q_dis is None or not math.isfinite(float(q_dis)) or float(q_dis) <= 0:
            continue
        c_rate = _native_discharge_c_rate_for_cycle(cyc_num, steps_by_cycle.get(cyc_num, []), planned_blocks)
        if c_rate is None:
            continue
        point = {
            "cycle": cyc_num,
            "rateC": c_rate,
            "qDischarge": float(q_dis),
            "sqDischarge": float(sq_dis) if (sq_dis is not None and math.isfinite(float(sq_dis))) else None,
            "efficiency": (
                float(row["efficiency"])
                if row.get("efficiency") is not None and math.isfinite(float(row["efficiency"]))
                else None
            ),
        }
        if raw_stages and abs(raw_stages[-1]["rateC"] - c_rate) <= 1e-4 and raw_stages[-1]["cycleEnd"] + 1 == cyc_num:
            raw_stages[-1]["cycles"].append(point)
            raw_stages[-1]["cycleEnd"] = cyc_num
        else:
            visit_counts[c_rate] += 1
            label = _format_c_rate_label(c_rate)
            raw_stages.append({
                "stageIndex": len(raw_stages),
                "rateC": c_rate,
                "label": label,
                "visit": visit_counts[c_rate],
                "stageKey": f"{label}#{visit_counts[c_rate]}",
                "cycleStart": cyc_num,
                "cycleEnd": cyc_num,
                "cycles": [point],
            })

    distinct_rates = {round(st["rateC"], 4) for st in raw_stages}
    if len(distinct_rates) < 2:
        reason = (
            "未检测到多档原生倍率工步（仅读取原生记录的 C 倍率，不从电流猜测）"
            if len(distinct_rates) == 0
            else f"当前文件仅含单一倍率档（{raw_stages[0]['label']}），非多档倍率阶梯测试"
        )
        return {
            "hasMass": has_mass,
            "hasRateProfile": False,
            "reason": reason,
            "distinctRates": len(distinct_rates),
            "stages": [],
            "baselineSq": None,
            "baselineQ": None,
        }

    # 排除真实“前置活化 + 恒流长循环”（绝不将 0.1C 活化 1–8 圈 + 0.2C/0.5C 循环误判为 2 档倍率阶梯）
    # 以及 Format 55 明确标定为 GITT 脉冲–静置的程序。
    plan = procs[-1] if procs else None
    plan_family = plan.get("family") if plan else None
    if plan_family == "pulse_rest":
        return {
            "hasMass": has_mass,
            "hasRateProfile": False,
            "reason": "检测到 GITT 脉冲–静置程序，非多档倍率阶梯测试",
            "distinctRates": len(distinct_rates),
            "stages": [],
            "baselineSq": None,
            "baselineQ": None,
        }

    if len(raw_stages) == 2:
        st0, st1 = raw_stages[0], raw_stages[1]
        n0, n1 = len(st0["cycles"]), len(st1["cycles"])
        r0, r1 = st0["rateC"], st1["rateC"]
        # 执行阶段特征：仅 2 档、首档为更低倍率短活化（1–8 圈）、次档为恒流长循环（>20 圈或 >=3×首档且 >10 圈）
        exec_is_act_plus_cycling = (
            r0 < r1 - 1e-6
            and n0 <= 8
            and (n1 > 20 or (n1 >= 3 * n0 and n1 > 10))
        )
        # 计划程序特征（Format 55 常规 2 段循环，即使仍在测中期也准确排除）
        plan_is_act_plus_cycling = False
        if plan_family == "cycling" and len(planned_blocks) == 2:
            b0, b1 = planned_blocks[0], planned_blocks[1]
            pb0 = int(b0.get("cycles") or 0)
            pb1 = int(b1.get("cycles") or 0)
            pr0 = b0.get("rateC")
            pr1 = b1.get("rateC")
            if (
                pb0 <= 10
                and (pb1 > 20 or (pb1 >= 3 * max(1, pb0) and pb1 > 10))
                and (pr0 is None or pr1 is None or float(pr0) < float(pr1) - 1e-6)
            ):
                plan_is_act_plus_cycling = True

        if exec_is_act_plus_cycling or plan_is_act_plus_cycling:
            return {
                "hasMass": has_mass,
                "hasRateProfile": False,
                "reason": (
                    f"仅检测到前置活化（{st0['label']} × {n0} 圈）+ 恒流循环（{st1['label']} × {n1} 圈），"
                    "非多档倍率阶梯测试"
                ),
                "distinctRates": len(distinct_rates),
                "stages": [],
                "baselineSq": None,
                "baselineQ": None,
            }

    stages: list[dict[str, Any]] = []
    for st in raw_stages:
        sq_vals = [p["sqDischarge"] for p in st["cycles"] if p["sqDischarge"] is not None]
        q_vals = [p["qDischarge"] for p in st["cycles"] if p["qDischarge"] is not None]
        stages.append({
            **st,
            "cycleCount": len(st["cycles"]),
            "midCycle": (st["cycleStart"] + st["cycleEnd"]) / 2.0,
            "meanSqDischarge": float(np.mean(sq_vals)) if sq_vals else None,
            "meanQDischarge": float(np.mean(q_vals)) if q_vals else None,
            "lastSqDischarge": sq_vals[-1] if sq_vals else None,
            "lastQDischarge": q_vals[-1] if q_vals else None,
        })

    baseline_sq = stages[0]["meanSqDischarge"]
    baseline_q = stages[0]["meanQDischarge"]
    return {
        "hasMass": has_mass,
        "hasRateProfile": True,
        "reason": f"识别到 {len(stages)} 段连续原生倍率阶梯（{len(distinct_rates)} 个倍率档）",
        "distinctRates": len(distinct_rates),
        "stages": stages,
        "baselineSq": baseline_sq,
        "baselineQ": baseline_q,
    }


def extract_rate_profile(file: CexFile) -> dict[str, Any]:
    """Extract sequential native C-rate stages directly from a CexFile instance."""
    read_procs = getattr(file, "read_procedures", None)
    procs = read_procs() if callable(read_procs) else []
    light_steps = _read_light_steps(file)
    sq_col = CYCLE_COLUMNS["sqDischarge"]
    q_col = CYCLE_COLUMNS["qDischarge"]
    eff_col = CYCLE_COLUMNS["efficiency"]
    has_mass = file.mass_mg is not None and file.mass_mg > 0
    light_cycles = [
        {
            "index": idx,
            "number": idx + 1,
            "qDischarge": file.value(q_col, idx),
            "sqDischarge": file.value(sq_col, idx) if has_mass else None,
            "efficiency": file.value(eff_col, idx),
        }
        for idx in range(file.counts["cycles"])
    ]
    return extract_rate_profile_from_data(
        light_cycles=light_cycles,
        light_steps=light_steps,
        procedures=procs,
        mass_mg=file.mass_mg,
    )
