import csv
import hashlib
import sqlite3
from pathlib import Path

import numpy as np
import pytest

from xrd_engine.api.commands import Engine
from xrd_engine.database.db import SCHEMA_VERSION, Database
from xrd_engine.electrochem.chi import parse_chi
from xrd_engine.electrochem.classify import classify_head, classify_path, clear_cache

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"

CV_TEXT = """Nov. 27, 2026   10:00:00
Cyclic Voltammetry
File: called-EIS.bin
Instrument Model:  CHI760E
Segment = 8
Potential/V, Current/A
1.0, 1e-3
1.5, 1.5e-3
2.0, 2e-3
1.5, -1e-3
1.0, -2e-3
"""


def _eis_text() -> str:
    frequency = np.geomspace(100_000, 1, 50)
    expected = 2.5 + 44 / (1 + 44 * 0.001 * (2j * np.pi * frequency)**0.83)
    points = [
        f"{f},{z.real},{z.imag},{abs(z)},{np.angle(z, deg=True)}"
        for f, z in zip(frequency, expected, strict=True)
    ]
    points.append("0.1,-8,2,8.246,166")
    return ("A.C. Impedance\nInstrument Model: CHI760E\n"
            "Freq/Hz, Z'/ohm, Z\"/ohm, Z/ohm, Phase/deg\n" + "\n".join(points))


@pytest.fixture
def engine(tmp_path):
    clear_cache()
    instance = Engine(tmp_path / "library")
    yield instance
    instance.close()


def call(engine, command, **payload):
    result = engine.handle(command, payload)
    assert result["ok"], (command, result)
    return result["data"]


def fail(engine, command, **payload):
    result = engine.handle(command, payload)
    assert not result["ok"], (command, result)
    return result["error"]


def make_sample(engine, name="S1"):
    project = call(engine, "projects.create", name="电化学项目")["projectId"]
    return project, call(engine, "samples.create", project_id=project, name=name)["sampleId"]


# ---------- 解析 ----------

def test_chi_cv_keeps_sweep_order_and_distinguishes_observed_segments():
    data = parse_chi(CV_TEXT.encode())
    assert data.metadata["plannedSegments"] == 8
    assert data.points[:, 0].tolist() == [1, 1.5, 2, 1.5, 1]
    assert data.segments == [{"start": 0, "end": 3, "direction": 1},
                             {"start": 2, "end": 5, "direction": -1}]


# ---------- 类型识别 ----------

def test_classify_recognizes_cv_eis_unsupported_and_plain_text(tmp_path):
    assert classify_head(CV_TEXT.encode())["kind"] == "CV"
    assert classify_head(_eis_text().encode())["kind"] == "EIS"
    lsv = "Linear Sweep Voltammetry\nInstrument Model: CHI760E\nPotential/V, Current/A\n0,1\n"
    assert classify_head(lsv.encode()) == {"kind": "chi_unsupported", "technique": "LSV"}
    unknown_technique = "Something New\nInstrument Model:  CHI660E\n"
    assert classify_head(unknown_technique.encode())["kind"] == "chi_unsupported"
    assert classify_head(CV_TEXT.encode("utf-16"))["kind"] == "CV"
    # 截断在多字节字符中间也不能出错
    assert classify_head(("测" * 3000).encode("utf-8")[:4095])["kind"] == "unknown"
    for fixture in ("european.txt", "messy_header.csv", "semicolon_gb.csv", "single_column.txt"):
        assert classify_path(FIXTURES / fixture)["kind"] == "unknown", fixture
    assert classify_path(tmp_path)["kind"] == "folder"
    assert classify_path(tmp_path / "missing.txt")["kind"] == "missing"


def test_classify_cache_follows_file_changes(tmp_path):
    clear_cache()
    path = tmp_path / "a.txt"
    path.write_text("10 100\n10.02 120\n")
    assert classify_path(path)["kind"] == "unknown"
    path.write_text(CV_TEXT)
    import os
    stat = path.stat()
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 10_000_000))
    assert classify_path(path)["kind"] == "CV"


def test_xrd_import_rejects_chi_files(engine, tmp_path):
    cv = tmp_path / "cv.txt"
    cv.write_text(CV_TEXT, encoding="utf-8")
    project = call(engine, "projects.create", name="P")["projectId"]
    error = fail(engine, "datasets.import", paths=[str(cv)], project_id=project,
                 new_sample={"name": "不应创建"})
    assert "电化学数据" in error
    assert call(engine, "library.tree")["samples"] == []
    mixed = call(engine, "datasets.import", paths=[str(cv), str(FIXTURES / "lfp_400c_scan01.xy")],
                 project_id=project, new_sample={"name": "LFP"})
    assert len(mixed["imported"]) == 1
    assert mixed["failures"][0]["path"] == str(cv)
    assert "电化学数据" in mixed["failures"][0]["reason"]


# ---------- 文件夹视图 ----------

def test_scan_folder_lists_only_supported_electrochem_files(engine, tmp_path):
    root = tmp_path / "数据"
    (root / "子目录").mkdir(parents=True)
    (root / "cv.txt").write_text(CV_TEXT)
    (root / "eis.csv").write_text(_eis_text())
    (root / "lsv.txt").write_text("Linear Sweep Voltammetry\nInstrument Model: CHI760E\n")
    (root / "xrd.txt").write_text("10 100\n10.02 120\n")
    (root / "b.cex").touch()
    listing = call(engine, "ec.scan_folder", root=str(root))
    assert [(row["name"], row["kind"]) for row in listing["entries"]] == [
        ("子目录", "folder"), ("b.cex", "cex"), ("cv.txt", "CV"), ("eis.csv", "EIS"),
    ]
    assert "不在选定" in fail(engine, "ec.scan_folder", root=str(root / "子目录"), folder=str(tmp_path))

    _, sample = make_sample(engine)
    result = call(engine, "ec.archive", sample_id=sample, items=[{"path": str(root / "cv.txt")}])
    assert result["imported"][0]["sample"] == "S1"
    rows = {row["name"]: row for row in call(engine, "ec.scan_folder", root=str(root))["entries"]}
    assert rows["cv.txt"]["archived"] == {"sample": "S1", "count": 1}
    assert "archived" not in rows["eis.csv"]

    collected = call(engine, "ec.collect", folder=str(root))
    assert sorted(item["name"] for item in collected["items"]) == ["b.cex", "cv.txt", "eis.csv"]


# ---------- 原位打开 / 拟合 / 归档 ----------

def test_open_fit_archive_keeps_snapshot_and_fit(engine, tmp_path):
    source = tmp_path / "eis.csv"
    source.write_text(_eis_text(), encoding="utf-8")
    original = hashlib.sha256(source.read_bytes()).hexdigest()
    _, sample = make_sample(engine)

    doc = call(engine, "chi.open", path=str(source))
    assert doc["kind"] == "EIS" and doc["chiId"] is None and doc["archivedCount"] == 0
    fit = call(engine, "chi.fit", id=doc["id"], model="cpe", min_hz=1, max_hz=100_000, weighting="modulus")
    assert fit["count"] == 50 and fit["relativeRmse"] < 0.001 and fit["saved"] is False

    # 打开后源文件被改写:归档的必须是打开时那份
    source.write_text(_eis_text() + "\n0.05,-9,3,9.4,160", encoding="utf-8")
    result = call(engine, "ec.archive", sample_id=sample, items=[{"chi_doc": doc["id"], "name": "循环前 EIS"}])
    archived = result["imported"][0]
    row = engine.db.query_one("SELECT * FROM chi_datasets WHERE id = ?", (archived["chiId"],))
    assert row["sha256"] == original and row["name"] == "循环前 EIS" and row["fit_json"]
    stored = engine.store.abs_path(row["stored_path"])
    assert hashlib.sha256(stored.read_bytes()).hexdigest() == original
    assert Path(row["stored_path"]).parts[0] == "projects"

    # 归档后重新拟合写回库
    refit = call(engine, "chi.fit", id=doc["id"], model="cpe", min_hz=10, max_hz=100_000, weighting="modulus")
    assert refit["saved"] is True
    reopened = call(engine, "chi.open", chi_id=archived["chiId"])
    assert reopened["fit"]["range"] == refit["range"] and refit["range"][0] > 10
    assert reopened["sampleName"] == "S1"

    output_path = tmp_path / "out.csv"
    call(engine, "chi.export", id=reopened["id"], path=str(output_path))
    with output_path.open(encoding="utf-8-sig", newline="") as output:
        rows = list(csv.DictReader(line for line in output if not line.startswith("#")))
    assert rows[-1]["real_ohm"] == "-8.0"
    assert rows[-1]["used_in_fit"] == "0"
    assert rows[-1]["fit_real_ohm"] == ""

    items = call(engine, "ec.items", sample_id=sample)["items"]
    assert [(item["table"], item["kind"], item["fitted"]) for item in items] == [("chi_datasets", "EIS", True)]
    tree = call(engine, "library.tree")["samples"]
    assert tree[0]["electrochem_count"] == 1

    call(engine, "chi.close", id=doc["id"])
    assert "会话已结束" in fail(engine, "chi.fit", id=doc["id"], model="cpe", min_hz=1, max_hz=10,
                               weighting="modulus")


def test_archive_is_globally_unique_and_open_links_existing(engine, tmp_path):
    first = tmp_path / "a" / "cv.txt"
    copy = tmp_path / "b" / "cv-copy.txt"
    for path in (first, copy):
        path.parent.mkdir()
        path.write_text(CV_TEXT, encoding="utf-8")
    project, sample = make_sample(engine, "S1")
    other = call(engine, "samples.create", project_id=project, name="S2")["sampleId"]

    assert call(engine, "ec.archive", sample_id=sample, items=[{"path": str(first)}])["imported"]
    duplicate = call(engine, "ec.archive", sample_id=other, items=[{"path": str(copy)}])
    assert duplicate["duplicates"][0]["sample"] == "S1"
    assert duplicate["imported"] == []

    linked = call(engine, "chi.open", path=str(copy))
    assert linked["sampleName"] == "S1" and linked["chiId"] is not None and linked["archivedCount"] == 1

    unknown = tmp_path / "xrd.txt"
    unknown.write_text("10 100\n10.02 120\n")
    failed = call(engine, "ec.archive", sample_id=sample, items=[{"path": str(unknown)}])
    assert failed["failures"][0]["index"] == 0
    assert "目标样品不存在" in fail(engine, "ec.archive", sample_id=9999, items=[{"path": str(first)}])


# ---------- 回收站 ----------

def test_chi_trash_lifecycle(engine, tmp_path):
    source = tmp_path / "cv.txt"
    source.write_text(CV_TEXT, encoding="utf-8")
    _, sample = make_sample(engine)
    chi_id = call(engine, "ec.archive", sample_id=sample, items=[{"path": str(source)}])["imported"][0]["chiId"]
    stored = engine.db.query_one("SELECT stored_path FROM chi_datasets WHERE id=?", (chi_id,))["stored_path"]

    call(engine, "meta.rename", table="chi_datasets", id=chi_id, name="扫速 10 mV")
    assert call(engine, "meta.file_path", table="chi_datasets", id=chi_id, kind="stored")["kind"] == "stored"
    deleted = call(engine, "meta.soft_delete", table="chi_datasets", id=chi_id)
    assert deleted["cascadedDatasets"] == 0
    assert call(engine, "ec.items", sample_id=sample)["items"] == []
    trash = call(engine, "trash.list")["items"]
    assert [(item["kind"], item["name"]) for item in trash] == [("chi_datasets", "扫速 10 mV")]

    # 样品也进了回收站:恢复 CHI 必须向上带回样品
    call(engine, "meta.soft_delete", table="samples", id=sample)
    restored = call(engine, "meta.restore", table="chi_datasets", id=chi_id)
    assert restored["restoredAncestors"] == [{"kind": "samples", "name": "S1"}]
    assert len(call(engine, "ec.items", sample_id=sample)["items"]) == 1

    call(engine, "meta.soft_delete", table="chi_datasets", id=chi_id)
    purged = call(engine, "meta.purge", all=True)
    assert purged["purged"] == 1 and purged["removedFiles"] == 1
    assert not engine.store.abs_path(stored).exists()
    assert engine.db.query_one("SELECT id FROM chi_datasets WHERE id=?", (chi_id,)) is None


def test_electrochem_delete_count_does_not_use_project_branch(engine):
    assert engine.db.descendant_dataset_count("ec_cells", 1) == 0
    assert engine.db.descendant_dataset_count("chi_datasets", 1) == 0


# ---------- 旧版导入、未归档的数据 ----------

def _legacy_row(engine, tmp_path, name="old-eis.csv", text=None):
    source = tmp_path / name
    source.write_text(text or _eis_text(), encoding="utf-8")
    stored, digest = engine.store.import_file(source, {"technique": "EIS"})
    chi_id = engine.db.insert(
        """INSERT INTO chi_datasets (sample_id, kind, name, source_path, stored_path, sha256,
                                     point_count, fit_json)
           VALUES (NULL, 'EIS', ?, ?, ?, ?, 51, '{"range": [1, 2]}')""",
        (name, str(source), stored, digest),
    )
    return chi_id, stored


def test_legacy_rows_can_be_archived_with_fit_or_deleted(engine, tmp_path):
    chi_id, old_stored = _legacy_row(engine, tmp_path)
    other_id, other_stored = _legacy_row(engine, tmp_path, "other.csv", _eis_text() + "\n0.05,-9,3,9.4,160")
    _, sample = make_sample(engine)

    assert [item["id"] for item in call(engine, "chi.legacy")["items"]] == [chi_id, other_id]
    assert "待归档" in fail(engine, "meta.soft_delete", table="chi_datasets", id=chi_id)

    result = call(engine, "ec.archive", sample_id=sample, items=[{"legacy_id": chi_id}])
    assert result["imported"][0]["chiId"] == chi_id
    row = engine.db.query_one("SELECT * FROM chi_datasets WHERE id=?", (chi_id,))
    assert row["sample_id"] == sample and row["fit_json"] == '{"range": [1, 2]}'
    assert Path(row["stored_path"]).parts[0] == "projects"
    assert engine.store.abs_path(row["stored_path"]).is_file()
    assert not engine.store.abs_path(old_stored).exists()

    assert call(engine, "chi.legacy_delete", ids=[other_id])["removedFiles"] == 1
    assert not engine.store.abs_path(other_stored).exists()
    assert call(engine, "chi.legacy")["items"] == []


# ---------- 迁移 ----------

def test_v12_migration_adds_columns_idempotently(tmp_path):
    path = tmp_path / "old.db"
    conn = sqlite3.connect(path)
    conn.executescript("""
        CREATE TABLE chi_datasets (
            id INTEGER PRIMARY KEY AUTOINCREMENT, sample_id INTEGER,
            kind TEXT NOT NULL, name TEXT NOT NULL, source_path TEXT NOT NULL,
            stored_path TEXT NOT NULL, sha256 TEXT NOT NULL, point_count INTEGER NOT NULL,
            fit_json TEXT);
        INSERT INTO chi_datasets (kind, name, source_path, stored_path, sha256, point_count)
            VALUES ('CV', 'a', 'a', 'a', 'x', 2);
        PRAGMA user_version = 11;
    """)
    conn.close()
    for _ in range(2):
        db = Database(path)
        columns = {row["name"] for row in db.query_all("PRAGMA table_info(chi_datasets)")}
        assert {"deleted_at", "updated_at"} <= columns
        assert db.query_one("PRAGMA user_version")[0] == SCHEMA_VERSION == 12
        assert db.query_one("SELECT deleted_at FROM chi_datasets")["deleted_at"] is None
        db.close()
