"""Tests for LAND CEX GITT detection, Weppner-Huggins fitting, diagnostics, and persistence."""

from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import pytest

from xrd_engine.api.commands import Engine
from xrd_engine.electrochem.cex_gitt import (
    DEFAULT_AREA_CM2,
    DEFAULT_DIAMETER_MM,
    GittSettings,
    detect_gitt,
    fit_gitt,
    pulse_detail,
)
from xrd_engine.electrochem.cex_native import RECORD_COLUMNS, REST_MODE, STEP_COLUMNS, CexError


class _FakeDll:
    def __init__(self, records: dict[int, np.ndarray], step_cycles: list[int]):
        self._records = records
        self._step_cycles = step_cycles

    def GetDataAsDouble(self, _handle: int, code: int, index: int) -> float:
        return float(self._records[code][index])

    def GetCycleFromStep(self, _handle: int, step: int) -> int:
        return self._step_cycles[step]


class _FakeCexFile:
    """In-memory CexFile double implementing the exact interface used by cex_gitt."""

    def __init__(self, steps: list[dict], mass_mg: float | None = 1.2):
        self.handle = 1
        self.mass_mg = mass_mg
        self._steps = steps

        times, step_times, volts, currs = [], [], [], []
        self._step_spans: list[tuple[int, int]] = []
        step_cycles: list[int] = []
        t_global = 0.0
        cursor = 0
        for st in steps:
            st_t = np.asarray(st["t"], dtype=np.float64)
            st_v = np.asarray(st["v"], dtype=np.float64)
            st_i = np.asarray(st["i"], dtype=np.float64)
            n = st_t.size
            self._step_spans.append((cursor, cursor + n))
            step_cycles.append(st.get("cycle", 0))
            times.append(t_global + st_t)
            step_times.append(st_t)
            volts.append(st_v)
            currs.append(st_i)
            t_global += float(st_t[-1]) if n else 0.0
            cursor += n

        rec_map = {
            RECORD_COLUMNS["time"].code: np.concatenate(times),
            RECORD_COLUMNS["stepTime"].code: np.concatenate(step_times),
            RECORD_COLUMNS["voltage"].code: np.concatenate(volts),
            RECORD_COLUMNS["current"].code: np.concatenate(currs),
        }
        self.dll = _FakeDll(rec_map, step_cycles)
        self.counts = {
            "cycles": max(step_cycles, default=0) + 1,
            "steps": len(steps),
            "records": cursor,
        }

    def multiplier(self, _column) -> float:
        return 1.0

    def step_mode(self, index: int) -> int:
        return int(self._steps[index]["mode"])

    def step_span(self, index: int) -> tuple[int, int]:
        return self._step_spans[index]

    def value(self, column, index: int) -> float | None:
        code = column.code
        if code in self.dll._records:
            return float(self.dll._records[code][index])
        st = self._steps[index]
        if code == STEP_COLUMNS["seconds"].code:
            return float(st["t"][-1] - st["t"][0])
        if code == STEP_COLUMNS["capacity"].code:
            return float(st.get("capacity", 0.0))
        if code == STEP_COLUMNS["specificCapacity"].code:
            cap = float(st.get("capacity", 0.0))
            return cap * 1000.0 / self.mass_mg if self.mass_mg else None
        if code == STEP_COLUMNS["startV"].code:
            return float(st["v"][0])
        if code == STEP_COLUMNS["endV"].code:
            return float(st["v"][-1])
        if code == STEP_COLUMNS["startI"].code:
            return float(st["i"][0])
        if code == STEP_COLUMNS["endI"].code:
            return float(st["i"][-1])
        return None


def _make_pulse_step(
    *,
    mode: int,
    cycle: int,
    tau_s: float,
    dt_s: float,
    v_intercept: float,
    slope: float,
    current_ma: float,
    t0_transient_v: float = 0.0,
) -> dict:
    t = np.arange(0.0, tau_s + 1e-9, dt_s)
    v = v_intercept + slope * np.sqrt(t)
    if t0_transient_v:
        v[0] += t0_transient_v
    cap = abs(current_ma) * (tau_s / 3600.0)
    return {
        "mode": mode,
        "cycle": cycle,
        "t": t,
        "v": v,
        "i": np.full_like(t, current_ma),
        "capacity": cap,
    }


def _make_rest_step(*, cycle: int, dur_s: float, dt_s: float, v_start: float, v_end: float) -> dict:
    t = np.arange(0.0, dur_s + 1e-9, dt_s)
    frac = 1.0 - np.exp(-t / max(dur_s / 6.0, 1.0))
    frac = frac / frac[-1] if frac[-1] > 0 else np.linspace(0.0, 1.0, t.size)
    v = v_start + (v_end - v_start) * frac
    return {
        "mode": REST_MODE,
        "cycle": cycle,
        "t": t,
        "v": v,
        "i": np.zeros_like(t),
        "capacity": 0.0,
    }


def test_default_settings_use_13mm_diameter():
    cfg = GittSettings()
    assert cfg.diameter_mm == DEFAULT_DIAMETER_MM == 13.0
    assert cfg.area_cm2 == pytest.approx(math.pi * (1.3 / 2.0) ** 2, rel=1e-9)
    assert cfg.area_cm2 == pytest.approx(DEFAULT_AREA_CM2, rel=1e-9)
    assert cfg.geometry_mode == "area"
    assert cfg.method == "sqrt_fit"


def test_program_a_rest_first_exact_diffusion_recovery():
    """Program A (Rest -> Pulse -> loop) recovers exact Weppner-Huggins D_Li+ across all 3 geometry models."""
    mass_mg = 1.0
    cfg = GittSettings()
    l_cm = ((mass_mg / 1000.0) * cfg.molar_volume) / (cfg.molar_mass * cfg.area_cm2)
    tau = 600.0
    d_true = 2.5e-11
    d_es = 0.020  # 20 mV steady change
    d_et = d_es * math.sqrt((4.0 / (math.pi * tau)) * (l_cm ** 2) / d_true)
    slope = d_et / math.sqrt(tau)

    steps: list[dict] = [
        # Pre-conditioning activation cycle (long 20000 s CC charge & discharge)
        _make_rest_step(cycle=0, dur_s=600.0, dt_s=60.0, v_start=3.0, v_end=3.0),
        _make_pulse_step(mode=0x76, cycle=0, tau_s=20000.0, dt_s=200.0, v_intercept=3.2, slope=0.005, current_ma=0.02),
        _make_rest_step(cycle=0, dur_s=600.0, dt_s=60.0, v_start=4.25, v_end=4.2),
        _make_pulse_step(mode=0x75, cycle=0, tau_s=20000.0, dt_s=200.0, v_intercept=4.15, slope=-0.005, current_ma=-0.02),
    ]

    # Charge GITT (5 pulses, rest-first)
    ocv = 3.50
    steps.append(_make_rest_step(cycle=1, dur_s=3600.0, dt_s=60.0, v_start=3.3, v_end=ocv))
    for _ in range(5):
        v_ir = ocv + 0.05
        steps.append(_make_pulse_step(mode=0x76, cycle=1, tau_s=tau, dt_s=2.0, v_intercept=v_ir, slope=slope, current_ma=0.02))
        ocv += d_es
        steps.append(_make_rest_step(cycle=1, dur_s=3600.0, dt_s=60.0, v_start=v_ir + d_et - 0.04, v_end=ocv))

    # Discharge GITT (4 pulses, boundary rest already present from previous step)
    for _ in range(4):
        v_ir = ocv - 0.05
        steps.append(_make_pulse_step(mode=0x75, cycle=1, tau_s=tau, dt_s=2.0, v_intercept=v_ir, slope=-slope, current_ma=-0.02))
        ocv -= d_es
        steps.append(_make_rest_step(cycle=1, dur_s=3600.0, dt_s=60.0, v_start=v_ir - d_et + 0.04, v_end=ocv))

    fake = _FakeCexFile(steps, mass_mg=mass_mg)
    det = detect_gitt(fake, cfg)
    assert det["detected"] is True
    assert det["protocolStyle"] == "rest_first"
    assert det["preConditioningCycles"] == 1
    assert det["segmentCount"] == 2
    assert [s["direction"] for s in det["segments"]] == ["charge", "discharge"]
    assert det["segments"][0]["pairedCount"] == 5
    assert det["segments"][1]["pairedCount"] == 4

    fitted = fit_gitt(fake, cfg)
    for seg in fitted["segments"]:
        assert seg["summary"]["validPulses"] == seg["summary"]["totalPulses"]
        assert seg["summary"]["medianR2"] == pytest.approx(1.0, abs=1e-6)
        assert seg["summary"]["medianD"] == pytest.approx(d_true, rel=1e-3)
        for p in seg["pulses"]:
            assert p["dLi"] == pytest.approx(d_true, rel=1e-3)
            assert p["rIrOnOhm"] == pytest.approx(0.05 / 2e-5, rel=1e-3)

    # Sphere geometry model scales by ((Rs/3) / l_cm)^2
    sphere_cfg = GittSettings.read({"geometryMode": "sphere", "particleRadiusUm": 6.0})
    fitted_sphere = fit_gitt(fake, sphere_cfg)
    expected_sphere_d = d_true * ((6.0e-4 / 3.0) / l_cm) ** 2
    assert fitted_sphere["segments"][0]["summary"]["medianD"] == pytest.approx(expected_sphere_d, rel=1e-3)

    # Pulse detail returns waveform + fit line
    detail = pulse_detail(fake, fitted["segments"][0]["pulses"][0]["step"], cfg)
    assert len(detail["waveform"]["preRest"]) > 0
    assert len(detail["waveform"]["pulse"]) > 10
    assert len(detail["waveform"]["postRest"]) > 0
    assert len(detail["sqrtPlot"]["fitLine"]) == 2
    assert detail["metrics"]["r2"] == pytest.approx(1.0, abs=1e-6)


def test_program_b_pulse_first_skip_rest_and_t0_transient():
    """Program B skips rest on direction reversal and has coarse dt=10s with t=0 transient."""
    mass_mg = 1.4
    cfg = GittSettings()
    l_cm = ((mass_mg / 1000.0) * cfg.molar_volume) / (cfg.molar_mass * cfg.area_cm2)
    tau = 600.0
    d_true = 3.0e-11
    d_es = 0.030
    d_et = d_es * math.sqrt((4.0 / (math.pi * tau)) * (l_cm ** 2) / d_true)
    slope = d_et / math.sqrt(tau)

    steps: list[dict] = [
        # Full CC charge + short 300s rest before first discharge GITT (just like Program B)
        _make_pulse_step(mode=0x76, cycle=3, tau_s=16000.0, dt_s=200.0, v_intercept=3.4, slope=0.005, current_ma=0.05),
        _make_rest_step(cycle=3, dur_s=300.0, dt_s=10.0, v_start=4.24, v_end=4.16),
    ]

    # 5 discharge GITT pulses; last pulse jumps directly to charge pulse (NO post-rest!)
    ocv = 4.16
    for i in range(5):
        v_ir = ocv - 0.06
        steps.append(
            _make_pulse_step(
                mode=0x75, cycle=3, tau_s=tau, dt_s=10.0,
                v_intercept=v_ir, slope=-slope, current_ma=-0.05,
                t0_transient_v=+0.04,  # mimics LAND t=0 incomplete ohmic drop
            )
        )
        ocv -= d_es
        if i < 4:
            steps.append(_make_rest_step(cycle=3, dur_s=3600.0, dt_s=60.0, v_start=v_ir - d_et + 0.05, v_end=ocv))

    # 5 charge GITT pulses immediately after last discharge pulse (NO pre-rest on pulse 0, NO post-rest on pulse 4)
    for i in range(5):
        v_ir = ocv + 0.06
        steps.append(
            _make_pulse_step(
                mode=0x76, cycle=4, tau_s=tau, dt_s=10.0,
                v_intercept=v_ir, slope=slope, current_ma=0.05,
                t0_transient_v=-0.04,
            )
        )
        ocv += d_es
        if i < 4:
            steps.append(_make_rest_step(cycle=4, dur_s=3600.0, dt_s=60.0, v_start=v_ir + d_et - 0.05, v_end=ocv))

    fake = _FakeCexFile(steps, mass_mg=mass_mg)
    det = detect_gitt(fake, cfg)
    assert det["detected"] is True
    assert det["protocolStyle"] == "pulse_first_skip"
    assert det["segmentCount"] == 2
    assert det["segments"][0]["direction"] == "discharge"
    assert det["segments"][1]["direction"] == "charge"

    fitted = fit_gitt(fake, cfg)
    seg_dis, seg_chg = fitted["segments"]

    # Discharge segment: pulse 0 has short_pre_rest warning (300s vs 3600s), pulse 4 excluded (no_post_rest)
    assert "short_pre_rest" in seg_dis["pulses"][0]["issues"]
    assert seg_dis["pulses"][0]["valid"] is True
    assert "no_post_rest" in seg_dis["pulses"][-1]["issues"]
    assert seg_dis["pulses"][-1]["valid"] is False
    assert seg_dis["summary"]["validPulses"] == 4

    # Charge segment: pulse 0 excluded (no_pre_rest), pulse 4 excluded (no_post_rest), 3 interior valid
    assert "no_pre_rest" in seg_chg["pulses"][0]["issues"]
    assert seg_chg["pulses"][0]["valid"] is False
    assert "no_post_rest" in seg_chg["pulses"][-1]["issues"]
    assert seg_chg["pulses"][-1]["valid"] is False
    assert seg_chg["summary"]["validPulses"] == 3

    # sqrt_fit skips t=0 transient and recovers exact d_true!
    assert seg_dis["summary"]["medianD"] == pytest.approx(d_true, rel=1e-3)
    assert seg_chg["summary"]["medianD"] == pytest.approx(d_true, rel=1e-3)

    # Classic two_point without skipping t0 is biased by the t0_transient_v spike
    tp_cfg = GittSettings.read({"method": "two_point", "twoPointSkipFirst": False})
    fitted_tp = fit_gitt(fake, tp_cfg)
    assert fitted_tp["segments"][0]["summary"]["medianD"] < d_true * 0.7


def test_normal_cycling_not_detected_as_gitt():
    steps = []
    for c in range(3):
        steps.append(_make_pulse_step(mode=0x76, cycle=c, tau_s=18000.0, dt_s=300.0, v_intercept=3.5, slope=0.005, current_ma=0.02))
        steps.append(_make_rest_step(cycle=c, dur_s=300.0, dt_s=30.0, v_start=4.25, v_end=4.2))
        steps.append(_make_pulse_step(mode=0x75, cycle=c, tau_s=18000.0, dt_s=300.0, v_intercept=4.15, slope=-0.005, current_ma=-0.02))
        steps.append(_make_rest_step(cycle=c, dur_s=300.0, dt_s=30.0, v_start=2.8, v_end=3.2))
    fake = _FakeCexFile(steps)
    det = detect_gitt(fake)
    assert det["detected"] is False
    assert det["segmentCount"] == 0
    with pytest.raises(CexError, match="未检测到 GITT"):
        fit_gitt(fake, GittSettings())


REAL_GITT_FILES = [
    (
        Path(r"E:\科研数据\科研汇总\Nb体相掺杂与Li2SiO3表面包覆\N91-Nb1\11.28-Nb-1-1.10Li\Nb-1-1.10Li-gitt_005_6.cex"),
        "rest_first",
        3,
    ),
    (
        Path(r"E:\科研数据\科研汇总\AlMg比例筛选_Mo固定\AM10-10\11.12-AlMg1bi1+Mo\AlMg1bi1+Mo-GITT_005_4.cex"),
        "pulse_first_skip",
        18,
    ),
]


@pytest.mark.parametrize(("cex_path", "expected_style", "expected_segments"), REAL_GITT_FILES)
def test_real_gitt_files_end_to_end_with_persistence_and_export(
    tmp_path: Path, cex_path: Path, expected_style: str, expected_segments: int,
):
    if not cex_path.is_file():
        pytest.skip(f"Real GITT fixture not available: {cex_path}")

    engine = Engine(data_root=tmp_path)
    try:
        if not engine.cex.get_dll_info()["available"]:
            pytest.skip("LANDCex_x64.dll not available")

        # Create project & sample to verify EIS-style SQLite persistence
        p_res = engine.handle("projects.create", {"name": "GITT Test"})
        assert p_res["ok"], p_res
        project_id = p_res["data"]["projectId"]
        s_res = engine.handle("samples.create", {"project_id": project_id, "name": "S1"})
        assert s_res["ok"], s_res
        sample_id = s_res["data"]["sampleId"]

        opened = engine.handle("cex.open", {"path": str(cex_path)})
        assert opened["ok"], opened
        doc_id = opened["data"]["id"]

        det = engine.handle("cex.gitt_detect", {"id": doc_id})
        assert det["ok"], det
        assert det["data"]["detected"] is True
        assert det["data"]["protocolStyle"] == expected_style
        assert det["data"]["segmentCount"] == expected_segments
        assert det["data"]["saved"] is None

        # Fit before archiving (saved=False), then archive -> auto-persists to ec_analyses!
        seg_ids = [s["id"] for s in det["data"]["segments"][:2]]
        fitted = engine.handle("cex.gitt_fit", {"id": doc_id, "segments": seg_ids})
        assert fitted["ok"], fitted
        assert fitted["data"]["saved"] is False
        assert len(fitted["data"]["segments"]) == 2
        for seg in fitted["data"]["segments"]:
            assert seg["summary"]["validPulses"] >= 20
            assert seg["summary"]["medianD"] is not None
            assert 1e-14 < seg["summary"]["medianD"] < 1e-8

        # Pulse detail on first valid pulse
        first_valid = next(p for p in fitted["data"]["segments"][0]["pulses"] if p["valid"])
        detail = engine.handle("cex.gitt_pulse", {"id": doc_id, "step": first_valid["step"]})
        assert detail["ok"], detail
        assert len(detail["data"]["waveform"]["pulse"]) >= 30
        assert len(detail["data"]["sqrtPlot"]["fitLine"]) == 2

        # Archive to sample -> persisted GITT fit must be saved into ec_analyses
        archived = engine.handle("cex.archive", {"ids": [doc_id], "sample_id": sample_id})
        assert archived["ok"], archived
        assert len(archived["data"]["imported"]) == 1
        cell_id = archived["data"]["imported"][0]["cellId"]

        # Re-open archived cell -> saved GITT fit must be restored automatically!
        reopened = engine.handle("cex.open", {"cell_id": cell_id})
        assert reopened["ok"], reopened
        det2 = engine.handle("cex.gitt_detect", {"id": reopened["data"]["id"]})
        assert det2["ok"], det2
        assert det2["data"]["canSave"] is True
        assert det2["data"]["saved"] is not None
        assert det2["data"]["saved"]["params"]["segments"] == seg_ids

        # Refit on archived cell updates SQLite (saved=True)
        refit = engine.handle("cex.gitt_fit", {
            "id": reopened["data"]["id"],
            "segments": seg_ids,
            "settings": {"diameterMm": 13, "method": "two_point"},
        })
        assert refit["ok"], refit
        assert refit["data"]["saved"] is True

        # CSV export
        csv_path = tmp_path / f"{expected_style}_gitt.csv"
        exported = engine.handle("cex.gitt_export", {
            "path": str(csv_path),
            "settings": refit["data"]["settings"],
            "sources": [{
                "id": reopened["data"]["id"], "segments": seg_ids,
                "sha256": refit["data"]["sha256"], "fitId": refit["data"]["fitId"],
            }],
        })
        assert exported["ok"], exported
        assert exported["data"]["rows"] >= 40
        assert csv_path.is_file()
    finally:
        engine.close()
