"""Unit tests for Item 22 backend: multi-scope filtering, ec.overview_folders, full-kind trash bin, and hub ledger consistency."""

from __future__ import annotations

import sqlite3
from pathlib import Path

from xrd_engine.api.commands import Engine
from xrd_engine.database.db import SCHEMA_VERSION
from xrd_engine.electrochem.ec_cache import CEX_TIER1_SCHEMA_VER
from xrd_engine.electrochem.folder_scan import path_key
from xrd_engine.electrochem.folder_watch import (
    FolderWatchError,
    multi_scope_sql,
    normalize_scope_path,
    normalize_scope_selection,
)


def _d(ch: str) -> str:
    """Build a deterministic 64-char lowercase hex SHA-256 digest."""
    base = ch.lower().encode("utf-8").hex()
    return (base * ((64 // len(base)) + 1))[:64]


def _make_engine(tmp_path: Path) -> Engine:
    return Engine(tmp_path / "data")


def _seed_tree(
    engine: Engine,
    root_path: Path,
    *,
    dirs: list[str] = (),
    files: list[tuple[str, str, str]] = (),
    active: int = 1,
    version: int = 1,
) -> tuple[int, dict[str, int]]:
    """Insert a watch root, dirs, and files (rel, kind, digest) and return (root_id, file_ids)."""
    root_path.mkdir(parents=True, exist_ok=True)
    r_key = path_key(str(root_path))
    file_ids: dict[str, int] = {}
    with engine.db.transaction() as conn:
        if active:
            conn.execute("UPDATE ec_watch_roots SET active = 0 WHERE active = 1")
        root_id = int(
            conn.execute(
                "INSERT INTO ec_watch_roots(path_key, path, active, version, seen_revision) VALUES (?, ?, ?, ?, 1)",
                (r_key, str(root_path), active, version),
            ).lastrowid
        )
        for rel_dir in dirs:
            (root_path / rel_dir).mkdir(parents=True, exist_ok=True)
            dk = path_key(rel_dir)
            conn.execute(
                "INSERT INTO ec_watch_dirs(root_id, key, parent, path) VALUES (?, ?, ?, ?)",
                (root_id, dk, dk.rpartition("/")[0], rel_dir),
            )
        for rel_file, kind, digest in files:
            fp = root_path / rel_file
            fp.parent.mkdir(parents=True, exist_ok=True)
            if not fp.exists():
                fp.write_bytes(b"STUB")
            fk = path_key(rel_file)
            fid = int(
                conn.execute(
                    """INSERT INTO ec_watch_files(
                           root_id, key, parent, path, kind, size, mtime_ns, digest,
                           since_version, seen_digest, seen_version
                       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (root_id, fk, fk.rpartition("/")[0], rel_file, kind, 4, 1000, digest, version, digest, version),
                ).lastrowid
            )
            file_ids[rel_file] = fid
    return root_id, file_ids


def test_schema_and_tier1_versions_unchanged() -> None:
    assert SCHEMA_VERSION == 16
    assert CEX_TIER1_SCHEMA_VER == 1


def test_normalize_scope_path_and_selection_rules() -> None:
    assert normalize_scope_path("") == ""
    assert normalize_scope_path("///\\///") == ""
    assert normalize_scope_path(r"\A\\B///C/") == path_key("A/B/C")

    # Legacy when both None
    assert normalize_scope_selection(None, None, "a/b") == (True, [], [])

    # Full root when "" in scope_keys
    assert normalize_scope_selection([r"a/b", ""], ["x"], "") == (False, [""], [])

    # Ancestor deduplication strips descendant subtrees and equal/descendant directs
    is_legacy, scopes, directs = normalize_scope_selection(
        ["A", "a/b", "a/b/c", "d//e/"],
        ["a", "a/b", "a/f", "d/e", "d", "z", ""],
    )
    assert is_legacy is False
    assert scopes == [path_key("a"), path_key("d/e")]
    assert directs == ["", path_key("d"), path_key("z")]

    # Empty explicit arrays stay empty (never fall back to root)
    assert normalize_scope_selection([], []) == (False, [], [])
    assert multi_scope_sql([], []) == ("1 = 0", ())

    # Prefix boundary and SQL parens with direct_keys + scope_keys
    sql, args = multi_scope_sql(["a/sub"], ["a"], parent_col="parent")
    assert sql.startswith("(key IS NOT NULL AND (") and sql.endswith("))")
    assert args == (path_key("a/sub"), path_key("a/sub") + "/", path_key("a/sub") + "0", path_key("a"))

    # Invalid types rejected
    try:
        normalize_scope_path(123)
        raise AssertionError("expected FolderWatchError")
    except FolderWatchError:
        pass


def test_multi_scope_sql_with_history_no_parent_col() -> None:
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE h(key TEXT)")
    conn.executemany(
        "INSERT INTO h(key) VALUES (?)",
        [
            ("root.cex",),
            ("a/direct.cex",),
            ("a/sub/deep.cex",),
            ("a/sub/l4/leaf.cex",),
            ("ab/tricky.cex",),
            ("a_100%/x.cex",),
            ("a_100%/nested/y.cex",),
            ("aX100Z/notmatch.cex",),
        ],
    )
    try:
        # Root direct only
        sql, args = multi_scope_sql([], [""], key_col="key", parent_col=None)
        rows = sorted(r[0] for r in conn.execute(f"SELECT key FROM h WHERE {sql}", args))
        assert rows == ["root.cex"]

        # Mixed directory direct + wildcard-like chars (must not treat _ or % as LIKE wildcards)
        sql, args = multi_scope_sql([], ["a", "a_100%"], key_col="key", parent_col=None)
        rows = sorted(r[0] for r in conn.execute(f"SELECT key FROM h WHERE {sql}", args))
        assert rows == ["a/direct.cex", "a_100%/x.cex"]

        # Subtree + parent direct combined
        sql, args = multi_scope_sql(["a/sub/l4"], ["a"], key_col="key", parent_col=None)
        rows = sorted(r[0] for r in conn.execute(f"SELECT key FROM h WHERE {sql}", args))
        assert rows == ["a/direct.cex", "a/sub/l4/leaf.cex"]

        # Empty selection -> 0 rows
        sql, args = multi_scope_sql([], [], key_col="key", parent_col=None)
        assert conn.execute(f"SELECT key FROM h WHERE {sql}", args).fetchall() == []
    finally:
        conn.close()


def test_overview_folders_4_level_empty_mixed_and_excludes_non_overview(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    try:
        root_dir = tmp_path / "科研汇总"
        dirs = [
            "SysA",
            "SysA/EmptyBatch",
            "SysA/Mix",
            "SysA/Mix/L3",
            # Deliberately omit SysA/Mix/L3/L4 from ec_watch_dirs to verify defensive ancestor reconstruction!
        ]
        files = [
            ("root_cell.cex", "cex", _d("1")),
            ("SysA/a_cv.txt", "CV", _d("2")),
            ("SysA/Mix/m1.cex", "cex", _d("3")),
            ("SysA/Mix/m2.txt", "EIS", _d("4")),
            ("SysA/Mix/ignored.icex", "icex", _d("5")),
            ("SysA/Mix/L3/L4/deep.cex", "cex", _d("6")),
        ]
        root_id, _ = _seed_tree(engine, root_dir, dirs=dirs, files=files)

        # Also add a deleted snapshot row (key IS NULL) that must be ignored
        with engine.db.transaction() as conn:
            conn.execute(
                """INSERT INTO ec_watch_files(
                       root_id, key, parent, path, kind, size, mtime_ns, digest,
                       since_version, seen_digest, seen_version
                   ) VALUES (?, NULL, '', 'deleted.cex', 'cex', 4, 1000, ?, 1, ?, 1)""",
                (root_id, _d("9"), _d("9")),
            )

        res = engine.handle("ec.overview_folders", {"rootId": root_id})
        assert res["ok"] is True
        data = res["data"]
        assert data["rootId"] == root_id
        assert data["rootName"] == "科研汇总"
        assert data["version"] == 1
        assert data["rootDirectCounts"] == {"total": 1, "cex": 1, "cv": 0, "eis": 0}
        assert data["totalCounts"] == {"total": 5, "cex": 3, "cv": 1, "eis": 1}

        folders = data["folders"]
        # Verify stable sort by (depth, key.lower())
        assert [(f["depth"], f["key"].lower()) for f in folders] == sorted(
            (f["depth"], f["key"].lower()) for f in folders
        )
        by_key = {f["key"]: f for f in folders}
        assert set(by_key.keys()) == {
            path_key("SysA"),
            path_key("SysA/EmptyBatch"),
            path_key("SysA/Mix"),
            path_key("SysA/Mix/L3"),
            path_key("SysA/Mix/L3/L4"),
        }
        assert by_key[path_key("SysA/EmptyBatch")]["directCounts"] == {"total": 0, "cex": 0, "cv": 0, "eis": 0}
        assert by_key[path_key("SysA/EmptyBatch")]["subtreeCounts"] == {"total": 0, "cex": 0, "cv": 0, "eis": 0}
        assert by_key[path_key("SysA/Mix")]["directCounts"] == {"total": 2, "cex": 1, "cv": 0, "eis": 1}
        assert by_key[path_key("SysA/Mix")]["subtreeCounts"] == {"total": 3, "cex": 2, "cv": 0, "eis": 1}
        assert by_key[path_key("SysA/Mix/L3/L4")]["depth"] == 4
        assert by_key[path_key("SysA/Mix/L3/L4")]["name"] == "L4"
        assert by_key[path_key("SysA/Mix/L3/L4")]["subtreeCounts"] == {"total": 1, "cex": 1, "cv": 0, "eis": 0}
        assert by_key[path_key("SysA")]["directCounts"] == {"total": 1, "cex": 0, "cv": 1, "eis": 0}
        assert by_key[path_key("SysA")]["subtreeCounts"] == {"total": 4, "cex": 2, "cv": 1, "eis": 1}

        # Numeric string and omitted rootId (active root fallback) work identically
        assert engine.handle("ec.overview_folders", {"rootId": str(root_id)})["data"] == data
        assert engine.handle("ec.overview_folders", {})["data"] == data
    finally:
        engine.db.close()


def test_overview_list_multi_scope_direct_keys_and_pagination(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    try:
        root_dir = tmp_path / "lab"
        files = [
            ("root1.cex", "cex", _d("a")),
            ("Mix/d1.cex", "cex", _d("b")),
            ("Mix/d2.txt", "CV", _d("c")),
            ("Mix/Sub/s1.cex", "cex", _d("d")),
            ("Other/o1.txt", "EIS", _d("e")),
            ("Other/Nested/o2.cex", "cex", _d("f")),
        ]
        root_id, _ = _seed_tree(engine, root_dir, files=files)

        # Legacy single key still works
        legacy = engine.handle("ec.overview_list", {"rootId": root_id, "key": path_key("Mix")})["data"]
        assert sorted(i["relativePath"] for i in legacy["items"]) == sorted(["Mix/d1.cex", "Mix/d2.txt", "Mix/Sub/s1.cex"])
        # Verify CV/EIS rows carry required fields
        cv_item = next(i for i in legacy["items"] if i["kind"] == "CV")
        assert cv_item["fileId"] > 0 and cv_item["digest"] == _d("c") and cv_item["fileName"] == "d2.txt"

        # Mixed directory direct only (user unchecked Mix/Sub but kept Mix direct files)
        direct_only = engine.handle(
            "ec.overview_list",
            {"rootId": root_id, "scopeKeys": [], "directKeys": ["Mix"]},
        )["data"]
        assert sorted(i["relativePath"] for i in direct_only["items"]) == ["Mix/d1.cex", "Mix/d2.txt"]
        assert direct_only["total"] == 2

        # Root direct + Other/Nested subtree + Mix direct with cursor pagination (limit=2)
        p1 = engine.handle(
            "ec.overview_list",
            {"rootId": root_id, "scopeKeys": ["Other/Nested"], "directKeys": ["", "Mix"], "limit": 2, "cursor": 0},
        )["data"]
        assert p1["total"] == 4
        assert p1["next"] == 2
        p2 = engine.handle(
            "ec.overview_list",
            {"rootId": root_id, "scopeKeys": ["Other/Nested"], "directKeys": ["", "Mix"], "limit": 2, "cursor": p1["next"]},
        )["data"]
        assert p2["total"] == 4
        assert p2["next"] is None
        merged = sorted(i["relativePath"] for i in (p1["items"] + p2["items"]))
        assert merged == ["Mix/d1.cex", "Mix/d2.txt", "Other/Nested/o2.cex", "root1.cex"]

        # Ancestor dedup: passing both Other and Other/Nested yields exact same set without dupes
        dedup = engine.handle(
            "ec.overview_list",
            {"rootId": root_id, "scopeKeys": ["Other", "Other/Nested"], "directKeys": ["Other"]},
        )["data"]
        assert dedup["total"] == 2
        assert sorted(i["relativePath"] for i in dedup["items"]) == ["Other/Nested/o2.cex", "Other/o1.txt"]

        # Empty selection returns 0 rows (never falls back to full root)
        empty = engine.handle(
            "ec.overview_list",
            {"rootId": root_id, "scopeKeys": [], "directKeys": []},
        )["data"]
        assert empty["total"] == 0 and empty["items"] == [] and empty["next"] is None
    finally:
        engine.db.close()


def test_trash_bin_full_kinds_cex_cv_eis_and_history_metadata(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    try:
        root_dir = tmp_path / "lab"
        files = [
            ("Mix/cell.cex", "cex", _d("1")),
            ("Mix/cv_test.txt", "CV", _d("2")),
            ("Mix/Sub/eis_test.txt", "EIS", _d("3")),
            ("Other/keep.cex", "cex", _d("4")),
        ]
        root_id, fids = _seed_tree(engine, root_dir, files=files)
        root_key = path_key(str(root_dir))

        # Batch exclude all three kinds
        ann = engine.handle(
            "ec.replicate_annotate",
            {
                "rootId": root_id,
                "items": [
                    {"digest": _d("1"), "relativePath": "Mix/cell.cex", "fileName": "cell.cex", "excluded": True, "excludeReason": "漏液", "note": "n1"},
                    {"digest": _d("2"), "relativePath": "Mix/cv_test.txt", "fileName": "cv_test.txt", "excluded": True, "excludeReason": "接触不良", "note": "n2"},
                    {"digest": _d("3"), "relativePath": "Mix/Sub/eis_test.txt", "fileName": "eis_test.txt", "excluded": True, "excludeReason": "高频噪声", "note": "n3"},
                ],
            },
        )
        assert ann["ok"] is True
        updated = {item["digest"]: item for item in ann["data"]["updated"]}
        assert updated[_d("1")]["lastKind"] == "cex"
        assert updated[_d("2")]["lastKind"] == "CV"
        assert updated[_d("3")]["lastKind"] == "EIS"
        for d in (_d("1"), _d("2"), _d("3")):
            assert updated[d]["lastRootKey"] == root_key
            assert updated[d]["excluded"] is True
            assert updated[d]["excludedAt"]

        # Multi-scope load_meta resolves CV and EIS direct files without Mix/Sub
        meta_direct = engine.handle(
            "ec.replicate_meta_load",
            {"rootId": root_id, "scopeKeys": [], "directKeys": ["Mix"]},
        )["data"]
        assert set(meta_direct["resolvedByFileId"].keys()) == {str(fids["Mix/cell.cex"]), str(fids["Mix/cv_test.txt"])}
        assert meta_direct["annotationsByDigest"][_d("2")]["lastKind"] == "CV"
        assert meta_direct["annotationsByDigest"][_d("2")]["lastRootKey"] == root_key
        assert meta_direct["annotationsByDigest"][_d("3")]["lastKind"] == "EIS"

        # Update reason on EIS while excluded
        re_reason = engine.handle(
            "ec.replicate_annotate",
            {"rootId": root_id, "items": [{"digest": _d("3"), "excludeReason": "电极松动"}]},
        )["data"]["updated"][0]
        assert re_reason["excludeReason"] == "电极松动"
        assert re_reason["excluded"] is True

        # Batch restore all three kinds -> excludeReason preserved, restoredAt set, excludeHistory appended
        restored = engine.handle(
            "ec.replicate_annotate",
            {
                "rootId": root_id,
                "items": [
                    {"digest": _d("1"), "excluded": False},
                    {"digest": _d("2"), "excluded": False},
                    {"digest": _d("3"), "excluded": False},
                ],
            },
        )["data"]["updated"]
        by_d = {item["digest"]: item for item in restored}
        assert by_d[_d("1")]["excludeReason"] == "漏液"
        assert by_d[_d("2")]["excludeReason"] == "接触不良"
        assert by_d[_d("3")]["excludeReason"] == "电极松动"
        for d in (_d("1"), _d("2"), _d("3")):
            assert by_d[d]["excluded"] is False
            assert by_d[d]["restoredAt"] is not None
            actions = [h["action"] for h in by_d[d]["excludeHistory"]]
            assert actions == ["exclude", "restore"]

        # Verify offline/unknown digest with .cex filename still infers lastKind="cex"
        offline_d = _d("f")
        off_res = engine.handle(
            "ec.replicate_annotate",
            {"rootId": root_id, "items": [{"digest": offline_d, "fileName": "ghost.cex", "excluded": True, "excludeReason": "离线"}]},
        )["data"]["updated"][0]
        assert off_res["lastKind"] == "cex"
    finally:
        engine.db.close()


def test_hub_ledger_multi_scope_and_excluded_unlinked_consistency(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    try:
        root_dir = tmp_path / "lab"
        files = [
            ("Mix/keep_cex.cex", "cex", _d("1")),
            ("Mix/ex_cex.cex", "cex", _d("2")),
            ("Mix/ex_cv.txt", "CV", _d("3")),
            ("Mix/Sub/ex_eis.txt", "EIS", _d("4")),
            ("Mix/Sub/linked_ex.cex", "cex", _d("5")),
            ("Other/other.cex", "cex", _d("6")),
        ]
        root_id, fids = _seed_tree(engine, root_dir, files=files)

        # Link Mix/Sub/linked_ex.cex to a Hub sample, then manually exclude it -> must stay linked!
        scheme = engine.handle("hub.scheme_save", {"name": "S"})["data"]["scheme"]
        sample = engine.handle("hub.sample_save", {"schemeId": scheme["id"], "name": "SMP-1"})["data"]["sample"]
        engine.handle("hub.ec_link_by_files", {"rootId": root_id, "sampleId": sample["id"], "fileIds": [fids["Mix/Sub/linked_ex.cex"]]})

        # Manually exclude unlinked cex, CV, EIS and the linked cex
        engine.handle(
            "ec.replicate_annotate",
            {
                "rootId": root_id,
                "items": [
                    {"digest": _d("2"), "relativePath": "Mix/ex_cex.cex", "excluded": True, "excludeReason": "bad"},
                    {"digest": _d("3"), "relativePath": "Mix/ex_cv.txt", "excluded": True, "excludeReason": "bad"},
                    {"digest": _d("4"), "relativePath": "Mix/Sub/ex_eis.txt", "excluded": True, "excludeReason": "bad"},
                    {"digest": _d("5"), "relativePath": "Mix/Sub/linked_ex.cex", "excluded": True, "excludeReason": "bad"},
                ],
            },
        )

        # Must NEVER auto-write hub_inbox_ignores or remove hub_ec_links
        assert engine.db.query_one("SELECT COUNT(*) FROM hub_inbox_ignores")[0] == 0
        assert engine.db.query_one("SELECT COUNT(*) FROM hub_ec_links")[0] == 1

        # Full root check: pending should only be keep_cex.cex + other.cex (2), excludedUnlinked=3, linked=1
        uc_all = engine.handle("hub.unlinked_count", {"rootId": root_id})["data"]
        in_all = engine.handle("hub.inbox_load", {"rootId": root_id})["data"]
        assert uc_all["totalPendingEcCount"] == 2
        assert uc_all["validPendingEcCount"] == 2
        assert uc_all["excludedUnlinkedEcCount"] == 3
        assert uc_all["ignoredEcCount"] == 0
        assert in_all["counts"]["ecPending"] == uc_all["totalPendingEcCount"]
        assert in_all["counts"]["ecValidPending"] == uc_all["validPendingEcCount"]
        assert in_all["counts"]["excludedUnlinkedEcCount"] == 3
        assert in_all["counts"]["ecLinked"] == 1
        assert sorted(i["relativePath"] for i in in_all["ecItems"] if i["state"] == "pending") == [
            "Mix/keep_cex.cex",
            "Other/other.cex",
        ]
        assert sorted(i["relativePath"] for i in in_all["ecItems"] if i["state"] == "excluded") == [
            "Mix/Sub/ex_eis.txt",
            "Mix/ex_cex.cex",
            "Mix/ex_cv.txt",
        ]
        assert [i["relativePath"] for i in in_all["ecItems"] if i["state"] == "linked"] == ["Mix/Sub/linked_ex.cex"]
        # Cluster cards must not include excluded items
        cluster_item_keys = {k for c in in_all["ecClusters"] for k in c["itemKeys"]}
        assert f"ec:{_d('2')}" not in cluster_item_keys
        assert f"ec:{_d('3')}" not in cluster_item_keys
        assert f"ec:{_d('4')}" not in cluster_item_keys

        # Multi-scope check: direct Mix only -> pending=1 (keep_cex.cex), excludedUnlinked=2 (ex_cex, ex_cv)
        uc_mix_d = engine.handle("hub.unlinked_count", {"rootId": root_id, "scopeKeys": [], "directKeys": ["Mix"]})["data"]
        in_mix_d = engine.handle("hub.inbox_load", {"rootId": root_id, "scopeKeys": [], "directKeys": ["Mix"]})["data"]
        assert uc_mix_d["validPendingEcCount"] == 1 == in_mix_d["counts"]["ecValidPending"]
        assert uc_mix_d["excludedUnlinkedEcCount"] == 2 == in_mix_d["counts"]["excludedUnlinkedEcCount"]

        # Empty scope -> 0
        uc_empty = engine.handle("hub.unlinked_count", {"rootId": root_id, "scopeKeys": [], "directKeys": []})["data"]
        in_empty = engine.handle("hub.inbox_load", {"rootId": root_id, "scopeKeys": [], "directKeys": []})["data"]
        assert uc_empty["validPendingEcCount"] == 0 == in_empty["counts"]["ecValidPending"]
        assert uc_empty["excludedUnlinkedEcCount"] == 0 == in_empty["counts"]["excludedUnlinkedEcCount"]

        # Restore ex_cv.txt and ex_cex.cex -> automatically return to pending!
        engine.handle(
            "ec.replicate_annotate",
            {"rootId": root_id, "items": [{"digest": _d("2"), "excluded": False}, {"digest": _d("3"), "excluded": False}]},
        )
        uc_after = engine.handle("hub.unlinked_count", {"rootId": root_id})["data"]
        in_after = engine.handle("hub.inbox_load", {"rootId": root_id})["data"]
        assert uc_after["validPendingEcCount"] == 4 == in_after["counts"]["ecValidPending"]
        assert uc_after["excludedUnlinkedEcCount"] == 1 == in_after["counts"]["excludedUnlinkedEcCount"]
    finally:
        engine.db.close()


def test_hub_excluded_tier1_overrides_old_history_and_does_not_steal_snapshot_keeper(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    try:
        root_dir = tmp_path / "lab"
        files = [
            ("Batch/restored_new.cex", "cex", _d("a")),
            ("Batch/hist_excluded.cex", "cex", _d("b")),
            ("Batch/rel_excluded.cex", "cex", _d("c")),
        ]
        root_id, fids = _seed_tree(engine, root_dir, files=files, version=2)
        root_key = path_key(str(root_dir))

        # Add watch history where restored_new had an older excluded digest _d("1")
        # and hist_excluded had an older excluded digest _d("2").
        with engine.db.transaction() as conn:
            conn.execute(
                "INSERT INTO ec_watch_history(file_id, root_id, key, digest, since_version, until_version) VALUES (?, ?, ?, ?, 1, 2)",
                (fids["Batch/restored_new.cex"], root_id, path_key("Batch/restored_new.cex"), _d("1")),
            )
            conn.execute(
                "INSERT INTO ec_watch_history(file_id, root_id, key, digest, since_version, until_version) VALUES (?, ?, ?, ?, 1, 2)",
                (fids["Batch/hist_excluded.cex"], root_id, path_key("Batch/hist_excluded.cex"), _d("2")),
            )

        engine.handle(
            "ec.replicate_annotate",
            {
                "rootId": root_id,
                "items": [
                    # Old digest excluded=1
                    {"digest": _d("1"), "relativePath": "Batch/restored_new.cex", "excluded": True, "excludeReason": "old"},
                    # New digest explicitly excluded=0 -> Tier 1 MUST override Tier 2
                    {"digest": _d("a"), "relativePath": "Batch/restored_new.cex", "excluded": False},
                    # Old digest excluded=1, no annotation on _d("b") -> Tier 2 excludes it
                    {"digest": _d("2"), "relativePath": "Batch/hist_excluded.cex", "excluded": True, "excludeReason": "hist"},
                    # Unrelated digest at same rel_path excluded=1 -> Tier 3 excludes rel_excluded.cex
                    {"digest": _d("3"), "relativePath": "Batch/rel_excluded.cex", "excluded": True, "excludeReason": "rel"},
                ],
            },
        )
        # Ensure rel_excluded's annotation stores exact root_key and rel_key
        with engine.db.transaction() as conn:
            conn.execute(
                "UPDATE ec_cell_annotations SET last_root_key = ?, last_rel_key = ? WHERE digest = ?",
                (root_key, path_key("Batch/rel_excluded.cex"), _d("3")),
            )

        uc = engine.handle("hub.unlinked_count", {"rootId": root_id, "scopeKeys": [], "directKeys": ["Batch"]})["data"]
        inb = engine.handle("hub.inbox_load", {"rootId": root_id, "scopeKeys": [], "directKeys": ["Batch"]})["data"]
        assert uc["validPendingEcCount"] == 1 == inb["counts"]["ecValidPending"]
        assert uc["excludedUnlinkedEcCount"] == 2 == inb["counts"]["excludedUnlinkedEcCount"]
        assert [i["relativePath"] for i in inb["ecItems"] if i["state"] == "pending"] == ["Batch/restored_new.cex"]
    finally:
        engine.db.close()


def test_hub_excluded_does_not_steal_snapshot_keeper_role(tmp_path: Path) -> None:
    """An excluded unlinked snapshot must never become keeper and hide a healthy pending copy."""
    engine = _make_engine(tmp_path)
    try:
        root_dir = tmp_path / "lab"
        files = [
            ("Batch/snap_excluded.cex", "cex", _d("1")),
            ("Batch/snap_healthy.cex", "cex", _d("2")),
        ]
        root_id, _ = _seed_tree(engine, root_dir, files=files)
        # Seed cached Tier 1 summaries sharing identical channel & startTime; excluded has higher cycle count.
        summary_ex = {
            "channel": "CH1",
            "startTime": "2025-10-01 10:00:00",
            "totalCycles": 50,
            "programType": "cycling",
            "healthFlag": "ok",
        }
        summary_ok = {
            "channel": "CH1",
            "startTime": "2025-10-01 10:00:00",
            "totalCycles": 40,
            "programType": "cycling",
            "healthFlag": "ok",
        }
        engine.hub_store._read_cached_summary = lambda digest, kind: (
            (True, summary_ex) if digest == _d("1") else (True, summary_ok)
        )
        engine.handle(
            "ec.replicate_annotate",
            {
                "rootId": root_id,
                "items": [{"digest": _d("1"), "relativePath": "Batch/snap_excluded.cex", "excluded": True, "excludeReason": "bad"}],
            },
        )
        uc = engine.handle("hub.unlinked_count", {"rootId": root_id})["data"]
        inb = engine.handle("hub.inbox_load", {"rootId": root_id})["data"]
        assert uc["validPendingEcCount"] == 1 == inb["counts"]["ecValidPending"]
        assert uc["snapshotDupPendingCount"] == 0 == inb["counts"]["ecSnapshotDupPending"]
        assert uc["excludedUnlinkedEcCount"] == 1 == inb["counts"]["excludedUnlinkedEcCount"]
        healthy = next(i for i in inb["ecItems"] if i["digest"] == _d("2"))
        assert healthy["state"] == "pending"
        assert healthy["snapshotRole"] is None
    finally:
        engine.db.close()
