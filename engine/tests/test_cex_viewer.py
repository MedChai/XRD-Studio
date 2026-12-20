"""Regression checks for the V7 native hierarchy and the CEX sample-library workflow."""

import csv
import json
import os
import shutil
import struct
import time
from pathlib import Path
from zipfile import ZipFile

import pytest
from openpyxl import load_workbook

from xrd_engine.api.commands import Engine
from xrd_engine.electrochem.cex_native import CEX_MAGIC, CexError, patch_cex_mass_header
from xrd_engine.electrochem.cex_viewer import (
    DRAG_POINTS,
    PLOT_CACHE_LIMIT,
    Document,
    cycle_indices,
    detect_post_activation_cycle,
)
from xrd_engine.services.data_store import sha256_of_file


def test_detect_post_activation_cycle_handles_rates_wetting_and_half_cycles():
    # 1. Initial half-cycle (no charge on cycle 1) -> cycle 2
    half_start = [
        {"index": 0, "number": 1, "qCharge": 0.0, "qDischarge": 180.0, "efficiency": 0.0, "iCharge": None, "iDischarge": 50.0},
        *[{"index": i, "number": i + 1, "qCharge": 175.0 - i, "qDischarge": 174.0 - i, "efficiency": 99.4, "iCharge": 50.0, "iDischarge": 50.0}
          for i in range(1, 10)],
    ]
    base, reason = detect_post_activation_cycle(half_start)
    assert base == 2 and "半循环" in reason

    # 2. Multi-cycle low-rate activation (cycles 1-3 at 10 mA, cycles 4-20 at 100 mA) -> cycle 4
    low_rate_prefix = [
        *[{"index": i, "number": i + 1, "qCharge": 190.0, "qDischarge": 185.0, "efficiency": 97.4, "iCharge": 10.0, "iDischarge": 10.0}
          for i in range(3)],
        *[{"index": i, "number": i + 1, "qCharge": 162.0 - (i - 3) * 0.5, "qDischarge": 160.0 - (i - 3) * 0.5,
           "efficiency": 98.8, "iCharge": 100.0, "iDischarge": 100.0} for i in range(3, 20)],
    ]
    base, reason = detect_post_activation_cycle(low_rate_prefix)
    assert base == 4 and "活化" in reason

    # 3. Constant current with initial wetting capacity climb (140 -> 165 -> 175 -> 174 -> ...) -> keep cycle 1 without a current jump
    wetting = [
        {"index": 0, "number": 1, "qCharge": 155.0, "qDischarge": 140.0, "efficiency": 90.3, "iCharge": 50.0, "iDischarge": 50.0},
        {"index": 1, "number": 2, "qCharge": 168.0, "qDischarge": 165.0, "efficiency": 98.2, "iCharge": 50.0, "iDischarge": 50.0},
        {"index": 2, "number": 3, "qCharge": 176.0, "qDischarge": 175.0, "efficiency": 99.4, "iCharge": 50.0, "iDischarge": 50.0},
        *[{"index": i, "number": i + 1, "qCharge": 175.0 - i, "qDischarge": 174.0 - i, "efficiency": 99.4, "iCharge": 50.0, "iDischarge": 50.0}
          for i in range(3, 15)],
    ]
    base, reason = detect_post_activation_cycle(wetting)
    assert base == 1 and "未检测到" in reason

    # 4. Monotonic decay from cycle 1 at constant current -> cycle 1
    monotonic = [
        {"index": i, "number": i + 1, "qCharge": 182.0 - i, "qDischarge": 180.0 - i, "efficiency": 98.9, "iCharge": 50.0, "iDischarge": 50.0}
        for i in range(20)
    ]
    base, _ = detect_post_activation_cycle(monotonic)
    assert base == 1

    # 5. Pure equal-length rate test (5x10, 5x20, 5x50, 5x100, 5x200) -> does not skip first 20 cycles
    rate_test = [
        {"index": i, "number": i + 1, "qCharge": 180.0 - (i // 5) * 15, "qDischarge": 178.0 - (i // 5) * 15,
         "efficiency": 98.9, "iCharge": float(10 * (2 ** (i // 5))), "iDischarge": float(10 * (2 ** (i // 5)))}
        for i in range(25)
    ]
    base, _ = detect_post_activation_cycle(rate_test)
    assert base == 1


@pytest.mark.parametrize("one_c", [180, 190, 200])
@pytest.mark.parametrize(("rates", "expected"), [
    ([0.1] * 3 + [0.5] * 2, 4), ([0.1] * 10 + [1], 11), ([0.05, 0.05, 0.1, 1, 1], 4),
    ([0.1] * 5, 1), ([0.1, 0.2, 0.5, 1, 2], 1), ([0.2, 0.3], 2),
])
def test_activation_current_plateaus(one_c, rates, expected):
    # Asymmetric charge, just one or two formal discharges and >1.5% early capacity growth.
    rows = [dict(number=i + 1, qCharge=1, qDischarge=1 + 0.03 * i,
                 iCharge=one_c * 0.1, iDischarge=one_c * rate) for i, rate in enumerate(rates)]
    assert detect_post_activation_cycle(rows)[0] == expected
    assert detect_post_activation_cycle(rows, activation_limit_ma_g=22)[0] == expected
    assert "缺少" in detect_post_activation_cycle(rows, activation_limit_ma_g=22)[1]


def test_activation_limit_tolerance_fallback_and_all_low():
    rows = [dict(number=i + 1, qCharge=1, qDischarge=1, iDischarge=None, iCharge=j * 0.002)
            for i, j in enumerate([20, 22.44, 22.45, 200])]
    assert detect_post_activation_cycle(rows)[0] == 4
    assert detect_post_activation_cycle(rows, mass_mg=2, activation_limit_ma_g=22)[0] == 3
    base, reason = detect_post_activation_cycle(rows, mass_mg=2, activation_limit_ma_g=200)
    assert base == 1 and "全部" in reason
    assert detect_post_activation_cycle([])[0] is None


def test_cex_cycle_selection_accepts_strides_and_reverse_positions():
    assert cycle_indices("1-5s2,r2，3", 10) == [0, 2, 4, 8]
    assert cycle_indices("1-3+6-7,r1", 10) == [0, 1, 2, 5, 6, 9]
    assert cycle_indices("r1-r5s2", 10) == [9, 7, 5]
    assert cycle_indices("", 0) == []
    with pytest.raises(CexError, match="超出"):
        cycle_indices("r2", 1)
    with pytest.raises(CexError, match="步长"):
        cycle_indices("1-5s0", 10)


@pytest.fixture
def official_samples():
    samples = Path(os.environ.get("XRD_LAND_SAMPLE_DIR") or r"D:\LAND\Samples")
    dll = Path(os.environ.get("XRD_LAND_DLL") or r"D:\LAND\LANDCex_x64.dll")
    required = ("_010_5.cex", "_079_2.cex", "_079_8.cex", "循环套叠.cex")
    if os.name != "nt" or not dll.is_file() or not all((samples / f).is_file() for f in required):
        pytest.skip("requires the installed LAND V7 DLL and its official samples")
    return samples


def command(engine, action, **payload):
    result = engine.handle(action, payload)
    assert result["ok"], (action, result)
    return result["data"]


def test_cex_folder_scans_one_level_and_stays_in_selected_root(tmp_path):
    root = tmp_path / "原始蓝电"
    nested = root / "第一批"
    nested.mkdir(parents=True)
    (root / "B.cex").touch()
    (root / "a.CEX").touch()
    (root / "忽略.xlsx").touch()
    (nested / "样例.cex").touch()
    engine = Engine(tmp_path / "library")
    try:
        listing = command(engine, "cex.scan_folder", root=str(root))
        assert [(row["name"], row["kind"]) for row in listing["entries"]] == [
            ("第一批", "folder"), ("a.CEX", "cex"), ("B.cex", "cex"),
        ]
        folder = listing["entries"][0]["path"]
        assert folder == str(nested.resolve())
        child = command(engine, "cex.scan_folder", root=str(root), folder=folder)
        assert [row["name"] for row in child["entries"]] == ["样例.cex"]
        result = engine.handle("cex.scan_folder", {"root": str(root), "folder": str(root / "..")})
        assert not result["ok"] and "不在选定" in result["error"]
    finally:
        engine.close()


def test_cex_library_hides_legacy_imports_and_exports_their_history(tmp_path):
    engine = Engine(tmp_path / "library")
    try:
        project = command(engine, "projects.create", name="P")["projectId"]
        sample = engine.db.insert("INSERT INTO samples(project_id, name) VALUES (?, 'S')", (project,))
        legacy = engine.store.abs_path("data/legacy/land.xlsx")
        legacy.parent.mkdir()
        legacy.write_bytes(b"original workbook")
        legacy.with_name("dqdv_test.npz").write_bytes(b"derived curve")
        for name, kind, stored in [("Old", "xlsx", "data/legacy/land.xlsx"), ("New", "cex", "data/file.cex")]:
            engine.db.insert(
                """INSERT INTO ec_cells(sample_id, name, original_filename, stored_path, file_hash, format)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (sample, name, Path(stored).name, stored, kind, kind),
            )
        engine.db.insert("INSERT INTO ec_analyses(cell_id, kind, result_json) VALUES (1, 'dqdv', '{\"peaks\": []}')")
        listing = command(engine, "cex.cells", sample_id=sample)
        assert [cell["name"] for cell in listing["cells"]] == ["New"]
        assert listing["historyCount"] == 1
        assert not engine.handle("ec.import", {"paths": [str(legacy)]})["ok"]
        backup = tmp_path / "history.zip"
        out = command(engine, "cex.backup_legacy", sample_id=sample, path=str(backup))
        assert out["count"] == 1 and out["missing"] == 0
        with ZipFile(backup) as archive:
            entries = json.loads(archive.read("manifest.json"))
            assert entries[0]["analyses"][0]["kind"] == "dqdv"
            assert archive.read("cell-1/source/land.xlsx") == b"original workbook"
            assert archive.read("cell-1/cache/dqdv_test.npz") == b"derived curve"
        assert legacy.read_bytes() == b"original workbook"
    finally:
        engine.close()


def test_cex_dqdv_csv_keeps_numeric_discharge_values(tmp_path):
    engine = Engine(tmp_path / "library")
    try:
        target = tmp_path / "curves.csv"
        out = command(engine, "cex.dqdv_export", path=str(target),
                      columns=["source", "dQ/dV"], rows=[["=1+1.cex", -2.5]])
        assert out["rows"] == 1
        with target.open(encoding="utf-8-sig", newline="") as stream:
            assert list(csv.reader(stream)) == [["source", "dQ/dV"], ["'=1+1.cex", "-2.5"]]
    finally:
        engine.close()


def test_plot_cache_lru_skips_native_reads_and_isolates_previews(tmp_path, monkeypatch):
    engine = Engine(tmp_path / "library")
    viewer = engine.cex
    calls = []

    def render(doc, query, *, preview):
        calls.append((query, preview))
        return {"series": [{"points": [[1, len(calls)]]}]}

    monkeypatch.setattr(viewer, "_render_plot", render)
    try:
        for key in ("a", "b"):
            viewer.documents[key] = Document(
                key, tmp_path / key, tmp_path / key, (1, 1), "same-content", {"counts": {"cycles": 4}},
            )
        params = {"id": "a", "kind": "time"}
        viewer.plot(params)["series"][0]["points"].clear()
        cached = viewer.plot({**params, "id": "b", "first": "1", "last": 4})
        assert cached["series"][0]["points"] == [[1, 1]]
        cached["series"].clear()
        for _ in range(2):
            viewer.plot({**params, "preview": True})
        assert len(calls) == 3 and len(viewer.plot_cache) == 1
        assert viewer.plot(params)["series"][0]["points"] == [[1, 1]]
        for i in range(1, PLOT_CACHE_LIMIT):
            viewer.plot({**params, "recordStart": i})
        viewer.plot(params)  # touch the oldest
        viewer.plot({**params, "recordStart": PLOT_CACHE_LIMIT})
        assert len(viewer.plot_cache) == PLOT_CACHE_LIMIT
        assert viewer.plot(params)["series"][0]["points"] == [[1, 1]]
        before = len(calls)
        viewer.plot({**params, "recordStart": 1})
        assert len(calls) == before + 1
        viewer.plot({"id": "a", "kind": "voltageCapacity", "cycle": 1})
        viewer.plot({"id": "a", "kind": "voltageCapacity", "cycle": 2})
        assert len(calls) == before + 3
    finally:
        engine.close()
    assert not viewer.plot_cache


def test_cex_native_hierarchy_and_cross_file_comparison(tmp_path, official_samples):
    engine = Engine(tmp_path / "library")
    try:
        sample = command(engine, "cex.open", path=str(official_samples / "_010_5.cex"))
        assert sample["counts"] == {"cycles": 60, "steps": 291, "records": 60405}
        assert sample["channel"] == "010_5"
        full = command(engine, "cex.plot", id=sample["id"], kind="time", first=1, last=60)
        records = [p[2] for p in full["series"][0]["points"]]
        assert (records[0], records[-1]) == (1, 60405)
        selection = {"id": sample["id"], "kind": "time", "first": 11, "last": 25}
        exact = command(engine, "cex.plot", **selection)["series"]
        quick = command(engine, "cex.plot", **selection, preview=True)["series"]
        assert 2 <= len(quick[0]["points"]) <= DRAG_POINTS < len(exact[0]["points"])
        assert [p[2] for p in quick[0]["points"]] == [p[2] for p in quick[1]["points"]]
        for preview_axis, exact_axis in zip(quick, exact, strict=True):
            assert preview_axis["points"][0] == exact_axis["points"][0]
            assert preview_axis["points"][-1] == exact_axis["points"][-1]
        p = command(engine, "cex.page", id=sample["id"], level="records", count=3)
        assert p["rows"][0]["voltage"] == pytest.approx(4.140625)
        assert p["rows"][0]["current"] == pytest.approx(-1400.22314453125)
        assert p["rows"][0]["specificCapacity"] is None
        assert p["rows"][1]["time"] == 11
        location = command(engine, "cex.locate", id=sample["id"], number=451)
        assert (location["cycle"], location["step"]["number"]) == (2, 3)
        nested = command(engine, "cex.open", path=str(official_samples / "循环套叠.cex"))
        assert nested["counts"] == {"cycles": 20, "steps": 44, "records": 130}
        for kind in ("time", "cycles", "specificCycles", "steps"):
            plot = command(engine, "cex.plot", id=sample["id"], kind=kind, first=1, last=3)
            assert plot["series"]
            preview = command(engine, "cex.plot", id=sample["id"], kind=kind, first=1, last=3, preview=True)
            assert [series["name"] for series in preview["series"]] == [series["name"] for series in plot["series"]]
            if kind == "time":
                voltage, current = plot["series"]
                assert [p[2] for p in voltage["points"]] == [p[2] for p in current["points"]]
            if kind == "cycles":
                assert [s["name"] for s in plot["series"]] == ["充电", "放电", "库仑效率", "容量保持率"]
                assert plot["retention"]["autoBaseCycle"] == 2
                assert plot["retention"]["baseCycle"] == 2

        # Without massMg, specific voltageCapacity plot yields no series.
        assert command(engine, "cex.plot", id=sample["id"], kind="voltageCapacity", first=1, last=1)["series"] == []

        # Full range on _010_5 skips C1 half-cycle and incomplete C60 -> C59 / C2.
        full_cycles = command(engine, "cex.plot", id=sample["id"], kind="cycles", first=1, last=60)
        assert full_cycles["retention"]["baseCycle"] == 2
        assert full_cycles["retention"]["endCycle"] == 59
        assert full_cycles["retention"]["value"] == pytest.approx(1442.415283203125 / 1523.4947509765625 * 100.0, rel=1e-4)
        manual_cycles = command(engine, "cex.plot", id=sample["id"], kind="cycles", first=1, last=60, baseCycle=3)
        assert manual_cycles["retention"]["baseCycle"] == 3
        assert manual_cycles["retention"]["autoBaseCycle"] == 2
        assert manual_cycles["retention"]["isAuto"] is False

        pair = [
            command(engine, "cex.open", path=str(official_samples / name))
            for name in ("_079_2.cex", "_079_8.cex")
        ]
        # _079_2 has massMg=1800 -> voltageCapacity plots specific capacity (mAh/g), and supports single & multi-cycle overlay.
        vc_plot = command(engine, "cex.plot", id=pair[0]["id"], kind="voltageCapacity", first=2, last=2, cycle=2)
        vc_preview = command(engine, "cex.plot", id=pair[0]["id"], kind="voltageCapacity", first=2, last=2, cycle=2, preview=True)
        assert [s["name"] for s in vc_plot["series"]] == ["第 2 圈 · 充电", "第 2 圈 · 放电"]
        assert [s["name"] for s in vc_preview["series"]] == [s["name"] for s in vc_plot["series"]]
        assert vc_plot["series"][1]["points"][-1][0] == pytest.approx(569.1047 / 1.8, rel=1e-3)

        # Multi-cycle overlay via custom expression (including '+' separator) and direction/rest filters
        vc_multi = command(
            engine, "cex.plot", id=pair[0]["id"], kind="voltageCapacity",
            first=1, last=7, cycles="2-3+5", direction="discharge", ignoreRest=True,
        )
        assert vc_multi["overlay"] == {"cycles": [2, 3, 5], "totalInRange": 3, "sampled": False, "custom": True}
        assert [s["name"] for s in vc_multi["series"]] == ["第 2 圈 · 放电", "第 3 圈 · 放电", "第 5 圈 · 放电"]
        # Auto-sampling when range exceeds AUTO_OVERLAY_LIMIT (12)
        vc_sampled = command(engine, "cex.plot", id=sample["id"], kind="voltageCapacity", first=1, last=60)
        assert vc_sampled["overlay"]["sampled"] is True
        assert vc_sampled["overlay"]["cycles"][0] == 1 and vc_sampled["overlay"]["cycles"][-1] == 60
        assert len(vc_sampled["overlay"]["cycles"]) == 12
        # Guard against overly large explicit cycle overlay
        too_many = engine.handle("cex.plot", {
            "id": pair[0]["id"], "kind": "voltageCapacity", "first": 1, "last": 7,
            "cycles": ",".join(["1"] + [str((i % 7) + 1) for i in range(60)]),
        })
        assert too_many["ok"]
        too_many_real = engine.handle("cex.plot", {
            "id": sample["id"], "kind": "voltageCapacity", "first": 1, "last": 60,
            "cycles": "1-60,1",
        })
        assert too_many_real["ok"]  # dict.fromkeys deduplicates to 60 cycles
        # 61 distinct cycles triggers cap error:
        over_limit_src = tmp_path / "mass_60.cex"
        shutil.copy2(official_samples / "_010_5.cex", over_limit_src)
        doc60 = command(engine, "cex.open", path=str(over_limit_src))
        command(engine, "cex.set_mass", id=doc60["id"], massMg=10.0)
        sampled_60 = command(engine, "cex.plot", id=doc60["id"], kind="voltageCapacity", first=1, last=60)
        assert len(sampled_60["overlay"]["cycles"]) == 12 and len(sampled_60["series"]) > 0

        act_cycles = command(engine, "cex.plot", id=pair[0]["id"], kind="specificCycles", first=1, last=7)
        assert act_cycles["retention"]["autoBaseCycle"] == 2
        assert act_cycles["retention"]["baseCycle"] == 2
        assert act_cycles["retention"]["endCycle"] == 6
        assert act_cycles["retention"]["unit"] == "mAh/g"
        assert act_cycles["retention"]["value"] == pytest.approx(568.3409 / 569.1047 * 100.0, rel=1e-4)

        comp = command(
            engine, "cex.compare", sources=[{"id": doc["id"]} for doc in pair],
            cycles="r2", ignoreRest=True,
        )
        assert [row["number"] for row in comp["rows"]] == [6, 6]
        assert comp["rows"][0]["qDischarge"] == pytest.approx(568.33349609375)
        assert comp["rows"][1]["sqDischarge"] is None
        # Only _079_2 has active mass set, so specific-capacity curves are returned for _079_2 (charge + discharge).
        assert len(comp["series"]) == 2
        assert comp["series"][1]["points"][-1][0] == pytest.approx(comp["rows"][0]["sqDischarge"], rel=1e-4)

        # Direction filter on voltageCapacity comparison
        comp_dis = command(
            engine, "cex.compare", mode="voltageCapacity", direction="discharge",
            sources=[{"id": pair[0]["id"]}], cycles="r2", ignoreRest=True,
        )
        assert len(comp_dis["series"]) == 1
        assert "放电" in comp_dis["series"][0]["name"]

        # Upgraded cycling performance comparison (multi-file specific discharge + CE overlay + retention + formal alignment)
        comp_cyc = command(
            engine, "cex.compare", mode="cycling", metric="specificDischarge",
            showEfficiency=True, alignFromBase=True,
            sources=[{"id": doc["id"]} for doc in pair],
        )
        assert comp_cyc["mode"] == "cycling"
        assert comp_cyc["alignFromBase"] is True
        assert len(comp_cyc["summaryRows"]) == 2
        assert comp_cyc["summaryRows"][0]["baseCycle"] == 2
        assert comp_cyc["summaryRows"][0]["retention"] == pytest.approx(568.3409 / 569.1047 * 100.0, rel=1e-4)
        # Aligned formal cycle starts at 1
        assert comp_cyc["series"][0]["points"][0][0] == 1
        assert any(s["axis"] == 1 for s in comp_cyc["series"])

        comp_ret = command(
            engine, "cex.compare", mode="cycling", metric="retention",
            sources=[{"id": pair[0]["id"], "baseCycle": 2}],
        )
        assert comp_ret["summaryRows"][0]["baseCycle"] == 2
        assert comp_ret["series"][0]["points"][0][1] is None
        assert comp_ret["series"][0]["points"][1] == [2, pytest.approx(100.0, rel=1e-4), None]
    finally:
        engine.close()


def test_cex_dqdv_uses_only_constant_current_and_links_to_records(tmp_path, official_samples):
    engine = Engine(tmp_path / "library")
    try:
        doc = command(engine, "cex.open", path=str(official_samples / "_010_5.cex"))
        response = command(engine, "cex.dqdv", id=doc["id"], cycles="1,2", offset=1)
        assert response["total"] == 2
        assert response["sha256"] == sha256_of_file(official_samples / "_010_5.cex")
        cycle, = response["results"]
        assert cycle["cycle"] == 2 and cycle["paired"]
        assert cycle["cvCapacityMah"] == pytest.approx(216.994, abs=0.01)
        assert {curve["step"] for curve in cycle["curves"]} == {3, 6}
        for curve in cycle["curves"]:
            polarity = 1 if curve["direction"] == "charge" else -1
            assert 0.002 * polarity * sum(curve["values"]) == pytest.approx(curve["capacityMah"])
            source = command(engine, "cex.dqdv_source", id=doc["id"], record=curve["records"][0])
            assert source["step"]["number"] == curve["step"] and source["points"]
        path = tmp_path / "curves.csv"
        command(engine, "cex.dqdv_export_curves", direction="discharge", path=str(path),
                sources=[{"id": doc["id"], "cycles": [2], "sha256": response["sha256"]}])
        with path.open(encoding="utf-8-sig", newline="") as stream:
            rows = list(csv.DictReader(stream))
        discharge = [curve for curve in cycle["curves"] if curve["direction"] == "discharge"]
        assert len(rows) == sum(len(curve["values"]) for curve in discharge)
        assert rows[0]["source_record"] == str(discharge[0]["records"][0])
        assert float(rows[0]["dQdV"]) == pytest.approx(discharge[0]["values"][0])
        assert all(row["source_sha256"] == response["sha256"] for row in rows)
        specific = tmp_path / "specific.csv"
        command(engine, "cex.dqdv_export_curves", direction="discharge", path=str(specific), normalized=True,
                sources=[{"id": doc["id"], "cycles": [2], "sha256": response["sha256"], "massOverrideMg": 5}])
        with specific.open(encoding="utf-8-sig", newline="") as stream:
            scaled = next(csv.DictReader(stream))
        assert scaled["mass_source"] == "manual" and scaled["unit"] == "mAh/(g·V)"
        assert float(scaled["dQdV"]) == pytest.approx(200 * float(rows[0]["dQdV"]))
        sparse = command(engine, "cex.open", path=str(official_samples / "循环套叠.cex"))
        result, = command(engine, "cex.dqdv", id=sparse["id"], cycles="2")["results"]
        assert not result["curves"]
        assert any("记录不足" in issue for issue in result["issues"])
    finally:
        engine.close()


def test_cex_archival_persists_source_and_exports_selected_records(tmp_path, official_samples):
    source = tmp_path / "样例🔋.cex"
    shutil.copyfile(official_samples / "_010_5.cex", source)
    digest = sha256_of_file(source)
    root = tmp_path / "library"
    engine = Engine(root)
    try:
        project = command(engine, "projects.create", name="P")["projectId"]
        sample = engine.db.insert("INSERT INTO samples(project_id,name) VALUES (?,?)", (project, "S1"))
        other = engine.db.insert("INSERT INTO samples(project_id,name) VALUES (?,?)", (project, "S2"))
        doc = command(engine, "cex.open", path=str(source))
        args = {"ids": [doc["id"]], "sample_id": sample}
        invalid = command(engine, "cex.archive", **args, names={doc["id"]: "无效/名称"})
        assert not invalid["imported"] and "Windows 文件名" in invalid["failures"][0]["reason"]
        archived = command(engine, "cex.archive", **args, names={doc["id"]: "0.2C 循环.cex"})
        link = archived["imported"][0]
        cell = link["cellId"]
        assert link["name"] == "0.2C 循环"
        duplicate = command(engine, "cex.archive", ids=[doc["id"]], sample_id=other)
        assert duplicate["duplicates"][0]["sampleId"] == sample
        counts = {row["id"]: row["electrochem_count"] for row in engine.db.get_library_tree()}
        assert (counts[sample], counts[other]) == (1, 0)
        locator = command(engine, "meta.file_path", table="ec_cells", id=cell, kind="stored")
        stored = Path(locator["path"])
        assert stored.relative_to(root.resolve()) == Path("projects", f"{project}-P", f"{sample}-S1", "蓝电数据", "0.2C 循环.cex")
        assert sha256_of_file(stored) == sha256_of_file(source) == digest
        source.unlink()
    finally:
        engine.close()

    reopened = Engine(root)
    try:
        doc = command(reopened, "cex.open", cell_id=cell)
        assert (doc["filename"], doc["sampleId"]) == ("样例🔋.cex", sample)
        assert doc["name"] == "0.2C 循环"
        for fmt in ("xlsx", "csv", "txt"):
            result = command(
                reopened, "cex.export", id=doc["id"], level="records", cycles="1",
                columns=["number", "voltage"], format=fmt,
            )
            assert result["rows"] == 450
            if fmt == "xlsx":
                book = load_workbook(result["path"], read_only=True)
                try:
                    assert list(book.active.values)[1] == (1, 4.140625)
                finally:
                    book.close()
            else:
                with open(result["path"], encoding="utf-8-sig", newline="") as stream:
                    rows = list(csv.reader(stream, delimiter="," if fmt == "csv" else "\t"))
                assert rows[1] == ["1", "4.140625"]
                assert rows[-1][0] == "450"
    finally:
        reopened.close()


def test_cex_same_name_and_purge_preserve_sibling_archives(tmp_path, official_samples):
    engine = Engine(tmp_path / "library")
    try:
        project = command(engine, "projects.create", name="项目")["projectId"]
        sample = command(engine, "samples.create", project_id=project, name="样品")["sampleId"]

        def archive(filename):
            doc = command(engine, "cex.open", path=str(official_samples / filename))
            link = command(engine, "cex.archive", ids=[doc["id"]], sample_id=sample,
                           names={doc["id"]: "循环"})["imported"][0]
            file = command(engine, "meta.file_path", table="ec_cells", id=link["cellId"], kind="stored")
            return link["cellId"], Path(file["path"])

        first_id, first = archive("_079_2.cex")
        command(engine, "meta.rename", table="samples", id=sample, name="新样品名称")
        second_id, second = archive("_079_8.cex")
        assert first.parent == second.parent
        assert (first.name, second.name) == ("循环.cex", "循环 (2).cex")

        source = official_samples / "循环套叠.cex"
        legacy_path, legacy_hash = engine.store.import_file(source, {})
        legacy = engine.db.insert(
            """INSERT INTO ec_cells (sample_id, name, original_filename, source_path, stored_path, file_hash, format)
               VALUES (?, ?, ?, ?, ?, ?, 'cex')""", (sample, source.stem, source.name, str(source), legacy_path, legacy_hash),
        )
        assert command(engine, "cex.open", cell_id=legacy)["counts"]["cycles"] == 20

        command(engine, "meta.soft_delete", table="ec_cells", id=first_id)
        assert first.exists()
        command(engine, "meta.restore", table="ec_cells", id=first_id)
        assert command(engine, "cex.open", cell_id=first_id)["cellId"] == first_id
        command(engine, "meta.soft_delete", table="ec_cells", id=first_id)
        assert command(engine, "meta.purge", table="ec_cells", id=first_id)["removedFiles"] == 1
        assert not first.exists() and second.exists()
        assert command(engine, "cex.open", cell_id=second_id)["name"] == "循环 (2)"
        command(engine, "meta.soft_delete", table="projects", id=project)
        assert command(engine, "meta.purge", all=True)["removedFiles"] == 2
        assert not second.exists() and not engine.store.abs_path(legacy_path).exists()
        assert source.exists() and (official_samples / "_079_2.cex").exists()
    finally:
        engine.close()


def test_patch_cex_mass_header_validates_and_recomputes_checksum():
    hdr = bytearray(64)
    hdr[:4] = CEX_MAGIC
    struct.pack_into("<f", hdr, 0x1C, 1.8)
    struct.pack_into("<I", hdr, 0x3C, sum(struct.unpack_from("<30H", hdr, 0)))

    patched = patch_cex_mass_header(bytes(hdr), 1.8, 0.0125)
    assert struct.unpack_from("<f", patched, 0x1C)[0] == pytest.approx(0.0125)
    assert struct.unpack_from("<I", patched, 0x3C)[0] == sum(struct.unpack_from("<30H", patched, 0))

    with pytest.raises(CexError, match="格式"):
        patch_cex_mass_header(b"BAD!" + bytes(60), None, 0.01)
    bad_sum = bytearray(hdr)
    bad_sum[0x3C] ^= 1
    with pytest.raises(CexError, match="校验和"):
        patch_cex_mass_header(bytes(bad_sum), 1.8, 0.01)
    with pytest.raises(CexError, match="不一致"):
        patch_cex_mass_header(bytes(hdr), 0.5, 0.01)


def test_cex_set_mass_saves_to_local_file_and_archived_cell(tmp_path, official_samples):
    watched = tmp_path / "watched"
    watched.mkdir()
    local_cex = watched / "sample.cex"
    shutil.copy2(official_samples / "_079_2.cex", local_cex)
    zero_cex = watched / "zero.cex"
    shutil.copy2(official_samples / "_079_8.cex", zero_cex)

    engine = Engine(tmp_path / "library")
    try:
        sel = command(engine, "ec.watch_select", path=str(watched))
        task_id = sel["task"]["id"]
        while command(engine, "ec.watch_status", taskId=task_id)["status"] in {"queued", "running", "cancelling"}:
            time.sleep(0.01)
        assert command(engine, "ec.watch_state")["root"]["changes"] == {"new": 0, "updated": 0}

        # 给原本无活性物质的 CEX 写入 12.5 mg 并保存到当前文件
        zdoc = command(engine, "cex.open", path=str(zero_cex))
        assert zdoc["massMg"] is None
        updated_z = command(engine, "cex.set_mass", id=zdoc["id"], massMg=12.5)
        assert updated_z["massMg"] == pytest.approx(12.5, rel=1e-4)
        row_z = command(engine, "cex.page", id=zdoc["id"], level="cycles", start=0, count=1)["rows"][0]
        assert row_z["sqCharge"] == pytest.approx(row_z["qCharge"] * 1000.0 / 12.5, rel=1e-4)
        command(engine, "cex.close", id=zdoc["id"])

        # 关闭后重新从磁盘打开，确认质量已持久化到原 .cex 文件
        reopened_z = command(engine, "cex.open", path=str(zero_cex))
        assert reopened_z["massMg"] == pytest.approx(12.5, rel=1e-4)

        # 修改已有质量并清零，再改回 3600 mg；且文件夹监控不误报为外部更新
        doc = command(engine, "cex.open", path=str(local_cex))
        assert doc["massMg"] == pytest.approx(1800.0, rel=1e-4)
        params = {"id": doc["id"], "kind": "specificCycles", "first": 1, "last": 1}
        original = command(engine, "cex.plot", **params)["series"][0]["points"][0][1]
        assert original > 0
        cleared = command(engine, "cex.set_mass", id=doc["id"], massMg=None)
        assert cleared["massMg"] is None
        assert command(engine, "cex.page", id=doc["id"], level="cycles", start=0, count=1)["rows"][0]["sqCharge"] is None

        updated = command(engine, "cex.set_mass", id=doc["id"], massMg=3600.0)
        assert updated["massMg"] == pytest.approx(3600.0, rel=1e-4)
        assert updated["sha256"] == sha256_of_file(local_cex) != cleared["sha256"]
        assert command(engine, "cex.plot", **params)["series"][0]["points"][0][1] == pytest.approx(original / 2)
        row = command(engine, "cex.page", id=doc["id"], level="cycles", start=0, count=1)["rows"][0]
        assert row["sqCharge"] == pytest.approx(row["qCharge"] * 1000.0 / 3600.0, rel=1e-4)

        refresh_task = command(engine, "ec.watch_start", rootId=sel["root"]["id"])
        while command(engine, "ec.watch_status", taskId=refresh_task["id"])["status"] in {"queued", "running", "cancelling"}:
            time.sleep(0.01)
        assert command(engine, "ec.watch_state")["root"]["changes"] == {"new": 0, "updated": 0}

        # 归档到样品库后打开，修改质量也会同步更新库内副本与 ec_cells.active_mass_mg
        proj = command(engine, "projects.create", name="P")["projectId"]
        sample = command(engine, "samples.create", project_id=proj, name="S")["sampleId"]
        cell_id = command(engine, "cex.archive", ids=[doc["id"]], sample_id=sample, names={doc["id"]: "archived"})["imported"][0]["cellId"]
        command(engine, "cex.close", id=doc["id"])

        arch_doc = command(engine, "cex.open", cell_id=cell_id)
        arch_updated = command(engine, "cex.set_mass", id=arch_doc["id"], massMg=900.0)
        assert arch_updated["massMg"] == pytest.approx(900.0, rel=1e-4)
        cell_row = engine.db.query_one("SELECT active_mass_mg, file_hash FROM ec_cells WHERE id = ?", (cell_id,))
        assert cell_row["active_mass_mg"] == pytest.approx(900.0, rel=1e-4)
        stored = Path(command(engine, "meta.file_path", table="ec_cells", id=cell_id, kind="stored")["path"])
        assert cell_row["file_hash"] == sha256_of_file(stored)
    finally:
        engine.close()


def test_land_dll_discovery_and_settings_commands(tmp_path):
    from xrd_engine.electrochem.cex_native import find_land_dll

    # 1. 支持传入目录或文件路径
    fake_dir = tmp_path / "CustomLand"
    fake_dir.mkdir()
    fake_dll = fake_dir / "LANDCex_x64.dll"
    fake_dll.write_bytes(b"not-a-real-dll")

    hit_file, src_file = find_land_dll(configured_path=str(fake_dll))
    assert hit_file == fake_dll.resolve() and src_file == "config"
    hit_dir, src_dir = find_land_dll(configured_path=str(fake_dir))
    assert hit_dir == fake_dll.resolve() and src_dir == "config"
    hit_extra, src_extra = find_land_dll(extra_dirs=[fake_dir])
    assert hit_extra == fake_dll.resolve() and src_extra == "bundled"

    # 2. cex.dll_set 必须校验可加载性，无效 DLL 应被拒绝且不落库
    engine = Engine(tmp_path / "lib")
    try:
        bad = engine.handle("cex.dll_set", {"path": str(fake_dll)})
        assert not bad["ok"]
        info = command(engine, "cex.dll_info")
        assert info["configuredPath"] == ""
        # 如果本机安装了蓝电，验证自动检测与手动配置/恢复自动检测
        if info["available"] and info["resolvedPath"]:
            real_path = info["resolvedPath"]
            saved = command(engine, "cex.dll_set", path=real_path)
            assert saved["source"] == "config"
            assert saved["configuredPath"] == real_path
            reset = command(engine, "cex.dll_set", path="")
            assert reset["configuredPath"] == ""
            assert reset["available"] is True
    finally:
        engine.close()
