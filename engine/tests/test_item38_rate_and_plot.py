"""Item 38 后端回归测试：原生倍率台阶提取、段间断开、不臆测电流、Origin 3 行宽表导出与数据库版本守卫。"""

from __future__ import annotations

import csv
from pathlib import Path

import pytest

from xrd_engine.api.commands import Engine
from xrd_engine.database.db import SCHEMA_VERSION
from xrd_engine.electrochem.cex_native import CYCLE_COLUMNS, STEP_COLUMNS
from xrd_engine.electrochem.cex_protocol import extract_rate_profile_from_data
from xrd_engine.electrochem.cex_viewer import CexError, Document
from xrd_engine.electrochem.ec_cache import CEX_TIER1_SCHEMA_VER

_CYC_CODE_TO_KEY = {col.code: key for key, col in CYCLE_COLUMNS.items()}
_STEP_CODE_TO_KEY = {col.code: key for key, col in STEP_COLUMNS.items()}


def _make_rate_steps_and_cycles(
    stage_spec: list[tuple[float | None, int, float]],
    *,
    mass_mg: float | None = 2.0,
) -> tuple[list[dict], list[dict]]:
    """构造 (light_steps, light_cycles)，每个 tuple = (c_rate, n_cycles, sq_discharge)。"""
    light_steps: list[dict] = []
    light_cycles: list[dict] = []
    cyc_no = 1
    step_no = 1
    for c_rate, count, sq_base in stage_spec:
        for k in range(count):
            sq_dis = sq_base - k * 0.4
            q_dis = (sq_dis * mass_mg / 1000.0) if mass_mg else 0.35
            light_steps.append({
                "number": step_no,
                "cycle": cyc_no,
                "mode": 0x03,  # 恒流充电
                "seconds": 1800.0,
                "capacity": q_dis * 1.02,
                "cRate": c_rate,
                "startI": 0.4,
                "endI": 0.4,
            })
            step_no += 1
            light_steps.append({
                "number": step_no,
                "cycle": cyc_no,
                "mode": 0x02,  # 恒流放电
                "seconds": 1800.0,
                "capacity": q_dis,
                "cRate": c_rate,
                "startI": -0.4,
                "endI": -0.4,
            })
            step_no += 1
            light_cycles.append({
                "index": cyc_no - 1,
                "number": cyc_no,
                "qCharge": q_dis * 1.02,
                "qDischarge": q_dis,
                "sqCharge": (sq_dis * 1.02) if mass_mg else None,
                "sqDischarge": sq_dis if mass_mg else None,
                "efficiency": 98.0,
            })
            cyc_no += 1
    return light_steps, light_cycles


class FakeRateCexFile:
    """支持 extract_rate_profile / rate_profile / export_rate_origin 测试的轻量合成 CEX 夹具。"""

    def __init__(
        self,
        stage_spec: list[tuple[float | None, int, float]],
        *,
        mass_mg: float | None = 2.0,
    ):
        self.mass_mg = mass_mg
        self._steps, self._cycles = _make_rate_steps_and_cycles(stage_spec, mass_mg=mass_mg)
        self.counts = {
            "cycles": len(self._cycles),
            "steps": len(self._steps),
            "records": len(self._cycles) * 20,
        }

    def cycle_span(self, c_idx: int, kind: str) -> tuple[int, int]:
        if kind == "steps":
            return (c_idx * 2, c_idx * 2 + 2)
        return (c_idx * 20, c_idx * 20 + 20)

    def step_mode(self, s_idx: int) -> int:
        return int(self._steps[s_idx]["mode"])

    def step_span(self, s_idx: int) -> tuple[int, int]:
        return (s_idx * 10, s_idx * 10 + 10)

    def value(self, col, idx: int):
        if col.code in _CYC_CODE_TO_KEY:
            key = _CYC_CODE_TO_KEY[col.code]
            return self._cycles[idx].get(key)
        if col.code in _STEP_CODE_TO_KEY:
            key = _STEP_CODE_TO_KEY[col.code]
            return self._steps[idx].get(key)
        return None

    def step_abs_parameters(self, s_idx: int) -> dict:
        return {"cRate": self._steps[s_idx].get("cRate")}

    def read_procedures(self) -> list[dict]:
        return []


def test_schema_versions_unchanged():
    assert SCHEMA_VERSION == 16
    assert CEX_TIER1_SCHEMA_VER == 1


def test_extract_rate_profile_native_step_crate_with_revisit_split():
    # 模拟真实高镍倍率测试：0.2C → 0.5C → 1C → 2C → 0.2C（回测），且计划程序为空（额定容量为空）
    spec = [
        (0.2, 5, 202.0),
        (0.5, 5, 192.0),
        (1.0, 5, 181.0),
        (2.0, 5, 166.0),
        (0.2, 5, 198.0),
    ]
    steps, cycles = _make_rate_steps_and_cycles(spec, mass_mg=2.2)
    prof = extract_rate_profile_from_data(
        light_cycles=cycles, light_steps=steps, procedures=[], mass_mg=2.2,
    )

    assert prof["hasRateProfile"] is True
    assert prof["hasMass"] is True
    stages = prof["stages"]
    assert len(stages) == 5
    assert [st["label"] for st in stages] == ["0.2C", "0.5C", "1C", "2C", "0.2C"]
    # 首段 0.2C 与回测 0.2C 严格按原始顺序拆分，绝不合并！
    assert stages[0]["stageKey"] == "0.2C#1"
    assert stages[4]["stageKey"] == "0.2C#2"
    assert (stages[0]["cycleStart"], stages[0]["cycleEnd"]) == (1, 5)
    assert (stages[4]["cycleStart"], stages[4]["cycleEnd"]) == (21, 25)
    assert stages[0]["midCycle"] == 3.0
    assert stages[4]["midCycle"] == 23.0
    assert stages[0]["meanSqDischarge"] > stages[3]["meanSqDischarge"]


def test_extract_rate_profile_never_guesses_crate_from_current():
    # 即使电流不同，只要工步与 Format 55 均无原生 C 倍率，绝不臆测
    spec = [
        (None, 5, 200.0),
        (None, 5, 185.0),
        (None, 5, 170.0),
    ]
    steps, cycles = _make_rate_steps_and_cycles(spec, mass_mg=2.0)
    prof = extract_rate_profile_from_data(
        light_cycles=cycles, light_steps=steps, procedures=[], mass_mg=2.0,
    )
    assert prof["hasRateProfile"] is False
    assert prof["stages"] == []
    assert "原生倍率" in prof["reason"] or "C 倍率" in prof["reason"]


def test_extract_rate_profile_rejects_single_rate_cycling():
    spec = [(1.0, 20, 185.0)]
    steps, cycles = _make_rate_steps_and_cycles(spec, mass_mg=2.0)
    prof = extract_rate_profile_from_data(
        light_cycles=cycles, light_steps=steps, procedures=[], mass_mg=2.0,
    )
    assert prof["hasRateProfile"] is False
    assert "单一倍率" in prof["reason"]


def test_extract_rate_profile_planned_procedure_fallback():
    spec = [
        (None, 3, 200.0),
        (None, 3, 185.0),
        (None, 3, 165.0),
    ]
    steps, cycles = _make_rate_steps_and_cycles(spec, mass_mg=2.0)
    planned = [{
        "available": True,
        "blocks": [
            {"startCycle": 1, "endCycle": 3, "rateC": 0.2},
            {"startCycle": 4, "endCycle": 6, "rateC": 1.0},
            {"startCycle": 7, "endCycle": 9, "rateC": 2.0},
        ],
    }]
    prof = extract_rate_profile_from_data(
        light_cycles=cycles, light_steps=steps, procedures=planned, mass_mg=2.0,
    )
    assert prof["hasRateProfile"] is True
    assert [st["label"] for st in prof["stages"]] == ["0.2C", "1C", "2C"]


def _attach_fake_cex(engine: Engine, doc_id: str, name: str, fake_file: FakeRateCexFile) -> None:
    viewer = engine.cex
    doc = Document(
        id=doc_id,
        path=Path(f"C:/mock/{name}.cex"),
        source=Path(f"C:/mock/{name}.cex"),
        stamp=(1, 100),
        digest=f"sha-{doc_id}",
        info={
            "id": doc_id,
            "sha256": f"sha-{doc_id}",
            "filename": f"{name}.cex",
            "path": f"C:/mock/{name}.cex",
            "name": name,
            "cellId": None,
            "sampleId": None,
            "counts": dict(fake_file.counts),
            "channel": "1-1",
            "barcode": "",
            "batch": "",
            "note": "",
            "massMg": fake_file.mass_mg,
            "startTime": "",
            "endTime": "",
            "programs": [],
        },
    )
    viewer.documents[doc_id] = doc
    viewer._fake_rate_files = getattr(viewer, "_fake_rate_files", {})
    viewer._fake_rate_files[doc_id] = fake_file
    viewer._file = lambda d: viewer._fake_rate_files[d.id]


def test_cex_viewer_rate_profile_and_origin_export(tmp_path: Path):
    engine = Engine(tmp_path)
    try:
        rate_file = FakeRateCexFile([(0.2, 3, 200.0), (1.0, 3, 180.0), (0.2, 3, 196.0)], mass_mg=2.0)
        plain_file = FakeRateCexFile([(1.0, 10, 185.0)], mass_mg=2.0)
        _attach_fake_cex(engine, "doc-rate", "NCM811-Rate", rate_file)
        _attach_fake_cex(engine, "doc-plain", "NCM811-Cycle", plain_file)

        res = engine.handle("cex.rate_profile", {
            "metric": "specificDischarge",
            "disconnect": True,
            "sources": [
                {"id": "doc-rate", "label": "高镍-倍率"},
                {"id": "doc-plain", "label": "高镍-长循环"},
            ],
        })
        assert res["ok"] is True
        data = res["data"]
        assert data["hasAnyRate"] is True
        assert len(data["stageBands"]) == 3
        assert [b["label"] for b in data["stageBands"]] == ["0.2C", "1C", "0.2C"]
        # 仅倍率电池进入绘制序列，普通长循环保留原样状态与 reason，绝不静默代选
        assert len(data["series"]) == 1
        assert data["sources"][1]["hasRateProfile"] is False
        # disconnect=True 时在 3 段之间插入 2 个 null 断点
        pts = data["series"][0]["points"]
        assert sum(1 for p in pts if p[1] is None) == 2

        # 相对首档保持率
        rel = engine.handle("cex.rate_profile", {
            "metric": "relative",
            "disconnect": False,
            "sources": [{"id": "doc-rate", "label": "高镍-倍率"}],
        })
        assert rel["ok"] is True
        assert rel["data"]["metricUnit"] == "%"
        assert all(p[1] is not None for p in rel["data"]["series"][0]["points"])

        # Origin 3 行表头宽表导出
        out_csv = tmp_path / "rate-origin.csv"
        exp = engine.handle("cex.export_rate_origin", {
            "metric": "specificDischarge",
            "path": str(out_csv),
            "sources": [{"id": "doc-rate", "label": "高镍-倍率"}],
        })
        assert exp["ok"] is True
        assert out_csv.exists()
        with out_csv.open("r", encoding="utf-8-sig", newline="") as f:
            rows = list(csv.reader(f))
        assert rows[0] == ["Cycle", "Rate_Stage", "高镍-倍率_Rate"]
        assert rows[1] == ["", "C", "mAh/g"]
        assert len(rows) == 3 + 9  # 3 header rows + 9 cycles

        # 无倍率电池导出应明确报错
        with pytest.raises(CexError):
            engine.cex.export_rate_origin(
                {"metric": "specificDischarge", "sources": [{"id": "doc-plain", "label": "高镍-长循环"}]},
                tmp_path / "fail.csv",
            )
    finally:
        engine.close()


def test_extract_rate_profile_rejects_activation_plus_long_cycling():
    # M3: 真实“前置活化 0.1C + 恒流长循环 0.5C/0.2C”绝不误判为倍率测试
    for spec in [
        [(0.1, 3, 205.0), (0.5, 200, 188.0)],
        [(0.1, 3, 205.0), (0.2, 149, 195.0)],
        [(0.1, 3, 205.0), (0.2, 22, 195.0)],
        [(0.1, 4, 205.0), (0.2, 200, 195.0)],
    ]:
        steps, cycles = _make_rate_steps_and_cycles(spec, mass_mg=2.0)
        prof = extract_rate_profile_from_data(
            light_cycles=cycles, light_steps=steps, procedures=[], mass_mg=2.0,
        )
        assert prof["hasRateProfile"] is False
        assert "前置活化" in prof["reason"]

    # Format 55 明确为 2 段循环（3 圈 0.1C 活化 + 200 圈 0.5C 循环），即使当前只测了 12 圈也应拒绝误判为倍率
    in_prog_steps, in_prog_cycles = _make_rate_steps_and_cycles(
        [(0.1, 3, 205.0), (0.5, 9, 190.0)], mass_mg=2.0,
    )
    planned_cycling = [{
        "available": True,
        "family": "cycling",
        "blocks": [
            {"startCycle": 1, "endCycle": 3, "cycles": 3, "rateC": 0.1},
            {"startCycle": 4, "endCycle": 203, "cycles": 200, "rateC": 0.5},
        ],
    }]
    prof_prog = extract_rate_profile_from_data(
        light_cycles=in_prog_cycles, light_steps=in_prog_steps, procedures=planned_cycling, mass_mg=2.0,
    )
    assert prof_prog["hasRateProfile"] is False
    assert "前置活化" in prof_prog["reason"]

    # 真实短阶梯 2 档倍率（如 0.2C×5 + 1C×5）与 3 档以上（即使含 0.1C 前导）仍 100% 准确识别
    short_steps, short_cycles = _make_rate_steps_and_cycles([(0.2, 5, 200.0), (1.0, 5, 180.0)], mass_mg=2.0)
    assert extract_rate_profile_from_data(
        light_cycles=short_cycles, light_steps=short_steps, procedures=[], mass_mg=2.0,
    )["hasRateProfile"] is True

    multi_steps, multi_cycles = _make_rate_steps_and_cycles(
        [(0.1, 3, 205.0), (0.2, 5, 198.0), (0.5, 5, 188.0), (1.0, 5, 176.0)], mass_mg=2.0,
    )
    assert extract_rate_profile_from_data(
        light_cycles=multi_cycles, light_steps=multi_steps, procedures=[], mass_mg=2.0,
    )["hasRateProfile"] is True


def test_export_rate_origin_disambiguates_labels_and_sanitizes_formulas_and_warns_mismatch(tmp_path: Path):
    from xrd_engine.electrochem.cex_viewer import _write_origin_csv

    engine = Engine(tmp_path)
    try:
        # 两颗倍率电池采用不同阶梯圈段（M7 协议不一致）且故意传入重名与危险公式标签（B4）
        rate_a = FakeRateCexFile([(0.2, 3, 200.0), (1.0, 3, 180.0), (0.2, 3, 196.0)], mass_mg=2.0)
        rate_b = FakeRateCexFile([(0.2, 5, 202.0), (2.0, 5, 165.0), (0.2, 5, 195.0)], mass_mg=2.0)
        _attach_fake_cex(engine, "doc-a", "CellA", rate_a)
        _attach_fake_cex(engine, "doc-b", "CellB", rate_b)

        res = engine.handle("cex.rate_profile", {
            "metric": "specificDischarge",
            "disconnect": True,
            "sources": [
                {"id": "doc-a", "label": "=SUM(A1:A2)"},
                {"id": "doc-b", "label": "=SUM(A1:A2)"},
            ],
        })
        assert res["ok"] is True
        assert res["data"]["protocolMismatch"] is True
        assert "不一致" in res["data"]["warning"]

        out_csv = tmp_path / "rate-safe.csv"
        exp = engine.handle("cex.export_rate_origin", {
            "metric": "specificDischarge",
            "path": str(out_csv),
            "sources": [
                {"id": "doc-a", "label": "=SUM(A1:A2)"},
                {"id": "doc-b", "label": "=SUM(A1:A2)"},
            ],
        })
        assert exp["ok"] is True
        assert exp["data"]["protocolMismatch"] is True
        with out_csv.open("r", encoding="utf-8-sig", newline="") as f:
            rows = list(csv.reader(f))
        # B4: 重名消歧 + 公式注入转义（前置单引号）
        assert rows[0] == ["Cycle", "Rate_Stage", "'=SUM(A1:A2)_Rate", "'=SUM(A1:A2)_2_Rate"]

        # 直接验证 _write_origin_csv 对 =/+/-/@/\t/\r 防公式注入，且保留合法负数（如 dQ/dV 放电峰）
        safe_csv = tmp_path / "origin-formula-guard.csv"
        _write_origin_csv(
            safe_csv,
            ["Voltage", "+CMD|calc", "-2+3", "@SUM(1)", "\t=1+1", "\r=1+1"],
            ["V", "mAh/g/V", "mAh/g/V", "mAh/g/V", "mAh/g/V", "mAh/g/V"],
            ["ok", " =HYPERLINK()", "normal", "c3", "c4", "c5"],
            [
                [3.75, -398.53, "-123.45", "+1.5e2", "-bad_expr", "=1+1"],
            ],
        )
        with safe_csv.open("r", encoding="utf-8-sig", newline="") as f:
            srows = list(csv.reader(f))
        assert srows[0] == ["Voltage", "'+CMD|calc", "'-2+3", "'@SUM(1)", "'\t=1+1", "'\r=1+1"]
        assert srows[2][1] == "' =HYPERLINK()"
        # 合法数值与负数字符串保持原样不被破坏
        assert srows[3][1] == "-398.53"
        assert srows[3][2] == "-123.45"
        assert srows[3][3] == "+1.5e2"
        # 非数值负号表达式与公式字符串被转义
        assert srows[3][4] == "'-bad_expr"
        assert srows[3][5] == "'=1+1"
    finally:
        engine.close()


@pytest.mark.parametrize(("mass", "main", "charge", "unit"), [
    (2.0, "specificDischarge", "specificCharge", "mAh/g"),
    (None, "discharge", "charge", "mAh"),
])
def test_cycle_overlays_and_origin(tmp_path, monkeypatch, mass, main, charge, unit):
    engine = Engine(tmp_path)
    try:
        fake = FakeRateCexFile([(1.0, 8, 190.0)], mass_mg=mass)
        fake._cycles[3]["efficiency"] = 99.4
        _attach_fake_cex(engine, "a", "A", fake)
        monkeypatch.setattr(engine.cex, "_activation_base", lambda *_: (3, "formal"))
        p = {"mode": "cycling", "metric": main, "sources": [{"id": "a"}]}
        assert len(engine.cex.compare(p)["series"]) == 1
        p.update(showCharge=True, showEfficiency=True)
        assert [s["metric"] for s in engine.cex.compare(p)["series"]] == [main, charge, "efficiency"]
        p.update(showRetention=True)
        lines = engine.cex.compare(p)["series"]
        assert [s["axis"] for s in lines] == [0, 0, 1, 1]
        assert lines[2]["points"][3][1] == 99.4
        assert [pt[1] for pt in lines[3]["points"][:3]] == [None, None, 100]
        assert lines[1]["points"][3][1] == pytest.approx(lines[0]["points"][3][1] * 1.02)
        p["sources"][0]["baseCycle"] = 4
        p["hideActivation"] = True
        assert engine.cex.compare(p)["series"][3]["points"][0][:2] == [4, 100]
        monkeypatch.setattr("xrd_engine.electrochem.cex_viewer.DISPLAY_POINTS", 3)
        path = tmp_path / "cycles.csv"
        engine.cex.export_compare_origin(p, path)
        with path.open(encoding="utf-8-sig", newline="") as stream:
            rows = list(csv.reader(stream))
        assert rows[0] == ["Cycle", f"A_{main}", f"A_{charge}", "A_CE", "A_retention"]
        assert rows[1] == ["", unit, unit, "%", "%"]
        assert [int(row[0]) for row in rows[3:]] == list(range(4, 9))
        assert list(map(float, rows[3][-2:])) == [99.4, 100]
    finally:
        engine.close()


def test_cycle_origin_disambiguates_sources_before_appending_metrics(tmp_path, monkeypatch):
    engine = Engine(tmp_path)
    try:
        for doc_id, capacity in [("a", 190.0), ("b", 180.0)]:
            _attach_fake_cex(engine, doc_id, "same", FakeRateCexFile([(1.0, 5, capacity)]))
        monkeypatch.setattr(engine.cex, "_activation_base", lambda *_: (1, "formal"))
        label = "=SUM(A1:A2)"
        path = tmp_path / "duplicates.csv"
        engine.cex.export_compare_origin({
            "showCharge": True, "showEfficiency": True, "showRetention": True,
            "sources": [
                {"id": "a", "label": label}, {"id": "b", "label": label},
                {"id": "a", "label": label, "cycles": "2-3"},
                {"id": "a"}, {"id": "b"},
            ],
        }, path)
        with path.open(encoding="utf-8-sig", newline="") as stream:
            rows = list(csv.reader(stream))
        prefixes = [f"'{label}", f"'{label}_2", f"'{label}_3", "same", "same_2"]
        assert rows[0] == ["Cycle"] + [
            f"{prefix}_{metric}" for prefix in prefixes
            for metric in ("specificDischarge", "specificCharge", "CE", "retention")
        ]
        for index, prefix in enumerate(prefixes):
            assert all(cell.startswith(f"{prefix} · ") for cell in rows[2][1 + 4 * index:5 + 4 * index])
        assert float(rows[3][1]) == 190.0
        assert float(rows[3][5]) == 180.0
        assert rows[3][9] == ""
        assert float(rows[4][9]) == pytest.approx(189.6)
    finally:
        engine.close()
