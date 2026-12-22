"""Unit tests for Item 15 replicate statistics backend (ec_replicates)."""

from __future__ import annotations

import csv
import sqlite3
from pathlib import Path

from openpyxl import load_workbook

from xrd_engine.api.commands import Engine
from xrd_engine.database.db import SCHEMA_VERSION, SYNC_TABLES, Database
from xrd_engine.electrochem.folder_scan import path_key


def _d(ch: str) -> str:
    """Build a valid 64-char lowercase hex SHA-256 digest from a single hex char."""
    return ch.lower() * 64


def _make_engine(tmp_path: Path) -> Engine:
    return Engine(tmp_path / "data")


def _seed_root(
    engine: Engine,
    root_path: Path,
    *,
    dirs: list[str] = (),
    files: list[tuple[str, str, str]] = (),
    active: int = 1,
    version: int = 1,
) -> tuple[int, dict[str, int]]:
    """Insert a watch root, dirs, and files into SQLite and return (root_id, file_ids_by_rel)."""
    root_path.mkdir(parents=True, exist_ok=True)
    r_key = path_key(str(root_path))
    file_ids: dict[str, int] = {}
    with engine.db.transaction() as conn:
        if active:
            conn.execute("UPDATE ec_watch_roots SET active = 0 WHERE active = 1")
        cur = conn.execute(
            "INSERT INTO ec_watch_roots(path_key, path, active, version, seen_revision) VALUES (?, ?, ?, ?, 1)",
            (r_key, str(root_path), active, version),
        )
        root_id = int(cur.lastrowid)
        for rel_dir in dirs:
            d_path = root_path / rel_dir
            d_path.mkdir(parents=True, exist_ok=True)
            d_key = path_key(rel_dir)
            conn.execute(
                "INSERT INTO ec_watch_dirs(root_id, key, parent, path) VALUES (?, ?, ?, ?)",
                (root_id, d_key, d_key.rpartition("/")[0], rel_dir),
            )
        for rel_file, kind, digest in files:
            f_path = root_path / rel_file
            f_path.parent.mkdir(parents=True, exist_ok=True)
            if not f_path.exists():
                f_path.write_bytes(b"LAND-CEX-STUB")
            f_key = path_key(rel_file)
            cur_f = conn.execute(
                """INSERT INTO ec_watch_files(
                       root_id, key, parent, path, kind, size, mtime_ns, digest,
                       since_version, seen_digest, seen_version
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (root_id, f_key, f_key.rpartition("/")[0], rel_file, kind, 13, 1000, digest, version, digest, version),
            )
            file_ids[rel_file] = int(cur_f.lastrowid)
    return root_id, file_ids


def test_schema_v16_idempotent_and_not_in_sync_tables(tmp_path: Path) -> None:
    db_path = tmp_path / "legacy_v16.db"
    # Pre-create a minimal v16 database without the 4 Item 15 local tables.
    conn = sqlite3.connect(db_path)
    conn.execute("PRAGMA user_version=16")
    conn.commit()
    conn.close()

    db = Database(db_path)
    try:
        assert SCHEMA_VERSION == 16
        assert db.query_one("PRAGMA user_version")[0] == 16
        tables = {
            r["name"]
            for r in db.query_all("SELECT name FROM sqlite_master WHERE type='table'")
        }
        expected = {
            "ec_cell_annotations",
            "ec_custom_groups",
            "ec_group_members",
            "ec_group_prefs",
        }
        assert expected <= tables
        assert not (expected & set(SYNC_TABLES))
        indexes = {
            r["name"]
            for r in db.query_all("SELECT name FROM sqlite_master WHERE type='index'")
        }
        assert {
            "idx_ec_ann_rel",
            "idx_ec_ann_excluded",
            "idx_ec_custom_groups_root",
            "idx_ec_group_members_group",
            "idx_ec_group_members_rel",
        } <= indexes
    finally:
        db.close()

    # Re-opening must be strictly idempotent.
    db2 = Database(db_path)
    try:
        assert db2.query_one("PRAGMA user_version")[0] == 16
    finally:
        db2.close()


def test_three_tier_matching_chain(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    try:
        root_dir = tmp_path / "lab"
        d1_old, d1_new = _d("1"), _d("2")
        d2_old, d2_new = _d("3"), _d("4")
        d3_old, d3_new = _d("5"), _d("6")
        d_unmatched = _d("7")

        root_id, file_ids = _seed_root(
            engine,
            root_dir,
            dirs=["groupA", "groupB"],
            files=[
                ("groupA/exact.cex", "cex", d1_old),
                ("groupA/appended.cex", "cex", d2_new),
                ("groupA/overwritten.cex", "cex", d3_new),
                ("groupB/plain.cex", "cex", d_unmatched),
            ],
            version=2,
        )
        # Seed history record for Tier 2 (appended.cex evolved from d2_old -> d2_new).
        with engine.db.transaction() as conn:
            conn.execute(
                """INSERT INTO ec_watch_history(file_id, root_id, key, digest, since_version, until_version)
                   VALUES (?, ?, ?, ?, 1, 2)""",
                (file_ids["groupA/appended.cex"], root_id, path_key("groupA/appended.cex"), d2_old),
            )
            # Also add an even older history entry to ensure newest wins.
            conn.execute(
                """INSERT INTO ec_watch_history(file_id, root_id, key, digest, since_version, until_version)
                   VALUES (?, ?, ?, ?, 0, 1)""",
                (file_ids["groupA/appended.cex"], root_id, path_key("groupA/appended.cex"), _d("a")),
            )

        # Annotate exact digest, old history digest, older history digest, and rel_path old digest.
        res = engine.handle(
            "ec.replicate_annotate",
            {
                "rootId": root_id,
                "items": [
                    {"digest": d1_old, "relativePath": "groupA/exact.cex", "starred": True},
                    {"digest": d2_old, "relativePath": "groupA/appended.cex", "note": "latest-hist"},
                    {"digest": _d("a"), "relativePath": "groupA/appended.cex", "note": "older-hist"},
                    {"digest": d3_old, "relativePath": "groupA/overwritten.cex", "excluded": True, "excludeReason": "漏液"},
                ],
            },
        )
        assert res["ok"] is True

        # Put d2_old in a custom group to verify Tier 2 inherits customGroupId too.
        g_res = engine.handle(
            "ec.replicate_group_save",
            {"rootId": root_id, "name": "合组A", "members": [{"digest": d2_old, "relativePath": "groupA/appended.cex"}]},
        )
        assert g_res["ok"] is True
        gid = g_res["data"]["group"]["id"]

        # Load scoped to groupA.
        meta = engine.handle("ec.replicate_meta_load", {"rootId": root_id, "scopeKey": "groupA"})
        assert meta["ok"] is True
        data = meta["data"]
        assert data["rootId"] == root_id
        assert data["rootKey"] == path_key(str(root_dir))
        resolved = data["resolvedByFileId"]

        # Tier 1: exact digest
        r_exact = resolved[str(file_ids["groupA/exact.cex"])]
        assert r_exact["matchSource"] == "digest"
        assert r_exact["matchedDigest"] == d1_old
        assert r_exact["annotation"]["starred"] is True

        # Tier 2: history evolution (picks most recent d2_old, not older _d("a"))
        r_hist = resolved[str(file_ids["groupA/appended.cex"])]
        assert r_hist["matchSource"] == "history"
        assert r_hist["matchedDigest"] == d2_old
        assert r_hist["annotation"]["note"] == "latest-hist"
        assert r_hist["customGroupId"] == gid

        # Tier 3: rel_path fallback
        r_rel = resolved[str(file_ids["groupA/overwritten.cex"])]
        assert r_rel["matchSource"] == "rel_path"
        assert r_rel["matchedDigest"] == d3_old
        assert r_rel["annotation"]["excluded"] is True
        assert r_rel["annotation"]["excludeReason"] == "漏液"

        # Outside scope file not resolved.
        assert str(file_ids["groupB/plain.cex"]) not in resolved

        # rootId=None returns global dicts with empty resolvedByFileId.
        global_meta = engine.handle("ec.replicate_meta_load", {"rootId": None})
        assert global_meta["ok"] is True
        assert global_meta["data"]["resolvedByFileId"] == {}
        assert d1_old in global_meta["data"]["annotationsByDigest"]

        # Cross-root exact digest match works seamlessly for d1_new if present in another root.
        other_root_id, other_files = _seed_root(
            engine,
            tmp_path / "other_lab",
            files=[("moved_copy.cex", "cex", d1_old)],
            active=1,
            version=1,
        )
        other_meta = engine.handle("ec.replicate_meta_load", {"rootId": other_root_id})
        assert other_meta["ok"] is True
        other_resolved = other_meta["data"]["resolvedByFileId"][str(other_files["moved_copy.cex"])]
        assert other_resolved["matchSource"] == "digest"
        assert other_resolved["annotation"]["starred"] is True
        assert d1_new not in other_meta["data"]["annotationsByDigest"]
    finally:
        engine.close()


def test_annotate_patch_restore_preserves_reason_and_validation(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    try:
        digest = _d("b")
        # 1. Exclude with reason & note
        r1 = engine.handle(
            "ec.replicate_annotate",
            {
                "items": [
                    {
                        "digest": digest.upper(),
                        "relativePath": "Dir\\Cell_1.cex",
                        "excluded": True,
                        "excludeReason": "首圈短路，充进去放不出电",
                        "note": "极片完好",
                        "canonicalRelPath": "Dir\\Cell_1.cex",
                    }
                ]
            },
        )
        assert r1["ok"] is True
        ann = r1["data"]["updated"][0]
        assert ann["digest"] == digest
        assert ann["excluded"] is True
        assert ann["excludeReason"] == "首圈短路，充进去放不出电"
        assert ann["note"] == "极片完好"
        assert ann["lastRelPath"] == "Dir/Cell_1.cex"
        assert ann["lastFileName"] == "Cell_1.cex"
        assert ann["canonicalRelPath"] == path_key("Dir/Cell_1.cex")
        assert len(ann["excludeHistory"]) == 1
        assert ann["excludeHistory"][0]["action"] == "exclude"

        # 2. Patch only starred (must keep excluded, reason, note)
        r2 = engine.handle(
            "ec.replicate_annotate",
            {"items": [{"digest": digest, "starred": True}]},
        )
        assert r2["ok"] is True
        ann2 = r2["data"]["updated"][0]
        assert ann2["starred"] is True
        assert ann2["starredAt"] is not None
        assert ann2["excluded"] is True
        assert ann2["excludeReason"] == "首圈短路，充进去放不出电"
        assert ann2["note"] == "极片完好"

        # 3. Restore (excluded=False) MUST preserve excludeReason & append history
        r3 = engine.handle(
            "ec.replicate_annotate",
            {"items": [{"digest": digest, "excluded": False, "excludeReason": ""}]},
        )
        assert r3["ok"] is True
        ann3 = r3["data"]["updated"][0]
        assert ann3["excluded"] is False
        assert ann3["excludeReason"] == "首圈短路，充进去放不出电"
        assert ann3["restoredAt"] is not None
        assert [h["action"] for h in ann3["excludeHistory"]] == ["exclude", "restore"]
        assert ann3["excludeHistory"][1]["reason"] == "首圈短路，充进去放不出电"

        # 4. Validation errors
        bad_digest = engine.handle("ec.replicate_annotate", {"items": [{"digest": "not-a-sha"}]})
        assert bad_digest["ok"] is False
        assert "指纹" in bad_digest["error"]

        too_long = engine.handle(
            "ec.replicate_annotate",
            {"items": [{"digest": digest, "note": "x" * 1001}]},
        )
        assert too_long["ok"] is False
        assert "1000" in too_long["error"]

        too_many = engine.handle(
            "ec.replicate_annotate",
            {"items": [{"digest": digest} for _ in range(501)]},
        )
        assert too_many["ok"] is False
        assert "500" in too_many["error"]

        bad_root = engine.handle("ec.replicate_meta_load", {"rootId": 9999})
        assert bad_root["ok"] is False
        assert "跟踪文件夹不存在" in bad_root["error"]
    finally:
        engine.close()


def test_rename_file_and_folder_sync_annotations_and_prefs(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    try:
        root_dir = tmp_path / "data_root"
        digest = _d("c")
        root_id, _ = _seed_root(
            engine,
            root_dir,
            dirs=["Batch1", "Batch1/Sub"],
            files=[("Batch1/Sub/cell_a.cex", "cex", digest)],
            active=1,
            version=1,
        )

        # Save annotation with canonicalRelPath + custom group membership + folder group pref.
        assert engine.handle(
            "ec.replicate_annotate",
            {
                "rootId": root_id,
                "items": [
                    {
                        "digest": digest,
                        "relativePath": "Batch1/Sub/cell_a.cex",
                        "canonicalRelPath": "Batch1/Sub/cell_a.cex",
                        "note": "keep me",
                    }
                ],
            },
        )["ok"]
        assert engine.handle(
            "ec.replicate_group_save",
            {
                "rootId": root_id,
                "name": "G1",
                "members": [{"digest": digest, "relativePath": "Batch1/Sub/cell_a.cex"}],
            },
        )["ok"]
        assert engine.handle(
            "ec.replicate_group_rep",
            {
                "groupKey": "folder:Batch1/Sub",
                "repDigest": digest,
                "note": "默认目录代表样",
            },
        )["ok"]

        # 1) Rename file inside folder.
        rn_file = engine.folder_watch.rename(root_id, path_key("Batch1/Sub/cell_a.cex"), "cell_b.cex")
        assert rn_file["newName"] == "cell_b.cex"
        ann = engine.db.query_one("SELECT * FROM ec_cell_annotations WHERE digest = ?", (digest,))
        assert ann["last_rel_path"] == "Batch1/Sub/cell_b.cex"
        assert ann["last_rel_key"] == path_key("Batch1/Sub/cell_b.cex")
        assert ann["last_file_name"] == "cell_b.cex"
        assert ann["canonical_rel_key"] == path_key("Batch1/Sub/cell_b.cex")
        mem = engine.db.query_one("SELECT * FROM ec_group_members WHERE digest = ?", (digest,))
        assert mem["last_rel_path"] == "Batch1/Sub/cell_b.cex"
        assert mem["last_rel_key"] == path_key("Batch1/Sub/cell_b.cex")

        # 2) Rename parent folder -> cascades to file paths AND nested folder group pref.
        rn_dir = engine.folder_watch.rename(root_id, path_key("Batch1"), "BatchRenamed")
        assert rn_dir["newName"] == "BatchRenamed"
        ann2 = engine.db.query_one("SELECT * FROM ec_cell_annotations WHERE digest = ?", (digest,))
        assert ann2["last_rel_path"] == "BatchRenamed/Sub/cell_b.cex"
        assert ann2["last_rel_key"] == path_key("BatchRenamed/Sub/cell_b.cex")
        assert ann2["canonical_rel_key"] == path_key("BatchRenamed/Sub/cell_b.cex")

        old_pref = engine.db.query_one(
            "SELECT * FROM ec_group_prefs WHERE group_key = ?",
            (f"folder:{path_key('Batch1/Sub')}",),
        )
        assert old_pref is None
        new_pref = engine.db.query_one(
            "SELECT * FROM ec_group_prefs WHERE group_key = ?",
            (f"folder:{path_key('BatchRenamed/Sub')}",),
        )
        assert new_pref is not None
        assert new_pref["rep_digest"] == digest
        assert new_pref["note"] == "默认目录代表样"
    finally:
        engine.close()


def test_custom_groups_crud_move_merge_revert_reset_and_rep(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    try:
        root_dir = tmp_path / "grp_root"
        d1, d2, d3 = _d("1"), _d("2"), _d("3")
        root_id, _ = _seed_root(
            engine,
            root_dir,
            files=[
                ("a.cex", "cex", d1),
                ("b.cex", "cex", d2),
                ("c.cex", "cex", d3),
            ],
        )

        # Validation checks.
        assert not engine.handle("ec.replicate_group_save", {"name": "   "})["ok"]
        assert not engine.handle("ec.replicate_group_save", {"name": "x" * 81})["ok"]
        assert not engine.handle("ec.replicate_group_save", {"name": "OK", "color": "blue"})["ok"]

        # Create Group 1 with d1, d2.
        g1_res = engine.handle(
            "ec.replicate_group_save",
            {
                "rootId": root_id,
                "name": "组一",
                "color": "#2563EB",
                "note": "初始组",
                "members": [{"digest": d1, "relativePath": "a.cex"}, {"digest": d2, "relativePath": "b.cex"}],
            },
        )
        assert g1_res["ok"] is True
        g1_id = g1_res["data"]["group"]["id"]
        assert g1_res["data"]["group"]["color"] == "#2563eb"
        assert g1_res["data"]["group"]["memberDigests"] == [d1, d2]
        assert g1_res["data"]["evictedFromGroups"] == []

        # Create Group 2 stealing d2 -> evictedFromGroups == [g1_id].
        g2_res = engine.handle(
            "ec.replicate_group_save",
            {
                "rootId": root_id,
                "name": "组二",
                "members": [{"digest": d2, "relativePath": "b.cex"}],
            },
        )
        assert g2_res["ok"] is True
        g2_id = g2_res["data"]["group"]["id"]
        assert g2_res["data"]["evictedFromGroups"] == [g1_id]

        # Rename Group 1.
        upd = engine.handle(
            "ec.replicate_group_save",
            {"id": g1_id, "name": "组一-重命名", "note": "新备注"},
        )
        assert upd["ok"] is True
        assert upd["data"]["group"]["name"] == "组一-重命名"
        assert upd["data"]["group"]["note"] == "新备注"

        # Set manual rep on Group 1, then merge Group 1 into Group 2 (which has no rep).
        rep_set = engine.handle(
            "ec.replicate_group_rep",
            {"groupKey": f"custom:{g1_id}", "repDigest": d1, "note": "主对比组"},
        )
        assert rep_set["ok"] is True
        assert rep_set["data"]["pref"]["repDigest"] == d1

        merge_res = engine.handle(
            "ec.replicate_group_delete",
            {"id": g1_id, "mode": "merge", "targetGroupId": g2_id},
        )
        assert merge_res["ok"] is True
        assert merge_res["data"] == {"deletedId": g1_id, "movedCount": 1, "targetGroupId": g2_id}

        meta_after_merge = engine.handle("ec.replicate_meta_load", {"rootId": root_id})["data"]
        assert len(meta_after_merge["groups"]) == 1
        assert meta_after_merge["groups"][0]["id"] == g2_id
        assert meta_after_merge["groups"][0]["memberDigests"] == [d1, d2]
        assert f"custom:{g1_id}" not in meta_after_merge["groupPrefs"]
        assert meta_after_merge["groupPrefs"][f"custom:{g2_id}"]["repDigest"] == d1

        # Clear manual rep override while preserving note.
        engine.handle("ec.replicate_group_rep", {"groupKey": f"custom:{g2_id}", "note": "保留备注"})
        clr = engine.handle("ec.replicate_group_rep", {"groupKey": f"custom:{g2_id}", "repDigest": None})
        assert clr["ok"] is True
        assert clr["data"]["pref"]["repDigest"] is None
        assert clr["data"]["pref"]["note"] == "保留备注"

        # Assign d3 into Group 2, then remove d1 back to default folder.
        assert engine.handle(
            "ec.replicate_group_assign",
            {"rootId": root_id, "groupId": g2_id, "members": [{"digest": d3, "relativePath": "c.cex"}]},
        )["ok"]
        rem = engine.handle(
            "ec.replicate_group_assign",
            {"rootId": root_id, "groupId": None, "members": [{"digest": d1}]},
        )
        assert rem["ok"] is True
        assert rem["data"]["affectedDigests"] == [d1]

        # Delete Group 2 with mode="revert".
        g3_id = engine.handle(
            "ec.replicate_group_save",
            {"rootId": root_id, "name": "组三", "members": [{"digest": d1}]},
        )["data"]["group"]["id"]
        rev = engine.handle("ec.replicate_group_delete", {"id": g2_id, "mode": "revert"})
        assert rev["ok"] is True
        assert rev["data"] == {"deletedId": g2_id, "movedCount": 2, "targetGroupId": None}

        # resetAll with pruneEmptyGroups=True removes remaining membership and empty group g3.
        rst = engine.handle(
            "ec.replicate_group_assign",
            {"rootId": root_id, "resetAll": True, "pruneEmptyGroups": True},
        )
        assert rst["ok"] is True
        assert rst["data"]["affectedDigests"] == [d1]
        assert rst["data"]["prunedGroupIds"] == [g3_id]
        assert engine.handle("ec.replicate_meta_load", {"rootId": root_id})["data"]["groups"] == []
    finally:
        engine.close()


def test_export_xlsx_and_csv_atomic_with_formula_guard(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    try:
        summary_sheet = {
            "columns": ["配方组名", "有效样本数 n", "首放比容量均值 (mAh/g)", "备注"],
            "rows": [
                ["=SUM(A1)", 3, 185.4, "  +1+2"],
                ["-1@evil", 1, float("nan"), "@cmd|' /C calc'!A0"],
            ],
        }
        detail_sheet = {
            "columns": ["文件名", "剔除理由"],
            "rows": [
                ["a.cex", "=HYPERLINK(\"http://evil\")"],
            ],
        }
        meta_sheet = {
            "columns": ["指标", "值"],
            "rows": [
                ["统计口径", "sample SD (ddof=1)"],
            ],
        }

        # 1) XLSX with 3 sheets.
        xlsx_path = tmp_path / "out" / "report.xlsx"
        res_x = engine.handle(
            "ec.replicate_export",
            {
                "format": "xlsx",
                "path": str(xlsx_path),
                "overwrite": True,
                "summarySheet": summary_sheet,
                "detailSheet": detail_sheet,
                "metaSheet": meta_sheet,
            },
        )
        assert res_x["ok"] is True
        assert res_x["data"] == {
            "path": str(xlsx_path),
            "extraPaths": [],
            "summaryRows": 2,
            "detailRows": 1,
        }
        wb = load_workbook(xlsx_path, read_only=True)
        try:
            assert wb.sheetnames == ["配方统计汇总", "明细与淘汰清单", "统计口径说明"]
            s1 = list(wb["配方统计汇总"].iter_rows(values_only=True))
            assert s1[1][0] == "'=SUM(A1)"
            assert s1[1][3] == "'  +1+2"
            assert s1[2][0] == "'-1@evil"
            assert s1[2][2] is None  # NaN sanitized to None
            assert s1[2][3] == "'@cmd|' /C calc'!A0"
            s2 = list(wb["明细与淘汰清单"].iter_rows(values_only=True))
            assert s2[1][1].startswith("'=")
            s3 = list(wb["统计口径说明"].iter_rows(values_only=True))
            assert s3[1] == ("统计口径", "sample SD (ddof=1)")
        finally:
            wb.close()

        # 2) CSV exports two UTF-8 BOM files.
        csv_path = tmp_path / "out" / "report.csv"
        res_c = engine.handle(
            "ec.replicate_export",
            {
                "format": "csv",
                "path": str(csv_path),
                "overwrite": True,
                "summarySheet": summary_sheet,
                "detailSheet": detail_sheet,
            },
        )
        assert res_c["ok"] is True
        detail_csv = tmp_path / "out" / "report_明细与淘汰清单.csv"
        assert res_c["data"]["extraPaths"] == [str(detail_csv)]
        assert csv_path.read_bytes().startswith(b"\xef\xbb\xbf")
        assert detail_csv.read_bytes().startswith(b"\xef\xbb\xbf")
        with csv_path.open("r", encoding="utf-8-sig", newline="") as f:
            rows = list(csv.reader(f))
            assert rows[1][0] == "'=SUM(A1)"
            assert rows[1][3] == "'  +1+2"
            assert rows[2][0] == "'-1@evil"
            assert rows[2][3] == "'@cmd|' /C calc'!A0"
        with detail_csv.open("r", encoding="utf-8-sig", newline="") as f:
            drows = list(csv.reader(f))
            assert drows[1][1].startswith("'=")

        # No stray temp files left behind.
        assert list((tmp_path / "out").glob("*.tmp")) == []

        # Extension mismatch rejected.
        bad_ext = engine.handle(
            "ec.replicate_export",
            {
                "format": "xlsx",
                "path": str(tmp_path / "out" / "wrong.csv"),
                "summarySheet": summary_sheet,
                "detailSheet": detail_sheet,
            },
        )
        assert bad_ext["ok"] is False
        assert "扩展名" in bad_ext["error"]
    finally:
        engine.close()


def test_b1_annotate_inherits_history_rel_path_and_explicit_without_mutating_old(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    try:
        root_dir = tmp_path / "grow_root"
        d_hist_old, d_hist_new = _d("1"), _d("2")
        d_rel_old, d_rel_new = _d("3"), _d("4")
        d_exp_old, d_exp_new = _d("5"), _d("6")

        root_id, file_ids = _seed_root(
            engine,
            root_dir,
            files=[
                ("growing.cex", "cex", d_hist_new),
                ("overwritten.cex", "cex", d_rel_new),
                ("explicit.cex", "cex", d_exp_new),
            ],
            version=2,
        )
        with engine.db.transaction() as conn:
            conn.execute(
                """INSERT INTO ec_watch_history(file_id, root_id, key, digest, since_version, until_version)
                   VALUES (?, ?, ?, ?, 1, 2)""",
                (file_ids["growing.cex"], root_id, path_key("growing.cex"), d_hist_old),
            )

        # Annotate old digests with excluded + reason + note + canonicalRelPath + custom group.
        assert engine.handle(
            "ec.replicate_annotate",
            {
                "rootId": root_id,
                "items": [
                    {
                        "digest": d_hist_old,
                        "relativePath": "growing.cex",
                        "excluded": True,
                        "excludeReason": "漏液",
                        "note": "重要备注",
                        "canonicalRelPath": "growing.cex",
                    },
                    {
                        "digest": d_rel_old,
                        "relativePath": "overwritten.cex",
                        "excluded": True,
                        "excludeReason": "短路",
                        "note": "路径回退备注",
                    },
                    {
                        "digest": d_exp_old,
                        "relativePath": "explicit.cex",
                        "excluded": True,
                        "excludeReason": "接触不良",
                        "note": "显式继承备注",
                    },
                ],
            },
        )["ok"]
        g_res = engine.handle(
            "ec.replicate_group_save",
            {
                "rootId": root_id,
                "name": "自定义组B1",
                "members": [
                    {"digest": d_hist_old, "relativePath": "growing.cex"},
                    {"digest": d_rel_old, "relativePath": "overwritten.cex"},
                    {"digest": d_exp_old, "relativePath": "explicit.cex"},
                ],
            },
        )
        assert g_res["ok"] is True
        gid = g_res["data"]["group"]["id"]

        # Verify pre-state is Tier 2 history match.
        before = engine.handle("ec.replicate_meta_load", {"rootId": root_id})["data"]
        r_before = before["resolvedByFileId"][str(file_ids["growing.cex"])]
        assert r_before["matchSource"] == "history"
        assert r_before["annotation"]["excluded"] is True
        assert r_before["annotation"]["excludeReason"] == "漏液"
        assert r_before["annotation"]["note"] == "重要备注"
        assert r_before["customGroupId"] == gid

        # 1) Tier 2 history: patch ONLY starred=True on new digest (no inheritFromDigest).
        p1 = engine.handle(
            "ec.replicate_annotate",
            {"rootId": root_id, "items": [{"digest": d_hist_new, "relativePath": "growing.cex", "starred": True}]},
        )
        assert p1["ok"] is True

        # 2) Tier 3 rel_path: patch ONLY starred=True on new digest (no inheritFromDigest).
        p2 = engine.handle(
            "ec.replicate_annotate",
            {"rootId": root_id, "items": [{"digest": d_rel_new, "relativePath": "overwritten.cex", "starred": True}]},
        )
        assert p2["ok"] is True

        # 3) Explicit inheritFromDigest while restoring excluded=False (must keep reason & append restore history).
        p3 = engine.handle(
            "ec.replicate_annotate",
            {
                "rootId": root_id,
                "items": [
                    {
                        "digest": d_exp_new,
                        "inheritFromDigest": d_exp_old,
                        "relativePath": "explicit.cex",
                        "excluded": False,
                    }
                ],
            },
        )
        assert p3["ok"] is True

        after = engine.handle("ec.replicate_meta_load", {"rootId": root_id})["data"]

        # Tier 2 inherited result now hits Tier 1 with every single field preserved.
        r_hist_after = after["resolvedByFileId"][str(file_ids["growing.cex"])]
        assert r_hist_after["matchSource"] == "digest"
        assert r_hist_after["annotation"]["starred"] is True
        assert r_hist_after["annotation"]["excluded"] is True
        assert r_hist_after["annotation"]["excludeReason"] == "漏液"
        assert r_hist_after["annotation"]["note"] == "重要备注"
        assert r_hist_after["annotation"]["canonicalRelPath"] == path_key("growing.cex")
        assert [h["action"] for h in r_hist_after["annotation"]["excludeHistory"]] == ["exclude"]
        assert r_hist_after["customGroupId"] == gid

        # Tier 3 inherited result preserves excluded/reason/note/customGroupId.
        r_rel_after = after["resolvedByFileId"][str(file_ids["overwritten.cex"])]
        assert r_rel_after["matchSource"] == "digest"
        assert r_rel_after["annotation"]["starred"] is True
        assert r_rel_after["annotation"]["excluded"] is True
        assert r_rel_after["annotation"]["excludeReason"] == "短路"
        assert r_rel_after["annotation"]["note"] == "路径回退备注"
        assert r_rel_after["customGroupId"] == gid

        # Explicit inheritFromDigest + restore preserves reason, history, note, and customGroupId.
        r_exp_after = after["resolvedByFileId"][str(file_ids["explicit.cex"])]
        assert r_exp_after["matchSource"] == "digest"
        assert r_exp_after["annotation"]["excluded"] is False
        assert r_exp_after["annotation"]["excludeReason"] == "接触不良"
        assert r_exp_after["annotation"]["note"] == "显式继承备注"
        assert [h["action"] for h in r_exp_after["annotation"]["excludeHistory"]] == ["exclude", "restore"]
        assert r_exp_after["customGroupId"] == gid

        # Old digest rows MUST remain completely unchanged.
        old_hist = after["annotationsByDigest"][d_hist_old]
        assert old_hist["starred"] is False
        assert old_hist["excluded"] is True
        assert old_hist["excludeReason"] == "漏液"
        assert old_hist["note"] == "重要备注"
        old_exp = after["annotationsByDigest"][d_exp_old]
        assert old_exp["excluded"] is True
        assert [h["action"] for h in old_exp["excludeHistory"]] == ["exclude"]
        old_members = engine.db.query_all(
            "SELECT digest, group_id FROM ec_group_members WHERE digest IN (?, ?, ?)",
            (d_hist_old, d_rel_old, d_exp_old),
        )
        assert {(r["digest"], int(r["group_id"])) for r in old_members} == {
            (d_hist_old, gid),
            (d_rel_old, gid),
            (d_exp_old, gid),
        }
    finally:
        engine.close()


def test_minor2_save_group_syncs_existing_group_pref_note(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    try:
        g_res = engine.handle("ec.replicate_group_save", {"name": "同步备注组", "note": "初始组备注"})
        assert g_res["ok"] is True
        gid = g_res["data"]["group"]["id"]
        gkey = f"custom:{gid}"

        # Create a pref row with an old note and a manual repDigest.
        d1 = _d("f")
        assert engine.handle(
            "ec.replicate_group_rep",
            {"groupKey": gkey, "repDigest": d1, "note": "旧偏好备注"},
        )["ok"]

        # Update group note via save_group -> pref.note must be synchronized while keeping repDigest.
        upd = engine.handle("ec.replicate_group_save", {"id": gid, "note": "新备注已更新"})
        assert upd["ok"] is True
        assert upd["data"]["group"]["note"] == "新备注已更新"
        pref = engine.db.query_one("SELECT * FROM ec_group_prefs WHERE group_key = ?", (gkey,))
        assert pref["note"] == "新备注已更新"
        assert pref["rep_digest"] == d1

        # Clearing note via save_group must also clear pref.note.
        clr = engine.handle("ec.replicate_group_save", {"id": gid, "note": ""})
        assert clr["ok"] is True
        pref2 = engine.db.query_one("SELECT * FROM ec_group_prefs WHERE group_key = ?", (gkey,))
        assert pref2["note"] == ""
        assert pref2["rep_digest"] == d1

        # Updating only name (without note) leaves pref.note intact.
        assert engine.handle("ec.replicate_group_rep", {"groupKey": gkey, "note": "保留偏好备注"})["ok"]
        ren = engine.handle("ec.replicate_group_save", {"id": gid, "name": "改名不改备注"})
        assert ren["ok"] is True
        pref3 = engine.db.query_one("SELECT * FROM ec_group_prefs WHERE group_key = ?", (gkey,))
        assert pref3["note"] == "保留偏好备注"
    finally:
        engine.close()


def test_minor3_csv_export_rejects_existing_detail_file_when_no_overwrite(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    try:
        out_dir = tmp_path / "csv_out"
        out_dir.mkdir(parents=True, exist_ok=True)
        main_csv = out_dir / "dup_check.csv"
        detail_csv = out_dir / "dup_check_明细与淘汰清单.csv"
        detail_csv.write_text("KEEP_ORIGINAL_DETAIL", encoding="utf-8")

        summary_sheet = {"columns": ["组名"], "rows": [["G1"]]}
        detail_sheet = {"columns": ["文件名"], "rows": [["a.cex"]]}

        res = engine.handle(
            "ec.replicate_export",
            {
                "format": "csv",
                "path": str(main_csv),
                "overwrite": False,
                "summarySheet": summary_sheet,
                "detailSheet": detail_sheet,
            },
        )
        assert res["ok"] is False
        assert "附表" in res["error"]
        assert "已存在" in res["error"]
        assert detail_csv.read_text(encoding="utf-8") == "KEEP_ORIGINAL_DETAIL"
        assert not main_csv.exists()

        # With overwrite=True both files are written atomically.
        res_ok = engine.handle(
            "ec.replicate_export",
            {
                "format": "csv",
                "path": str(main_csv),
                "overwrite": True,
                "summarySheet": summary_sheet,
                "detailSheet": detail_sheet,
            },
        )
        assert res_ok["ok"] is True
        assert main_csv.exists()
        assert "a.cex" in detail_csv.read_text(encoding="utf-8-sig")
    finally:
        engine.close()
