"""X01–X03：合成谱、临时库，不依赖用户数据或基准文件。"""

import json

import numpy as np
import pytest

from xrd_engine.api.commands import Engine
from xrd_engine.models.types import Curve, PipelineParams
from xrd_engine.processing import pipeline as processing


def spectrum(center):
    x = 10 + np.arange(401) * 0.05
    y = np.full(x.size, 30.0)
    y[center - 3:center + 4] += [50, 300, 750, 1000, 750, 300, 50]
    return Curve(x, y)


@pytest.mark.parametrize("background,smoothing", [(False, True), (True, False), (True, True)])
def test_equal_sums_never_share_stages(background, smoothing, monkeypatch):
    params = PipelineParams()
    params.background.enabled = background
    params.smoothing.enabled = smoothing
    curves = [spectrum(100), spectrum(200)]
    assert curves[0].y.sum() == curves[1].y.sum()
    cold = []
    for curve in curves:
        processing.clear_stage_cache()
        cold.append(processing.run_pipeline(curve, params))
    for order in ((0, 1), (1, 0)):
        processing.clear_stage_cache()
        for i in order:
            actual = processing.run_pipeline(curves[i], params)
            np.testing.assert_array_equal(actual.curve.y, cold[i].curve.y)
            if background:
                np.testing.assert_array_equal(actual.background, cold[i].background)
            assert actual.peaks == cold[i].peaks
            assert np.argmax(actual.curve.y) == (100, 200)[i]
            assert max(actual.peaks, key=lambda p: p.intensity).position == (15, 20)[i]
    # Reusing the same object after a mutation must follow the new contents.
    curves[0].y[:] = curves[1].y
    for stage in ("estimate_background", "savgol_smooth"):
        monkeypatch.setattr(processing, stage, lambda *_: pytest.fail("未命中已缓存阶段"))
    np.testing.assert_array_equal(processing.run_pipeline(curves[0], params).curve.y, cold[1].curve.y)


def call(engine, command, **payload):
    response = engine.handle(command, payload)
    assert response["ok"], response
    return response["data"]


@pytest.fixture
def library(tmp_path):
    engine = Engine(tmp_path / "library")
    try:
        project = call(engine, "projects.create", name="P0")["projectId"]
        ids = []
        for i, center in enumerate((100, 200)):
            curve = spectrum(center)
            path = tmp_path / f"pattern-{center}.xy"
            np.savetxt(path, np.column_stack((curve.x, curve.y)), fmt="%.4f")
            data = call(engine, "datasets.import", paths=[str(path)], project_id=project,
                        new_sample={"name": f"sample-{i}"})
            ds = data["imported"][0]["id"]
            ids.append(ds)
            pipeline = {
                "crop": {"enabled": True, "x_min": (10, 19)[i], "x_max": (22, 21)[i]},
                "peaks": {"min_height_pct": (5, 15)[i], "sensitivity": ("low", "high")[i]},
                "background": {"iterations": 7 + i},
            }
            aid = call(engine, "analysis.commit", dataset_id=ds, pipeline=pipeline)["analysisId"]
            peak = call(engine, "peaks.detect", dataset_id=ds)["peaks"][0]
            call(engine, "peaks.update_bounds", peak_id=peak["id"],
                 left=curve.x[center - 4], right=curve.x[center + 5])
            engine.db.insert(
                "INSERT INTO domain_results (analysis_id, domain, result_json) VALUES (?, ?, ?)",
                (aid, "high_ni", json.dumps({"sample": i})),
            )
        assert engine.db.query_one("SELECT COUNT(*) FROM peaks WHERE manual_override = 1")[0] == 2
        yield engine, project, ids
    finally:
        engine.close()


def snapshot(engine):
    return tuple([dict(row) for row in engine.db.query_all(f"SELECT * FROM {table} ORDER BY id")]
                 for table in ("analyses", "peaks", "domain_results"))


@pytest.mark.parametrize("pipeline", [
    {"crop": {"enabled": True, "x_min": 15, "x_max": 15.1}},
    {"crop": {"enabled": True, "x_min": 15, "x_max": 15.25},
     "smoothing": {"enabled": True, "window_length": 7}},
    {"crop": {"enabled": True, "x_min": 15, "x_max": 17},
     "smoothing": {"enabled": True, "window_length": 7}},
    {"background": {"enabled": True, "iterations": 99}},
])
def test_invalid_edit_preserves_reviewed_results(library, pipeline):
    engine, project, ids = library
    before = snapshot(engine)
    for command in ("analysis.preview", "analysis.commit", "processing.commit"):
        response = engine.handle(command, {"dataset_id": ids[0], "pipeline": pipeline})
        assert not response["ok"] and "内部错误" not in response["error"], response
        assert snapshot(engine) == before
    preset = call(engine, "presets.save", project_id=project, name="bad", pipeline=pipeline)
    result = engine.handle("presets.apply", {"preset_id": preset["presetId"], "dataset_ids": ids})
    assert not result["ok"] and "内部错误" not in result["error"], result
    assert snapshot(engine) == before


def test_compare_commit_merges_only_requested_fields(library):
    engine, _, ids = library
    before = [json.loads(row["pipeline_json"]) for row in snapshot(engine)[0]]
    items = [{"dataset_id": ds, "patch": {"background": {"enabled": True}}} for ds in ids]
    result = call(engine, "analysis.commit_preprocessing", items=items)
    assert len(result["items"]) == 2
    for old, row in zip(before, snapshot(engine)[0], strict=True):
        current = json.loads(row["pipeline_json"])
        old["background"]["enabled"] = True
        assert current == old


@pytest.mark.parametrize("invalid", [
    {"smoothing": {"enabled": True, "window_length": 7}},  # B 仅 41 点
    {"crop": {"enabled": True, "x_min": 13}},
    {"peaks": {"min_height_pct": 90}},
    {"background": {"iterations": 8}},
])
def test_compare_preflight_is_atomic(library, invalid, monkeypatch):
    engine, _, ids = library
    before = snapshot(engine)
    items = [
        {"dataset_id": ids[0], "patch": {"smoothing": {"enabled": True, "window_length": 7}}},
        {"dataset_id": ids[1], "patch": invalid},
    ]
    monkeypatch.setattr(engine, "_write_pipeline", lambda *_: pytest.fail("预检通过前执行了写入"))
    response = engine.handle("analysis.commit_preprocessing", {"items": items})
    assert not response["ok"] and "内部错误" not in response["error"], response
    assert snapshot(engine) == before


def test_compare_noop_and_write_failure_preserve_every_row(library):
    engine, _, ids = library
    before = snapshot(engine)
    items = [{"dataset_id": ds, "patch": {"smoothing": {"enabled": False}}} for ds in ids]
    call(engine, "analysis.commit_preprocessing", items=items)
    assert snapshot(engine) == before
    engine.db.execute(
        f"""CREATE TEMP TRIGGER fail_second BEFORE UPDATE ON analyses
            WHEN OLD.dataset_id = {ids[1]} BEGIN SELECT RAISE(ABORT, 'test'); END"""
    )
    for item in items:
        item["patch"] = {"background": {"enabled": True}}
    assert not engine.handle("analysis.commit_preprocessing", {"items": items})["ok"]
    assert snapshot(engine) == before
