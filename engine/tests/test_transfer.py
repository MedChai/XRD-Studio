"""归档包（.xrdpkg）导出、预检与合并/恢复导入测试。"""

from __future__ import annotations

import json
import time
from pathlib import Path
from zipfile import ZipFile

import pytest

from xrd_engine.api.commands import Engine


def _wait_task(engine: Engine, cmd: str, task_id: str, timeout: float = 10.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        r = engine.handle(cmd, {"taskId": task_id})
        assert r["ok"], r
        if r["data"]["status"] in ("done", "error", "cancelled"):
            return r["data"]
        time.sleep(0.05)
    raise AssertionError("后台任务超时")


def _seed_library(engine: Engine, fixtures_dir: Path, tmp_path: Path) -> dict:
    xy = fixtures_dir / "lfp_500c_scan01.xy"
    if not xy.exists():
        pytest.skip("fixture 未生成")
    pid = engine.handle("projects.create", {"name": "LFP 正极", "description": "包迁移测试"})["data"]["projectId"]
    imp = engine.handle(
        "datasets.import",
        {
            "paths": [str(xy)],
            "project_id": pid,
            "new_sample": {"name": "LFP-500C", "temperature": "500", "material": "LiFePO4"},
            "batch_name": "批次A",
        },
    )
    assert imp["ok"], imp
    sid = imp["data"]["sampleId"]
    ds_id = imp["data"]["imported"][0]["id"]

    # 提交一次分析与寻峰
    engine.handle(
        "analysis.commit",
        {
            "dataset_id": ds_id,
            "pipeline": {
                "crop": {"enabled": True, "x_min": 15.0, "x_max": 75.0},
                "background": {"enabled": True, "method": "asls"},
            },
        },
    )
    det = engine.handle("peaks.detect", {"dataset_id": ds_id})
    assert det["ok"], det

    # 添加预设与材料档案
    pr = engine.handle("presets.save", {"project_id": pid, "name": "默认LFP", "pipeline": {"crop": {"enabled": True}}})
    assert pr["ok"], pr
    mp = engine.handle("profiles.create", {"project_id": pid, "name": "NCM811档案", "reference_dataset_id": ds_id})
    assert mp["ok"], mp

    # 添加一条辰华 CHI 数据并归档
    chi_file = tmp_path / "cv_test.txt"
    chi_file.write_text(
        "Nov. 27, 2026   10:00:00\n"
        "Cyclic Voltammetry\n"
        "Instrument Model:  CHI760E\n"
        "Segment = 2\n"
        "Potential/V, Current/A\n"
        "3.0, 0.001\n"
        "3.5, 0.012\n"
        "4.0, 0.025\n"
        "3.5, -0.010\n"
        "3.0, -0.002\n",
        encoding="utf-8",
    )
    opened = engine.handle("chi.open", {"path": str(chi_file)})
    assert opened["ok"], opened
    arc = engine.handle("ec.archive", {"sample_id": sid, "items": [{"chi_doc": opened["data"]["id"], "name": "CV-首圈"}]})
    assert arc["ok"], arc

    return {"project_id": pid, "sample_id": sid, "dataset_id": ds_id}


class TestXrdpkgTransfer:
    def test_library_export_and_full_restore(self, tmp_path, fixtures_dir):
        src_engine = Engine(tmp_path / "src_store")
        try:
            meta = _seed_library(src_engine, fixtures_dir, tmp_path)
            pkg_path = tmp_path / "backup.xrdpkg"

            exp = src_engine.handle("transfer.export_start", {"scope": "library", "path": str(pkg_path)})
            assert exp["ok"], exp
            status = _wait_task(src_engine, "transfer.status", exp["data"]["taskId"])
            assert status["status"] == "done", status
            assert pkg_path.is_file()

            # 新设备空白库导入整库恢复
            dst_engine = Engine(tmp_path / "dst_store")
            try:
                # 先在目标库放一个测试项目，验证恢复前会自动备份
                dst_engine.handle("projects.create", {"name": "旧项目"})
                insp = dst_engine.handle("transfer.inspect", {"path": str(pkg_path)})
                assert insp["ok"], insp
                assert insp["data"]["manifest"]["counts"]["projects"] == 1
                assert insp["data"]["manifest"]["counts"]["datasets"] == 1
                assert insp["data"]["manifest"]["counts"]["chi_datasets"] == 1

                imp = dst_engine.handle(
                    "transfer.import_start",
                    {"path": str(pkg_path), "mode": "restore"},
                )
                assert imp["ok"], imp
                res = _wait_task(dst_engine, "transfer.status", imp["data"]["taskId"])
                assert res["status"] == "done", res
                assert res["result"]["backupPath"]
                assert Path(res["result"]["backupPath"]).is_file()

                projects = dst_engine.handle("projects.list", {})["data"]["projects"]
                assert [p["name"] for p in projects] == ["LFP 正极"]
                tree = dst_engine.handle("library.tree", {})["data"]
                assert len(tree["samples"]) == 1
                sample = tree["samples"][0]
                assert sample["name"] == "LFP-500C"
                assert sample["electrochem_count"] == 1
                assert len(sample["datasets"]) == 1

                new_ds_id = sample["datasets"][0]["id"]
                state = dst_engine.handle("analysis.state", {"dataset_id": new_ds_id})
                assert state["ok"], state
                assert state["data"]["pipeline"]["crop"]["enabled"] is True
                assert len(state["data"]["peaks"]) > 0

                ec_items = dst_engine.handle("ec.items", {"sample_id": sample["id"]})["data"]["items"]
                assert len(ec_items) == 1
                assert ec_items[0]["name"] == "CV-首圈"
                assert meta["project_id"] > 0
            finally:
                dst_engine.close()
        finally:
            src_engine.close()

    def test_project_export_as_new_avoids_collision(self, tmp_path, fixtures_dir):
        engine = Engine(tmp_path / "store")
        try:
            meta = _seed_library(engine, fixtures_dir, tmp_path)
            pkg = tmp_path / "proj.xrdpkg"
            exp = engine.handle(
                "transfer.export_start",
                {"scope": "project", "target_ids": [meta["project_id"]], "path": str(pkg)},
            )
            assert _wait_task(engine, "transfer.status", exp["data"]["taskId"])["status"] == "done"

            insp = engine.handle("transfer.inspect", {"path": str(pkg)})
            assert insp["ok"]
            assert len(insp["data"]["conflicts"]["projects"]) == 1

            imp = engine.handle("transfer.import_start", {"path": str(pkg), "mode": "as_new"})
            res = _wait_task(engine, "transfer.status", imp["data"]["taskId"])
            assert res["status"] == "done", res

            projects = engine.handle("projects.list", {})["data"]["projects"]
            assert len(projects) == 2
            assert any("(导入)" in p["name"] for p in projects)
        finally:
            engine.close()

    def test_corrupted_package_rejected(self, tmp_path):
        engine = Engine(tmp_path / "store")
        try:
            bad = tmp_path / "bad.xrdpkg"
            with ZipFile(bad, "w") as zf:
                zf.writestr("manifest.json", json.dumps({"format_version": 1, "data_sha256": "0" * 64}))
                zf.writestr("data.json", "{}")
            r = engine.handle("transfer.inspect", {"path": str(bad)})
            assert not r["ok"]
            assert "校验失败" in r["error"]
        finally:
            engine.close()
