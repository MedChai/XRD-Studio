"""Item 35 回归测试：dQ/dV 单位 mAh/g/V、Origin 3 行表头宽表导出、V-Q 全分辨率 Origin 导出、
_cycle_series 不再硬编码放电虚线、循环对比 hideActivation 与 V-Q base 基准圈。"""

from __future__ import annotations

import csv
import math
from pathlib import Path

import numpy as np

from xrd_engine.api.commands import Engine
from xrd_engine.electrochem.cex_native import CYCLE_COLUMNS, RECORD_COLUMNS, REST_MODE
from xrd_engine.electrochem.cex_viewer import (
    DISPLAY_POINTS,
    Document,
    _cycle_series,
)

_REC_CODE_TO_KEY = {col.code: key for key, col in RECORD_COLUMNS.items()}
_CYC_CODE_TO_KEY = {col.code: key for key, col in CYCLE_COLUMNS.items()}


class FakeCexFile:
    """无外部 DLL 依赖的轻量合成 CEX 夹具，可精准验证全分辨率导出（> DISPLAY_POINTS）与 dQ/dV/对比链路。"""

    def __init__(self, *, cycles: int = 10, mass_mg: float | None = 2.0, points_per_dir: int = 120):
        self.mass_mg = mass_mg
        self._cycles = cycles
        self._ppd = points_per_dir
        self._steps_per_cycle = 3  # charge, discharge, rest
        self.counts = {
            "cycles": cycles,
            "steps": cycles * self._steps_per_cycle,
            "records": cycles * (points_per_dir * 2 + 5),
        }
        self._records_v: list[float] = []
        self._records_q: list[float] = []
        self._records_i: list[float] = []
        self._records_t: list[float] = []
        self._step_spans: list[tuple[int, int]] = []
        self._step_modes: list[int] = []
        self._cycle_spans: list[dict[str, tuple[int, int]]] = []

        t_cursor = 0.0
        for cyc in range(cycles):
            # 活化前 3 圈 0.1 mA，第 4 圈起 1.0 mA
            i_mag = 0.1 if cyc < 3 else 1.0
            decay = 1.0 - cyc * 0.01
            cap_mah = 0.40 * decay
            s_base = len(self._step_spans)

            # Charge step (mode 0x03)
            rec_start = len(self._records_v)
            for k in range(points_per_dir):
                frac = k / max(1, points_per_dir - 1)
                v = 3.40 + 0.90 * frac
                # 叠加 H1->M (3.70V) 与 H2->H3 (4.18V) 平缓平台特征
                q = cap_mah * frac
                self._records_v.append(v)
                self._records_q.append(q)
                self._records_i.append(i_mag)
                self._records_t.append(t_cursor)
                t_cursor += 5.0
            self._step_spans.append((rec_start, len(self._records_v)))
            self._step_modes.append(0x03)

            # Discharge step (mode 0x02)
            rec_start = len(self._records_v)
            for k in range(points_per_dir):
                frac = k / max(1, points_per_dir - 1)
                v = 4.30 - 0.90 * frac
                q = cap_mah * 0.99 * frac
                self._records_v.append(v)
                self._records_q.append(q)
                self._records_i.append(-i_mag)
                self._records_t.append(t_cursor)
                t_cursor += 5.0
            self._step_spans.append((rec_start, len(self._records_v)))
            self._step_modes.append(0x02)

            # Rest step (mode 0x01)
            rec_start = len(self._records_v)
            for _ in range(5):
                self._records_v.append(3.41)
                self._records_q.append(cap_mah * 0.99)
                self._records_i.append(0.0)
                self._records_t.append(t_cursor)
                t_cursor += 10.0
            self._step_spans.append((rec_start, len(self._records_v)))
            self._step_modes.append(REST_MODE)

            self._cycle_spans.append({
                "charge": (s_base, s_base + 1),
                "discharge": (s_base + 1, s_base + 3),
                "steps": (s_base, s_base + 3),
                "records": (self._step_spans[s_base][0], self._step_spans[s_base + 2][1]),
            })

        # Fake DLL bridge for _record_points fast path
        self.handle = 1
        self.dll = self

    def GetDataAsDouble(self, _handle, code, index):
        key = _REC_CODE_TO_KEY.get(code)
        if key == "voltage":
            return self._records_v[index]
        if key == "current":
            return self._records_i[index]
        if key == "capacity":
            return self._records_q[index] / 1000.0
        if key == "time":
            return self._records_t[index]
        if key == "specificCapacity":
            if not self.mass_mg:
                return math.nan
            return self._records_q[index] * 1000.0 / self.mass_mg
        return math.nan

    def multiplier(self, col):
        if _REC_CODE_TO_KEY.get(col.code) == "capacity":
            return 1000.0
        return 1.0

    def value(self, col, index):
        rec_key = _REC_CODE_TO_KEY.get(col.code)
        if rec_key == "voltage":
            return self._records_v[index]
        if rec_key == "current":
            return self._records_i[index]
        if rec_key == "capacity":
            return self._records_q[index]
        if rec_key == "specificCapacity":
            return None if not self.mass_mg else self._records_q[index] * 1000.0 / self.mass_mg
        if rec_key == "time":
            return self._records_t[index]
        cyc_key = _CYC_CODE_TO_KEY.get(col.code)
        if cyc_key in {"qCharge", "qDischarge", "sqCharge", "sqDischarge", "efficiency", "eCharge", "eDischarge"}:
            return self.cycle_row(index).get(cyc_key)
        return None

    def step_span(self, step_idx: int) -> tuple[int, int]:
        return self._step_spans[step_idx]

    def step_mode(self, step_idx: int) -> int:
        return self._step_modes[step_idx]

    def cycle_span(self, cyc_idx: int, level: str) -> tuple[int, int]:
        return self._cycle_spans[cyc_idx][level]

    def cycle_row(self, cyc_idx: int) -> dict:
        decay = 1.0 - cyc_idx * 0.01
        q_chg = 0.40 * decay
        q_dis = q_chg * 0.99
        sq_chg = None if not self.mass_mg else q_chg * 1000.0 / self.mass_mg
        sq_dis = None if not self.mass_mg else q_dis * 1000.0 / self.mass_mg
        return {
            "number": cyc_idx + 1,
            "firstStep": cyc_idx * 3 + 1,
            "stepCount": 3,
            "firstRecord": self._cycle_spans[cyc_idx]["records"][0] + 1,
            "recordCount": self._cycle_spans[cyc_idx]["records"][1] - self._cycle_spans[cyc_idx]["records"][0],
            "qCharge": q_chg,
            "qDischarge": q_dis,
            "sqCharge": sq_chg,
            "sqDischarge": sq_dis,
            "efficiency": 99.0,
            "retention": decay * 100.0,
            "eCharge": q_chg * 3.88,
            "eDischarge": q_dis * 3.76,
            "chargeTime": 600.0,
            "dischargeTime": 595.0,
            "chargeEndV": 4.30,
            "dischargeEndV": 3.40,
        }


def _mount_fake_doc(engine: Engine, doc_id: str, fake: FakeCexFile, name: str = "NCM811-Bare") -> Document:
    doc = Document(
        id=doc_id,
        path=Path(f"D:/mock/{name}.cex"),
        source=Path(f"D:/mock/{name}.cex"),
        stamp=(1, 100),
        digest=f"digest-{doc_id}",
        info={
            "id": doc_id,
            "sha256": f"digest-{doc_id}",
            "filename": f"{name}.cex",
            "path": f"D:/mock/{name}.cex",
            "name": name,
            "channel": "001_1",
            "barcode": "",
            "batch": "",
            "note": "",
            "massMg": fake.mass_mg,
            "startTime": "2026-04-01 10:00:00",
            "endTime": "2026-04-05 10:00:00",
            "counts": dict(fake.counts),
            "programs": [],
            "cellId": None,
            "sampleId": None,
        },
    )
    engine.cex.documents[doc_id] = doc
    engine.cex._fake_files = getattr(engine.cex, "_fake_files", {})
    engine.cex._fake_files[doc_id] = fake
    engine.cex._file = lambda d: engine.cex._fake_files[d.id]
    engine.cex._activation_base = lambda d, f, **kw: (4, "已跳过前 3 圈活化，基准第 4 圈")
    return doc


def test_cycle_series_does_not_hardcode_discharge_dashed():
    fake = FakeCexFile(cycles=2, mass_mg=2.0, points_per_dir=60)
    curves, row = _cycle_series(fake, 0, "第 1 圈", ignore_rest=True)
    assert len(curves) == 2
    assert curves[0]["direction"] == "charge" and curves[0]["dashed"] is False
    assert curves[1]["direction"] == "discharge" and curves[1]["dashed"] is False
    assert curves[0]["cycle"] == 1 and curves[1]["cycle"] == 1
    assert row["eCharge"] > row["eDischarge"]


def test_vq_origin_export_keeps_full_resolution_without_4000_downsampling(tmp_path):
    engine = Engine(tmp_path / "lib")
    try:
        full_points = DISPLAY_POINTS + 500  # 4500 > 4000
        fake = FakeCexFile(cycles=4, mass_mg=2.0, points_per_dir=full_points)
        _mount_fake_doc(engine, "doc-full", fake, name="NCM90-Al")
        out_path = tmp_path / "vq_origin.csv"
        res = engine.handle("cex.export_vq_origin", {
            "path": str(out_path),
            "direction": "both",
            "ignoreRest": True,
            "sources": [{"id": "doc-full", "label": "NCM90-Al", "cycles": "1"}],
        })
        assert res["ok"], res
        assert res["data"]["rows"] == full_points
        with out_path.open(encoding="utf-8-sig", newline="") as f:
            rows = list(csv.reader(f))
        assert rows[0] == ["Q_NCM90-Al_C1_Chg", "V_NCM90-Al_C1_Chg", "Q_NCM90-Al_C1_Dis", "V_NCM90-Al_C1_Dis"]
        assert rows[1] == ["mAh/g", "V", "mAh/g", "V"]
        assert len(rows) == 3 + full_points
    finally:
        engine.close()


def test_dqdv_unit_mah_g_v_and_origin_wide_csv(tmp_path, monkeypatch):
    engine = Engine(tmp_path / "lib")
    try:
        fake = FakeCexFile(cycles=5, mass_mg=2.0, points_per_dir=100)
        doc = _mount_fake_doc(engine, "doc-dqdv", fake, name="NCM811")

        # 注入确定性 dQ/dV 计算结果
        def fake_dqdv_cycle(_doc, idx, settings):
            vals_c = [float(0.1 + 0.5 * np.exp(-0.5 * ((i - 40) / 8) ** 2)) for i in range(80)]
            vals_d = [-v * 0.9 for v in vals_c]
            return {
                "cycle": idx + 1,
                "paired": True,
                "cvCapacityMah": 0.02,
                "issues": [],
                "curves": [
                    {
                        "direction": "charge", "step": 1, "part": 1, "startBin": 1800,
                        "values": vals_c, "rawValues": vals_c, "records": list(range(1, 81)),
                        "firstRecord": 1, "lastRecord": 80, "count": 80,
                        "currentMa": 0.2, "capacityMah": 0.35, "capacitySource": "cex",
                        "sampleMv": 2.0, "warnings": [],
                    },
                    {
                        "direction": "discharge", "step": 2, "part": 1, "startBin": 1805,
                        "values": vals_d, "rawValues": vals_d, "records": list(range(81, 161)),
                        "firstRecord": 81, "lastRecord": 160, "count": 80,
                        "currentMa": -0.2, "capacityMah": 0.34, "capacitySource": "cex",
                        "sampleMv": 2.0, "warnings": [],
                    },
                ],
            }

        monkeypatch.setattr(engine.cex, "_dqdv_cycle", fake_dqdv_cycle)

        # 1. 完整溯源 CSV 单位为 mAh/g/V
        trace_csv = tmp_path / "dqdv_trace.csv"
        res_trace = engine.handle("cex.dqdv_export_curves", {
            "path": str(trace_csv),
            "settings": {"gridMv": 2, "smoothingMv": 10},
            "normalized": True,
            "direction": "both",
            "sources": [{"id": doc.id, "sha256": doc.digest, "displayName": "NCM811", "cycles": [1]}],
        })
        assert res_trace["ok"], res_trace
        with trace_csv.open(encoding="utf-8-sig", newline="") as f:
            first_row = next(csv.DictReader(f))
        assert first_row["unit"] == "mAh/g/V"

        # 2. Origin 宽表 CSV（3 行表头，公共电压轴对齐 [1800..1885) -> 85 行）
        origin_csv = tmp_path / "dqdv_origin.csv"
        res_origin = engine.handle("cex.dqdv_export_origin", {
            "path": str(origin_csv),
            "settings": {"gridMv": 2, "smoothingMv": 10},
            "normalized": True,
            "direction": "both",
            "sources": [{"id": doc.id, "sha256": doc.digest, "displayName": "NCM811", "cycles": [1]}],
        })
        assert res_origin["ok"], res_origin
        assert res_origin["data"]["unit"] == "mAh/g/V"
        assert res_origin["data"]["rows"] == 85
        with origin_csv.open(encoding="utf-8-sig", newline="") as f:
            rows = list(csv.reader(f))
        assert rows[0] == ["Voltage", "NCM811_C1_Chg", "NCM811_C1_Dis"]
        assert rows[1] == ["V", "mAh/g/V", "mAh/g/V"]
        assert "grid=2" in rows[2][0]
        # 前 5 行放电尚未覆盖，留空
        assert rows[3][1] != "" and rows[3][2] == ""
        # 后 5 行充电已结束，放电有值
        assert rows[-1][1] == "" and rows[-1][2] != ""

        # 3. 后端 peaks.py 检峰命令可用
        pk_res = engine.handle("cex.dqdv_peaks", {
            "id": doc.id,
            "cycle": 1,
            "settings": {"gridMv": 2, "smoothingMv": 10},
            "windows": [{"key": "H1M", "label": "H1→M", "from": 3.60, "to": 3.76}],
        })
        assert pk_res["ok"], pk_res
        assert len(pk_res["data"]["peaks"]) >= 1
    finally:
        engine.close()


def test_compare_hide_activation_preserves_true_cycle_numbers_and_exports_origin(tmp_path):
    engine = Engine(tmp_path / "lib")
    try:
        fake = FakeCexFile(cycles=10, mass_mg=2.0, points_per_dir=30)
        _mount_fake_doc(engine, "doc-a", fake, name="SampleA")

        # 隐藏活化圈但保留真实圈号（从第 4 圈开始，而非归 1）
        res = engine.handle("cex.compare", {
            "mode": "cycling",
            "metric": "specificDischarge",
            "showEfficiency": True,
            "alignFromBase": False,
            "hideActivation": True,
            "sources": [{"id": "doc-a"}],
        })
        assert res["ok"], res
        pts = res["data"]["series"][0]["points"]
        assert pts[0][0] == 4
        assert pts[-1][0] == 10
        assert res["data"]["hideActivation"] is True
        assert res["data"]["alignFromBase"] is False

        # 对比宽表 Origin CSV
        out_csv = tmp_path / "compare_origin.csv"
        exp = engine.handle("cex.compare_export_origin", {
            "path": str(out_csv),
            "metric": "specificDischarge",
            "showEfficiency": True,
            "alignFromBase": False,
            "hideActivation": True,
            "sources": [{"id": "doc-a", "label": "NCM-Ref"}],
        })
        assert exp["ok"], exp
        with out_csv.open(encoding="utf-8-sig", newline="") as f:
            rows = list(csv.reader(f))
        assert rows[0] == ["Cycle", "NCM-Ref_specificDischarge", "NCM-Ref_CE"]
        assert rows[1] == ["", "mAh/g", "%"]
        assert rows[3][0] == "4"

        # V-Q 对比支持 base 关键字解析正式首圈
        vq = engine.handle("cex.compare", {
            "mode": "voltageCapacity",
            "sources": [{"id": "doc-a", "cycles": "base"}],
        })
        assert vq["ok"], vq
        assert vq["data"]["rows"][0]["number"] == 4
    finally:
        engine.close()
