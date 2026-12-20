"""GITT (Galvanostatic Intermittent Titration Technique) detection, Weppner-Huggins fitting, and diagnostics for LAND CEX files.

Supports both common LAND GITT program families without relying on native cycle boundaries:
- Program A (Rest-first): Rest -> Pulse -> jump back to Rest until cutoff; every boundary pulse retains full pre/post rest.
- Program B (Pulse-first with rest-skip): Pulse -> conditional jump directly to opposite-polarity pulse on cutoff -> Rest -> loop;
  boundary pulses at direction reversals lack post-rest or pre-rest and are automatically flagged/excluded from dEs calculation.
"""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass
from itertools import pairwise
from typing import Any

import numpy as np

from .cex_native import RECORD_COLUMNS, REST_MODE, STEP_COLUMNS, CexError, CexFile

GITT_ALGORITHM = "cex-gitt-1"
CHARGE_MODES = {0x03, 0x76}
DISCHARGE_MODES = {0x02, 0x75}
DEFAULT_DIAMETER_MM = 13.0
DEFAULT_AREA_CM2 = math.pi * (DEFAULT_DIAMETER_MM / 20.0) ** 2

MATERIAL_PRESETS: dict[str, dict[str, Any]] = {
    "ncm90": {
        "label": "高镍 NCM90+ / N91",
        "molarMass": 97.6,
        "molarVolume": 20.5,
        "density": 4.76,
    },
    "ncm811": {
        "label": "NCM811",
        "molarMass": 97.28,
        "molarVolume": 20.4,
        "density": 4.77,
    },
    "ncm622": {
        "label": "NCM622",
        "molarMass": 96.93,
        "molarVolume": 20.4,
        "density": 4.75,
    },
    "lco": {
        "label": "LiCoO2 (LCO)",
        "molarMass": 97.87,
        "molarVolume": 19.38,
        "density": 5.05,
    },
    "lfp": {
        "label": "LiFePO4 (LFP)",
        "molarMass": 157.76,
        "molarVolume": 43.82,
        "density": 3.60,
    },
}

ISSUE_LABELS: dict[str, str] = {
    "no_pre_rest": "缺少脉冲前静置（无法确定平衡初态 E0）",
    "no_post_rest": "缺少脉冲后静置（无法确定稳态终值 Es）",
    "short_pulse": "脉冲时长不足（疑似截止/中断）",
    "short_pre_rest": "前静置时长偏短（初态可能未充分弛豫）",
    "short_post_rest": "后静置时长偏短（终态可能未充分弛豫）",
    "low_r2": "E–√t 线性度低于阈值",
    "bad_sign_des": "ΔEs 与充放电方向相反或接近零",
    "bad_sign_det": "ΔEt 与充放电方向相反或接近零",
    "unrelaxed": "静置末段电压仍在明显漂移（未完全弛豫）",
    "few_points": "脉冲采样点数不足",
}

HARD_ISSUES = frozenset({
    "no_pre_rest",
    "no_post_rest",
    "short_pulse",
    "low_r2",
    "bad_sign_des",
    "bad_sign_det",
    "few_points",
})


@dataclass(frozen=True)
class GittSettings:
    geometry_mode: str = "area"  # "area" | "sphere" | "length"
    material_preset: str = "ncm90"
    molar_mass: float = 97.6  # g/mol
    molar_volume: float = 20.5  # cm^3/mol
    diameter_mm: float | None = DEFAULT_DIAMETER_MM
    area_cm2: float = DEFAULT_AREA_CM2
    particle_radius_um: float = 5.0
    diffusion_length_um: float = 10.0
    method: str = "sqrt_fit"  # "sqrt_fit" | "two_point"
    fit_skip_s: float = 10.0
    fit_end_pct: float = 100.0
    two_point_skip_first: bool = False
    min_r2: float = 0.90
    min_pulse_ratio: float = 0.80
    min_rest_ratio: float = 0.50
    min_pulse_s: float = 5.0
    max_pulse_s: float = 3600.0
    min_pulses_per_segment: int = 3

    @classmethod
    def read(cls, raw: dict | None) -> GittSettings:
        if raw is None:
            return cls()
        if not isinstance(raw, dict):
            raise CexError("GITT 拟合参数格式无效")

        def _float(key: str, default: float, lo: float, hi: float, label: str) -> float:
            val = raw.get(key, default)
            if val is None or val == "":
                return default
            try:
                num = float(val)
            except (TypeError, ValueError) as exc:
                raise CexError(f"GITT 参数「{label}」无效") from exc
            if not math.isfinite(num) or not lo <= num <= hi:
                raise CexError(f"GITT 参数「{label}」超出范围（{lo}–{hi}）")
            return num

        def _int(key: str, default: int, lo: int, hi: int, label: str) -> int:
            val = raw.get(key, default)
            if val is None or val == "":
                return default
            try:
                num = int(val)
            except (TypeError, ValueError) as exc:
                raise CexError(f"GITT 参数「{label}」无效") from exc
            if not lo <= num <= hi:
                raise CexError(f"GITT 参数「{label}」超出范围（{lo}–{hi}）")
            return num

        geometry_mode = str(raw.get("geometryMode") or "area")
        if geometry_mode not in {"area", "sphere", "length"}:
            raise CexError("几何模型必须是电极面积、球形颗粒或特征长度")

        method = str(raw.get("method") or "sqrt_fit")
        if method not in {"sqrt_fit", "two_point"}:
            raise CexError("ΔEt 提取方式必须是 E–√t 线性拟合或两点差值")

        material_preset = str(raw.get("materialPreset") or "ncm90")
        molar_mass = _float("molarMass", 97.6, 1.0, 2000.0, "摩尔质量")
        molar_volume = _float("molarVolume", 20.5, 0.5, 500.0, "摩尔体积")

        raw_diam = raw.get("diameterMm", DEFAULT_DIAMETER_MM)
        diameter_mm: float | None
        if raw_diam is None or raw_diam == "":
            diameter_mm = None
        else:
            diameter_mm = _float("diameterMm", DEFAULT_DIAMETER_MM, 0.5, 500.0, "极片直径")

        if raw.get("areaCm2") not in (None, ""):
            area_cm2 = _float("areaCm2", DEFAULT_AREA_CM2, 1e-4, 1e5, "电极面积")
        elif diameter_mm is not None:
            area_cm2 = math.pi * (diameter_mm / 20.0) ** 2
        else:
            area_cm2 = DEFAULT_AREA_CM2

        particle_radius_um = _float("particleRadiusUm", 5.0, 0.01, 5000.0, "颗粒半径")
        diffusion_length_um = _float("diffusionLengthUm", 10.0, 0.01, 50000.0, "特征扩散长度")
        fit_skip_s = _float("fitSkipSec", 10.0, 0.0, 1800.0, "跳过初期瞬态时间")
        fit_end_pct = _float("fitEndPct", 100.0, 20.0, 100.0, "拟合截止比例")
        two_point_skip_first = bool(raw.get("twoPointSkipFirst", False))
        min_r2 = _float("minR2", 0.90, 0.0, 0.9999, "最小 R²")
        min_pulse_ratio = _float("minPulseRatio", 0.80, 0.1, 1.0, "最短有效脉冲比例")
        min_rest_ratio = _float("minRestRatio", 0.50, 0.0, 1.0, "最短有效静置比例")
        min_pulse_s = _float("minPulseSec", 5.0, 1.0, 3600.0, "最短脉冲时长")
        max_pulse_s = _float("maxPulseSec", 3600.0, min_pulse_s, 86400.0, "最长脉冲时长")
        min_pulses = _int("minPulsesPerSegment", 3, 2, 100, "每段最少脉冲数")

        return cls(
            geometry_mode=geometry_mode,
            material_preset=material_preset,
            molar_mass=molar_mass,
            molar_volume=molar_volume,
            diameter_mm=diameter_mm,
            area_cm2=area_cm2,
            particle_radius_um=particle_radius_um,
            diffusion_length_um=diffusion_length_um,
            method=method,
            fit_skip_s=fit_skip_s,
            fit_end_pct=fit_end_pct,
            two_point_skip_first=two_point_skip_first,
            min_r2=min_r2,
            min_pulse_ratio=min_pulse_ratio,
            min_rest_ratio=min_rest_ratio,
            min_pulse_s=min_pulse_s,
            max_pulse_s=max_pulse_s,
            min_pulses_per_segment=min_pulses,
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "geometryMode": self.geometry_mode,
            "materialPreset": self.material_preset,
            "molarMass": self.molar_mass,
            "molarVolume": self.molar_volume,
            "diameterMm": self.diameter_mm,
            "areaCm2": self.area_cm2,
            "particleRadiusUm": self.particle_radius_um,
            "diffusionLengthUm": self.diffusion_length_um,
            "method": self.method,
            "fitSkipSec": self.fit_skip_s,
            "fitEndPct": self.fit_end_pct,
            "twoPointSkipFirst": self.two_point_skip_first,
            "minR2": self.min_r2,
            "minPulseRatio": self.min_pulse_ratio,
            "minRestRatio": self.min_rest_ratio,
            "minPulseSec": self.min_pulse_s,
            "maxPulseSec": self.max_pulse_s,
            "minPulsesPerSegment": self.min_pulses_per_segment,
        }

    def stable_hash(self, mass_override_mg: float | None = None, segment_ids: list[str] | None = None) -> str:
        payload = {
            "algorithm": GITT_ALGORITHM,
            "settings": self.to_dict(),
            "massOverrideMg": mass_override_mg,
            "segments": sorted(segment_ids) if segment_ids is not None else None,
        }
        return hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8")).hexdigest()[:24]


@dataclass
class _StepMeta:
    index: int  # 0-based
    mode: int
    cycle: int | None  # 1-based
    first_rec: int
    end_rec: int
    duration_s: float
    capacity_mah: float
    specific_capacity: float | None
    start_v: float | None
    end_v: float | None
    current_ma: float


def _read_step_metas(file: CexFile) -> list[_StepMeta]:
    n_steps = file.counts["steps"]
    metas: list[_StepMeta] = []
    for s in range(n_steps):
        mode = file.step_mode(s)
        r0, r1 = file.step_span(s)
        sec = file.value(STEP_COLUMNS["seconds"], s)
        if sec is None or not math.isfinite(sec) or sec < 0:
            if r1 > r0:
                t0 = file.value(RECORD_COLUMNS["stepTime"], r0)
                t1 = file.value(RECORD_COLUMNS["stepTime"], r1 - 1)
                sec = (t1 - t0) if (t0 is not None and t1 is not None and t1 >= t0) else 0.0
            else:
                sec = 0.0
        cap = file.value(STEP_COLUMNS["capacity"], s)
        scap = file.value(STEP_COLUMNS["specificCapacity"], s)
        sv = file.value(STEP_COLUMNS["startV"], s)
        ev = file.value(STEP_COLUMNS["endV"], s)
        si = file.value(STEP_COLUMNS["startI"], s)
        ei = file.value(STEP_COLUMNS["endI"], s)
        if si is not None and abs(si) > 0:
            curr = float(si)
        elif ei is not None and abs(ei) > 0:
            curr = float(ei)
        elif r1 > r0:
            mid_i = file.value(RECORD_COLUMNS["current"], (r0 + r1) // 2)
            curr = float(mid_i) if mid_i is not None else 0.0
        else:
            curr = 0.0
        cyc = file.dll.GetCycleFromStep(file.handle, s)
        metas.append(_StepMeta(
            index=s,
            mode=mode,
            cycle=cyc + 1 if cyc >= 0 else None,
            first_rec=r0,
            end_rec=r1,
            duration_s=float(sec),
            capacity_mah=abs(float(cap)) if cap is not None else 0.0,
            specific_capacity=abs(float(scap)) if scap is not None else None,
            start_v=sv,
            end_v=ev,
            current_ma=curr,
        ))
    return metas


def _direction_of_mode(mode: int) -> str | None:
    if mode in CHARGE_MODES:
        return "charge"
    if mode in DISCHARGE_MODES:
        return "discharge"
    return None


def _detect_from_metas(
    metas: list[_StepMeta],
    settings: GittSettings,
    *,
    protocol_hint: dict[str, Any] | None = None,
) -> dict[str, Any]:
    n_steps = len(metas)
    raw_runs: list[dict[str, Any]] = []
    cur: dict[str, Any] | None = None

    for m in metas:
        if m.mode == REST_MODE:
            continue
        direction = _direction_of_mode(m.mode)
        is_short_cc = (
            direction is not None
            and settings.min_pulse_s <= m.duration_s <= settings.max_pulse_s
            and m.end_rec > m.first_rec
        )
        if is_short_cc:
            if cur is not None and cur["direction"] == direction and (m.index - cur["last_index"] <= 2):
                # Allow 0 or 1 REST step between consecutive same-direction pulses
                gap_ok = (m.index == cur["last_index"] + 1) or (metas[m.index - 1].mode == REST_MODE)
                if gap_ok:
                    cur["pulses"].append(m.index)
                    cur["last_index"] = m.index
                    continue
            if cur is not None:
                raw_runs.append(cur)
            cur = {"direction": direction, "pulses": [m.index], "last_index": m.index}
        else:
            if cur is not None:
                raw_runs.append(cur)
                cur = None
    if cur is not None:
        raw_runs.append(cur)

    # Filter runs: must have enough pulses and actually interleave REST steps (not pure rate step test)
    segments: list[dict[str, Any]] = []
    gitt_step_indices: set[int] = set()

    for run in raw_runs:
        pulses: list[int] = run["pulses"]
        if len(pulses) < settings.min_pulses_per_segment:
            continue
        internal_rests = sum(
            1 for a, b in pairwise(pulses)
            if b - a == 2 and metas[a + 1].mode == REST_MODE
        )
        if internal_rests < max(1, (len(pulses) - 1) // 2):
            continue

        seg_idx = len(segments) + 1
        direction = run["direction"]
        pulse_durs = [metas[p].duration_s for p in pulses]
        nominal_pulse_s = float(np.median(pulse_durs))

        rest_durs: list[float] = []
        paired_count = 0
        for p in pulses:
            pre_is_rest = p > 0 and metas[p - 1].mode == REST_MODE and metas[p - 1].end_rec > metas[p - 1].first_rec
            post_is_rest = (
                p + 1 < n_steps
                and metas[p + 1].mode == REST_MODE
                and metas[p + 1].end_rec > metas[p + 1].first_rec
            )
            if pre_is_rest:
                rest_durs.append(metas[p - 1].duration_s)
            if post_is_rest:
                rest_durs.append(metas[p + 1].duration_s)
            if pre_is_rest and post_is_rest:
                paired_count += 1
            gitt_step_indices.add(p)

        nominal_rest_s = float(np.median(rest_durs)) if rest_durs else 0.0
        currents = [abs(metas[p].current_ma) for p in pulses if abs(metas[p].current_ma) > 0]
        mean_current_ma = float(np.median(currents)) if currents else 0.0

        first_p, last_p = pulses[0], pulses[-1]
        first_pre_rest = first_p > 0 and metas[first_p - 1].mode == REST_MODE
        last_post_rest = last_p + 1 < n_steps and metas[last_p + 1].mode == REST_MODE

        warnings: list[str] = []
        if not first_pre_rest:
            warnings.append("首脉冲缺前静置（已自动排除）")
        elif nominal_rest_s > 0 and metas[first_p - 1].duration_s < settings.min_rest_ratio * nominal_rest_s:
            warnings.append(f"首脉冲前静置偏短（{metas[first_p - 1].duration_s:.0f} s）")
        if not last_post_rest:
            if last_p == n_steps - 1:
                warnings.append("末脉冲无后静置（测试在此终止）")
            else:
                warnings.append("末脉冲缺后静置（截止直跳反向，已自动排除）")
        elif nominal_rest_s > 0 and metas[last_p + 1].duration_s < settings.min_rest_ratio * nominal_rest_s:
            warnings.append(f"末脉冲后静置截断（{metas[last_p + 1].duration_s:.0f} s）")

        last_truncated = metas[last_p].duration_s < settings.min_pulse_ratio * nominal_pulse_s
        if last_truncated:
            warnings.append(f"末脉冲时长偏短（{metas[last_p].duration_s:.0f} s / {nominal_pulse_s:.0f} s）")

        vs = [
            v for p in pulses
            for v in (metas[p].start_v, metas[p].end_v)
            if v is not None and math.isfinite(v)
        ]
        cycles = [metas[p].cycle for p in pulses if metas[p].cycle is not None]
        total_cap = sum(metas[p].capacity_mah for p in pulses)
        spec_caps = [metas[p].specific_capacity for p in pulses if metas[p].specific_capacity is not None]
        total_spec_cap = sum(spec_caps) if len(spec_caps) == len(pulses) else None

        # Step span includes flanking rests belonging to this half-cycle
        span_start = first_p - 1 if first_pre_rest else first_p
        span_end = last_p + 1 if last_post_rest else last_p

        segments.append({
            "id": f"seg-{seg_idx}",
            "index": seg_idx,
            "direction": direction,
            "label": f"GITT {'充电' if direction == 'charge' else '放电'} #{seg_idx}",
            "cycleSpan": [min(cycles), max(cycles)] if cycles else None,
            "stepSpan": [span_start + 1, span_end + 1],
            "pulseSteps": [p + 1 for p in pulses],
            "pulseCount": len(pulses),
            "pairedCount": paired_count,
            "nominalPulseSec": nominal_pulse_s,
            "nominalRestSec": nominal_rest_s,
            "meanCurrentMa": mean_current_ma,
            "totalCapacityMah": total_cap,
            "totalSpecificCapacity": total_spec_cap,
            "voltageRange": [min(vs), max(vs)] if vs else None,
            "complete": not last_truncated and not (last_p == n_steps - 1 and not last_post_rest),
            "warnings": warnings,
        })

    # Determine first pulse boundary without hardcoded >3600s threshold and without counting
    # a pre-charge step that shares the same native cycle as the first pulse.
    hint_is_gitt = bool(protocol_hint and protocol_hint.get("programType") == "gitt")
    hint_step = protocol_hint.get("gittFirstPulseStep") if hint_is_gitt else None
    hint_cycle = protocol_hint.get("gittFirstPulseCycle") if hint_is_gitt else None
    hint_act = list(protocol_hint.get("activationCycles") or []) if hint_is_gitt else None
    hint_quality = protocol_hint.get("gittQuality") if hint_is_gitt else None
    hint_warnings = [
        w for w in (protocol_hint.get("warnings") or [])
        if any(k in w for k in ("脉冲", "静置", "换向", "拟合", "强制跳转", "放电"))
    ] if hint_is_gitt else []

    if hint_step is not None and 1 <= hint_step <= n_steps:
        first_pulse_step_num: int | None = int(hint_step)
        first_gitt_step = first_pulse_step_num - 1
        first_pulse_cycle: int | None = int(hint_cycle) if hint_cycle is not None else metas[first_gitt_step].cycle
    elif segments:
        first_pulse_step_num = int(segments[0]["pulseSteps"][0])
        first_gitt_step = first_pulse_step_num - 1
        first_pulse_cycle = metas[first_gitt_step].cycle
    else:
        first_pulse_step_num = None
        first_gitt_step = 0
        first_pulse_cycle = None

    pre_cc_steps = [
        m for m in metas[:first_gitt_step]
        if _direction_of_mode(m.mode) is not None
        and (first_pulse_cycle is None or m.cycle is None or m.cycle < first_pulse_cycle)
    ]
    if hint_act is not None:
        pre_cycles = sorted(set(int(c) for c in hint_act))
    elif first_pulse_step_num is not None:
        chg_cycles = {m.cycle for m in pre_cc_steps if m.cycle is not None and m.mode in CHARGE_MODES}
        dis_cycles = {m.cycle for m in pre_cc_steps if m.cycle is not None and m.mode in DISCHARGE_MODES}
        pre_cycles = sorted(chg_cycles & dis_cycles)
    else:
        pre_cycles = []

    pulse_quality: str | None = None
    pulse_warnings: list[str] = list(hint_warnings)
    if hint_quality is not None:
        pulse_quality = str(hint_quality)
    elif segments:
        pulse_quality = "normal"

    inter_skip = 0
    inter_rest = 0
    for seg_a, seg_b in pairwise(segments):
        end_p = seg_a["pulseSteps"][-1] - 1
        start_p = seg_b["pulseSteps"][0] - 1
        if start_p == end_p + 1:
            inter_skip += 1
        elif start_p == end_p + 2 and metas[end_p + 1].mode == REST_MODE:
            inter_rest += 1

    if not segments:
        if hint_is_gitt and first_pulse_step_num is not None:
            protocol_style = "abnormal_pulse"
            protocol_label = "已进入 GITT 脉冲区（序列异常，不自动拟合）"
            pulse_quality = "abnormal"
        else:
            protocol_style = "none"
            protocol_label = "未检测到 GITT 脉冲–静置序列"
    elif inter_skip > 0 and inter_rest == 0:
        protocol_style = "pulse_first_skip"
        protocol_label = "先脉冲后静置（截止直跳反向脉冲）"
    elif inter_rest > 0 and inter_skip == 0:
        protocol_style = "rest_first"
        protocol_label = "先静置后脉冲（边界完整静置）"
    elif inter_skip == 0 and inter_rest == 0:
        first_p = segments[0]["pulseSteps"][0] - 1
        has_pre = first_p > 0 and metas[first_p - 1].mode == REST_MODE
        protocol_style = "rest_first" if has_pre else "pulse_first_skip"
        protocol_label = "先静置后脉冲（边界完整静置）" if has_pre else "先脉冲后静置（无前静置）"
    else:
        protocol_style = "mixed"
        protocol_label = "脉冲–静置 GITT（混合边界）"

    return {
        "detected": len(segments) > 0,
        "protocolStyle": protocol_style,
        "protocolLabel": protocol_label,
        "preConditioningCycles": len(pre_cycles),
        "preConditioningCycleNumbers": pre_cycles,
        "preConditioningCcSteps": len(pre_cc_steps),
        "firstPulseStep": first_pulse_step_num,
        "firstPulseCycle": first_pulse_cycle,
        "pulseQuality": pulse_quality,
        "pulseWarnings": pulse_warnings,
        "segmentCount": len(segments),
        "chargeSegments": sum(1 for s in segments if s["direction"] == "charge"),
        "dischargeSegments": sum(1 for s in segments if s["direction"] == "discharge"),
        "segments": segments,
    }


def detect_gitt(
    file: CexFile,
    settings: GittSettings | None = None,
    *,
    protocol_hint: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Scan a CEX file's executed steps and identify all GITT half-cycle segments."""
    cfg = settings or GittSettings()
    metas = _read_step_metas(file)
    result = _detect_from_metas(metas, cfg, protocol_hint=protocol_hint)
    return {
        "algorithm": GITT_ALGORITHM,
        "massMg": file.mass_mg,
        "presets": MATERIAL_PRESETS,
        "defaults": GittSettings().to_dict(),
        **result,
    }


def _characteristic_length_cm(settings: GittSettings, mass_mg: float | None) -> tuple[float, str]:
    if settings.geometry_mode == "area":
        if mass_mg is None or not math.isfinite(mass_mg) or mass_mg <= 0:
            raise CexError("电极面积模型需要有效的活性物质质量（mg），请先设置活性物质或填写质量覆盖值")
        mass_g = mass_mg / 1000.0
        l_cm = (mass_g * settings.molar_volume) / (settings.molar_mass * settings.area_cm2)
        return l_cm, "mB*VM/(MB*S)"
    if settings.geometry_mode == "sphere":
        l_cm = (settings.particle_radius_um * 1e-4) / 3.0
        return l_cm, "Rs/3"
    l_cm = settings.diffusion_length_um * 1e-4
    return l_cm, "L"


def _read_step_arrays(file: CexFile, r0: int, r1: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    if r1 <= r0:
        empty = np.empty(0, dtype=np.float64)
        return empty, empty, empty
    handle = file.handle
    read = file.dll.GetDataAsDouble
    t_col = RECORD_COLUMNS["stepTime"]
    v_col = RECORD_COLUMNS["voltage"]
    i_col = RECORD_COLUMNS["current"]
    t_mul = file.multiplier(t_col)
    v_mul = file.multiplier(v_col)
    i_mul = file.multiplier(i_col)
    n = r1 - r0
    t = np.fromiter((read(handle, t_col.code, idx) for idx in range(r0, r1)), dtype=np.float64, count=n) * t_mul
    v = np.fromiter((read(handle, v_col.code, idx) for idx in range(r0, r1)), dtype=np.float64, count=n) * v_mul
    curr = np.fromiter((read(handle, i_col.code, idx) for idx in range(r0, r1)), dtype=np.float64, count=n) * i_mul
    return t, v, curr


def _fit_sqrt_t(
    t: np.ndarray,
    v: np.ndarray,
    tau_s: float,
    fit_skip_s: float,
    fit_end_pct: float,
) -> tuple[float | None, float | None, float | None, float | None, float, float]:
    """Fit E vs sqrt(t) over [t_lo, t_hi] and return (slope, intercept, r2, dEt_fit, t_lo, t_hi)."""
    finite = np.isfinite(t) & np.isfinite(v)
    t_rel = t[finite] - t[finite][0] if np.any(finite) else np.empty(0)
    v_ok = v[finite]
    if t_rel.size < 3 or tau_s <= 0:
        return None, None, None, None, 0.0, tau_s

    t_hi = tau_s * (fit_end_pct / 100.0)
    t_lo = min(fit_skip_s, 0.5 * t_hi)
    mask = (t_rel > 0) & (t_rel >= t_lo) & (t_rel <= t_hi + 1e-9)
    if int(np.sum(mask)) < 3:
        mask = (t_rel > 0) & (t_rel <= t_hi + 1e-9)
        t_lo = float(t_rel[mask][0]) if np.any(mask) else 0.0
    if int(np.sum(mask)) < 3:
        mask = t_rel >= 0
        t_lo = 0.0

    sq = np.sqrt(np.maximum(t_rel[mask], 0.0))
    vy = v_ok[mask]
    if sq.size < 2 or float(np.ptp(sq)) <= 1e-12:
        return None, None, None, None, t_lo, t_hi

    slope, intercept = np.polyfit(sq, vy, 1)
    pred = slope * sq + intercept
    ss_res = float(np.sum((vy - pred) ** 2))
    ss_tot = float(np.sum((vy - np.mean(vy)) ** 2))
    r2 = 1.0 - ss_res / ss_tot if ss_tot > 1e-15 else 0.0
    r2 = max(0.0, min(1.0, r2))
    det_fit = float(slope * math.sqrt(tau_s))
    return float(slope), float(intercept), float(r2), det_fit, float(t_lo), float(t_hi)


def _tail_drift_mv_per_h(t: np.ndarray, v: np.ndarray) -> float | None:
    finite = np.isfinite(t) & np.isfinite(v)
    tf, vf = t[finite], v[finite]
    if tf.size < 2:
        return None
    span = float(tf[-1] - tf[0])
    if span <= 0:
        return None
    window = min(600.0, max(60.0, 0.2 * span))
    mask = tf >= tf[-1] - window
    if int(np.sum(mask)) < 2:
        dt = float(tf[-1] - tf[-2])
        dv = float(vf[-1] - vf[-2])
    else:
        tw, vw = tf[mask], vf[mask]
        dt = float(tw[-1] - tw[0])
        dv = float(vw[-1] - vw[0])
    if dt <= 0:
        return None
    return float((dv / (dt / 3600.0)) * 1000.0)


def _eval_pulse(
    file: CexFile,
    metas: list[_StepMeta],
    step_idx: int,
    direction: str,
    nominal_pulse_s: float,
    nominal_rest_s: float,
    l_cm: float,
    settings: GittSettings,
) -> dict[str, Any]:
    n_steps = len(metas)
    polarity = 1 if direction == "charge" else -1
    m = metas[step_idx]
    pre_ok = step_idx > 0 and metas[step_idx - 1].mode == REST_MODE and metas[step_idx - 1].end_rec > metas[step_idx - 1].first_rec
    post_ok = (
        step_idx + 1 < n_steps
        and metas[step_idx + 1].mode == REST_MODE
        and metas[step_idx + 1].end_rec > metas[step_idx + 1].first_rec
    )

    t, v, curr = _read_step_arrays(file, m.first_rec, m.end_rec)
    finite = np.isfinite(t) & np.isfinite(v)
    t_f, v_f = t[finite], v[finite]
    curr_f = curr[np.isfinite(curr)]

    issues: list[str] = []
    if not pre_ok:
        issues.append("no_pre_rest")
    if not post_ok:
        issues.append("no_post_rest")

    tau_s = float(t_f[-1] - t_f[0]) if t_f.size >= 2 else m.duration_s
    if tau_s <= 0:
        tau_s = m.duration_s
    if t_f.size < 3:
        issues.append("few_points")
    if nominal_pulse_s > 0 and tau_s < settings.min_pulse_ratio * nominal_pulse_s:
        issues.append("short_pulse")

    dt_arr = np.diff(t_f) if t_f.size >= 2 else np.empty(0)
    pos_dt = dt_arr[dt_arr > 0]
    sample_dt_s = float(np.median(pos_dt)) if pos_dt.size else None

    e_start = float(v_f[0]) if v_f.size else m.start_v
    e_end = float(v_f[-1]) if v_f.size else m.end_v
    current_ma = float(np.median(curr_f)) if curr_f.size else m.current_ma

    e0: float | None = None
    pre_rest_s: float | None = None
    if pre_ok:
        pm = metas[step_idx - 1]
        pre_rest_s = pm.duration_s
        e0 = file.value(RECORD_COLUMNS["voltage"], pm.end_rec - 1)
        if nominal_rest_s > 0 and pre_rest_s < settings.min_rest_ratio * nominal_rest_s:
            issues.append("short_pre_rest")

    e_post_start: float | None = None
    e_ocv: float | None = None
    post_rest_s: float | None = None
    tail_drift: float | None = None
    if post_ok:
        nm = metas[step_idx + 1]
        post_rest_s = nm.duration_s
        t_post, v_post, _ = _read_step_arrays(file, nm.first_rec, nm.end_rec)
        vp_f = v_post[np.isfinite(v_post)]
        if vp_f.size:
            e_post_start = float(vp_f[0])
            e_ocv = float(vp_f[-1])
        tail_drift = _tail_drift_mv_per_h(t_post, v_post)
        if nominal_rest_s > 0 and post_rest_s < settings.min_rest_ratio * nominal_rest_s:
            issues.append("short_post_rest")
        if tail_drift is not None and abs(tail_drift) > 15.0:
            issues.append("unrelaxed")

    d_es = (e_ocv - e0) if (e_ocv is not None and e0 is not None) else None
    ir_on_mv = (e_start - e0) * 1000.0 if (e_start is not None and e0 is not None) else None
    ir_off_mv = (e_end - e_post_start) * 1000.0 if (e_end is not None and e_post_start is not None) else None
    overpot_mv = abs(e_end - e_ocv) * 1000.0 if (e_end is not None and e_ocv is not None) else None

    abs_i_a = abs(current_ma) / 1000.0
    r_ir_on = (abs(e_start - e0) / abs_i_a) if (e_start is not None and e0 is not None and abs_i_a > 1e-12) else None
    r_ir_off = (abs(e_end - e_post_start) / abs_i_a) if (e_end is not None and e_post_start is not None and abs_i_a > 1e-12) else None
    r_ir = r_ir_off if r_ir_off is not None else r_ir_on

    slope, intercept, r2, det_fit, fit_t_lo, fit_t_hi = _fit_sqrt_t(
        t_f, v_f, tau_s, settings.fit_skip_s, settings.fit_end_pct,
    )
    if v_f.size >= 2:
        start_idx = 1 if (settings.two_point_skip_first and v_f.size > 2) else 0
        det_two_point: float | None = float(v_f[-1] - v_f[start_idx])
    else:
        det_two_point = None

    det_active = det_fit if settings.method == "sqrt_fit" else det_two_point

    if d_es is not None and polarity * d_es <= 1e-7:
        issues.append("bad_sign_des")
    if det_active is not None and polarity * det_active <= 1e-7:
        issues.append("bad_sign_det")
    if settings.method == "sqrt_fit" and r2 is not None and r2 < settings.min_r2:
        issues.append("low_r2")

    d_li: float | None = None
    log10_d: float | None = None
    if (
        d_es is not None
        and det_active is not None
        and tau_s > 0
        and abs(det_active) > 1e-9
        and polarity * d_es > 0
        and polarity * det_active > 0
        and pre_ok
        and post_ok
    ):
        val = (4.0 / (math.pi * tau_s)) * (l_cm ** 2) * ((d_es / det_active) ** 2)
        if math.isfinite(val) and val > 0:
            d_li = float(val)
            log10_d = float(math.log10(val))

    # Also compute alternative method D_Li+ for quick side-by-side reference
    d_li_two_point: float | None = None
    if (
        d_es is not None
        and det_two_point is not None
        and tau_s > 0
        and abs(det_two_point) > 1e-9
        and polarity * d_es > 0
        and polarity * det_two_point > 0
        and pre_ok
        and post_ok
    ):
        val_tp = (4.0 / (math.pi * tau_s)) * (l_cm ** 2) * ((d_es / det_two_point) ** 2)
        if math.isfinite(val_tp) and val_tp > 0:
            d_li_two_point = float(val_tp)

    valid = (d_li is not None) and not any(flag in HARD_ISSUES for flag in issues)

    return {
        "step": step_idx + 1,
        "cycle": m.cycle,
        "direction": direction,
        "tauSec": tau_s,
        "preRestSec": pre_rest_s,
        "postRestSec": post_rest_s,
        "sampleDtSec": sample_dt_s,
        "currentMa": current_ma,
        "capacityMah": m.capacity_mah,
        "e0V": e0,
        "eStartV": e_start,
        "eEndV": e_end,
        "ePostStartV": e_post_start,
        "eOcvV": e_ocv,
        "dEsMv": d_es * 1000.0 if d_es is not None else None,
        "dEtMv": det_active * 1000.0 if det_active is not None else None,
        "dEtFitMv": det_fit * 1000.0 if det_fit is not None else None,
        "dEtTwoPointMv": det_two_point * 1000.0 if det_two_point is not None else None,
        "slopeVPerSqrtS": slope,
        "interceptV": intercept,
        "fitWindowSec": [fit_t_lo, fit_t_hi],
        "r2": r2,
        "irOnMv": ir_on_mv,
        "irOffMv": ir_off_mv,
        "rIrOhm": r_ir,
        "rIrOnOhm": r_ir_on,
        "rIrOffOhm": r_ir_off,
        "overpotentialMv": overpot_mv,
        "tailDriftMvH": tail_drift,
        "dLi": d_li,
        "log10D": log10_d,
        "dLiTwoPoint": d_li_two_point,
        "valid": valid,
        "issues": issues,
        "issueTexts": [ISSUE_LABELS.get(flag, flag) for flag in issues],
        "firstRecord": m.first_rec + 1,
        "lastRecord": m.end_rec,
    }


def fit_gitt(
    file: CexFile,
    settings: GittSettings,
    *,
    segment_ids: list[str] | None = None,
    mass_override_mg: float | None = None,
) -> dict[str, Any]:
    """Run GITT Weppner-Huggins fitting on selected (or all) detected segments."""
    metas = _read_step_metas(file)
    detected = _detect_from_metas(metas, settings)
    segments = detected["segments"]
    if not segments:
        raise CexError("当前 CEX 文件中未检测到 GITT 脉冲–静置工步序列")

    mass_mg = mass_override_mg if (mass_override_mg is not None and mass_override_mg > 0) else file.mass_mg
    mass_source = "manual" if (mass_override_mg is not None and mass_override_mg > 0) else ("cex" if file.mass_mg else "missing")
    l_cm, l_formula = _characteristic_length_cm(settings, mass_mg)

    if segment_ids is not None:
        wanted = set(segment_ids)
        chosen = [s for s in segments if s["id"] in wanted]
        if not chosen:
            raise CexError("未选择有效的 GITT 半周段")
    else:
        chosen = segments

    fitted_segments: list[dict[str, Any]] = []
    for seg in chosen:
        direction = seg["direction"]
        pulse_steps = seg["pulseSteps"]
        nominal_pulse_s = seg["nominalPulseSec"]
        nominal_rest_s = seg["nominalRestSec"]

        pulses: list[dict[str, Any]] = []
        cum_q_mah = 0.0
        for p_idx, step_1based in enumerate(pulse_steps, 1):
            res = _eval_pulse(
                file, metas, step_1based - 1, direction,
                nominal_pulse_s, nominal_rest_s, l_cm, settings,
            )
            cum_q_mah += res["capacityMah"]
            res["pulseIndex"] = p_idx
            res["cumCapacityMah"] = cum_q_mah
            res["cumSpecificCapacity"] = (cum_q_mah * 1000.0 / mass_mg) if (mass_mg and mass_mg > 0) else None
            pulses.append(res)

        total_q = cum_q_mah if cum_q_mah > 0 else 1.0
        for res in pulses:
            # Segment-local progress SOC (0 -> 100% along charge; 100 -> 0% along discharge)
            frac = res["cumCapacityMah"] / total_q * 100.0
            res["socPct"] = frac if direction == "charge" else max(0.0, 100.0 - frac)

        valid_pulses = [p for p in pulses if p["valid"] and p["dLi"] is not None]
        d_vals = [p["dLi"] for p in valid_pulses]
        r2_vals = [p["r2"] for p in valid_pulses if p["r2"] is not None]
        rir_vals = [p["rIrOhm"] for p in valid_pulses if p["rIrOhm"] is not None]
        ovp_vals = [p["overpotentialMv"] for p in valid_pulses if p["overpotentialMv"] is not None]

        summary = {
            "totalPulses": len(pulses),
            "validPulses": len(valid_pulses),
            "excludedPulses": len(pulses) - len(valid_pulses),
            "medianD": float(np.median(d_vals)) if d_vals else None,
            "geoMeanD": float(10.0 ** np.mean(np.log10(d_vals))) if d_vals else None,
            "minD": float(np.min(d_vals)) if d_vals else None,
            "maxD": float(np.max(d_vals)) if d_vals else None,
            "medianR2": float(np.median(r2_vals)) if r2_vals else None,
            "medianRIrOhm": float(np.median(rir_vals)) if rir_vals else None,
            "medianOverpotentialMv": float(np.median(ovp_vals)) if ovp_vals else None,
            "totalCapacityMah": cum_q_mah,
            "totalSpecificCapacity": (cum_q_mah * 1000.0 / mass_mg) if (mass_mg and mass_mg > 0) else None,
        }

        fitted_segments.append({
            "id": seg["id"],
            "index": seg["index"],
            "direction": direction,
            "label": seg["label"],
            "cycleSpan": seg["cycleSpan"],
            "stepSpan": seg["stepSpan"],
            "nominalPulseSec": nominal_pulse_s,
            "nominalRestSec": nominal_rest_s,
            "meanCurrentMa": seg["meanCurrentMa"],
            "warnings": seg["warnings"],
            "summary": summary,
            "pulses": pulses,
        })

    return {
        "algorithm": GITT_ALGORITHM,
        "protocolStyle": detected["protocolStyle"],
        "protocolLabel": detected["protocolLabel"],
        "massMg": mass_mg,
        "massSource": mass_source,
        "lCharCm": l_cm,
        "lCharUm": l_cm * 1e4,
        "lCharFormula": l_formula,
        "settings": settings.to_dict(),
        "segments": fitted_segments,
    }


def _downsample_xy(x: np.ndarray, y: np.ndarray, limit: int = 400) -> list[list[float]]:
    finite = np.isfinite(x) & np.isfinite(y)
    xf, yf = x[finite], y[finite]
    n = xf.size
    if n == 0:
        return []
    if n <= limit:
        return [[float(a), float(b)] for a, b in zip(xf, yf, strict=True)]
    idx = np.unique(np.linspace(0, n - 1, limit, dtype=np.int64))
    return [[float(xf[i]), float(yf[i])] for i in idx]


def pulse_detail(
    file: CexFile,
    step_1based: int,
    settings: GittSettings,
    *,
    mass_override_mg: float | None = None,
) -> dict[str, Any]:
    """Return full waveform (pre-rest, pulse, post-rest) and E vs sqrt(t) regression for one pulse."""
    metas = _read_step_metas(file)
    step_idx = step_1based - 1
    if not 0 <= step_idx < len(metas):
        raise CexError(f"工步 {step_1based} 超出文件范围")
    m = metas[step_idx]
    direction = _direction_of_mode(m.mode)
    if direction is None:
        raise CexError(f"工步 {step_1based} 不是恒流充放电脉冲")

    mass_mg = mass_override_mg if (mass_override_mg is not None and mass_override_mg > 0) else file.mass_mg
    l_cm, _ = _characteristic_length_cm(settings, mass_mg)

    # Determine nominal durations from surrounding detected segment if available
    detected = _detect_from_metas(metas, settings)
    nominal_pulse_s = m.duration_s
    nominal_rest_s = 0.0
    for seg in detected["segments"]:
        if step_1based in seg["pulseSteps"]:
            nominal_pulse_s = seg["nominalPulseSec"]
            nominal_rest_s = seg["nominalRestSec"]
            break

    metrics = _eval_pulse(
        file, metas, step_idx, direction,
        nominal_pulse_s, nominal_rest_s, l_cm, settings,
    )

    t_p, v_p, _ = _read_step_arrays(file, m.first_rec, m.end_rec)
    fin_p = np.isfinite(t_p) & np.isfinite(v_p)
    tp = t_p[fin_p] - (t_p[fin_p][0] if np.any(fin_p) else 0.0)
    vp = v_p[fin_p]
    tau_s = float(tp[-1]) if tp.size else m.duration_s

    pre_points: list[list[float]] = []
    if step_idx > 0 and metas[step_idx - 1].mode == REST_MODE:
        pm = metas[step_idx - 1]
        t_pre, v_pre, _ = _read_step_arrays(file, pm.first_rec, pm.end_rec)
        fin_pre = np.isfinite(t_pre) & np.isfinite(v_pre)
        if np.any(fin_pre):
            t_pre_rel = t_pre[fin_pre] - t_pre[fin_pre][-1]  # ends at 0
            # Show up to last 600 s (or full rest if shorter) so the pulse stays prominent
            pre_span = max(300.0, min(1200.0, tau_s * 1.5))
            keep = t_pre_rel >= -pre_span
            pre_points = _downsample_xy(t_pre_rel[keep], v_pre[fin_pre][keep], limit=250)

    post_points: list[list[float]] = []
    if step_idx + 1 < len(metas) and metas[step_idx + 1].mode == REST_MODE:
        nm = metas[step_idx + 1]
        t_post, v_post, _ = _read_step_arrays(file, nm.first_rec, nm.end_rec)
        fin_post = np.isfinite(t_post) & np.isfinite(v_post)
        if np.any(fin_post):
            t_post_rel = tau_s + (t_post[fin_post] - t_post[fin_post][0])
            post_points = _downsample_xy(t_post_rel, v_post[fin_post], limit=400)

    pulse_points = _downsample_xy(tp, vp, limit=400)
    sqrt_points = _downsample_xy(np.sqrt(np.maximum(tp, 0.0)), vp, limit=400)

    fit_line: list[list[float]] = []
    fit_t_lo, fit_t_hi = metrics["fitWindowSec"]
    slope = metrics["slopeVPerSqrtS"]
    intercept = metrics["interceptV"]
    if slope is not None and intercept is not None and fit_t_hi > fit_t_lo >= 0:
        x0, x1 = math.sqrt(fit_t_lo), math.sqrt(fit_t_hi)
        fit_line = [[x0, slope * x0 + intercept], [x1, slope * x1 + intercept]]

    return {
        "metrics": metrics,
        "waveform": {
            "preRest": pre_points,
            "pulse": pulse_points,
            "postRest": post_points,
        },
        "sqrtPlot": {
            "measured": sqrt_points,
            "fitLine": fit_line,
            "fitRangeSqrtS": [math.sqrt(max(0.0, fit_t_lo)), math.sqrt(max(0.0, fit_t_hi))],
        },
    }
