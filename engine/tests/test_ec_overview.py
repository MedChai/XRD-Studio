"""Comprehensive synthetic tests for the electrochemistry overview engine and IPC commands."""

from __future__ import annotations

import csv
import hashlib
import json
import os
import time
from pathlib import Path
from uuid import uuid4

import pytest
from openpyxl import load_workbook

from xrd_engine.api.commands import Engine
from xrd_engine.electrochem.cex_native import (
    CYCLE_COLUMNS,
    RECORD_COLUMNS,
    REST_MODE,
    STEP_COLUMNS,
    CexError,
)
from xrd_engine.electrochem.cex_viewer import Document, detect_post_activation_cycle
from xrd_engine.electrochem.chi import parse_chi
from xrd_engine.electrochem.overview import (
    OVERVIEW_CACHE_LIMIT,
    ElectrochemOverview,
    OverviewOptions,
    compute_cycle_v50,
    compute_mean_discharge_voltage,
    compute_rate_stages,
    summarize_cex_file,
    summarize_chi_data,
)

# ---------- Synthetic CexFile double ----------


def _make_step(
    mode: int,
    *,
    current_ma: float = 0.0,
    cap_mah: float = 0.0,
    seconds: float = 3600.0,
    records: list[tuple[float | None, float | None, float | None]] | None = None,
) -> dict:
    """records: list of (time_s, capacity_mAh, voltage_V)."""
    if records is None:
        if mode == REST_MODE:
            records = [(0.0, 0.0, 3.8), (10.0, 0.0, 3.8)]
        else:
            records = [
                (0.0, 0.0, 4.1),
                (seconds * 0.25, cap_mah * 0.25, 3.95),
                (seconds * 0.5, cap_mah * 0.5, 3.8),
                (seconds * 0.75, cap_mah * 0.75, 3.65),
                (seconds, cap_mah, 3.0),
            ]
    return {
        "mode": mode,
        "current_ma": current_ma,
        "capacity": cap_mah,
        "seconds": seconds,
        "records": records,
    }


class FakeCexFile:
    """In-memory double matching the exact CexFile API used by cex_viewer & overview."""

    def __init__(self, cycles: list[dict], *, mass_mg: float | None = 2.0):
        self.handle = 1
        self.mass_mg = mass_mg
        self._cycle_vals: list[dict[int, float | None]] = []
        self._cycle_step_spans: list[tuple[int, int]] = []
        self._cycle_chg_spans: list[tuple[int, int]] = []
        self._cycle_dis_spans: list[tuple[int, int]] = []
        self._step_modes: list[int] = []
        self._step_vals: list[dict[int, float | None]] = []
        self._step_spans: list[tuple[int, int]] = []
        self._rec_vals: list[dict[int, float | None]] = []

        step_cursor = 0
        rec_cursor = 0
        for cyc in cycles:
            steps = cyc["steps"]
            c_step_start = step_cursor
            chg_indices: list[int] = []
            dis_indices: list[int] = []
            for st in steps:
                s_idx = step_cursor
                mode = int(st["mode"])
                self._step_modes.append(mode)
                self._step_vals.append({
                    STEP_COLUMNS["startI"].code: st.get("current_ma", 0.0),
                    STEP_COLUMNS["endI"].code: st.get("current_ma", 0.0),
                    STEP_COLUMNS["capacity"].code: st.get("capacity", 0.0),
                    STEP_COLUMNS["seconds"].code: st.get("seconds", 0.0),
                })
                recs = st.get("records", [])
                self._step_spans.append((rec_cursor, rec_cursor + len(recs)))
                for t_val, q_val, v_val in recs:
                    self._rec_vals.append({
                        RECORD_COLUMNS["time"].code: t_val,
                        RECORD_COLUMNS["capacity"].code: q_val,
                        RECORD_COLUMNS["voltage"].code: v_val,
                    })
                rec_cursor += len(recs)
                if mode in (0x03, 0x76, 0x05):
                    chg_indices.append(s_idx)
                elif st.get("in_discharge", mode in (0x02, 0x75) or (mode == REST_MODE and dis_indices)):
                    dis_indices.append(s_idx)
                step_cursor += 1
            self._cycle_step_spans.append((c_step_start, step_cursor))
            if chg_indices:
                self._cycle_chg_spans.append((chg_indices[0], chg_indices[-1] + 1))
            else:
                self._cycle_chg_spans.append((0, 0))
            if dis_indices:
                self._cycle_dis_spans.append((dis_indices[0], dis_indices[-1] + 1))
            else:
                self._cycle_dis_spans.append((0, 0))

            qc = cyc.get("qCharge")
            qd = cyc.get("qDischarge")
            sqc = (qc * 1000.0 / mass_mg) if (mass_mg and qc is not None) else None
            sqd = (qd * 1000.0 / mass_mg) if (mass_mg and qd is not None) else None
            eff = cyc.get("efficiency")
            if eff is None and qc and qc > 0 and qd is not None:
                eff = qd / qc * 100.0
            e_dis = cyc.get("eDischarge")
            if e_dis is None and qd is not None and qd > 0:
                e_dis = qd * 3.7
            self._cycle_vals.append({
                CYCLE_COLUMNS["qCharge"].code: qc,
                CYCLE_COLUMNS["qDischarge"].code: qd,
                CYCLE_COLUMNS["sqCharge"].code: sqc,
                CYCLE_COLUMNS["sqDischarge"].code: sqd,
                CYCLE_COLUMNS["efficiency"].code: eff,
                CYCLE_COLUMNS["eDischarge"].code: e_dis,
            })

        self.counts = {
            "cycles": len(cycles),
            "steps": len(self._step_modes),
            "records": len(self._rec_vals),
        }

    def value(self, column, index: int) -> float | None:
        code = column.code
        if 0x1000 <= code < 0x2000:
            val = self._cycle_vals[index].get(code)
        elif 0x2000 <= code < 0x3000:
            val = self._step_vals[index].get(code)
        else:
            val = self._rec_vals[index].get(code)
        if val is None and column.unit == "mAh/g" and self.mass_mg is None:
            return None
        return float(val) if val is not None else None

    def cycle_span(self, index: int, level: str) -> tuple[int, int]:
        if level == "steps":
            return self._cycle_step_spans[index]
        if level == "charge":
            return self._cycle_chg_spans[index]
        if level == "discharge":
            return self._cycle_dis_spans[index]
        raise AssertionError(f"unexpected span level: {level}")

    def step_span(self, index: int) -> tuple[int, int]:
        return self._step_spans[index]

    def step_mode(self, index: int) -> int:
        return self._step_modes[index]


def _make_cycle(
    qc: float,
    qd: float,
    *,
    i_chg: float = 0.2,
    i_dis: float = 0.2,
    v50: float = 3.7,
    e_dis: float | None = None,
    mode_dis: int = 0x02,
    dis_records: list[tuple[float | None, float | None, float | None]] | None = None,
    extra_steps: list[dict] | None = None,
    eff: float | None = None,
) -> dict:
    steps = [_make_step(0x03, current_ma=i_chg, cap_mah=qc)]
    if extra_steps is not None:
        steps.extend(extra_steps)
    else:
        if dis_records is None and qd > 0:
            dis_records = [
                (0.0, 0.0, v50 + 0.4),
                (10.0, qd * 0.25, v50 + 0.2),
                (20.0, qd * 0.5, v50),
                (30.0, qd * 0.75, v50 - 0.2),
                (40.0, qd, v50 - 0.6),
            ]
        steps.append(_make_step(mode_dis, current_ma=i_dis, cap_mah=qd, records=dis_records or []))
    return {"qCharge": qc, "qDischarge": qd, "eDischarge": e_dis, "efficiency": eff, "steps": steps}


def _synth_cv(scan_rate: float = 0.01, planned: int = 2) -> bytes:
    lines = [
        "Dec. 19, 2026   10:00:00",
        "Cyclic Voltammetry",
        "Instrument Model: CHI760E",
        "Init E (V) = 2.8",
        "High E (V) = 4.3",
        "Low E (V) = 2.8",
        f"Scan Rate (V/s) = {scan_rate}",
        f"Segment = {planned}",
        "",
        "Potential/V, Current/A",
        "2.80, -0.00010",
        "3.20, 0.00050",
        "3.80, 0.00200",
        "4.30, 0.00120",
        "3.90, -0.00040",
        "3.50, -0.00180",
        "2.80, -0.00030",
        "bad, row",
    ]
    return ("\n".join(lines) + "\n").encode("utf-8")


def _synth_eis(*, with_inductive: bool = False) -> bytes:
    lines = [
        "Dec. 19, 2026   11:00:00",
        "A.C. Impedance",
        "Instrument Model: CHI660E",
        "",
        "Freq/Hz, Z'/ohm, Z\"/ohm, Z/ohm, Phase/deg",
        "100000, 3.2, -0.5, 3.24, -8.9",
        "10000, 5.1, -4.0, 6.48, -38.1",
        "1000, 12.0, -18.5, 22.05, -57.0",
        "100, 28.0, -25.0, 37.54, -41.8",
        "10, 42.0, -12.0, 43.68, -15.9",
        f"1, 60.0, {2.5 if with_inductive else -30.0}, 67.08, -26.6",
    ]
    return ("\n".join(lines) + "\n").encode("utf-8")


def _sample_fit_dict(model: str = "cpe", rs: float = 3.1, r1: float = 35.0, rel_rmse: float = 2.4) -> dict:
    return {
        "model": model,
        "circuit": "Rₛ + (R₁ ∥ CPE₁)",
        "weighting": "modulus",
        "range": [1.0, 100000.0],
        "relativeRmse": rel_rmse,
        "parameters": [
            {"name": "Rₛ", "value": rs, "unit": "Ω"},
            {"name": "R₁", "value": r1, "unit": "Ω"},
            {"name": "Q₁", "value": 1e-5, "unit": "S·sⁿ"},
            {"name": "n₁", "value": 0.85, "unit": ""},
        ],
        "warnings": ["示例拟合警告"],
    }


def _wait_watch(engine: Engine, task: dict) -> dict:
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        res = engine.handle("ec.watch_status", {"taskId": task["id"]})
        assert res["ok"], res
        if res["data"]["status"] not in {"queued", "running", "cancelling"}:
            assert res["data"]["status"] == "complete", res["data"]
            state = engine.handle("ec.watch_state", {})
            assert state["ok"]
            return state["data"]["root"]
        time.sleep(0.01)
    pytest.fail("watch scan timed out")


def _cmd(engine: Engine, action: str, **payload) -> dict:
    res = engine.handle(action, payload)
    assert res["ok"], (action, res)
    return res["data"]


# ---------- 1. Activation & Cycling Summary ----------


def test_overview_activation_auto_skip_and_full_activation_output():
    # 3 low-rate activation cycles (0.04 mA = 20 mA/g) + 10 formal cycles (0.4 mA = 200 mA/g)
    cycles = [
        _make_cycle(0.42, 0.36, i_chg=0.04, i_dis=0.04, v50=3.80),
        _make_cycle(0.39, 0.38, i_chg=0.04, i_dis=0.04, v50=3.82),
        _make_cycle(0.40, 0.39, i_chg=0.04, i_dis=0.04, v50=3.81),
    ]
    for k in range(10):
        cycles.append(
            _make_cycle(
                0.35 - k * 0.005,
                0.34 - k * 0.005,
                i_chg=0.4,
                i_dis=0.4,
                v50=3.70 - k * 0.01,
                e_dis=(0.34 - k * 0.005) * (3.65 - k * 0.01),
            )
        )
    f = FakeCexFile(cycles, mass_mg=2.0)
    summary = summarize_cex_file(
        f,
        auto_base=4,
        auto_reason="已跳过前 3 圈活化，基准第 4 圈",
        options=OverviewOptions(),
        session_info={"channel": "001_1"},
    )
    # Formal baseline skipped activation cycles 1..3
    assert summary["baseCycle"] == 4
    assert summary["isBaseAuto"] is True
    assert summary["endCycle"] == 13
    assert summary["lastCycleMayBeRunning"] is True
    assert summary["retention"] == pytest.approx((0.34 - 9 * 0.005) / 0.34 * 100.0)
    # First cycle metrics ALWAYS present
    assert summary["firstQCharge"] == pytest.approx(0.42)
    assert summary["firstQDischarge"] == pytest.approx(0.36)
    assert summary["firstSqCharge"] == pytest.approx(210.0)
    assert summary["firstSqDischarge"] == pytest.approx(180.0)
    assert summary["ice"] == pytest.approx(0.36 / 0.42 * 100.0)
    assert summary["firstV50"] == pytest.approx(3.80)
    # Complete activation summary
    assert summary["activationCount"] == 3
    assert summary["activationRange"] == "1-3"
    assert summary["activationLastDischargeQ"] == pytest.approx(0.39)
    assert summary["activationLastDischargeSq"] == pytest.approx(195.0)
    assert summary["activationAvgDischargeQ"] == pytest.approx((0.36 + 0.38 + 0.39) / 3.0)
    assert summary["activationAvgDischargeSq"] == pytest.approx((180.0 + 190.0 + 195.0) / 3.0)
    assert summary["activationAvgCe"] == pytest.approx(
        ((0.36 / 0.42) + (0.38 / 0.39) + (0.39 / 0.40)) * 100.0 / 3.0
    )
    assert len(summary["activationCycles"]) == 3
    c1 = summary["activationCycles"][0]
    assert set(c1.keys()) == {
        "cycle", "qCharge", "qDischarge", "sqCharge", "sqDischarge", "ce", "specificCurrentMaG", "currentMa",
    }
    assert c1["cycle"] == 1
    assert c1["currentMa"] == pytest.approx(0.04)
    assert c1["specificCurrentMaG"] == pytest.approx(20.0)
    # V50 vs Mean discharge voltage strictly distinguished
    assert summary["baseV50"] == pytest.approx(3.70)
    assert summary["lastV50"] == pytest.approx(3.61)
    assert summary["voltageDecayMv"] == pytest.approx(90.0)
    assert summary["baseMeanDischargeVoltage"] == pytest.approx(3.65)
    assert summary["lastMeanDischargeVoltage"] == pytest.approx(3.56)


def test_overview_no_activation_manual_base_and_exclude_last_cycle():
    cycles = [
        _make_cycle(0.36 - k * 0.005, 0.35 - k * 0.005, i_chg=0.2, i_dis=0.2, v50=3.75 - k * 0.01)
        for k in range(6)
    ]
    f = FakeCexFile(cycles, mass_mg=2.0)

    # No activation
    s_no_act = summarize_cex_file(
        f, auto_base=1, auto_reason="未检测到前置活化，基准第 1 圈", options=OverviewOptions(),
    )
    assert s_no_act["activationCount"] == 0
    assert s_no_act["activationRange"] is None
    assert s_no_act["activationCycles"] == []
    assert s_no_act["firstQDischarge"] == pytest.approx(0.35)
    assert s_no_act["firstV50"] == pytest.approx(3.75)

    # Manual base cycle = 2 (single activation cycle -> range "1") & excludeLastCycle = True
    s_manual = summarize_cex_file(
        f,
        auto_base=1,
        auto_reason="auto",
        options=OverviewOptions(base_cycle=2, exclude_last_cycle=True),
    )
    assert s_manual["baseCycle"] == 2
    assert s_manual["isBaseAuto"] is False
    assert s_manual["activationCount"] == 1
    assert s_manual["activationRange"] == "1"
    assert len(s_manual["activationCycles"]) == 1
    assert s_manual["lastCycleExcluded"] is True
    assert s_manual["lastCycleMayBeRunning"] is False
    assert s_manual["endCycle"] == 5
    assert s_manual["retention"] == pytest.approx((0.35 - 4 * 0.005) / (0.35 - 0.005) * 100.0)

    # Out-of-range manual base cycle raises CexError
    with pytest.raises(CexError, match="超出"):
        summarize_cex_file(f, auto_base=1, auto_reason="auto", options=OverviewOptions(base_cycle=99))


# ---------- 2. V50 Interpolation & Degradation ----------


def test_v50_linear_interpolation_rest_skip_and_step_resets():
    # Cycle with two discharge steps separated by REST, per-step capacity reset to 0.
    # Total discharge = 0.4 + 0.6 = 1.0 mAh -> 50% target = 0.5 mAh -> 0.1 mAh into step 2!
    # Step 2 records: (0.0, 3.80), (0.2, 3.60), (0.6, 3.20) -> at 0.1 -> V50 = 3.70 V
    st_dis1 = _make_step(
        0x02, current_ma=0.2, cap_mah=0.4,
        records=[(0.0, 0.0, 4.10), (10.0, 0.2, 3.95), (20.0, 0.4, 3.85)],
    )
    st_rest = _make_step(REST_MODE, records=[(25.0, 0.0, 3.83), (30.0, 0.0, 3.82)])
    st_dis2 = _make_step(
        0x02, current_ma=0.2, cap_mah=0.6,
        records=[(35.0, 0.0, 3.80), (45.0, 0.2, 3.60), (55.0, 0.6, 3.20)],
    )
    f_reset = FakeCexFile([_make_cycle(1.02, 1.0, extra_steps=[st_dis1, st_rest, st_dis2])])
    v50, err = compute_cycle_v50(f_reset, 0)
    assert err is None
    assert v50 == pytest.approx(3.70)

    # Same test with cumulative capacity across steps (0.4 -> 1.0)
    st_dis2_cum = _make_step(
        0x02, current_ma=0.2, cap_mah=0.6,
        records=[(35.0, 0.4, 3.80), (45.0, 0.6, 3.60), (55.0, 1.0, 3.20)],
    )
    f_cum = FakeCexFile([_make_cycle(1.02, 1.0, extra_steps=[st_dis1, st_rest, st_dis2_cum])])
    v50_cum, err_cum = compute_cycle_v50(f_cum, 0)
    assert err_cum is None
    assert v50_cum == pytest.approx(3.70)

    # Mean discharge voltage is independent of V50
    f_asym = FakeCexFile([_make_cycle(1.02, 1.0, v50=3.70, e_dis=3.52)])
    assert compute_mean_discharge_voltage(f_asym, 0) == pytest.approx(3.52)
    assert compute_cycle_v50(f_asym, 0)[0] == pytest.approx(3.70)


def test_v50_degrades_gracefully_with_warnings_on_unreliable_data():
    # 1. Step sum mismatch > 5%
    f_mismatch = FakeCexFile([
        _make_cycle(1.0, 1.0, extra_steps=[
            _make_step(0x02, current_ma=0.2, cap_mah=0.8, records=[(0.0, 0.0, 4.0), (10.0, 0.8, 3.0)]),
        ]),
    ])
    v50, err = compute_cycle_v50(f_mismatch, 0)
    assert v50 is None and err and "偏差" in err

    # 2. Mid-step capacity reset / backwards drop
    f_mid_reset = FakeCexFile([
        _make_cycle(1.0, 1.0, extra_steps=[
            _make_step(0x02, current_ma=0.2, cap_mah=1.0, records=[
                (0.0, 0.0, 4.0), (10.0, 0.6, 3.7), (20.0, 0.1, 3.6), (30.0, 1.0, 3.0),
            ]),
        ]),
    ])
    v50, err = compute_cycle_v50(f_mid_reset, 0)
    assert v50 is None and err and "复位" in err

    # 3. Missing record (None) inside the V50 interpolation bracket
    f_missing = FakeCexFile([
        _make_cycle(1.0, 1.0, extra_steps=[
            _make_step(0x02, current_ma=0.2, cap_mah=1.0, records=[
                (0.0, 0.0, 4.0), (10.0, 0.3, 3.8), (20.0, None, None), (30.0, 0.7, 3.5), (40.0, 1.0, 3.0),
            ]),
        ]),
    ])
    v50, err = compute_cycle_v50(f_missing, 0)
    assert v50 is None and err and "缺失记录" in err

    # 4. Abnormal sampling time gap across the V50 bracket
    f_time_gap = FakeCexFile([
        _make_cycle(1.0, 1.0, extra_steps=[
            _make_step(0x02, current_ma=0.2, cap_mah=1.0, records=[
                (0.0, 0.0, 4.0), (1.0, 0.1, 3.95), (2.0, 0.2, 3.9), (3.0, 0.3, 3.85),
                (4.0, 0.4, 3.8), (1000.0, 0.7, 3.5), (1001.0, 0.85, 3.3), (1002.0, 1.0, 3.0),
            ]),
        ]),
    ])
    v50, err = compute_cycle_v50(f_time_gap, 0)
    assert v50 is None and err and "时间间断" in err

    # 5. Non-discharge (e.g. charge 0x03) step inside discharge span is rejected safely
    f_wrong_mode = FakeCexFile([
        _make_cycle(1.0, 1.0, extra_steps=[
            {**_make_step(0x03, current_ma=0.2, cap_mah=0.5, records=[(0.0, 0.0, 3.5), (10.0, 0.5, 4.1)]), "in_discharge": True},
            _make_step(0x02, current_ma=0.2, cap_mah=0.5, records=[(10.0, 0.0, 4.0), (20.0, 0.5, 3.2)]),
        ]),
    ])
    # Force the first step inside the discharge span manually
    f_wrong_mode._cycle_dis_spans[0] = (1, 3)
    v50, err = compute_cycle_v50(f_wrong_mode, 0)
    assert v50 is None and err and "非放电工步" in err


# ---------- 3. Rate Capability & Missing Mass ----------


def test_rate_stages_revisit_order_mixed_warning_and_c_rate():
    # mass = 2.0 mg -> 0.04 mA = 20 mA/g (0.1C if ref1c=200), 0.2 mA = 100 mA/g (0.5C), 0.4 mA = 200 mA/g (1C)
    cycles = [
        _make_cycle(0.36, 0.35, i_dis=0.04, mode_dis=0x75),  # 1: 0.1C
        _make_cycle(0.36, 0.34, i_dis=0.041, mode_dis=0x75),  # 2: 0.1C (within 5%)
        _make_cycle(0.34, 0.32, i_dis=0.20, mode_dis=0x75),  # 3: 0.5C
        _make_cycle(0.34, 0.31, i_dis=0.20, mode_dis=0x75),  # 4: 0.5C
        # 5: mixed current discharge cycle!
        _make_cycle(0.30, 0.30, extra_steps=[
            _make_step(0x02, current_ma=0.10, cap_mah=0.15, records=[(0.0, 0.0, 4.0), (10.0, 0.15, 3.6)]),
            _make_step(0x02, current_ma=0.40, cap_mah=0.15, records=[(10.0, 0.15, 3.5), (20.0, 0.30, 3.0)]),
        ]),
        _make_cycle(0.36, 0.33, i_dis=0.04, mode_dis=0x02),  # 6: revisit 0.1C
        _make_cycle(0.35, 0.32, i_dis=0.04, mode_dis=0x02),  # 7: revisit 0.1C
    ]
    f = FakeCexFile(cycles, mass_mg=2.0)
    from xrd_engine.electrochem.cex_viewer import _cycle_rate_rows

    rate_rows = _cycle_rate_rows(f)

    # With ref1cMaG = 200 mA/g
    stages, mixed, warnings = compute_rate_stages(
        f, list(range(len(cycles))), rate_rows, OverviewOptions(ref_1c_ma_g=200.0),
    )
    assert mixed == [5]
    assert any("混流" in w for w in warnings)
    assert [s["rateKey"] for s in stages] == ["0.1C#1", "0.5C#1", "0.1C#2"]
    assert stages[0]["startCycle"] == 1 and stages[0]["endCycle"] == 2 and stages[0]["cycleCount"] == 2
    assert stages[0]["cRate"] == pytest.approx(0.10125, rel=0.02)
    assert stages[2]["label"] == "0.1C (回访2)"
    assert stages[2]["meanDischargeQ"] == pytest.approx(0.325)
    assert stages[2]["meanDischargeSq"] == pytest.approx(162.5)
    assert stages[2]["stdDischargeSq"] == pytest.approx(2.5)

    # Without ref1cMaG -> cRate is None
    stages_no_1c, _, _ = compute_rate_stages(
        f, list(range(len(cycles))), rate_rows, OverviewOptions(ref_1c_ma_g=None),
    )
    assert all(s["cRate"] is None for s in stages_no_1c)
    assert stages_no_1c[0]["rateKey"] == "20 mA/g#1"
    assert stages_no_1c[2]["rateKey"] == "20 mA/g#2"


def test_missing_mass_keeps_mah_and_nulls_specific_capacities():
    cycles = [
        _make_cycle(0.42, 0.36, i_chg=0.04, i_dis=0.04),
        _make_cycle(0.35, 0.34, i_chg=0.2, i_dis=0.2),
        _make_cycle(0.34, 0.33, i_chg=0.2, i_dis=0.2),
        _make_cycle(0.33, 0.32, i_chg=0.2, i_dis=0.2),
    ]
    f = FakeCexFile(cycles, mass_mg=None)
    summary = summarize_cex_file(
        f, auto_base=2, auto_reason="auto", options=OverviewOptions(ref_1c_ma_g=200.0),
    )
    assert summary["massMg"] is None
    assert any("质量缺失" in w for w in summary["warnings"])
    # Absolute mAh retained
    assert summary["firstQDischarge"] == pytest.approx(0.36)
    assert summary["baseQDischarge"] == pytest.approx(0.34)
    assert summary["endQDischarge"] == pytest.approx(0.32)
    assert summary["retention"] == pytest.approx(0.32 / 0.34 * 100.0)
    assert summary["activationLastDischargeQ"] == pytest.approx(0.36)
    assert summary["activationAvgDischargeQ"] == pytest.approx(0.36)
    # Specific capacities & mass current densities all None
    assert summary["firstSqCharge"] is None
    assert summary["firstSqDischarge"] is None
    assert summary["baseSqDischarge"] is None
    assert summary["endSqDischarge"] is None
    assert summary["activationLastDischargeSq"] is None
    assert summary["activationAvgDischargeSq"] is None
    assert summary["activationCycles"][0]["specificCurrentMaG"] is None
    for st in summary["rateStages"]:
        assert st["specificCurrentMaG"] is None
        assert st["cRate"] is None
        assert st["meanDischargeSq"] is None
        assert st["stdDischargeSq"] is None
        assert st["meanDischargeQ"] is not None


# ---------- 4. CHI CV & EIS Summary + Fit Association ----------


def test_chi_cv_and_eis_summary_preserve_warnings():
    cv_data = parse_chi(_synth_cv(scan_rate=0.05, planned=4))
    cv_sum = summarize_chi_data(cv_data)
    assert cv_sum["pointCount"] == 7
    assert cv_sum["potentialMinV"] == pytest.approx(2.8)
    assert cv_sum["potentialMaxV"] == pytest.approx(4.3)
    assert cv_sum["scanRateVs"] == pytest.approx(0.05)
    assert cv_sum["measuredSegments"] == 2
    assert cv_sum["plannedSegments"] == 4
    assert cv_sum["maxCurrentMa"] == pytest.approx(2.0)
    assert cv_sum["maxCurrentPotentialV"] == pytest.approx(3.8)
    assert cv_sum["minCurrentMa"] == pytest.approx(-1.8)
    assert cv_sum["minCurrentPotentialV"] == pytest.approx(3.5)
    assert len(cv_sum["segmentExtrema"]) == 2
    assert cv_sum["instrument"] == "CHI760E"
    assert any("跳过 1 行" in w for w in cv_sum["warnings"])
    assert any("4 段" in w for w in cv_sum["warnings"])
    # Ensure we never mislabel extrema as redox peaks
    assert not any("peak" in k.lower() for k in cv_sum)

    eis_data = parse_chi(_synth_eis(with_inductive=True))
    eis_sum = summarize_chi_data(eis_data)
    assert eis_sum["pointCount"] == 6
    assert eis_sum["freqMinHz"] == pytest.approx(1.0)
    assert eis_sum["freqMaxHz"] == pytest.approx(100000.0)
    assert eis_sum["highFreqZRealOhm"] == pytest.approx(3.2)
    assert eis_sum["lowFreqZMagOhm"] == pytest.approx(67.08)
    assert eis_sum["maxNegZImagOhm"] == pytest.approx(25.0)
    assert eis_sum["maxNegZImagFreqHz"] == pytest.approx(100.0)
    assert eis_sum["fitModel"] is None
    assert eis_sum["fitRsOhm"] is None
    assert any("虚部为正" in w for w in eis_sum["warnings"])


def test_overview_batch_eis_fit_decoupled_from_parse_cache(tmp_path):
    engine = Engine(tmp_path / "library")
    try:
        root = tmp_path / "data"
        root.mkdir()
        eis_file = root / "eis_a.txt"
        blob = _synth_eis()
        eis_file.write_bytes(blob)
        digest = hashlib.sha256(blob).hexdigest()

        watch = _wait_watch(engine, _cmd(engine, "ec.watch_select", path=str(root))["task"])
        listed = _cmd(engine, "ec.overview_list", rootId=watch["id"], version=watch["version"])
        assert listed["total"] == 1
        fid = listed["items"][0]["fileId"]

        # First batch: cold cache, no fit
        b1 = _cmd(engine, "ec.overview_batch", rootId=watch["id"], version=watch["version"], ids=[fid])
        it1 = b1["items"][0]
        assert it1["status"] == "ok" and it1["cached"] is False
        assert it1["summary"]["fitModel"] is None
        assert len(engine.chi.documents) == 0  # overview must not register sessions

        # Archive with unique fit_json
        proj = _cmd(engine, "projects.create", name="P")["projectId"]
        sample1 = engine.db.insert("INSERT INTO samples(project_id, name) VALUES (?, 'S1')", (proj,))
        fit_arch = _sample_fit_dict(rs=3.25, r1=40.0, rel_rmse=1.8)
        engine.db.insert(
            """INSERT INTO chi_datasets(sample_id, kind, name, source_path, stored_path, sha256, point_count, fit_json)
               VALUES (?, 'EIS', 'EIS1', ?, 'dummy/a.txt', ?, 6, ?)""",
            (sample1, str(eis_file), digest, json.dumps(fit_arch)),
        )
        # Second batch: hits parse cache (cached=True) AND reflects archive fit dynamically!
        b2 = _cmd(engine, "ec.overview_batch", rootId=watch["id"], version=watch["version"], ids=[fid])
        it2 = b2["items"][0]
        assert it2["cached"] is True
        assert it2["summary"]["fitSource"] == "archive"
        assert it2["summary"]["fitRsOhm"] == pytest.approx(3.25)
        assert it2["summary"]["fitR1Ohm"] == pytest.approx(40.0)
        assert it2["summary"]["fitRelRmse"] == pytest.approx(1.8)

        # Add duplicate archived record with same digest -> must NOT mis-associate!
        sample2 = engine.db.insert("INSERT INTO samples(project_id, name) VALUES (?, 'S2')", (proj,))
        engine.db.insert(
            """INSERT INTO chi_datasets(sample_id, kind, name, source_path, stored_path, sha256, point_count, fit_json)
               VALUES (?, 'EIS', 'EIS2', ?, 'dummy/b.txt', ?, 6, ?)""",
            (sample2, str(eis_file), digest, json.dumps(_sample_fit_dict(rs=99.0))),
        )
        b3 = _cmd(engine, "ec.overview_batch", rootId=watch["id"], version=watch["version"], ids=[fid])
        it3 = b3["items"][0]
        assert it3["cached"] is True
        assert it3["summary"]["fitModel"] is None
        assert it3["summary"]["fitAmbiguous"] is True
        assert any("多条同摘要" in w for w in it3["summary"]["warnings"])

        # Open session and attach live fit -> takes priority cleanly
        opened = _cmd(engine, "chi.open", path=str(eis_file))
        engine.chi.documents[opened["id"]].fit = _sample_fit_dict(rs=4.1, r1=22.0, rel_rmse=0.9)
        b4 = _cmd(engine, "ec.overview_batch", rootId=watch["id"], version=watch["version"], ids=[fid])
        it4 = b4["items"][0]
        assert it4["cached"] is True
        assert it4["summary"]["fitSource"] == "session"
        assert it4["summary"]["fitRsOhm"] == pytest.approx(4.1)
        assert it4["summary"]["fitR1Ohm"] == pytest.approx(22.0)
    finally:
        engine.close()


# ---------- 5. Listing (>200, duplicates), Stale, Error Isolation & Handle Safety ----------


def test_overview_list_exceeds_200_and_preserves_duplicates(tmp_path):
    engine = Engine(tmp_path / "library")
    try:
        root = tmp_path / "many"
        (root / "subA").mkdir(parents=True)
        (root / "subB").mkdir(parents=True)
        same_blob = _synth_cv()
        # Same filename & identical content in two subfolders
        (root / "subA" / "dup.txt").write_bytes(same_blob)
        (root / "subB" / "dup.txt").write_bytes(same_blob)
        # Total > 200 (212 files)
        for i in range(210):
            (root / "subA" / f"cv_{i:03d}.txt").write_bytes(same_blob)

        watch = _wait_watch(engine, _cmd(engine, "ec.watch_select", path=str(root))["task"])
        page1 = _cmd(engine, "ec.overview_list", rootId=watch["id"], version=watch["version"], limit=100)
        assert page1["total"] == 212
        assert len(page1["items"]) == 100
        assert page1["next"] == 100

        page2 = _cmd(
            engine, "ec.overview_list", rootId=watch["id"], version=watch["version"],
            cursor=page1["next"], limit=100,
        )
        page3 = _cmd(
            engine, "ec.overview_list", rootId=watch["id"], version=watch["version"],
            cursor=page2["next"], limit=100,
        )
        assert page3["next"] is None
        all_items = page1["items"] + page2["items"] + page3["items"]
        assert len(all_items) == 212
        assert len({it["fileId"] for it in all_items}) == 212
        dups = [it for it in all_items if it["fileName"] == "dup.txt"]
        assert len(dups) == 2
        assert {d["folderPath"] for d in dups} == {"subA", "subB"}

        # Scope filtering works
        sub_b = _cmd(engine, "ec.overview_list", rootId=watch["id"], key="subb")
        assert sub_b["total"] == 1
        assert sub_b["items"][0]["relativePath"] == "subB/dup.txt"
        assert Path(sub_b["items"][0]["path"]) == (root / "subB" / "dup.txt").resolve()

        # Stale version cursor rejected
        bad = engine.handle(
            "ec.overview_list",
            {"rootId": watch["id"], "version": watch["version"] + 99, "cursor": 10},
        )
        assert not bad["ok"]
    finally:
        engine.close()


def test_overview_batch_error_isolation_stale_and_lru_eviction(tmp_path):
    engine = Engine(tmp_path / "library")
    try:
        root = tmp_path / "batch"
        root.mkdir()
        good = root / "good.txt"
        good.write_bytes(_synth_cv())
        corrupt = root / "corrupt.txt"
        corrupt.write_bytes(b"Cyclic Voltammetry\nPotential/V, Current/A\n1.0, 0.1\n")  # only 1 point -> ChiError

        watch = _wait_watch(engine, _cmd(engine, "ec.watch_select", path=str(root))["task"])
        items = _cmd(engine, "ec.overview_list", rootId=watch["id"])["items"]
        id_map = {it["fileName"]: it["fileId"] for it in items}

        res = _cmd(
            engine, "ec.overview_batch",
            rootId=watch["id"], version=watch["version"],
            ids=[id_map["good.txt"], id_map["corrupt.txt"], 999999],
        )
        by_id = {it["fileId"]: it for it in res["items"]}
        assert by_id[id_map["good.txt"]]["status"] == "ok"
        assert Path(by_id[id_map["good.txt"]]["path"]) == good.resolve()
        assert by_id[id_map["corrupt.txt"]]["status"] == "error"
        assert Path(by_id[id_map["corrupt.txt"]]["path"]) == corrupt.resolve()
        assert "少于 2 个点" in by_id[id_map["corrupt.txt"]]["error"]
        assert by_id[999999]["status"] == "error"
        assert res["stale"] is True  # missing id marks stale

        # Modify file on disk -> stale=True and cache invalidated
        good.write_bytes(_synth_cv(scan_rate=0.2))
        st = good.stat()
        os.utime(good, ns=(st.st_atime_ns, st.st_mtime_ns + 1_000_000_000))
        res2 = _cmd(
            engine, "ec.overview_batch",
            rootId=watch["id"], version=watch["version"], ids=[id_map["good.txt"]],
        )
        it2 = res2["items"][0]
        assert it2["status"] == "ok" and it2["stale"] is True and it2["cached"] is False
        assert it2["summary"]["scanRateVs"] == pytest.approx(0.2)

        # LRU eviction cap
        ov = ElectrochemOverview(engine.db, engine.cex, engine.chi)
        for i in range(OVERVIEW_CACHE_LIMIT + 10):
            ov._cache_put((i,), {"v": i})
        assert len(ov._cache) == OVERVIEW_CACHE_LIMIT
        assert ov._cache_get((0,)) is None
        assert ov._cache_get((OVERVIEW_CACHE_LIMIT + 9,)) == {"v": OVERVIEW_CACHE_LIMIT + 9}
    finally:
        engine.close()


def test_overview_batch_preserves_user_opened_cex_documents(tmp_path, monkeypatch):
    engine = Engine(tmp_path / "library")
    try:
        root = tmp_path / "cexdir"
        root.mkdir()
        p_open = root / "user_open.cex"
        p_other = root / "batch_only.cex"
        p_open.write_bytes(b"fake-cex-open")
        p_other.write_bytes(b"fake-cex-other")

        watch = _wait_watch(engine, _cmd(engine, "ec.watch_select", path=str(root))["task"])
        items = _cmd(engine, "ec.overview_list", rootId=watch["id"])["items"]
        id_map = {it["fileName"]: it["fileId"] for it in items}

        fake_file = FakeCexFile([
            _make_cycle(0.36, 0.35, i_dis=0.04), _make_cycle(0.35, 0.34, i_dis=0.05),
        ], mass_mg=2.0)
        opened_paths: list[str] = []
        closed_ids: list[str] = []

        # Pre-register a user-opened document
        user_doc_id = "user-doc-1"
        user_work = tmp_path / "user.cex"
        user_work.write_bytes(b"fake-cex-open")
        st_open = p_open.stat()
        engine.cex.documents[user_doc_id] = Document(
            user_doc_id, user_work, p_open.resolve(),
            (st_open.st_size, st_open.st_mtime_ns),
            hashlib.sha256(b"fake-cex-open").hexdigest(),
            {"id": user_doc_id, "name": "user_open", "filename": "user_open.cex",
             "path": str(p_open.resolve()), "cellId": None, "sampleId": None,
             "channel": "001_1", "massMg": 2.0, "counts": fake_file.counts},
        )

        def fake_open(payload: dict) -> dict:
            src = Path(payload["path"]).resolve()
            opened_paths.append(src.name)
            for doc in engine.cex.documents.values():
                if doc.source == src:
                    return doc.info
            did = f"temp-{uuid4().hex}"
            work = tmp_path / f"{did}.cex"
            work.write_bytes(src.read_bytes())
            st = src.stat()
            info = {
                "id": did, "name": src.stem, "filename": src.name, "path": str(src),
                "cellId": None, "sampleId": None, "channel": "001_2",
                "massMg": 2.0, "counts": fake_file.counts,
            }
            engine.cex.documents[did] = Document(
                did, work, src, (st.st_size, st.st_mtime_ns),
                hashlib.sha256(src.read_bytes()).hexdigest(), info,
            )
            return info

        def fake_close(key: str) -> None:
            closed_ids.append(key)
            engine.cex.documents.pop(key, None)

        monkeypatch.setattr(engine.cex, "open", fake_open)
        monkeypatch.setattr(engine.cex, "_file", lambda _doc: fake_file)
        monkeypatch.setattr(engine.cex, "close_document", fake_close)

        res = _cmd(
            engine, "ec.overview_batch",
            rootId=watch["id"], version=watch["version"],
            ids=[id_map["user_open.cex"], id_map["batch_only.cex"]],
        )
        assert all(it["status"] == "ok" for it in res["items"])
        assert user_doc_id in engine.cex.documents
        assert user_doc_id not in closed_ids
        assert len(closed_ids) == 1
        assert list(engine.cex.documents.keys()) == [user_doc_id]
        # Repeat batch call -> served completely from LRU cache without reopening DLL
        opened_paths.clear()
        res2 = _cmd(
            engine, "ec.overview_batch",
            rootId=watch["id"], version=watch["version"],
            ids=[id_map["user_open.cex"], id_map["batch_only.cex"]],
        )
        assert all(it["cached"] is True for it in res2["items"])
        assert opened_paths == []

        def batch(**options):
            return _cmd(engine, "ec.overview_batch", rootId=watch["id"], ids=list(id_map.values()),
                        options=options)["items"]

        limited = batch(activationLimitMaG=22)
        assert all(it["summary"]["baseCycle"] == 2 and not it["cached"] for it in limited)
        assert all(it["summary"]["baseCycle"] == 1 for it in batch(activationLimitMaG=25))
        assert len(engine.cex.activation_cache) == 6
        adjusted = batch(activationLimitMaG=22, baseCycleOverrides={"user_open.cex": 1})
        by_name = {it["fileName"]: it for it in adjusted}
        assert by_name["batch_only.cex"]["cached"] is True
        manual = by_name["user_open.cex"]["summary"]
        assert not manual["isBaseAuto"] and manual["baseCycle"] == 1 and manual["autoBaseCycle"] == 2
        assert manual["activationCount"] == 0 and manual["ceCount"] == 2
        assert manual["retention"] == pytest.approx(100 * 0.34 / 0.35)
        assert all(it["cached"] and it["summary"]["baseCycle"] == 2 for it in batch(activationLimitMaG=22))
        assert all(it["summary"]["endCycle"] == 1 for it in batch(cutoffCycle=1))
    finally:
        engine.close()


# ---------- 6. Export (XLSX + CSV + formula injection safety) ----------


def test_overview_export_xlsx_csv_and_formula_injection(tmp_path):
    engine = Engine(tmp_path / "library")
    try:
        cols = ["样品名", "放电比容量", "备注"]
        rows = [
            ["=cmd|' /C calc'!A0", 180.5, "+1+1"],
            ["-danger", -0.25, "@SUM(A1:A2)"],
            ["normal", None, "ok"],
        ]

        # CSV export (UTF-8 BOM)
        csv_path = tmp_path / "out.csv"
        res_csv = _cmd(engine, "ec.overview_export", format="csv", path=str(csv_path), columns=cols, rows=rows)
        assert res_csv == {"path": str(csv_path), "rows": 3}
        raw = csv_path.read_bytes()
        assert raw.startswith(b"\xef\xbb\xbf")
        parsed_csv = list(csv.reader(raw.decode("utf-8-sig").splitlines()))
        assert parsed_csv[0] == cols
        assert parsed_csv[1] == ["'=cmd|' /C calc'!A0", "180.5", "'+1+1"]
        assert parsed_csv[2] == ["'-danger", "-0.25", "'@SUM(A1:A2)"]
        assert parsed_csv[3] == ["normal", "", "ok"]

        # XLSX export (streaming openpyxl)
        xlsx_path = tmp_path / "out.xlsx"
        res_xlsx = _cmd(engine, "ec.overview_export", format="xlsx", path=str(xlsx_path), columns=cols, rows=rows)
        assert res_xlsx == {"path": str(xlsx_path), "rows": 3}
        wb = load_workbook(xlsx_path, read_only=True)
        try:
            ws = wb.active
            sheet_rows = list(ws.iter_rows(values_only=True))
        finally:
            wb.close()
        assert list(sheet_rows[0]) == cols
        assert sheet_rows[1][0] == "'=cmd|' /C calc'!A0"
        assert sheet_rows[1][1] == pytest.approx(180.5)
        assert sheet_rows[2][1] == pytest.approx(-0.25)

        # Validation failures
        assert not engine.handle("ec.overview_export", {"format": "pdf", "columns": cols, "rows": rows})["ok"]
        assert not engine.handle("ec.overview_export", {"format": "csv", "path": str(tmp_path / "bad.txt"), "columns": cols, "rows": rows})["ok"]
        assert not engine.handle("ec.overview_export", {"format": "csv", "columns": [], "rows": []})["ok"]
        assert not engine.handle("ec.overview_export", {"format": "csv", "columns": cols, "rows": [["a", {"nested": 1}, "b"]]})["ok"]
        assert not engine.handle("ec.overview_export", {"format": "csv", "columns": cols, "rows": [["only_one"]]})["ok"]
    finally:
        engine.close()


# ---------- 7. Backward-compatibility check for cex.compare(cycling) ----------


def test_cex_compare_cycling_backward_compatible(tmp_path, monkeypatch):
    engine = Engine(tmp_path / "library")
    try:
        cycles = [
            _make_cycle(0.42, 0.36, i_chg=0.04, i_dis=0.04),
            *[_make_cycle(0.35 - k * 0.005, 0.34 - k * 0.005, i_chg=0.4, i_dis=0.4) for k in range(8)],
        ]
        f = FakeCexFile(cycles, mass_mg=2.0)
        did = "cmp-doc"
        engine.cex.documents[did] = Document(
            did, tmp_path / "cmp.cex", tmp_path / "cmp.cex", (1, 1), "digest-cmp",
            {"id": did, "name": "SampleA", "filename": "SampleA.cex", "path": "SampleA.cex",
             "cellId": None, "sampleId": None, "channel": "001_1", "massMg": 2.0, "counts": f.counts},
        )
        monkeypatch.setattr(engine.cex, "_file", lambda _doc: f)
        res = _cmd(
            engine, "cex.compare",
            mode="cycling", metric="retention", showEfficiency=True, alignFromBase=True,
            sources=[{"id": did}],
        )
        assert res["mode"] == "cycling"
        assert len(res["summaryRows"]) == 1
        row = res["summaryRows"][0]
        assert set(row.keys()) == {
            "id", "filename", "name", "channel", "totalCycles", "massMg",
            "baseCycle", "autoBaseCycle", "baseReason", "ice",
            "baseSqDischarge", "baseQDischarge", "endCycle", "endSqDischarge", "endQDischarge",
            "retention", "meanEfficiency",
        }
        assert row["baseCycle"] == 2
        assert row["endCycle"] == 9
        assert row["retention"] == pytest.approx((0.34 - 7 * 0.005) / 0.34 * 100.0)
        assert row["ice"] == pytest.approx(0.36 / 0.42 * 100.0)
    finally:
        engine.close()


def test_detect_post_activation_cycle_sanity():
    cycles = [
        {"index": 0, "number": 1, "qCharge": 0.42, "qDischarge": 0.36, "efficiency": 85.7, "iCharge": 0.04, "iDischarge": 0.04},
        *[{"index": i, "number": i + 1, "qCharge": 0.35, "qDischarge": 0.34, "efficiency": 97.1, "iCharge": 0.4, "iDischarge": 0.4}
          for i in range(1, 10)],
    ]
    base, _ = detect_post_activation_cycle(cycles)
    assert base == 2


@pytest.mark.parametrize(("cutoff", "end", "reached", "note"), [
    (4, 4, True, None), (2, 2, True, None), (10, 6, False, "不足 10 圈（实测 6 圈）"), (1, 6, False, "早于"),
])
def test_cutoff_uses_actual_cycle_numbers(cutoff, end, reached, note):
    f = FakeCexFile([_make_cycle(0.4, 0.36 - i * 0.01, v50=3.8 - i * 0.01) for i in range(6)], mass_mg=2)
    opts = OverviewOptions.parse({"cutoffCycle": cutoff, "baseCycleOverrides": {"sub/a.cex": 2}})
    assert opts.for_file("other/a.cex").cache_key_part == OverviewOptions(cutoff_cycle=cutoff).cache_key_part
    s = summarize_cex_file(f, auto_base=1, auto_reason="auto", options=opts.for_file("sub/a.cex"))
    assert s["totalCycles"] == 6 and s["endCycle"] == end and s["cutoffReached"] is reached
    assert (s["cutoffNote"] is None) if note is None else (note in s["cutoffNote"])
    assert s["activationCount"] == 1 and s["ceCount"] == end - 1
    q = 0.36 - (end - 1) * 0.01
    assert s["endSqDischarge"] == pytest.approx(q * 500)
    assert s["retention"] == pytest.approx(q / 0.35 * 100)
    assert s["meanEfficiency"] == pytest.approx((0.35 + q) / 2 / 0.4 * 100)
    assert s["voltageDecayMv"] == pytest.approx((end - 2) * 10)
    assert s["rateStages"][-1]["endCycle"] == end


@pytest.mark.parametrize("options", [{"activationLimitMaG": -1}, {"cutoffCycle": 1.5},
                                     {"baseCycleOverrides": {"a.cex": False}}, {"cutoffCycle": 0}])
def test_invalid_cycling_options(options):
    with pytest.raises(CexError):
        OverviewOptions.parse(options)
