"""Comprehensive unit tests for Item 17 Sample Hub (HubStore + 18 hub.* commands)."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from uuid import uuid4

import pytest

from xrd_engine.api.commands import Engine
from xrd_engine.database.db import ALLOWED_TABLES, SCHEMA_VERSION, SYNC_TABLES, Database
from xrd_engine.electrochem.ec_replicates import _norm_group_key
from xrd_engine.electrochem.folder_scan import path_key
from xrd_engine.electrochem.folder_watch import FolderWatch, FolderWatchError
from xrd_engine.electrochem.hub_store import (
    LEGACY_SCHEME_NAME,
    clean_stem_for_cluster,
    detect_snapshot_duplicates,
)


def _d(tag: str) -> str:
    """Build a valid 64-char lowercase hex SHA-256 digest."""
    base = tag.lower().encode("utf-8").hex()
    return (base * ((64 // len(base)) + 1))[:64]


def _seed_dataset(engine: Engine, *, project: str = "P1", sample: str = "S1", name: str = "d1.xy") -> int:
    with engine.db.transaction() as conn:
        row_p = conn.execute("SELECT id FROM projects WHERE name = ? AND deleted_at IS NULL", (project,)).fetchone()
        if row_p is None:
            pid = int(conn.execute("INSERT INTO projects(name) VALUES (?)", (project,)).lastrowid)
        else:
            pid = int(row_p["id"])
        row_s = conn.execute(
            "SELECT id FROM samples WHERE project_id = ? AND name = ? AND deleted_at IS NULL",
            (pid, sample),
        ).fetchone()
        if row_s is None:
            sid = int(conn.execute("INSERT INTO samples(project_id, name) VALUES (?, ?)", (pid, sample)).lastrowid)
        else:
            sid = int(row_s["id"])
        did = int(
            conn.execute(
                """INSERT INTO datasets(sample_id, name, original_filename, stored_path, file_hash, point_count)
                   VALUES (?, ?, ?, ?, ?, 1000)""",
                (sid, name, name, f"raw/{name}", uuid4().hex),
            ).lastrowid
        )
    return did


def _seed_root(
    engine: Engine,
    root_path: Path,
    *,
    files: list[tuple[str, str, str, int, int]] = (),
    version: int = 1,
) -> tuple[int, dict[str, int]]:
    """files: (rel_path, kind, digest, size, mtime_ns)."""
    root_path.mkdir(parents=True, exist_ok=True)
    r_key = path_key(str(root_path))
    fids: dict[str, int] = {}
    with engine.db.transaction() as conn:
        conn.execute("UPDATE ec_watch_roots SET active = 0 WHERE active = 1")
        root_id = int(
            conn.execute(
                "INSERT INTO ec_watch_roots(path_key, path, active, version, seen_revision) VALUES (?, ?, 1, ?, 1)",
                (r_key, str(root_path), version),
            ).lastrowid
        )
        for rel, kind, digest, size, mtime_ns in files:
            fp = root_path / rel
            fp.parent.mkdir(parents=True, exist_ok=True)
            if not fp.exists():
                fp.write_bytes(b"stub")
            rk = path_key(rel)
            fid = int(
                conn.execute(
                    """INSERT INTO ec_watch_files(
                           root_id, key, parent, path, kind, size, mtime_ns, digest,
                           since_version, seen_digest, seen_version
                       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (root_id, rk, rk.rpartition("/")[0], rel, kind, size, mtime_ns, digest, version, digest, version),
                ).lastrowid
            )
            fids[rel] = fid
    return root_id, fids


def test_hub_schema_v16_idempotent_and_isolated(tmp_path: Path) -> None:
    db_path = tmp_path / "legacy_v16.db"
    conn = sqlite3.connect(db_path)
    conn.execute("PRAGMA user_version=16")
    conn.commit()
    conn.close()

    hub_tables = {
        "hub_schemes",
        "hub_samples",
        "hub_scheme_sample_refs",
        "hub_xrd_links",
        "hub_ec_links",
        "hub_inbox_ignores",
    }
    hub_indexes = {
        "idx_hub_schemes_sort",
        "idx_hub_samples_scheme",
        "idx_hub_refs_sample",
        "idx_hub_xrd_primary",
        "idx_hub_xrd_dataset",
        "idx_hub_ec_sample",
        "idx_hub_ec_rel",
        "idx_hub_ignores_kind",
        "idx_hub_ignores_rel",
        "idx_hub_ignores_digest",
    }

    for _ in range(2):
        db = Database(db_path)
        try:
            assert SCHEMA_VERSION == 16
            assert db.query_one("PRAGMA user_version")[0] == 16
            tables = {r["name"] for r in db.query_all("SELECT name FROM sqlite_master WHERE type='table'")}
            indexes = {r["name"] for r in db.query_all("SELECT name FROM sqlite_master WHERE type='index'")}
            assert hub_tables <= tables
            assert hub_indexes <= indexes
            assert not (hub_tables & set(SYNC_TABLES))
            assert not (hub_tables & set(ALLOWED_TABLES))
        finally:
            db.close()


def test_norm_group_key_allows_hub_prefix() -> None:
    assert _norm_group_key("hub:1") == "hub:1"
    assert _norm_group_key("hub:42") == "hub:42"
    assert _norm_group_key("custom:7") == "custom:7"
    assert _norm_group_key("folder:A/B") == "folder:a/b"
    for bad in ("hub:0", "hub:-1", "hub:abc", "hub:", "hub:01"):
        with pytest.raises(FolderWatchError):
            _norm_group_key(bad)


def test_schemes_samples_refs_crud_move_and_cascade(tmp_path: Path) -> None:
    eng = Engine(tmp_path / "data")
    try:
        # Schemes create & reorder
        r1 = eng.handle("hub.scheme_save", {"name": "AlMg筛选", "color": "#1A2B3C", "note": "首轮"})
        r2 = eng.handle("hub.scheme_save", {"name": "Nb掺杂"})
        assert r1["ok"] and r2["ok"]
        s1_id = r1["data"]["scheme"]["id"]
        s2_id = r2["data"]["scheme"]["id"]
        assert r1["data"]["scheme"]["color"] == "#1a2b3c"

        reord = eng.handle("hub.scheme_reorder", {"schemeIds": [s2_id, s1_id]})
        assert reord["ok"]

        # Samples create
        sp_a = eng.handle("hub.sample_save", {"schemeId": s1_id, "name": "Blank", "formula": "NCM90", "processNote": "750C"})
        sp_b = eng.handle("hub.sample_save", {"schemeId": s2_id, "name": "Nb-1"})
        assert sp_a["ok"] and sp_b["ok"]
        a_id = sp_a["data"]["sample"]["id"]
        b_id = sp_b["data"]["sample"]["id"]

        # Attach group pref for sample A
        assert eng.handle("ec.replicate_group_rep", {"groupKey": f"hub:{a_id}", "repDigest": _d("a1")})["ok"]

        # Self-reference forbidden
        bad_ref = eng.handle("hub.ref_set", {"schemeId": s1_id, "sampleId": a_id, "active": True})
        assert not bad_ref["ok"]

        # Cross-scheme reference allowed
        ok_ref = eng.handle("hub.ref_set", {"schemeId": s2_id, "sampleId": a_id, "active": True, "refLabel": "空白对照"})
        assert ok_ref["ok"]
        assert len(ok_ref["data"]["refs"]) == 1
        assert ok_ref["data"]["refs"][0]["refLabel"] == "空白对照"

        # Moving sample A into scheme 2 automatically clears self-ref in scheme 2
        mv = eng.handle("hub.sample_move", {"id": a_id, "targetSchemeId": s2_id})
        assert mv["ok"]
        assert mv["data"]["sample"]["schemeId"] == s2_id
        loaded = eng.handle("hub.load", {})["data"]
        assert [s["id"] for s in loaded["schemes"]] == [s2_id, s1_id]
        assert loaded["refs"] == []

        # Deleting sample B cleans up nothing outside hub; deleting scheme 2 cascades samples + ec_group_prefs
        assert eng.handle("hub.sample_delete", {"id": b_id})["ok"]
        del_s2 = eng.handle("hub.scheme_delete", {"id": s2_id})
        assert del_s2["ok"]
        assert del_s2["data"]["deletedSamples"] == 1
        assert eng.db.query_one("SELECT 1 FROM ec_group_prefs WHERE group_key = ?", (f"hub:{a_id}",)) is None
    finally:
        eng.close()


def test_xrd_links_multiple_primary_and_auto_unignore(tmp_path: Path) -> None:
    eng = Engine(tmp_path / "data")
    try:
        sc_id = eng.handle("hub.scheme_save", {"name": "S"})["data"]["scheme"]["id"]
        sp1 = eng.handle("hub.sample_save", {"schemeId": sc_id, "name": "A"})["data"]["sample"]["id"]
        sp2 = eng.handle("hub.sample_save", {"schemeId": sc_id, "name": "B"})["data"]["sample"]["id"]
        d1 = _seed_dataset(eng, name="scan1.xy")
        d2 = _seed_dataset(eng, name="scan2.xy")
        d3 = _seed_dataset(eng, name="deleted.xy")

        # Ignore d1 first; linking must auto-unignore it.
        ign = eng.handle("hub.inbox_ignore", {"items": [{"itemKind": "xrd", "datasetId": d1, "reasonCode": "manual"}]})
        assert ign["ok"] and len(ign["data"]["ignored"]) == 1

        lnk = eng.handle("hub.xrd_link", {"sampleId": sp1, "datasetIds": [d1], "role": "as_prepared", "setPrimary": True})
        assert lnk["ok"] and lnk["data"]["links"][0]["isPrimary"] is True
        loaded = eng.handle("hub.load", {})["data"]
        assert loaded["ignores"] == []

        # Link d2 to sp1 and promote to primary -> d1 demoted atomically.
        lnk2 = eng.handle("hub.xrd_link", {"sampleId": sp1, "datasetIds": [d2], "role": "retest"})
        assert lnk2["ok"]
        d2_link_id = lnk2["data"]["links"][0]["id"]
        upd = eng.handle("hub.xrd_update", {"id": d2_link_id, "isPrimary": True, "note": "主谱"})
        assert upd["ok"] and upd["data"]["link"]["isPrimary"] is True
        primaries = [xl for xl in eng.handle("hub.load", {})["data"]["xrdLinks"] if xl["sampleId"] == sp1 and xl["isPrimary"]]
        assert len(primaries) == 1 and primaries[0]["datasetId"] == d2

        # Same XRD dataset can be reused across multiple samples.
        assert eng.handle("hub.xrd_link", {"sampleId": sp2, "datasetIds": [d1], "role": "other"})["ok"]
        tags = eng.handle("hub.load", {})["data"]["xrdTagsByDatasetId"]
        assert len(tags[str(d1)]) == 2

        # Ignore protection: linked dataset must be skipped.
        ign2 = eng.handle("hub.inbox_ignore", {"items": [{"itemKind": "xrd", "datasetId": d1}]})
        assert ign2["data"]["ignored"] == []
        assert ign2["data"]["skippedLinked"] == [f"xrd:{d1}"]

        # Soft-deleted dataset is filtered out on hub.load.
        assert eng.handle("hub.xrd_link", {"sampleId": sp1, "datasetIds": [d3]})["ok"]
        with eng.db.transaction() as conn:
            conn.execute("UPDATE datasets SET deleted_at = datetime('now') WHERE id = ?", (d3,))
        ds_ids = {xl["datasetId"] for xl in eng.handle("hub.load", {})["data"]["xrdLinks"]}
        assert d3 not in ds_ids

        # Unlink keeps dataset intact.
        assert eng.handle("hub.xrd_unlink", {"sampleId": sp2, "datasetId": d1})["data"]["removed"] is True
        assert eng.db.query_one("SELECT id FROM datasets WHERE id = ?", (d1,)) is not None
    finally:
        eng.close()


def test_ec_link_uniqueness_three_tier_and_rename_sync(tmp_path: Path) -> None:
    eng = Engine(tmp_path / "data")
    try:
        root_dir = tmp_path / "lab"
        d_exact = _d("a")
        d_hist_old = _d("b")
        d_hist_new = _d("c")
        d_rel_old = _d("d")
        d_rel_new = _d("e")
        d_ign = _d("f")

        root_id, fids = _seed_root(
            eng,
            root_dir,
            files=[
                ("batch1/exact.cex", "cex", d_exact, 100, 1000),
                ("batch1/growing.cex", "cex", d_hist_new, 200, 2000),
                ("batch1/replaced.cex", "cex", d_rel_new, 150, 1500),
                ("batch1/ignored.cex", "cex", d_ign, 120, 1200),
            ],
            version=2,
        )
        # Seed history chain for growing.cex: old digest -> new digest.
        with eng.db.transaction() as conn:
            conn.execute(
                """INSERT INTO ec_watch_history(file_id, root_id, key, digest, since_version, until_version)
                   VALUES (?, ?, ?, ?, 1, 2)""",
                (fids["batch1/growing.cex"], root_id, path_key("batch1/growing.cex"), d_hist_old),
            )

        sc_id = eng.handle("hub.scheme_save", {"name": "S1"})["data"]["scheme"]["id"]
        sp1 = eng.handle("hub.sample_save", {"schemeId": sc_id, "name": "S-1"})["data"]["sample"]["id"]
        sp2 = eng.handle("hub.sample_save", {"schemeId": sc_id, "name": "S-2"})["data"]["sample"]["id"]

        # Link exact, history-old, and rel-old to sp1.
        res = eng.handle(
            "hub.ec_link",
            {
                "sampleId": sp1,
                "rootId": root_id,
                "items": [
                    {"digest": d_exact, "kind": "cex", "relativePath": "batch1/exact.cex", "summary": {"v": 1, "channel": "001"}},
                    {"digest": d_hist_old, "kind": "cex", "relativePath": "batch1/growing.cex"},
                    {"digest": d_rel_old, "kind": "cex", "relativePath": "batch1/replaced.cex"},
                ],
            },
        )
        assert res["ok"] and res["data"]["evictedFromSamples"] == []

        # Ignore d_ign (and verify linked d_exact is skipped).
        ign = eng.handle(
            "hub.inbox_ignore",
            {
                "rootId": root_id,
                "items": [
                    {"itemKind": "ec", "digest": d_exact},
                    {"itemKind": "ec", "digest": d_ign, "relativePath": "batch1/ignored.cex", "reasonCode": "manual"},
                ],
            },
        )
        assert ign["data"]["skippedLinked"] == [f"ec:{d_exact}"]
        assert len(ign["data"]["ignored"]) == 1

        # Verify 3-tier resolution on hub.load!
        loaded = eng.handle("hub.load", {"rootId": root_id})["data"]
        resolved = loaded["resolvedEcByFileId"]
        assert resolved[str(fids["batch1/exact.cex"])]["matchSource"] == "digest"
        assert resolved[str(fids["batch1/growing.cex"])]["matchSource"] == "history"
        assert resolved[str(fids["batch1/growing.cex"])]["sampleId"] == sp1
        assert resolved[str(fids["batch1/replaced.cex"])]["matchSource"] == "rel_path"
        assert resolved[str(fids["batch1/replaced.cex"])]["sampleId"] == sp1
        assert resolved[str(fids["batch1/ignored.cex"])]["ignored"] is True

        # Re-link d_exact to sp2 -> evictedFromSamples == [sp1], preserves summary snapshot!
        mv = eng.handle("hub.ec_link", {"sampleId": sp2, "rootId": root_id, "items": [{"digest": d_exact, "kind": "cex", "role": "cycling"}]})
        assert mv["ok"]
        assert mv["data"]["evictedFromSamples"] == [sp1]
        assert mv["data"]["links"][0]["summary"]["channel"] == "001"
        assert mv["data"]["links"][0]["role"] == "cycling"

        # Test ec_update
        upd = eng.handle("hub.ec_update", {"digest": d_exact, "isPrimary": True, "note": "主循环"})
        assert upd["ok"] and upd["data"]["link"]["isPrimary"] is True and upd["data"]["link"]["note"] == "主循环"

        # Test FolderWatch._sync_renamed_paths updates both hub_ec_links and hub_inbox_ignores.
        old_exact = str(root_dir / "batch1/exact.cex")
        new_exact = str(root_dir / "batch2/exact_renamed.cex")
        old_ign = str(root_dir / "batch1/ignored.cex")
        new_ign = str(root_dir / "batch2/ignored_renamed.cex")
        with eng.db.transaction() as conn:
            FolderWatch._sync_renamed_paths(conn, [(old_exact, new_exact), (old_ign, new_ign)], root_path=root_dir)
        link_row = eng.db.query_one("SELECT last_rel_path, last_file_name FROM hub_ec_links WHERE digest = ?", (d_exact,))
        ign_row = eng.db.query_one("SELECT last_rel_path, last_file_name FROM hub_inbox_ignores WHERE item_key = ?", (f"ec:{d_ign}",))
        assert link_row["last_rel_path"] == "batch2/exact_renamed.cex"
        assert link_row["last_file_name"] == "exact_renamed.cex"
        assert ign_row["last_rel_path"] == "batch2/ignored_renamed.cex"
        assert ign_row["last_file_name"] == "ignored_renamed.cex"

        # Test inbox_restore & unlinked_count
        assert eng.handle("hub.inbox_restore", {"itemKeys": [f"ec:{d_ign}"]})["data"]["restored"] == [f"ec:{d_ign}"]
        cnt = eng.handle("hub.unlinked_count", {"rootId": root_id})["data"]
        assert cnt["totalPendingEcCount"] == 1
        assert cnt["validPendingEcCount"] == 1
        assert cnt["ignoredEcCount"] == 0
    finally:
        eng.close()


def test_legacy_custom_groups_one_shot_idempotent_migration(tmp_path: Path) -> None:
    eng = Engine(tmp_path / "data")
    try:
        d1 = _d("1")
        with eng.db.transaction() as conn:
            gid = int(
                conn.execute(
                    "INSERT INTO ec_custom_groups(uuid, origin_root_key, name, color, note, sort_order) VALUES (?, 'root', 'OldGrp', '#ff0000', 'legacy note', 2)",
                    (str(uuid4()),),
                ).lastrowid
            )
            conn.execute(
                "INSERT INTO ec_group_members(digest, group_id, last_root_key, last_rel_key, last_rel_path) VALUES (?, ?, 'rk', 'dir/a.cex', 'dir/a.cex')",
                (d1, gid),
            )
            conn.execute(
                "INSERT INTO ec_group_prefs(group_key, rep_digest, note) VALUES (?, ?, 'pref note')",
                (f"custom:{gid}", d1),
            )

        first = eng.handle("hub.load", {})["data"]
        assert first["migratedLegacyGroupCount"] == 1
        assert any(s["name"] == LEGACY_SCHEME_NAME for s in first["schemes"])
        assert len(first["samples"]) == 1
        new_sid = first["samples"][0]["id"]
        assert first["samples"][0]["name"] == "OldGrp"
        assert first["samples"][0]["processNote"] == "legacy note"
        assert len(first["ecLinks"]) == 1
        assert first["ecLinks"][0]["sampleId"] == new_sid
        pref = eng.db.query_one("SELECT rep_digest, note FROM ec_group_prefs WHERE group_key = ?", (f"hub:{new_sid}",))
        assert pref is not None and pref["rep_digest"] == d1 and pref["note"] == "pref note"

        # Second call must be strictly idempotent.
        second = eng.handle("hub.load", {})["data"]
        assert second["migratedLegacyGroupCount"] == 0
        assert len(second["samples"]) == 1
    finally:
        eng.close()


def test_cluster_cleaning_conflict_hint_and_snapshot_duplicates(tmp_path: Path) -> None:
    assert clean_stem_for_cluster("垃圾性能Nb-1-250-770_033_5.cex") == "Nb-1-250-770"
    assert clean_stem_for_cluster("Nb-1-1.20Li-循环１Ｃ_006_2.cex.cex") == "Nb-1-1.20Li"
    assert clean_stem_for_cluster("过冲X+AM10-10(稳50)_Edit.cex") == "AM10-10"

    # Snapshot duplicate detection: keeper priority & CMOS clock collision guard.
    items = [
        {
            "itemKey": f"ec:{_d('11')}",
            "digest": _d("11"),
            "fileName": "cell_033_1.cex.cex",
            "folderPath": "B33",
            "state": "pending",
            "mtimeNs": 1000,
            "summary": {"channel": "033", "startTime": "2012-03-04 05:06:07", "plannedSummary": "0.1C×3 → 1C×400", "programType": "cycling", "healthFlag": "ok", "totalCycles": 11, "massMg": 1.8},
        },
        {
            "itemKey": f"ec:{_d('22')}",
            "digest": _d("22"),
            "fileName": "cell_033_1.cex",
            "folderPath": "New11.22",
            "state": "pending",
            "mtimeNs": 2000,
            "summary": {"channel": "033", "startTime": "2012-03-04 05:06:07", "plannedSummary": "0.1C×3 → 1C×400", "programType": "cycling", "healthFlag": "ok", "totalCycles": 204, "massMg": 1.44},
        },
        # Different plannedSummary on same reset CMOS timestamp -> NOT grouped as duplicate!
        {
            "itemKey": f"ec:{_d('33')}",
            "digest": _d("33"),
            "fileName": "other_gitt_033_1.cex",
            "folderPath": "B33",
            "state": "pending",
            "mtimeNs": 3000,
            "summary": {"channel": "033", "startTime": "2012-03-04 05:06:07", "plannedSummary": "GITT 600s", "programType": "gitt", "healthFlag": "ok", "totalCycles": 5, "massMg": 1.5},
        },
    ]
    dups = detect_snapshot_duplicates(items)
    assert dups == [f"ec:{_d('11')}"]
    assert items[1]["snapshotRole"] == "keeper"
    assert items[0]["snapshotRole"] == "duplicate"
    assert items[0]["snapshotKeeperDigest"] == _d("22")
    assert any(".cex.cex" in r for r in items[0]["snapshotReasons"])
    assert any("质量修正" in r for r in items[0]["snapshotReasons"])
    assert items[2]["snapshotRole"] is None

    # End-to-end inbox_load conflict hint & cross-folder snapshot cluster merge.
    eng = Engine(tmp_path / "data")
    try:
        root_dir = tmp_path / "lab"
        d_a = _d("aa")
        d_b = _d("bb")
        root_id, _ = _seed_root(
            eng,
            root_dir,
            files=[
                ("1.20Li/Nb-1-1.10Li_003_1.cex", "cex", d_a, 100, 1000),
                ("1.20Li/Nb-1-1.10Li_003_1.cex.cex", "cex", d_b, 90, 900),
            ],
        )
        # Put Tier 1 entries into memory cache (zero DLL calls).
        tier1_a = {
            "v": 1, "counts": {"cycles": 10, "steps": 0, "records": 0}, "massMg": 1.5,
            "sessionInfo": {"channel": "003", "startTime": "2025-10-01 10:00:00"},
            "plannedProcedures": [], "testEvents": [], "lightSteps": [],
            "cycles": {
                "count": 10, "qCharge": [0.25] * 10, "qDischarge": [0.22] * 10,
                "sqCharge": [166.7] * 10, "sqDischarge": [146.7] * 10, "efficiency": [88.0] * 10,
                "eCharge": [1.0] * 10, "eDischarge": [0.8] * 10, "chargeTime": [100] * 10, "dischargeTime": [100] * 10,
                "chargeEndV": [4.3] * 10, "dischargeEndV": [2.7] * 10,
                "stepSpans": [[0, 0]] * 10, "disStepSpans": [[0, 0]] * 10,
                "v50Mode": "all", "v50": [3.8] * 10, "v50Err": [None] * 10,
            },
        }
        tier1_b = {**tier1_a, "counts": {"cycles": 2, "steps": 0, "records": 0}, "cycles": {k: (2 if k == "count" else (v[:2] if isinstance(v, list) else v)) for k, v in tier1_a["cycles"].items()}}
        eng.cex.put_tier1(d_a, tier1_a, "cex")
        eng.cex.put_tier1(d_b, tier1_b, "cex")

        inbox = eng.handle("hub.inbox_load", {"rootId": root_id})["data"]
        assert inbox["counts"]["ecPending"] == 2
        assert inbox["prescreen"]["snapshotDupKeys"] == [f"ec:{d_b}"]
        assert len(inbox["ecClusters"]) == 1
        c = inbox["ecClusters"][0]
        assert c["hasConflictHint"] is True
        assert "1.20Li" in c["conflictHint"] and "1.10Li" in c["conflictHint"]
        assert c["snapshotDupCount"] == 1
        assert c["validCount"] == 1
        assert inbox["counts"]["ecValidPending"] == 1
        assert inbox["counts"]["ecSnapshotDupPending"] == 1
    finally:
        eng.close()


def test_item18_active_root_fallback_unified_ledger_and_ec_update_online(tmp_path: Path) -> None:
    eng = Engine(tmp_path / "data")
    try:
        root_dir = tmp_path / "research"
        d_ok_1 = _d("01")
        d_ok_1_dup = d_ok_1  # exact SHA-256 duplicate copy
        d_snap_dup = _d("02")  # healthy older snapshot of d_ok_1
        d_no_dis = _d("03")
        d_no_dis_dup = _d("04")  # no_discharge older snapshot of d_no_dis
        d_dead = _d("05")
        d_sub_ok = _d("06")

        root_id, _ = _seed_root(
            eng,
            root_dir,
            files=[
                ("batchA/cell_003_1.cex", "cex", d_ok_1, 200, 2000),
                ("batchA/cell_003_1_copy.cex", "cex", d_ok_1_dup, 200, 1999),
                ("batchA/cell_003_1.cex.cex", "cex", d_snap_dup, 150, 1500),
                ("batchA/nodis_004_1.cex", "cex", d_no_dis, 80, 1200),
                ("batchA/nodis_004_1.cex.cex", "cex", d_no_dis_dup, 70, 1100),
                ("batchA/dead_005_1.cex", "cex", d_dead, 120, 1000),
                ("batchB/other_006_1.cex", "cex", d_sub_ok, 180, 2100),
            ],
        )

        def _make_tier1(channel: str, start: str, count: int, q_dis: float, sq_dis: float):
            return {
                "v": 1,
                "counts": {"cycles": count, "steps": 0, "records": 0},
                "massMg": 1.5,
                "sessionInfo": {"channel": channel, "startTime": start},
                "plannedProcedures": [],
                "testEvents": [],
                "lightSteps": [],
                "cycles": {
                    "count": count,
                    "qCharge": [0.25] * count,
                    "qDischarge": [q_dis] * count,
                    "sqCharge": [166.7] * count,
                    "sqDischarge": [sq_dis] * count,
                    "efficiency": [88.0 if q_dis > 0 else 0.0] * count,
                    "eCharge": [1.0] * count,
                    "eDischarge": [0.8 if q_dis > 0 else 0.0] * count,
                    "chargeTime": [100] * count,
                    "dischargeTime": [100 if q_dis > 0 else 0] * count,
                    "chargeEndV": [4.3] * count,
                    "dischargeEndV": [2.7] * count,
                    "stepSpans": [[0, 0]] * count,
                    "disStepSpans": [[0, 0]] * count,
                    "v50Mode": "all",
                    "v50": [3.8] * count,
                    "v50Err": [None] * count,
                },
            }

        eng.cex.put_tier1(d_ok_1, _make_tier1("003", "2025-10-01 10:00:00", 10, 0.22, 146.7), "cex")
        eng.cex.put_tier1(d_snap_dup, _make_tier1("003", "2025-10-01 10:00:00", 4, 0.22, 146.7), "cex")
        eng.cex.put_tier1(d_no_dis, _make_tier1("004", "2025-10-02 10:00:00", 1, 0.0, 0.0), "cex")
        eng.cex.put_tier1(d_no_dis_dup, _make_tier1("004", "2025-10-02 10:00:00", 1, 0.0, 0.0), "cex")
        eng.cex.put_tier1(d_dead, _make_tier1("005", "2025-10-03 10:00:00", 6, 0.0001, 0.05), "cex")
        eng.cex.put_tier1(d_sub_ok, _make_tier1("006", "2025-10-04 10:00:00", 10, 0.23, 153.3), "cex")

        # 1. Calling with rootId omitted/None MUST automatically resolve active root.
        loaded = eng.handle("hub.load", {})["data"]
        assert loaded["rootId"] == root_id
        assert loaded["rootKey"] == path_key(str(root_dir))

        inbox = eng.handle("hub.inbox_load", {})["data"]
        uc = eng.handle("hub.unlinked_count", {})["data"]
        assert inbox["rootId"] == root_id
        assert uc["rootId"] == root_id

        # 7 physical files - 1 SHA dup = 6 unique digests:
        # 2 no_discharge (1 overlaps snapshot_dup) + 1 dead + 1 healthy snapshot_dup + 2 strict valid
        assert inbox["counts"]["ecPhysicalPending"] == uc["physicalPendingEcCount"] == 7
        assert inbox["counts"]["ecShaDupSkipped"] == uc["shaDupSkippedCount"] == 1
        assert inbox["counts"]["ecPending"] == uc["totalPendingEcCount"] == 6
        assert inbox["counts"]["ecNoDischargePending"] == uc["noDischargePendingCount"] == 2
        assert inbox["counts"]["ecDeadPending"] == uc["deadPendingCount"] == 1
        assert inbox["counts"]["ecSnapshotDupPending"] == uc["snapshotDupPendingCount"] == 1
        assert inbox["counts"]["ecSnapshotDupAllPending"] == uc["snapshotDupAllPendingCount"] == 2
        assert inbox["counts"]["ecValidPending"] == uc["strictValidPendingEcCount"] == uc["validPendingEcCount"] == 2

        # 2. Subdirectory scopeKey stays 100% consistent between inbox_load and unlinked_count.
        inbox_sub = eng.handle("hub.inbox_load", {"rootId": root_id, "scopeKey": "batchA"})["data"]
        uc_sub = eng.handle("hub.unlinked_count", {"rootId": root_id, "scopeKey": "batchA"})["data"]
        assert inbox_sub["counts"]["ecPhysicalPending"] == uc_sub["physicalPendingEcCount"] == 6
        assert inbox_sub["counts"]["ecPending"] == uc_sub["totalPendingEcCount"] == 5
        assert inbox_sub["counts"]["ecValidPending"] == uc_sub["validPendingEcCount"] == 1

        # 3. ec_link & ec_update without explicit rootId persist last_root_key and return online=True.
        sc = eng.handle("hub.scheme_save", {"name": "S1"})["data"]["scheme"]["id"]
        sp = eng.handle("hub.sample_save", {"schemeId": sc, "name": "Nb-1"})["data"]["sample"]["id"]
        linked = eng.handle(
            "hub.ec_link",
            {"sampleId": sp, "items": [{"digest": d_ok_1, "kind": "cex", "relativePath": "batchA/cell_003_1.cex"}]},
        )["data"]["links"][0]
        assert linked["lastRootKey"] == path_key(str(root_dir))
        assert linked["online"] is True

        updated = eng.handle("hub.ec_update", {"digest": d_ok_1, "note": "主样"})["data"]["link"]
        assert updated["online"] is True
        assert updated["matchSource"] == "digest"
        assert updated["currentPath"] is not None

        # After linking d_ok_1 (which had 2 physical copies), ledger updates cleanly.
        uc_after = eng.handle("hub.unlinked_count", {})["data"]
        assert uc_after["physicalPendingEcCount"] == 5
        assert uc_after["shaDupSkippedCount"] == 0
        assert uc_after["totalPendingEcCount"] == 5
        assert uc_after["validPendingEcCount"] == 1

        # 4. inbox_ignore without explicit rootId persists last_root_key.
        ign = eng.handle(
            "hub.inbox_ignore",
            {"items": [{"itemKind": "ec", "digest": d_no_dis, "reasonCode": "no_discharge", "relativePath": "batchA/nodis_004_1.cex"}]},
        )["data"]["ignored"][0]
        assert ign["itemKey"] == f"ec:{d_no_dis}"
        row = eng.db.query_one("SELECT last_root_key FROM hub_inbox_ignores WHERE item_key = ?", (ign["itemKey"],))
        assert row["last_root_key"] == path_key(str(root_dir))
    finally:
        eng.close()


@pytest.fixture
def hub_engine(tmp_path):
    engine = Engine(tmp_path / "hub-test")
    try:
        yield engine
    finally:
        engine.close()


def _hub(engine, cmd, **params):
    response = engine.handle(f"hub.{cmd}", params)
    assert response["ok"], response
    return response["data"]


def test_file_routing_conflict_blocks_all_and_undo_restores_snapshot(hub_engine, tmp_path):
    eng = hub_engine
    digest = _d("cv")
    root, files = _seed_root(eng, tmp_path / "watch", files=[
        ("a/test.txt", "CV", digest, 17, 1729000000000000123),
        ("copy.txt", "CV", digest, 17, 100),
        ("other.cex", "cex", _d("other"), 30, 200),
        ("bad.cex", "cex", "", 1, 1),
    ])
    eng.cex.put_tier1(digest, {"pointCount": 425, "scanRateVs": 0.125}, "CV")
    scheme = _hub(eng, "scheme_save", name="方案")["scheme"]["id"]
    a, b = [_hub(eng, "sample_save", schemeId=scheme, name=name)["sample"]["id"] for name in ("A", "B")]
    first, copy, other, bad = files.values()
    result = _hub(eng, "ec_link_by_files", sampleId=a, fileIds=[first, copy, bad, 999], role="cv", note="首测")
    assert (result["linked"], result["dedupedCount"], result["missingFileIds"]) == (1, 1, [bad, 999])
    link = _hub(eng, "load")["ecLinks"][0]
    assert link["lastRootKey"] == path_key(str(tmp_path / "watch"))
    assert link["lastRelPath"] == "a/test.txt" and link["summary"]["pointCount"] == 425
    blocked = _hub(eng, "ec_link_by_files", rootId=root, sampleId=b, fileIds=[other, first])
    assert blocked["conflicts"] == [{
        "fileId": first, "fileName": "test.txt", "digest": digest, "currentSampleId": a, "currentSampleName": "A",
    }]
    assert not blocked["undoOps"] and len(_hub(eng, "load")["ecLinks"]) == 1
    assert _hub(eng, "ec_link_by_files", sampleId=a, fileIds=[first])["skipped"] == 1

    ignore = _hub(eng, "inbox_ignore_by_files", fileIds=[first, copy, other, 999], reason="异常")
    assert (ignore["ignored"], ignore["skippedLinked"], ignore["dedupedCount"]) == (1, 1, 1)
    assert ignore["missingFileIds"] == [999]
    moved = _hub(eng, "ec_link_by_files", sampleId=b, fileIds=[other, copy], overwriteExisting=True)
    assert (moved["linked"], moved["reassigned"]) == (1, 1)
    assert not _hub(eng, "load")["ignores"]
    assert _hub(eng, "undo_batch", ops=moved["undoOps"])["ok"]
    restored = _hub(eng, "load")
    assert restored["ecLinks"] == [link]
    assert restored["ignores"][0]["reason"] == "异常"
    assert _hub(eng, "undo_batch", ops=ignore["undoOps"])["ok"]
    assert not _hub(eng, "load")["ignores"]
    other_root, _ = _seed_root(eng, tmp_path / "different")
    assert _hub(eng, "ec_link_by_files", rootId=other_root, sampleId=b, fileIds=[first])["missingFileIds"] == [first]


def test_atomic_create_and_link_duplicate_reuse_and_rollback(hub_engine):
    eng = hub_engine
    did = _seed_dataset(eng)
    p = {"pool": "xrd", "datasetIds": [did, did], "sampleName": "A", "newSchemeName": "首个方案"}
    created = _hub(eng, "create_and_link", **p, process="烧结", formula="LFP")
    assert created["createdSample"] and created["createdScheme"] and created["linkedCount"] == 1
    assert created["sample"]["processNote"] == "烧结" and created["dedupedCount"] == 1
    conflict = _hub(eng, "create_and_link", **p)
    assert conflict["conflict"] == "duplicate_sample_name" and not conflict["undoOps"]
    assert conflict["existingSample"] == {"name": "A", "id": created["sample"]["id"],
                                          "schemeId": created["scheme"]["id"], "ecCount": 0, "xrdCount": 1}
    reused = _hub(eng, "create_and_link", **p, reuseExisting=True)
    assert reused["skippedCount"] == 1 and not reused["createdSample"] and not reused["undoOps"]
    assert not eng.handle("hub.create_and_link", {**p, "datasetIds": [did, 999], "newSchemeName": "失败"})["ok"]
    assert len(_hub(eng, "load")["schemes"]) == len(_hub(eng, "load")["samples"]) == 1
    result = _hub(eng, "undo_batch", **created["undoPayload"])
    assert result == {"ok": True, "succeededCount": 3, "failed": []}
    assert not _hub(eng, "load")["schemes"]


def test_batch_groups_isolated_and_partial_undo_protects_nonempty(hub_engine, tmp_path):
    eng = hub_engine
    root, files = _seed_root(eng, tmp_path / "root", files=[("test.cex", "cex", _d("a"), 2, 3)])
    p = {"pool": "ec", "newSchemeName": "共同方案", "sampleName": "样品", "fileIds": list(files.values())}
    result = _hub(eng, "batch_create_and_link", rootId=root, groups=[
        {**p, "clientKey": "first"},
        {**p, "clientKey": "dup"},
        {**p, "clientKey": "move", "newSchemeName": "冲突应回滚"},
        {**p, "clientKey": "missing", "newSchemeName": "失败应回滚", "fileIds": [999]},
        {"clientKey": "last", "newSchemeName": "共同方案", "sampleName": "B",
         "pool": "ec", "items": [{"digest": _d("b"), "kind": "cex"}]},
    ])
    assert (result["succeededCount"], result["failedCount"]) == (2, 3)
    first, dup, move, missing, last = result["results"]
    assert dup["conflict"] == "duplicate_sample_name" and move["conflict"] == "linked_elsewhere"
    assert missing["error"] and missing["clientKey"] == "missing"
    assert not last["createdScheme"] and len(_hub(eng, "load")["schemes"]) == 1
    sid = first["sample"]["id"]
    did = _seed_dataset(eng)
    _hub(eng, "xrd_link", sampleId=sid, datasetIds=[did])
    outcome = _hub(eng, "undo_batch", ops=first["undoOps"] + [{"kind": "unknown"}])
    assert not outcome["ok"] and outcome["succeededCount"] == 1
    assert [f["index"] for f in outcome["failed"]] == [3, 1, 0]
    assert all(f["reason"] for f in outcome["failed"])
    state = _hub(eng, "load")
    assert len(state["samples"]) == 2 and state["xrdLinks"][0]["sampleId"] == sid
    assert _hub(eng, "undo_batch", ops=last["undoOps"])["ok"]
    _hub(eng, "xrd_unlink", sampleId=sid, datasetId=did)
    assert _hub(eng, "undo_batch", ops=first["undoOps"][:2])["ok"]
    assert not _hub(eng, "load")["samples"]
    assert not _hub(eng, "undo_batch", ops=first["undoOps"])["ok"]


def test_undo_refuses_later_edits_and_historical_owner_blocks_assignment(hub_engine, tmp_path):
    eng = hub_engine
    root, files = _seed_root(eng, tmp_path / "watch", files=[("a.cex", "cex", _d("new"), 17, 123)])
    fid = files["a.cex"]
    with eng.db.transaction() as conn:
        conn.execute(
            """INSERT INTO ec_watch_history(file_id, root_id, key, digest, since_version, until_version)
               VALUES (?, ?, ?, ?, 1, 2)""", (fid, root, "a.cex", _d("old")),
        )
    old = _hub(eng, "create_and_link", newSchemeName="方案", sampleName="原样品", pool="ec",
               items=[{"digest": _d("old"), "kind": "cex"}])
    target = _hub(eng, "sample_save", name="目标", schemeId=old["scheme"]["id"])["sample"]["id"]
    proposal = {"rootId": root, "fileIds": [fid], "sampleId": target}
    assert _hub(eng, "ec_link_by_files", **proposal)["conflicts"][0]["currentSampleId"] == old["sample"]["id"]
    assert _hub(eng, "inbox_ignore_by_files", fileIds=[fid])["skippedLinked"] == 1
    moved = _hub(eng, "ec_link_by_files", **proposal, overwriteExisting=True)
    assert moved["reassigned"] == 1
    assert _hub(eng, "undo_batch", ops=moved["undoOps"])["ok"]
    assert _hub(eng, "load")["resolvedEcByFileId"][str(fid)]["sampleId"] == old["sample"]["id"]
    edited = _hub(eng, "ec_link_by_files", **proposal, overwriteExisting=True)
    _hub(eng, "ec_update", digest=_d("new"), note="后来添加")
    result = _hub(eng, "undo_batch", ops=edited["undoOps"])
    assert not result["ok"] and result["succeededCount"] == 0
    assert eng.db.query_one("SELECT note FROM hub_ec_links WHERE digest = ?", (_d("new"),))[0] == "后来添加"
