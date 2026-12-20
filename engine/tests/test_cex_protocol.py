"""Unit tests for Format 55 decoding and unified protocol/activation/GITT/rate analysis."""

from __future__ import annotations

import struct

import pytest

from xrd_engine.electrochem.cex_gitt import GittSettings, _detect_from_metas, _StepMeta
from xrd_engine.electrochem.cex_native import (
    _classify_event,
    _normalize_event_message,
    parse_procedure_buffer,
)
from xrd_engine.electrochem.cex_protocol import (
    analyze_protocol_from_data,
    build_execution_summary,
    summarize_test_events,
)


def _build_fmt55(items: list[tuple[int, bytes]], executable_end: int | None = None) -> bytes:
    """Build a synthetic Format 55 procedure buffer matching LAND layout."""
    count = len(items)
    exec_end = count if executable_end is None else executable_end
    table_end = 64 + count * 8
    dir_buf = bytearray()
    body_buf = bytearray()
    for kind, body in items:
        rel_off = (table_end - 64) + len(body_buf)
        dir_buf += struct.pack("<HBB I", rel_off, kind, 0xFF, 0)
        body_buf += body
    total_size = 64 + len(dir_buf) + len(body_buf)
    header = bytearray(64)
    header[0:4] = bytes.fromhex("22110988")
    struct.pack_into("<HH", header, 4, 55, total_size)
    struct.pack_into("<HH", header, 12, count, exec_end)
    return bytes(header) + bytes(dir_buf) + bytes(body_buf)


def _step_body(mode: int, param: float, cond_kind: int, cond_comp: int, cond_val: float) -> bytes:
    buf = bytearray(56)
    struct.pack_into("<I", buf, 0, mode)
    struct.pack_into("<f", buf, 4, param)
    struct.pack_into("<I", buf, 32, 1)
    buf[41] = cond_kind
    buf[42] = cond_comp
    struct.pack_into("<f", buf, 44, cond_val)
    return bytes(buf)


def _jump_body(target: int, cond_kind: int, cond_comp: int, cond_val: float) -> bytes:
    buf = bytearray(24)
    struct.pack_into("<H", buf, 0, target)
    buf[17] = cond_kind
    buf[18] = cond_comp
    struct.pack_into("<f", buf, 20, cond_val)
    return bytes(buf)


def _proc_from_items(items: list[tuple[int, bytes]], name: str = "test") -> dict:
    raw = _build_fmt55(items)
    parsed = parse_procedure_buffer(raw)
    return {"index": 0, "name": name, "startTime": "", "available": True, **parsed}


def _cycle_list(n: int, *, missing_dis: set[int] | None = None, missing_chg: set[int] | None = None) -> list[dict]:
    miss_d = missing_dis or set()
    miss_c = missing_chg or set()
    return [
        {
            "index": i,
            "number": i + 1,
            "qCharge": 0.0 if (i + 1) in miss_c else 0.2,
            "qDischarge": 0.0 if (i + 1) in miss_d else 0.19,
        }
        for i in range(n)
    ]


def _step(num: int, cyc: int, mode: int, secs: float = 1000.0, plan_id: int | None = None, c_rate: float | None = None) -> dict:
    return {
        "number": num,
        "index": num - 1,
        "cycle": cyc,
        "mode": mode,
        "modeLabel": {0x70: "静置", 0x76: "倍率充电", 0x75: "倍率放电", 0x02: "恒流放电", 0x03: "恒流充电"}.get(mode, f"0x{mode:02X}"),
        "firstRecord": (num - 1) * 10,
        "recordCount": 10,
        "seconds": secs,
        "capacity": 0.1 if mode != 0x70 else 0.0,
        "startV": 3.5,
        "endV": 4.2 if mode in (0x03, 0x76) else 2.8,
        "startI": 0.05 if mode in (0x03, 0x76) else (-0.05 if mode in (0x02, 0x75) else 0.0),
        "endI": 0.05 if mode in (0x03, 0x76) else (-0.05 if mode in (0x02, 0x75) else 0.0),
        "cRate": c_rate,
        "absCurrentA": None,
        "voltageSetV": None,
        "planStepId": plan_id,
        "hasPlanStepId": plan_id is not None,
    }


def test_parse_format55_same_rate_double_block_and_unverified_codes():
    # 0.1C x 3 -> 0.1C x 200
    items = [
        (1, b"\x00" * 8),
        (2, _step_body(0x70, 0.0, 1, 6, 3600.0)),
        (2, _step_body(0x76, 0.1, 2, 1, 4.3)),
        (2, _step_body(0x75, 0.1, 2, 0, 2.7)),
        (11, _jump_body(2, 6, 0, 2.0)),
        (2, _step_body(0x76, 0.1, 2, 1, 4.3)),
        (2, _step_body(0x75, 0.1, 2, 0, 2.7)),
        (11, _jump_body(5, 6, 0, 202.0)),
    ]
    parsed = parse_procedure_buffer(_build_fmt55(items))
    assert parsed["family"] == "cycling"
    assert len(parsed["blocks"]) == 2
    assert [b["cycles"] for b in parsed["blocks"]] == [3, 200]
    assert parsed["summaryText"] == "0.1C×3 → 0.1C×200"
    assert parsed["hasUnverifiedCodes"] is False

    # Unverified condition code 3 must preserve raw code and NOT guess a unit
    cv_items = [
        (1, b"\x00" * 8),
        (2, _step_body(0x03, 0.01, 2, 1, 4.7)),
        (2, _step_body(0x05, 4.7, 3, 0, 0.004)),
    ]
    cv_parsed = parse_procedure_buffer(_build_fmt55(cv_items))
    assert cv_parsed["hasUnverifiedCodes"] is True
    assert cv_parsed["entries"][2]["conditions"][0]["kindCode"] == 3
    assert cv_parsed["entries"][2]["conditions"][0]["unit"] is None

    # Bad magic rejected
    with pytest.raises(ValueError, match="不支持"):
        parse_procedure_buffer(b"BAD!" + b"\x00" * 80)


def test_pure_rate_test_defaults_first_two_cycles_as_activation():
    # 0.2C x 5 -> 0.5C x 5 -> 1C x 5 -> 2C x 5 -> 5C x 5 -> 0.2C x 5
    items = [(1, b"\x00" * 8)]
    target = 1
    rates = [0.2, 0.5, 1.0, 2.0, 5.0, 0.2]
    stops = [4, 9, 14, 19, 24, 29]
    for r, stop in zip(rates, stops, strict=True):
        items.append((2, _step_body(0x76, r, 2, 1, 4.3)))
        items.append((2, _step_body(0x75, r, 2, 0, 2.7)))
        items.append((11, _jump_body(target, 6, 0, float(stop))))
        target = len(items)
    proc = _proc_from_items(items, name="倍率")

    # 30 executed cycles -> C1-C2 activation, formal base C3
    steps = [s for c in range(1, 31) for s in (_step(c * 2 - 1, c, 0x76, c_rate=0.2), _step(c * 2, c, 0x75, c_rate=0.2))]
    res = analyze_protocol_from_data(
        light_cycles=_cycle_list(30),
        light_steps=steps,
        procedures=[proc],
    )
    assert res["programType"] == "rate_test"
    assert res["rateDefaultFirstTwoActivation"] is True
    assert res["activationCycles"] == [1, 2]
    assert res["baseCycle"] == 3

    # <= 2 valid discharges -> records activation, leaves retention base None
    res_short = analyze_protocol_from_data(
        light_cycles=_cycle_list(2),
        light_steps=steps[:4],
        procedures=[proc],
    )
    assert res_short["programType"] == "rate_test"
    assert res_short["activationCycles"] == [1, 2]
    assert res_short["baseCycle"] is None

    # No discharge -> retention base None, activation empty
    res_nodis = analyze_protocol_from_data(
        light_cycles=_cycle_list(1, missing_dis={1}),
        light_steps=steps[:1],
        procedures=[proc],
    )
    assert res_nodis["programType"] == "rate_test"
    assert res_nodis["activationCycles"] == []
    assert res_nodis["baseCycle"] is None


def test_rate_test_with_independent_leading_short_block():
    # 0.1C x 3 -> 0.2C x 5 -> 0.5C x 5 -> 1C x 5 -> 0.2C x 5
    items = [(1, b"\x00" * 8)]
    target = 1
    for r, stop in [(0.1, 2), (0.2, 7), (0.5, 12), (1.0, 17), (0.2, 22)]:
        items.append((2, _step_body(0x76, r, 2, 1, 4.3)))
        items.append((2, _step_body(0x75, r, 2, 0, 2.7)))
        items.append((11, _jump_body(target, 6, 0, float(stop))))
        target = len(items)
    proc = _proc_from_items(items, name="带活化倍率")
    steps = [s for c in range(1, 24) for s in (_step(c * 2 - 1, c, 0x76), _step(c * 2, c, 0x75))]
    res = analyze_protocol_from_data(light_cycles=_cycle_list(23), light_steps=steps, procedures=[proc])
    assert res["programType"] == "rate_test"
    assert res["rateHasLeadingBlock"] is True
    assert res["activationCycles"] == [1, 2, 3]
    assert res["baseCycle"] == 4


def test_same_rate_double_block_and_standalone_and_special_activation():
    # Same-rate 0.1C x 4 -> 0.1C x 200 (like #25) even WITHOUT "活化" in title
    items_4 = [
        (1, b"\x00" * 8),
        (2, _step_body(0x76, 0.1, 2, 1, 4.3)),
        (2, _step_body(0x75, 0.1, 2, 0, 2.7)),
        (11, _jump_body(1, 6, 0, 3.0)),
        (2, _step_body(0x76, 0.1, 2, 1, 4.3)),
        (2, _step_body(0x75, 0.1, 2, 0, 2.7)),
        (11, _jump_body(4, 6, 0, 203.0)),
    ]
    proc_4 = _proc_from_items(items_4, name="0.1C循环")
    steps_10 = [s for c in range(1, 11) for s in (_step(c * 2 - 1, c, 0x76), _step(c * 2, c, 0x75))]
    res_25 = analyze_protocol_from_data(light_cycles=_cycle_list(10), light_steps=steps_10, procedures=[proc_4])
    assert res_25["programType"] == "cycling"
    assert res_25["activationCycles"] == [1, 2, 3, 4]
    assert res_25["baseCycle"] == 5

    # Standalone 0.1C x 3 explicitly marked 活化
    items_only = [
        (1, b"\x00" * 8),
        (2, _step_body(0x76, 0.1, 2, 1, 4.3)),
        (2, _step_body(0x75, 0.1, 2, 0, 2.7)),
        (11, _jump_body(1, 6, 0, 2.0)),
    ]
    proc_only = _proc_from_items(items_only, name="0.2C活化")
    res_only = analyze_protocol_from_data(light_cycles=_cycle_list(3), light_steps=steps_10[:6], procedures=[proc_only])
    assert res_only["programType"] == "standalone_activation"
    assert res_only["activationCycles"] == [1, 2, 3]
    assert res_only["baseCycle"] is None

    # Special CV activation (#85/#86 style)
    items_sp = [
        (1, b"\x00" * 8),
        (2, _step_body(0x03, 0.01, 2, 1, 4.7)),
        (2, _step_body(0x05, 4.7, 3, 0, 0.004)),
        (2, _step_body(0x02, 0.01, 2, 0, 2.5)),
        (2, _step_body(0x04, 2.5, 3, 0, 0.0004)),
    ]
    proc_sp = _proc_from_items(items_sp, name="混排激活")
    res_sp = analyze_protocol_from_data(light_cycles=_cycle_list(1), light_steps=[_step(1, 1, 0x03)], procedures=[proc_sp])
    assert res_sp["programType"] == "special_activation"
    assert res_sp["baseCycle"] is None


def test_leading_anomaly_half_cycle_excluded_from_activation():
    # Like #74/#80: C1 is single 0.3s CC discharge (0x02), C2-C3 are 0.2C activation, C4+ is 1C
    items = [
        (1, b"\x00" * 8),
        (2, _step_body(0x70, 0.0, 1, 1, 1260.0)),
        (2, _step_body(0x02, 0.05, 2, 0, 2.7)),
        (2, _step_body(0x76, 0.2, 2, 1, 4.3)),
        (2, _step_body(0x75, 0.2, 2, 0, 2.7)),
        (11, _jump_body(3, 6, 0, 2.0)),
        (2, _step_body(0x76, 1.0, 2, 1, 4.3)),
        (2, _step_body(0x75, 1.0, 2, 0, 2.7)),
        (11, _jump_body(6, 6, 0, 402.0)),
    ]
    proc = _proc_from_items(items, name="0.5C循环")
    steps = [
        _step(1, 1, 0x70, 1260.0),
        _step(2, 1, 0x02, 0.30),
        _step(3, 2, 0x76, 58.0, c_rate=0.2),
        _step(4, 2, 0x75, 17.0, c_rate=0.2),
        _step(5, 3, 0x76, 11.0, c_rate=0.2),
        _step(6, 3, 0x75, 18.0, c_rate=0.2),
        _step(7, 4, 0x76, 0.3, c_rate=1.0),
        _step(8, 4, 0x75, 1.7, c_rate=1.0),
    ]
    res = analyze_protocol_from_data(
        light_cycles=_cycle_list(4, missing_chg={1}),
        light_steps=steps,
        procedures=[proc],
    )
    assert res["leadingAnomalyCycles"] == [1]
    assert res["activationCycles"] == [2, 3]
    assert res["baseCycle"] == 4


def test_gitt_excludes_shared_precharge_and_flags_abnormal_pulses():
    # Pre-charge in C4 shares cycle with first pulse -> activation MUST be [1,2,3], NOT 4!
    metas = []
    idx = 0
    for c in (1, 2, 3):
        # Short activation steps (2500s < 3600s!) to verify no hardcoded >3600s threshold
        metas.append(_StepMeta(idx, 0x76, c, idx * 10, idx * 10 + 5, 2500.0, 0.1, 100.0, 3.0, 4.3, 0.03))
        idx += 1
        metas.append(_StepMeta(idx, 0x75, c, idx * 10, idx * 10 + 5, 2500.0, 0.1, 100.0, 4.2, 2.7, -0.03))
        idx += 1
    # C4: pre-charge + short rest + 4 discharge pulses separated by 3600s rest
    metas.append(_StepMeta(idx, 0x76, 4, idx * 10, idx * 10 + 5, 29000.0, 0.1, 100.0, 3.0, 4.3, 0.03))
    idx += 1
    metas.append(_StepMeta(idx, 0x70, 4, idx * 10, idx * 10 + 5, 300.0, 0.0, 0.0, 4.3, 4.2, 0.0))
    idx += 1
    for p in range(4):
        metas.append(_StepMeta(idx, 0x75, 4, idx * 10, idx * 10 + 5, 600.0, 0.01, 10.0, 4.1 - p * 0.05, 4.0 - p * 0.05, -0.03))
        idx += 1
        if p < 3:
            metas.append(_StepMeta(idx, 0x70, 4, idx * 10, idx * 10 + 5, 3600.0, 0.0, 0.0, 4.0, 4.05, 0.0))
            idx += 1

    det = _detect_from_metas(metas, GittSettings())
    assert det["detected"] is True
    assert det["preConditioningCycles"] == 3
    assert det["preConditioningCycleNumbers"] == [1, 2, 3]
    assert det["firstPulseCycle"] == 4

    # Execution summary folds GITT region and events summarize cleanly
    light_steps = [
        _step(m.index + 1, m.cycle or 1, m.mode, m.duration_s)
        for m in metas
    ]
    exec_sum = build_execution_summary(light_steps, mass_mg=2.0, gitt_first_pulse_step=det["firstPulseStep"])
    assert exec_sum[-1]["kind"] == "gitt_pulse"
    assert exec_sum[-1]["pulseCount"] == 4

    ev_sum = summarize_test_events([
        {"code": 3, "message": "数据记录正常开始", "recordIndex": 0, "category": "start"},
        {"code": 257, "message": "测试完成 [2026/12/19]", "recordIndex": 100, "category": "complete"},
    ])
    assert ev_sum["terminalStatus"] == "测试完成"
    assert ev_sum["badges"] == [{"category": "complete", "label": "测试完成", "count": 1}]


def test_event_code_classification_and_garbled_message_normalization():
    raw_jump = "??????-> Step:4 [2012/03/02 08:09:38]"
    assert _classify_event(1025, raw_jump) == "force_jump"
    assert _normalize_event_message(1025, raw_jump) == "通道强制跳转 -> Step:4 [2012/03/02 08:09:38]"
    assert _classify_event(257, "?????? [2026/12/01 17:16:01]") == "complete"
    assert _normalize_event_message(257, "?????? [2026/12/01 17:16:01]") == "测试完成 [2026/12/01 17:16:01]"
    assert _classify_event(259, "??????") == "user_stop"
    assert _normalize_event_message(259, "??????") == "用户终止测试"
    assert _normalize_event_message(257, "测试完成 [2026/12/01]") == "测试完成 [2026/12/01]"
