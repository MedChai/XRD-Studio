"""Synthetic CEX sessions only. No LAND DLL, user files or persistent user library."""

import csv
import json
import struct

import pytest

from tests.test_cex_gitt import _FakeCexFile, _make_pulse_step, _make_rest_step
from tests.test_cex_protocol import _cycle_list, _step
from tests.test_ec_overview import FakeCexFile, _cmd, _make_cycle
from xrd_engine.api.commands import Engine
from xrd_engine.electrochem.cex_gitt import GITT_ALGORITHM
from xrd_engine.electrochem.cex_native import CEX_MAGIC, CexError
from xrd_engine.electrochem.cex_protocol import analyze_protocol_from_data
from xrd_engine.electrochem.cex_viewer import Document
from xrd_engine.electrochem.overview import OverviewOptions, summarize_cex_file


@pytest.fixture
def engine(tmp_path):
    instance = Engine(data_root=tmp_path / "library")
    try:
        yield instance
    finally:
        instance.close()


def _protocol(kind):
    plan = {
        "standalone_activation": {"family": "single_stage", "blocks": [{"cycles": 3, "endCycle": 3}]},
        "special_activation": {"family": "special"},
        "forced_jump": {"family": "cycling"},
        "gitt": {"family": "pulse_rest", "pulseInfo": {"mode": 0x76, "firstStep": 1, "pulseSeconds": [1000]}},
    }[kind]
    result = analyze_protocol_from_data(
        light_cycles=_cycle_list(3),
        light_steps=[s for c in (1, 2, 3) for s in (_step(c * 2 - 1, c, 0x76), _step(c * 2, c, 0x75))],
        procedures=[{"available": True, "name": "活化", **plan}],
        events=[{"category": "force_jump", "recordIndex": 12}] if kind == "forced_jump" else [],
    )
    assert result["forcedJumpAfterStart"] if kind == "forced_jump" else result["programType"] == kind
    assert result["baseCycle"] is None
    return result


def _cycling(engine, tmp_path, monkeypatch, protocol, count=3):
    file = FakeCexFile([_make_cycle(1.1, 1 - 0.05 * i) for i in range(count)])
    for key in ("A", "B"):
        path = tmp_path / f"{key}.cex"
        engine.cex.documents[key] = Document(key, path, path, (0, 0), key, {
            "id": key, "filename": path.name, "name": key, "counts": file.counts,
            "channel": key, "massMg": file.mass_mg,
        })
    monkeypatch.setattr(engine.cex, "_file", lambda doc: file)
    monkeypatch.setattr(engine.cex, "_protocol_analysis", lambda *args, **kwargs: protocol)
    return file


@pytest.mark.parametrize("kind", ["standalone_activation", "special_activation", "forced_jump", "gitt"])
def test_no_formal_cycles(engine, tmp_path, monkeypatch, kind):
    protocol = _protocol(kind)
    file = _cycling(engine, tmp_path, monkeypatch, protocol)
    for base in (None, 1):
        overview = summarize_cex_file(
            file, auto_base=None, auto_reason=protocol["reason"], protocol=protocol,
            options=OverviewOptions(base_cycle=base),
        )
        plot = _cmd(engine, "cex.plot", id="A", kind="cycles", baseCycle=base)
        single = plot["retention"]
        comparison = _cmd(engine, "cex.compare", mode="cycling", metric="retention",
                          sources=[{"id": key, "baseCycle": base} for key in ("A", "B")])
        assert len(comparison["series"]) == (2 if base else 0)
        assert any(s["name"] == "容量保持率" for s in plot["series"]) == bool(base)
        for row in comparison["summaryRows"]:
            for field in ("baseCycle", "ice", "endCycle", "meanEfficiency"):
                assert row[field] == overview[field] == single[field]
            assert row["baseCycle"] == base
            assert row["ice"] == pytest.approx(100 / 1.1)
            assert row["endCycle"] == 3
            assert row["endQDischarge"] == single["endCapacity"] == overview["endQDischarge"] == 0.9
            assert row["baseQDischarge"] == single["baseCapacity"] == overview["baseQDischarge"]
            assert row["baseSqDischarge"] == overview["baseSqDischarge"]
            assert row["retention"] == overview["retention"] == single["value"]
            if base is None:
                for field in ("baseQDischarge", "baseSqDischarge", "meanEfficiency", "retention"):
                    assert row[field] is None
                assert overview["ceCount"] == 0
            else:
                assert row["retention"] == pytest.approx(90)
                assert row["meanEfficiency"] == pytest.approx(95 / 1.1)
                assert overview["ceCount"] == 3
    for invalid in (True, 0, -1, 1.5, 4):
        with pytest.raises(CexError):
            engine.cex.compare({"mode": "cycling", "sources": [{"id": "A", "baseCycle": invalid}]})


def test_empty_formal_intersection(engine, tmp_path, monkeypatch):
    _cycling(engine, tmp_path, monkeypatch, {"baseCycle": 4, "reason": "三圈活化"}, count=5)
    result = _cmd(engine, "cex.compare", mode="cycling", alignFromBase=True, showEfficiency=True,
                  sources=[{"id": "A", "cycles": "1-2"}, {"id": "B", "cycles": "2-5"}])
    row = result["summaryRows"][0]
    assert "早于正式基准 C4" in row["baseReason"]
    assert row["endCycle"] is row["retention"] is row["meanEfficiency"] is None
    assert len(result["series"]) == 2
    for series in result["series"]:
        assert series["group"] == "B"
        assert [p[0] for p in series["points"]] == [1, 2]


@pytest.fixture
def gitt(engine, tmp_path, monkeypatch):
    source = tmp_path / "synthetic.cex"
    header = bytearray(64)
    header[:4] = CEX_MAGIC
    struct.pack_into("<f", header, 0x1C, 0.002)
    struct.pack_into("<I", header, 0x3C, sum(struct.unpack_from("<30H", header)))
    source.write_bytes(header)

    def rest(v):
        return _make_rest_step(cycle=0, dur_s=3600, dt_s=60, v_start=v + 0.03, v_end=v)

    steps = [rest(3.5)]
    for i in range(4):
        steps.append(_make_pulse_step(mode=0x76, cycle=0, tau_s=600, dt_s=2, v_intercept=3.55 + i * 0.02,
                                      slope=0.002, current_ma=0.02))
        steps.append(rest(3.52 + i * 0.02))

    def open_file(doc):
        mass = struct.unpack_from("<f", doc.path.read_bytes(), 0x1C)[0] * 1000
        file = _FakeCexFile(steps, mass_mg=mass or None)
        file.session_info = lambda: {
            "channel": "001", "programs": [], "massMg": file.mass_mg, "startTime": "", "endTime": "",
        }
        return file

    monkeypatch.setattr(engine.cex, "_file", open_file)
    monkeypatch.setattr(engine.cex, "_protocol_analysis", lambda *args: None)
    # Skip optional native tier-1 extraction while keeping snapshot copying and hash checks.
    def skip_native_columns(*args, **kwargs):
        raise ValueError("Synthetic file has no native columns")

    monkeypatch.setattr("xrd_engine.electrochem.cex_viewer.extract_cex_tier1", skip_native_columns)
    project = _cmd(engine, "projects.create", name="P")["projectId"]
    sample = _cmd(engine, "samples.create", project_id=project, name="S")["sampleId"]
    doc = _cmd(engine, "cex.open", path=str(source))
    return doc, sample


def _archive(engine, gitt):
    doc, sample = gitt
    cell = _cmd(engine, "cex.archive", ids=[doc["id"]], sample_id=sample)["imported"][0]["cellId"]
    return _cmd(engine, "cex.open", cell_id=cell)


def _d_values(result):
    return [p["dLi"] for s in result["segments"] for p in s["pulses"] if p["valid"]]


@pytest.mark.parametrize("fit_first", [True, False])
def test_mass_write_expires_previous_fit(engine, gitt, fit_first):
    doc = gitt[0] if fit_first else _archive(engine, gitt)
    first = _cmd(engine, "cex.gitt_fit", id=doc["id"], settings={"areaCm2": 1.15})
    if fit_first:
        doc = _archive(engine, gitt)
    old = _cmd(engine, "cex.gitt_detect", id=doc["id"])["saved"]
    assert old["result"]["fitId"] == first["fitId"]
    assert old["params"]["sha256"] == doc["sha256"]
    assert old["params"]["algorithm"] == GITT_ALGORITHM
    assert old["params"]["massMg"] == pytest.approx(2)
    assert old["params"]["massSource"] == "cex"
    assert old["params"]["stepSpans"] == [s["stepSpan"] for s in first["segments"]]
    _cmd(engine, "cex.set_mass", id=doc["id"], massMg=4)
    _cmd(engine, "cex.close", id=doc["id"])
    reopened = _cmd(engine, "cex.open", cell_id=doc["cellId"])
    stale = _cmd(engine, "cex.gitt_detect", id=reopened["id"])["saved"]
    assert stale["result"] is None and stale["staleReason"]
    assert stale["params"] == {k: old["params"][k] for k in ("settings", "segments", "massOverrideMg")}
    params = stale["params"]
    second = _cmd(engine, "cex.gitt_fit", id=reopened["id"], settings=params["settings"],
                  massOverrideMg=params["massOverrideMg"], segments=params["segments"])
    assert len(_d_values(first)) == 4
    assert _d_values(second) == pytest.approx([4 * d for d in _d_values(first)], abs=0)
    rows = engine.db.query_all("SELECT * FROM ec_analyses WHERE kind='gitt' ORDER BY id")
    assert [r["is_active"] for r in rows] == [0, 1]
    assert _d_values(json.loads(rows[0]["result_json"])) == _d_values(first)


@pytest.mark.parametrize("change", ["digest", "mass", "legacy", "algorithm", "spans"])
def test_saved_snapshot_revalidated_even_if_active(engine, gitt, change):
    doc = _archive(engine, gitt)
    _cmd(engine, "cex.gitt_fit", id=doc["id"])
    if change == "digest":
        engine.cex.documents[doc["id"]].digest = "other"
    elif change == "mass":
        doc["massMg"] = 4
    else:
        row = engine.db.query_one("SELECT params_json FROM ec_analyses")
        params = json.loads(row["params_json"])
        if change == "legacy":
            del params["sha256"]
        elif change == "algorithm":
            params["algorithm"] = "old"
        else:
            params["stepSpans"][0][0] += 1
        with engine.db.transaction() as conn:
            conn.execute("UPDATE ec_analyses SET params_json=?", (json.dumps(params),))
    saved = _cmd(engine, "cex.gitt_detect", id=doc["id"])["saved"]
    assert saved["result"] is None and saved["staleReason"] and saved["params"]["settings"]


def test_export_reuses_applied_pulses(engine, gitt, tmp_path, monkeypatch):
    doc = _archive(engine, gitt)
    fitted = _cmd(engine, "cex.gitt_fit", id=doc["id"], massOverrideMg=3.25,
                  settings={"method": "two_point", "areaCm2": 1.25, "fitSkipSec": 15})
    assert fitted["massSource"] == "manual"
    engine.cex.gitt_last.clear()
    engine.cex.gitt_cache.clear()
    restored = _cmd(engine, "cex.gitt_detect", id=doc["id"])["saved"]["result"]
    assert restored["fitId"] == fitted["fitId"]
    monkeypatch.setattr("xrd_engine.electrochem.cex_viewer.fit_gitt", lambda *a, **k: pytest.fail("refit"))
    src = {"id": doc["id"], "sha256": fitted["sha256"], "fitId": fitted["fitId"],
           "segments": [s["id"] for s in fitted["segments"]], "massOverrideMg": 3.25}
    path = tmp_path / "applied.csv"
    payload = {"settings": fitted["settings"], "sources": [src], "capacityUnit": "mAh/g"}
    _cmd(engine, "cex.gitt_export", path=str(path), **payload)
    with path.open(encoding="utf-8-sig", newline="") as stream:
        rows = list(csv.DictReader(stream))
    pulses = [p for s in fitted["segments"] for p in s["pulses"]]
    assert sum(int(r["valid"]) for r in rows) == len(_d_values(fitted)) > 0
    for row, pulse in zip(rows, pulses, strict=True):
        assert int(row["step"]) == pulse["step"]
        assert float(row["D_Li_cm2_s"]) == pulse["dLi"]
        assert row["capacity_axis_unit"] == "mAh/g"
        assert float(row["capacity_axis_value"]) == pulse["cumSpecificCapacity"]
    for patch in ({"settings": {**fitted["settings"], "areaCm2": 2}}, {"capacityUnit": "mAh"},
                  *({"sources": [{**src, key: value}]} for key, value in
                    (("sha256", "other"), ("fitId", "old"), ("massOverrideMg", None), ("segments", [])))):
        with pytest.raises(CexError, match="重新拟合"):
            engine.cex.export_gitt({**payload, **patch}, tmp_path / "bad.csv")
    assert not (tmp_path / "bad.csv").exists()


def test_manual_mass_survives_recalculation(engine, gitt):
    doc = _archive(engine, gitt)
    first = _cmd(engine, "cex.gitt_fit", id=doc["id"], massOverrideMg=3.25)
    _cmd(engine, "cex.set_mass", id=doc["id"], massMg=4)
    stale = _cmd(engine, "cex.gitt_detect", id=doc["id"])["saved"]
    assert stale["result"] is None and stale["params"]["massOverrideMg"] == 3.25
    updated = _cmd(engine, "cex.gitt_fit", id=doc["id"], **stale["params"])
    assert _d_values(updated) == _d_values(first)
    assert updated["sha256"] != first["sha256"]
    restored = _cmd(engine, "cex.gitt_detect", id=doc["id"])["saved"]["result"]
    assert restored["massSource"] == "manual" and restored["massMg"] == 3.25


def test_mixed_mass_export_uses_absolute_capacity(engine, gitt, tmp_path):
    with_mass = gitt[0]
    missing_mass = _archive(engine, gitt)
    _cmd(engine, "cex.set_mass", id=missing_mass["id"], massMg=None)
    sources = []
    for doc in (with_mass, missing_mass):
        fitted = _cmd(engine, "cex.gitt_fit", id=doc["id"], settings={"geometryMode": "sphere"})
        sources.append({
            "id": doc["id"], "sha256": fitted["sha256"], "fitId": fitted["fitId"],
            "segments": [s["id"] for s in fitted["segments"]],
        })
    path = tmp_path / "mixed.csv"
    _cmd(engine, "cex.gitt_export", path=str(path), sources=sources,
         settings={"geometryMode": "sphere"}, capacityUnit="mAh")
    with path.open(encoding="utf-8-sig", newline="") as stream:
        rows = list(csv.DictReader(stream))
    assert {r["mass_source"] for r in rows} == {"missing", "cex"}
    assert all(r["capacity_axis_unit"] == "mAh" and r["capacity_axis_value"] == r["cum_capacity_mAh"]
               for r in rows)
