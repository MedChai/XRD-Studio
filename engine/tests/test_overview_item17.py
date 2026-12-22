"""Unit tests for Item 17 protocol/overview extensions (planned C-rate, voltage window, health, legacy cache)."""

from __future__ import annotations

from pathlib import Path

from xrd_engine.api.commands import Engine
from xrd_engine.electrochem.cex_protocol import analyze_protocol_from_data
from xrd_engine.electrochem.cex_viewer import PROTOCOL_ALGO_VERSION
from xrd_engine.electrochem.ec_cache import CEX_TIER1_SCHEMA_VER
from xrd_engine.electrochem.folder_scan import path_key
from xrd_engine.electrochem.overview import (
    OVERVIEW_ALGO_VERSION,
    OverviewOptions,
    compute_cell_health,
    is_clock_suspicious,
    summarize_cex_file,
)


def test_version_constants() -> None:
    assert PROTOCOL_ALGO_VERSION == "cex-protocol-2"
    assert OVERVIEW_ALGO_VERSION == "ec-overview-4"
    assert CEX_TIER1_SCHEMA_VER == 1


def test_planned_rate_and_voltage_never_read_procedure_name() -> None:
    # Contradictory procedure name says "0.1C循环", actual formal block b1 is 1.0C, 2.7-4.3V.
    proc_cycling = {
        "available": True,
        "name": "0.1C循环_写错了",
        "family": "cycling",
        "blocks": [
            {"cycles": 3, "startCycle": 1, "endCycle": 3, "rateC": 0.1, "upperVoltageV": 4.3, "lowerVoltageV": 2.7},
            {"cycles": 400, "startCycle": 4, "endCycle": 403, "rateC": 1.0, "upperVoltageV": 4.3, "lowerVoltageV": 2.7},
        ],
        "summaryText": "0.1C×3 → 1C×400",
    }
    cycles = [{"index": i, "number": i + 1, "qCharge": 0.3, "qDischarge": 0.27} for i in range(10)]
    res = analyze_protocol_from_data(light_cycles=cycles, light_steps=[], procedures=[proc_cycling])
    assert res["plannedRateC"] == 1.0
    assert res["plannedRateLabel"] == "1C"
    assert res["plannedVoltageMinV"] == 2.7
    assert res["plannedVoltageMaxV"] == 4.3
    assert res["voltageWindow"] == "2.7–4.3V"

    # Rate test (>=3 blocks): plannedRateC is None, plannedRateLabel is range "0.2–5C".
    proc_rate = {
        "available": True,
        "name": "错误名字10C",
        "family": "rate_test",
        "blocks": [
            {"cycles": 5, "startCycle": 1, "endCycle": 5, "rateC": 0.2, "upperVoltageV": 4.3, "lowerVoltageV": 2.7},
            {"cycles": 5, "startCycle": 6, "endCycle": 10, "rateC": 1.0, "upperVoltageV": 4.3, "lowerVoltageV": 2.7},
            {"cycles": 5, "startCycle": 11, "endCycle": 15, "rateC": 5.0, "upperVoltageV": 4.3, "lowerVoltageV": 2.7},
        ],
    }
    res_rate = analyze_protocol_from_data(light_cycles=cycles, light_steps=[], procedures=[proc_rate])
    assert res_rate["plannedRateC"] is None
    assert res_rate["plannedRateLabel"] == "0.2–5C"
    assert res_rate["voltageWindow"] == "2.7–4.3V"

    # GITT without pre-conditioning blocks: no planned voltage window leaked.
    proc_gitt = {
        "available": True,
        "name": "GITT-fxy",
        "family": "pulse_rest",
        "blocks": [],
        "pulseInfo": {"firstStep": 1, "mode": 0x75, "rateC": 0.1, "pulseSeconds": [600.0], "restSeconds": [3600.0]},
    }
    res_gitt = analyze_protocol_from_data(light_cycles=cycles, light_steps=[], procedures=[proc_gitt])
    assert res_gitt["plannedRateC"] == 0.1
    assert res_gitt["plannedRateLabel"] == "0.1C脉冲"
    assert res_gitt["voltageWindow"] == ""

    # Special activation (2.5-4.7V) via executable entries fallback.
    proc_special = {
        "available": True,
        "name": "混排激活",
        "family": "special",
        "blocks": [],
        "entries": [
            {"withinExecutable": True, "kind": 2, "mode": 0x05, "conditions": [{"kindCode": 2, "value": 4.7}]},
            {"withinExecutable": True, "kind": 2, "mode": 0x02, "conditions": [{"kindCode": 2, "value": 2.5}]},
        ],
    }
    res_sp = analyze_protocol_from_data(light_cycles=cycles, light_steps=[], procedures=[proc_special])
    assert res_sp["programType"] == "special_activation"
    assert res_sp["plannedRateC"] is None
    assert res_sp["plannedRateLabel"] == "专项激活"
    assert res_sp["voltageWindow"] == "2.5–4.7V"

    # No Format 55 procedure -> graceful None / "".
    res_none = analyze_protocol_from_data(light_cycles=cycles, light_steps=[], procedures=[])
    assert res_none["plannedRateC"] is None
    assert res_none["plannedRateLabel"] == ""
    assert res_none["voltageWindow"] == ""


def test_clock_suspicious_detection() -> None:
    assert is_clock_suspicious("") is True
    assert is_clock_suspicious(None) is True
    assert is_clock_suspicious("2012-03-14 08:00:00") is True
    assert is_clock_suspicious("2017-12-31 23:59:59") is True
    assert is_clock_suspicious("2025-11-13 10:21:03") is False


def test_compute_cell_health_and_gitt_guard() -> None:
    # no_discharge
    assert compute_cell_health({"totalCycles": 0}, "unknown")[0] == "no_discharge"
    assert compute_cell_health({"totalCycles": 5}, "no_discharge")[0] == "no_discharge"
    assert compute_cell_health({"totalCycles": 5}, "unknown", max_q_discharge=0.0)[0] == "no_discharge"

    # dead
    assert compute_cell_health(
        {"totalCycles": 10, "programType": "cycling", "massMg": 1.5, "firstSqDischarge": 5.2, "endSqDischarge": 4.0},
        "completed",
    )[0] == "dead"
    assert compute_cell_health(
        {"totalCycles": 50, "programType": "cycling", "massMg": 1.5, "firstSqDischarge": 148.1, "endSqDischarge": 0.1},
        "completed",
    )[0] == "dead"
    assert compute_cell_health(
        {"totalCycles": 5, "programType": "cycling", "massMg": None, "firstQDischarge": 0.002},
        "completed",
    )[0] == "dead"

    # GITT anti-false-positive: firstSq == 0 but later pulses reach 160 mAh/g -> NOT dead!
    flag_ok, _ = compute_cell_health(
        {"totalCycles": 20, "programType": "gitt", "massMg": 1.5, "firstSqDischarge": 0.0, "endSqDischarge": 15.0, "ice": 80.0},
        "completed",
        max_sq_discharge=160.0,
        max_q_discharge=0.24,
    )
    assert flag_ok == "ok"

    # GITT genuinely dead: maxSq < 20.0 across all cycles -> dead.
    flag_dead, _ = compute_cell_health(
        {"totalCycles": 20, "programType": "gitt", "massMg": 1.5, "firstSqDischarge": 0.0, "endSqDischarge": 3.3},
        "completed",
        max_sq_discharge=6.7,
        max_q_discharge=0.01,
    )
    assert flag_dead == "dead"

    # warning
    assert compute_cell_health(
        {"totalCycles": 5, "programType": "cycling", "massMg": None, "firstQDischarge": 0.25},
        "completed",
    )[0] == "warning"
    assert compute_cell_health(
        {"totalCycles": 10, "programType": "cycling", "massMg": 1.5, "firstSqDischarge": 160.0, "endSqDischarge": 150.0, "ice": 175.0},
        "completed",
    )[0] == "warning"
    assert compute_cell_health(
        {"totalCycles": 10, "programType": "gitt", "massMg": 1.5, "firstSqDischarge": 120.0, "gittQuality": "abnormal"},
        "completed",
        max_sq_discharge=120.0,
    )[0] == "warning"
    assert compute_cell_health(
        {"totalCycles": 10, "programType": "cycling", "massMg": 1.5, "firstSqDischarge": 160.0, "endSqDischarge": 150.0, "ice": 88.0},
        "protected_or_abnormal",
    )[0] == "warning"

    # ok
    assert compute_cell_health(
        {"totalCycles": 100, "programType": "cycling", "massMg": 1.5, "firstSqDischarge": 160.0, "endSqDischarge": 140.0, "ice": 86.2},
        "completed",
        max_sq_discharge=160.0,
        max_q_discharge=0.24,
    ) == ("ok", [])


def test_summarize_zero_cycles_and_legacy_tier1_cache_compat(tmp_path: Path) -> None:
    class EmptyCex:
        def __init__(self) -> None:
            self.counts = {"cycles": 0, "steps": 0, "records": 0}
            self.mass_mg = 1.5

    empty = summarize_cex_file(
        EmptyCex(),
        auto_base=None,
        auto_reason="",
        options=OverviewOptions(),
        session_info={"channel": "033", "startTime": "2012-01-02 03:04:05"},
        protocol={"programType": "cycling", "programTypeLabel": "常规循环", "plannedRateC": 0.5, "plannedRateLabel": "0.5C", "plannedVoltageMinV": 2.7, "plannedVoltageMaxV": 4.3, "voltageWindow": "2.7–4.3V"},
    )
    assert empty["clockSuspicious"] is True
    assert empty["plannedRateC"] == 0.5
    assert empty["plannedRateLabel"] == "0.5C"
    assert empty["voltageWindow"] == "2.7–4.3V"
    assert empty["measuredVoltageWindow"] == ""
    assert empty["healthFlag"] == "no_discharge"

    # End-to-end legacy Tier 1 cache dict missing plannedProcedures / testEvents / sessionInfo!
    eng = Engine(tmp_path / "data")
    try:
        root_dir = tmp_path / "lab"
        root_dir.mkdir(parents=True)
        cex_file = root_dir / "legacy.cex"
        cex_file.write_bytes(b"LEGACY-CEX-BYTES")
        import hashlib

        digest = hashlib.sha256(b"LEGACY-CEX-BYTES").hexdigest()
        st = cex_file.stat()
        with eng.db.transaction() as conn:
            rid = int(
                conn.execute(
                    "INSERT INTO ec_watch_roots(path_key, path, active, version, seen_revision) VALUES (?, ?, 1, 1, 1)",
                    (path_key(str(root_dir)), str(root_dir)),
                ).lastrowid
            )
            fid = int(
                conn.execute(
                    """INSERT INTO ec_watch_files(
                           root_id, key, parent, path, kind, size, mtime_ns, digest,
                           since_version, seen_digest, seen_version
                       ) VALUES (?, ?, '', 'legacy.cex', 'cex', ?, ?, ?, 1, ?, 1)""",
                    (rid, path_key("legacy.cex"), st.st_size, st.st_mtime_ns, digest, digest),
                ).lastrowid
            )
        legacy_tier1 = {
            "v": 1,
            "counts": {"cycles": 3, "steps": 0, "records": 0},
            "massMg": 1.5,
            "lightSteps": [],
            # Intentionally omit sessionInfo, plannedProcedures, testEvents!
            "cycles": {
                "count": 3,
                "qCharge": [0.3, 0.3, 0.3],
                "qDischarge": [0.26, 0.26, 0.26],
                "sqCharge": [200.0, 200.0, 200.0],
                "sqDischarge": [173.3, 173.3, 173.3],
                "efficiency": [86.7, 86.7, 86.7],
                "eCharge": [1.2, 1.2, 1.2],
                "eDischarge": [1.0, 1.0, 1.0],
                "chargeTime": [100, 100, 100],
                "dischargeTime": [100, 100, 100],
                "chargeEndV": [4.3, 4.3, 4.3],
                "dischargeEndV": [2.7, 2.7, 2.7],
                "stepSpans": [[0, 0], [0, 0], [0, 0]],
                "disStepSpans": [[0, 0], [0, 0], [0, 0]],
                "v50Mode": "all",
                "v50": [3.8, 3.8, 3.8],
                "v50Err": [None, None, None],
            },
        }
        eng.cex.put_tier1(digest, legacy_tier1, "cex")
        resp = eng.handle("ec.overview_batch", {"rootId": rid, "version": 1, "ids": [fid]})
        assert resp["ok"], resp
        item = resp["data"]["items"][0]
        assert item["status"] == "ok", item
        assert item["plannedRateC"] is None
        assert item["plannedRateLabel"] == ""
        assert item["voltageWindow"] == ""
        assert item["measuredVoltageWindow"] == "2.70–4.30V"
        assert item["clockSuspicious"] is True
        assert item["healthFlag"] == "ok"
    finally:
        eng.close()
