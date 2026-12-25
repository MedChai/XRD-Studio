"""Regression tests for Item 26 backend: unread summary, changeFilter, batch watch_seen,
previous CEX Tier-1 snapshot, split annotation/group history resolution, and multi-path hub bindings.
"""

from __future__ import annotations

import zlib
from pathlib import Path
from unittest.mock import patch

from xrd_engine.api.commands import Engine
from xrd_engine.database.db import SCHEMA_VERSION
from xrd_engine.electrochem.ec_cache import CEX_TIER1_SCHEMA_VER
from xrd_engine.electrochem.folder_scan import path_key


def _d(label: str) -> str:
    """Build a deterministic 64-char lowercase hex SHA-256-like digest."""
    raw = label.lower().encode("utf-8").hex()
    return (raw * ((64 // len(raw)) + 1))[:64]


def _make_engine(tmp_path: Path) -> Engine:
    return Engine(tmp_path / "data")


def _seed_root(
    engine: Engine,
    root_path: Path,
    *,
    dirs: list[str] = (),
    files: list[tuple] = (),
    history: list[tuple[int, str, str, int, int]] = (),
    version: int = 1,
    seen_revision: int = 1,
    active: int = 1,
) -> tuple[int, dict[str, int]]:
    """Seed watch root, dirs, files, and optional history rows.

    Each entry in `files` is (rel_path, kind, digest) or
    (rel_path, kind, digest, seen_digest, seen_version, since_version).
    """
    root_path.mkdir(parents=True, exist_ok=True)
    r_key = path_key(str(root_path))
    file_ids: dict[str, int] = {}
    with engine.db.transaction() as conn:
        if active:
            conn.execute("UPDATE ec_watch_roots SET active = 0 WHERE active = 1")
        root_id = int(
            conn.execute(
                """INSERT INTO ec_watch_roots(path_key, path, active, version, seen_revision)
                   VALUES (?, ?, ?, ?, ?)""",
                (r_key, str(root_path), active, version, seen_revision),
            ).lastrowid
        )
        for rel_dir in dirs:
            (root_path / rel_dir).mkdir(parents=True, exist_ok=True)
            dk = path_key(rel_dir)
            conn.execute(
                "INSERT INTO ec_watch_dirs(root_id, key, parent, path) VALUES (?, ?, ?, ?)",
                (root_id, dk, dk.rpartition("/")[0], rel_dir),
            )
        for spec in files:
            if len(spec) == 3:
                rel_file, kind, digest = spec
                seen_digest, seen_version, since_version = digest, version, version
            else:
                rel_file, kind, digest, seen_digest, seen_version, since_version = spec
            fp = root_path / rel_file
            fp.parent.mkdir(parents=True, exist_ok=True)
            if not fp.exists():
                fp.write_bytes(b"STUB")
            fk = path_key(rel_file)
            fid = int(
                conn.execute(
                    """INSERT INTO ec_watch_files(
                           root_id, key, parent, path, kind, size, mtime_ns, digest,
                           since_version, seen_digest, seen_version, first_seen_at
                       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        root_id,
                        fk,
                        fk.rpartition("/")[0],
                        rel_file,
                        kind,
                        4,
                        1000,
                        digest,
                        since_version,
                        seen_digest,
                        seen_version,
                        "2026-01-01T00:00:00.000Z",
                    ),
                ).lastrowid
            )
            file_ids[rel_file] = fid
        for file_id, rel_file, h_digest, h_since, h_until in history:
            conn.execute(
                """INSERT INTO ec_watch_history(file_id, root_id, key, digest, since_version, until_version)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (file_id, root_id, path_key(rel_file), h_digest, h_since, h_until),
            )
    return root_id, file_ids


def _make_sample(engine: Engine, scheme_name: str, sample_name: str) -> int:
    scheme_res = engine.handle("hub.scheme_save", {"name": scheme_name})
    assert scheme_res["ok"], scheme_res
    scheme_id = scheme_res["data"]["scheme"]["id"]
    sample_res = engine.handle("hub.sample_save", {"schemeId": scheme_id, "name": sample_name})
    assert sample_res["ok"], sample_res
    return int(sample_res["data"]["sample"]["id"])


def _seed_ec_link(
    engine: Engine,
    sample_id: int,
    digest: str,
    *,
    root_key: str,
    rel_path: str,
    kind: str = "cex",
) -> None:
    fk = path_key(rel_path)
    with engine.db.transaction() as conn:
        conn.execute(
            """INSERT INTO hub_ec_links(
                   digest, sample_id, kind, role, is_primary, note,
                   last_root_key, last_rel_key, last_rel_path, last_file_name
               ) VALUES (?, ?, ?, 'auto', 0, '', ?, ?, ?, ?)""",
            (digest, sample_id, kind, root_key, fk, rel_path, rel_path.rpartition("/")[2]),
        )


def _seed_ignore(
    engine: Engine,
    digest: str,
    *,
    root_key: str,
    rel_path: str,
    reason_code: str = "manual",
) -> None:
    fk = path_key(rel_path)
    with engine.db.transaction() as conn:
        conn.execute(
            """INSERT INTO hub_inbox_ignores(
                   item_key, item_kind, digest, reason_code, reason,
                   last_root_key, last_rel_key, last_rel_path, last_file_name
               ) VALUES (?, 'ec', ?, ?, '', ?, ?, ?, ?)""",
            (f"ec:{digest}", digest, reason_code, root_key, fk, rel_path, rel_path.rpartition("/")[2]),
        )


def _seed_annotation(
    engine: Engine,
    digest: str,
    *,
    excluded: int = 0,
    starred: int = 0,
    reason: str = "",
    root_key: str = "",
    rel_path: str = "",
    updated_at: str = "2026-01-01T00:00:00.000Z",
) -> None:
    fk = path_key(rel_path) if rel_path else ""
    with engine.db.transaction() as conn:
        conn.execute(
            """INSERT OR REPLACE INTO ec_cell_annotations(
                   digest, starred, excluded, exclude_reason, note,
                   last_root_key, last_rel_key, updated_at
               ) VALUES (?, ?, ?, ?, '', ?, ?, ?)""",
            (digest, starred, excluded, reason, root_key, fk, updated_at),
        )


def _tier1_cex_payload(
    *,
    cycle_count: int = 50,
    mass_mg: float | None = 1.5,
    sq_discharge: list[float] | None = None,
) -> dict:
    if sq_discharge is None:
        sq_discharge = [180.0 - i * 0.5 for i in range(cycle_count)]
    zeros = [0.0] * cycle_count
    return {
        "v": CEX_TIER1_SCHEMA_VER,
        "counts": {"cycles": cycle_count, "steps": 0},
        "massMg": mass_mg,
        "sessionInfo": {"channel": "1", "startTime": "2026-01-01 10:00:00"},
        "plannedProcedures": [],
        "testEvents": [],
        "lightSteps": [],
        "cycles": {
            "count": cycle_count,
            "qCharge": [1.0] * cycle_count,
            "qDischarge": [0.9] * cycle_count,
            "sqCharge": sq_discharge,
            "sqDischarge": sq_discharge,
            "efficiency": [90.0] * cycle_count,
            "eCharge": zeros,
            "eDischarge": zeros,
            "chargeTime": zeros,
            "dischargeTime": zeros,
            "chargeEndV": zeros,
            "dischargeEndV": zeros,
            "stepSpans": [[0, 0]] * cycle_count,
            "disStepSpans": [[0, 0]] * cycle_count,
            "v50Mode": "all",
            "v50": [None] * cycle_count,
            "v50Err": [None] * cycle_count,
        },
    }


def test_schema_and_cache_versions_frozen() -> None:
    assert SCHEMA_VERSION == 16
    assert CEX_TIER1_SCHEMA_VER == 1


def test_unread_summary_multiscope_and_zero_disk_io(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    root = tmp_path / "ec_root"
    r_key = path_key(str(root))
    sample_id = _make_sample(engine, "S", "Sample1")

    d_new_a = _d("new_a")
    d_new_cv = _d("new_cv")
    d_upd_ex = _d("upd_ex")
    d_old_ex = _d("old_ex")
    d_new_ign = _d("new_ign")
    d_new_ex = _d("new_ex")
    d_upd_linked_ign = _d("upd_li")
    d_old_li = _d("old_li")
    d_new_empty_seen = _d("new_emp")
    d_seen = _d("seen_1")
    d_deep_out = _d("deep_out")
    d_other_kind = _d("other_k")
    d_outside = _d("outside")

    root_id, fids = _seed_root(
        engine,
        root,
        dirs=["A", "A/sub", "B", "B/deep", "C"],
        files=[
            ("A/cell1.cex", "cex", d_new_a, None, 0, 2),
            ("A/sub/cv1.csv", "CV", d_new_cv, None, 0, 2),
            ("A/excl.cex", "cex", d_upd_ex, d_old_ex, 1, 2),
            ("A/exnew.cex", "cex", d_new_ex, None, 0, 2),
            ("B/ign.txt", "EIS", d_new_ign, None, 0, 2),
            ("B/linked_ign.cex", "cex", d_upd_linked_ign, d_old_li, 1, 2),
            ("B/empty_seen.cex", "cex", d_new_empty_seen, "", 0, 2),
            ("B/already_seen.cex", "cex", d_seen, d_seen, 2, 2),
            ("B/deep/out.cex", "cex", d_deep_out, None, 0, 2),
            ("A/readme.txt", "other", d_other_kind, None, 0, 2),
            ("C/outside.cex", "cex", d_outside, None, 0, 2),
        ],
        version=2,
        seen_revision=7,
    )
    # Add exclusion via history, ignore on unlinked EIS, and link+ignore on B/linked_ign.cex
    with engine.db.transaction() as conn:
        conn.execute(
            "INSERT INTO ec_watch_history(file_id, root_id, key, digest, since_version, until_version) VALUES (?, ?, ?, ?, 1, 2)",
            (fids["A/excl.cex"], root_id, path_key("A/excl.cex"), d_old_ex),
        )
    _seed_annotation(engine, d_old_ex, excluded=1, reason="bad", root_key=r_key, rel_path="A/excl.cex")
    _seed_annotation(engine, d_new_ex, excluded=1, reason="bad", root_key=r_key, rel_path="A/exnew.cex")
    _seed_ignore(engine, d_new_ign, root_key=r_key, rel_path="B/ign.txt")
    _seed_ec_link(engine, sample_id, d_upd_linked_ign, root_key=r_key, rel_path="B/linked_ign.cex")
    _seed_ignore(engine, d_upd_linked_ign, root_key=r_key, rel_path="B/linked_ign.cex")

    # Remove all stub files from disk and forbid cache/parser access to prove pure SQLite read-only.
    for rel in list(fids):
        (root / rel).unlink()

    with (
        patch.object(engine.ec_overview, "_hint", side_effect=AssertionError("disk hint forbidden")),
        patch.object(engine.ec_overview.disk_cache, "get_tier1", side_effect=AssertionError("cache read forbidden")),
    ):
        res = engine.handle(
            "ec.watch_unread_summary",
            {
                "rootId": str(root_id),
                "scopeKeys": ["A", "A/sub"],
                "directKeys": ["B", "A"],
            },
        )
    assert res["ok"], res
    data = res["data"]
    assert data == {
        "rootId": root_id,
        "version": 2,
        "seenRevision": 7,
        "total": 7,  # A/cell1, A/sub/cv1, A/excl, A/exnew, B/ign, B/linked_ign, B/empty_seen
        "newCount": 5,  # A/cell1, A/sub/cv1, A/exnew, B/ign, B/empty_seen
        "updatedCount": 2,  # A/excl, B/linked_ign
        "excludedOrIgnoredCount": 3,  # A/excl & A/exnew (excluded), B/ign (ignored & unlinked)
        "activeCount": 4,  # linked_ign is linked so NOT counted as ignored
        # 待归类新数据只含真正 pending 的新文件：A/cell1, A/sub/cv1, B/empty_seen
        # （B/ign.txt 已忽略且未链接，不计入；已剔除项不计入已归档变化）
        "pendingNewCount": 3,
        "linkedNewCount": 0,  # no linked new files in this fixture
        "linkedUpdatedCount": 1,  # B/linked_ign is archived and updated
    }

    # Explicit empty selection returns zeros without error.
    empty = engine.handle("ec.watch_unread_summary", {"rootId": root_id, "scopeKeys": [], "directKeys": []})
    assert empty["ok"] and empty["data"]["total"] == 0 and empty["data"]["activeCount"] == 0


def test_overview_list_change_filter_and_save_as_continuation_visible(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    root = tmp_path / "ec_root"
    r_key = path_key(str(root))
    sample_id = _make_sample(engine, "S", "CellA")

    d_10 = _d("cyc10")
    d_100_new = _d("cyc100_new")
    d_upd_old = _d("upd_old")
    d_upd_cur = _d("upd_cur")
    d_seen = _d("seen_ok")
    d_excl = _d("excl_new")

    root_id, _ = _seed_root(
        engine,
        root,
        dirs=["grp"],
        files=[
            ("grp/cell_10.cex", "cex", d_10, d_10, 1, 1),
            ("grp/cell_100.cex", "cex", d_100_new, None, 0, 2),  # Save-As new continuation
            ("grp/cell_upd.cex", "cex", d_upd_cur, d_upd_old, 1, 2),
            ("grp/cell_seen.cex", "cex", d_seen, d_seen, 2, 2),
            ("grp/cell_excl.cex", "cex", d_excl, None, 0, 2),
        ],
        version=2,
        seen_revision=4,
    )
    _seed_ec_link(engine, sample_id, d_10, root_key=r_key, rel_path="grp/cell_10.cex")
    _seed_annotation(engine, d_excl, excluded=1, reason="noise", root_key=r_key, rel_path="grp/cell_excl.cex")

    all_res = engine.handle("ec.overview_list", {"rootId": root_id, "scopeKeys": ["grp"]})
    assert all_res["ok"]
    assert all_res["data"]["seenRevision"] == 4
    assert all_res["data"]["total"] == 5
    assert all_res["data"]["unreadCounts"] == {
        "total": 3,
        "newCount": 2,
        "updatedCount": 1,
        "excludedOrIgnoredCount": 1,
    }

    for filt, expected_names in [
        ("new", {"cell_100.cex", "cell_excl.cex"}),
        ("updated", {"cell_upd.cex"}),
        ("new_or_updated", {"cell_100.cex", "cell_upd.cex", "cell_excl.cex"}),
    ]:
        r = engine.handle("ec.overview_list", {"rootId": root_id, "scopeKeys": ["grp"], "changeFilter": filt})
        assert r["ok"], r
        assert {it["fileName"] for it in r["data"]["items"]} == expected_names
        assert r["data"]["total"] == len(expected_names)
        assert r["data"]["seenRevision"] == 4
        # unreadCounts is strictly unaffected by changeFilter
        assert r["data"]["unreadCounts"] == {
            "total": 3,
            "newCount": 2,
            "updatedCount": 1,
            "excludedOrIgnoredCount": 1,
        }

    # Item-level seenRevision reflects seen_version, distinct from root-level seenRevision=4
    upd_item = next(
        it for it in engine.handle("ec.overview_list", {"rootId": root_id, "scopeKeys": ["grp"], "changeFilter": "updated"})["data"]["items"]
    )
    assert upd_item["seenRevision"] == 1

    bad = engine.handle("ec.overview_list", {"rootId": root_id, "scopeKeys": ["grp"], "changeFilter": "bogus"})
    assert not bad["ok"]


def test_watch_seen_batch_preserves_newer_and_does_not_widen(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    root = tmp_path / "ec_root"
    d10, d50, d100 = _d("v10"), _d("v50"), _d("v100")
    d_sib = _d("sibling")
    d_other_old, d_other_new = _d("oth_old"), _d("oth_new")

    root_id, fids = _seed_root(
        engine,
        root,
        dirs=["A"],
        files=[
            ("A/target.cex", "cex", d100, d10, 1, 3),
            ("A/sibling.cex", "cex", d_sib, None, 0, 3),
            ("A/already_v3.cex", "cex", d_other_new, d_other_new, 3, 3),
        ],
        version=3,
        seen_revision=1,
    )
    with engine.db.transaction() as conn:
        conn.executemany(
            "INSERT INTO ec_watch_history(file_id, root_id, key, digest, since_version, until_version) VALUES (?, ?, ?, ?, ?, ?)",
            [
                (fids["A/target.cex"], root_id, path_key("A/target.cex"), d10, 1, 2),
                (fids["A/target.cex"], root_id, path_key("A/target.cex"), d50, 2, 3),
                (fids["A/already_v3.cex"], root_id, path_key("A/already_v3.cex"), d_other_old, 1, 3),
            ],
        )

    # Confirm v2 (50 cycles) while disk is already at v3 (100 cycles).
    # Also pass upToVersion=None alongside version=2 to verify fallback precedence.
    r1 = engine.handle(
        "ec.watch_seen",
        {
            "rootId": root_id,
            "upToVersion": None,
            "version": 2,
            "items": [
                {"fileId": fids["A/target.cex"], "digest": d50},
                {"fileId": fids["A/already_v3.cex"], "digest": d_other_old},  # must NOT roll back v3
                {"fileId": 999999},  # unknown fileId ignored safely
            ],
        },
    )
    assert r1["ok"], r1
    assert r1["data"]["updated"] == 1
    assert r1["data"]["version"] == 3
    assert r1["data"]["seenRevision"] == 2

    target_row = engine.db.query_one(
        "SELECT seen_digest, seen_version, digest FROM ec_watch_files WHERE id = ?",
        (fids["A/target.cex"],),
    )
    assert target_row["seen_digest"] == d50
    assert target_row["seen_version"] == 2
    assert target_row["digest"] == d100  # 100-cycle update remains unread!

    # Unlisted sibling stays untouched (new).
    sib_row = engine.db.query_one("SELECT seen_digest, seen_version FROM ec_watch_files WHERE id = ?", (fids["A/sibling.cex"],))
    assert sib_row["seen_digest"] is None and sib_row["seen_version"] == 0

    # Already-confirmed v3 file MUST NOT roll back to v2.
    oth_row = engine.db.query_one(
        "SELECT seen_digest, seen_version FROM ec_watch_files WHERE id = ?",
        (fids["A/already_v3.cex"],),
    )
    assert oth_row["seen_digest"] == d_other_new and oth_row["seen_version"] == 3

    # Mismatched digest does not mark anything seen.
    r2 = engine.handle(
        "ec.watch_seen",
        {"rootId": root_id, "upToVersion": 3, "items": [{"fileId": fids["A/target.cex"], "digest": d50}]},
    )
    assert r2["ok"] and r2["data"]["updated"] == 0 and r2["data"]["seenRevision"] == 3

    # Legacy mode with explicit items=None still works for the unlisted sibling.
    r3 = engine.handle(
        "ec.watch_seen",
        {"rootId": root_id, "key": path_key("A/sibling.cex"), "subtree": False, "version": 3, "items": None},
    )
    assert r3["ok"], r3
    sib_after = engine.db.query_one("SELECT seen_digest, seen_version FROM ec_watch_files WHERE id = ?", (fids["A/sibling.cex"],))
    assert sib_after["seen_digest"] == d_sib and sib_after["seen_version"] == 3


def test_overview_batch_returns_seen_revision_and_readonly_prev_cex(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    root = tmp_path / "ec_root"
    d_old_ok, d_new_ok = _d("prev_ok"), _d("cur_ok")
    d_old_nomass, d_new_nomass = _d("prev_nm"), _d("cur_nm")
    d_old_miss, d_new_miss = _d("prev_miss"), _d("cur_miss")
    d_old_corrupt, d_new_corrupt = _d("prev_bad"), _d("cur_bad")
    d_new_only = _d("brand_new")
    d_cv_old, d_cv_new = _d("cv_old"), _d("cv_new")

    root_id, fids = _seed_root(
        engine,
        root,
        files=[
            ("ok.cex", "cex", d_new_ok, d_old_ok, 1, 2),
            ("nomass.cex", "cex", d_new_nomass, d_old_nomass, 1, 2),
            ("miss.cex", "cex", d_new_miss, d_old_miss, 1, 2),
            ("corrupt.cex", "cex", d_new_corrupt, d_old_corrupt, 1, 2),
            ("fresh.cex", "cex", d_new_only, None, 0, 2),
            ("cv.csv", "CV", d_cv_new, d_cv_old, 1, 2),
        ],
        version=2,
        seen_revision=9,
    )

    engine.ec_overview.disk_cache.put_batch(
        [],
        [
            (
                d_old_ok,
                "cex",
                CEX_TIER1_SCHEMA_VER,
                _tier1_cex_payload(cycle_count=10, mass_mg=2.0, sq_discharge=[190.0] * 8 + [185.0, 0.0]),
            ),
            (
                d_old_nomass,
                "cex",
                CEX_TIER1_SCHEMA_VER,
                _tier1_cex_payload(cycle_count=12, mass_mg=None, sq_discharge=[190.0] * 12),
            ),
        ],
    )
    # Insert a corrupted Tier-1 entry and verify read_only lookup returns None WITHOUT deleting it.
    bad_blob = zlib.compress(b"{not-valid")
    with engine.ec_overview.disk_cache._write() as conn:
        conn.execute(
            "INSERT INTO ec_tier1_cache VALUES (?, 'cex', ?, 'zlib', ?, ?, ?, 0, 0)",
            (d_old_corrupt, CEX_TIER1_SCHEMA_VER, len(b"{not-valid"), len(bad_blob), bad_blob),
        )

    fake_summary = {"status": "ok", "cached": True, "cacheSource": "memory", "stale": False}
    with patch.object(engine.ec_overview, "_summarize_one", side_effect=lambda *args: {"fileId": args[1], **fake_summary}):
        res = engine.handle(
            "ec.overview_batch",
            {"rootId": root_id, "version": 2, "ids": list(fids.values())},
        )
    assert res["ok"], res
    assert res["data"]["seenRevision"] == 9
    by_id = {it["fileId"]: it for it in res["data"]["items"]}

    assert by_id[fids["ok.cex"]]["prevCycleCount"] == 10
    assert by_id[fids["ok.cex"]]["prevLastDischargeSpecific"] == 185.0
    assert by_id[fids["nomass.cex"]]["prevCycleCount"] == 12
    assert by_id[fids["nomass.cex"]]["prevLastDischargeSpecific"] is None
    assert by_id[fids["miss.cex"]]["prevCycleCount"] is None
    assert by_id[fids["miss.cex"]]["prevLastDischargeSpecific"] is None
    assert by_id[fids["corrupt.cex"]]["prevCycleCount"] is None
    assert by_id[fids["corrupt.cex"]]["prevLastDischargeSpecific"] is None
    assert "prevCycleCount" not in by_id[fids["fresh.cex"]]
    assert "prevCycleCount" not in by_id[fids["cv.csv"]]

    # Corrupt cache row was NOT deleted by read-only lookup.
    still_there = engine.ec_overview.disk_cache._connection().execute(
        "SELECT 1 FROM ec_tier1_cache WHERE content_sha256 = ?", (d_old_corrupt,)
    ).fetchone()
    assert still_there is not None


def test_continuous_overwrite_split_annotation_group_restore_and_history_digests(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    root = tmp_path / "ec_root"
    r_key = path_key(str(root))
    sample_id = _make_sample(engine, "S", "Main")

    dA, dB, dC, dD = _d("A"), _d("B"), _d("C"), _d("D")
    dR1, dR2, dR3 = _d("R1"), _d("R2"), _d("R3")
    dM1, dM2, dM3 = _d("M1"), _d("M2"), _d("M3")

    root_id, fids = _seed_root(
        engine,
        root,
        files=[
            # Chain 1: A excluded+starred, B group-only (must NOT mask A!), C & D plain
            ("cell_excl.cex", "cex", dD, dA, 1, 4),
            # Chain 2: R1 excluded, R2 explicitly restored (excluded=0) -> restore wins over R1!
            ("cell_restore.cex", "cex", dR3, dR1, 1, 3),
            # Chain 3: pure manual representative (no annotation, no custom group)
            ("cell_manual_rep.cex", "cex", dM3, dM1, 1, 3),
        ],
        version=4,
    )
    # Complete one-time legacy custom-group migration first so G1 stays an independent
    # group_membership row (testing split annotation vs group_membership history resolution).
    assert engine.handle("hub.load", {"rootId": root_id})["ok"]
    with engine.db.transaction() as conn:
        conn.executemany(
            "INSERT INTO ec_watch_history(file_id, root_id, key, digest, since_version, until_version) VALUES (?, ?, ?, ?, ?, ?)",
            [
                (fids["cell_excl.cex"], root_id, path_key("cell_excl.cex"), dA, 1, 2),
                (fids["cell_excl.cex"], root_id, path_key("cell_excl.cex"), dB, 2, 3),
                (fids["cell_excl.cex"], root_id, path_key("cell_excl.cex"), dC, 3, 4),
                (fids["cell_restore.cex"], root_id, path_key("cell_restore.cex"), dR1, 1, 2),
                (fids["cell_restore.cex"], root_id, path_key("cell_restore.cex"), dR2, 2, 3),
                (fids["cell_manual_rep.cex"], root_id, path_key("cell_manual_rep.cex"), dM1, 1, 2),
                (fids["cell_manual_rep.cex"], root_id, path_key("cell_manual_rep.cex"), dM2, 2, 3),
            ],
        )
        gid = int(
            conn.execute(
                "INSERT INTO ec_custom_groups(uuid, name, sort_order, created_at, updated_at) VALUES ('00000000-0000-0000-0000-000000000001', 'G1', 0, '2026-01-01', '2026-01-01')"
            ).lastrowid
        )
        conn.execute(
            "INSERT INTO ec_group_members(group_id, digest, last_root_key, last_rel_key, added_at) VALUES (?, ?, ?, ?, '2026-01-02')",
            (gid, dB, r_key, path_key("cell_excl.cex")),
        )

    _seed_ec_link(engine, sample_id, dA, root_key=r_key, rel_path="cell_excl.cex")
    _seed_annotation(engine, dA, excluded=1, starred=1, reason="outlier", root_key=r_key, rel_path="cell_excl.cex", updated_at="2026-01-01T00:00:00Z")
    _seed_annotation(engine, dR1, excluded=1, reason="mistake", root_key=r_key, rel_path="cell_restore.cex", updated_at="2026-01-01T00:00:00Z")
    _seed_annotation(engine, dR2, excluded=0, reason="", root_key=r_key, rel_path="cell_restore.cex", updated_at="2026-01-02T00:00:00Z")

    meta = engine.ec_replicates.load_meta({"rootId": root_id})
    resolved = meta["resolvedByFileId"]

    # Intermediate group membership on B must NOT mask A's exclusion/star!
    r_excl = resolved[str(fids["cell_excl.cex"])]
    assert r_excl["annotation"]["excluded"] is True
    assert r_excl["annotation"]["starred"] is True
    assert r_excl["customGroupId"] == gid
    assert r_excl["historyDigests"] == [dD, dC, dB, dA]

    # Explicit restore on R2 overrides older exclusion on R1!
    r_rest = resolved[str(fids["cell_restore.cex"])]
    assert r_rest["annotation"]["excluded"] is False
    assert r_rest["matchedDigest"] == dR2
    assert r_rest["historyDigests"] == [dR3, dR2, dR1]

    # Unannotated file with history exposes historyDigests for pure manual rep inheritance!
    r_rep = resolved[str(fids["cell_manual_rep.cex"])]
    assert r_rep["annotation"] is None
    assert r_rep["customGroupId"] is None
    assert r_rep["historyDigests"] == [dM3, dM2, dM1]

    # Hub link binding survives A -> B -> C -> D and unread_summary reflects restore vs exclusion consistently!
    hub = engine.handle("hub.load", {"rootId": root_id})
    assert hub["ok"]
    assert hub["data"]["resolvedEcByFileId"][str(fids["cell_excl.cex"])]["sampleId"] == sample_id
    summary = engine.handle("ec.watch_unread_summary", {"rootId": root_id})
    assert summary["ok"]
    assert summary["data"]["total"] == 3
    assert summary["data"]["excludedOrIgnoredCount"] == 1  # only cell_excl, NOT cell_restore!
    assert summary["data"]["activeCount"] == 2


def test_multipath_binding_ledger_priority_and_hub_resolved_fields(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    root = tmp_path / "ec_root"
    r_key = path_key(str(root))
    s1 = _make_sample(engine, "S1", "Alpha")
    s2 = _make_sample(engine, "S2", "Beta")

    d_orig_a, d_cur_b = _d("orig_a"), _d("cur_b")
    d_conf_1, d_conf_2, d_conf_cur = _d("c1"), _d("c2"), _d("ccur")
    d_ex_old, d_ex_rest, d_ex_cur = _d("exo"), _d("exr"), _d("excur")
    d_ign = _d("ign_only")

    root_id, fids = _seed_root(
        engine,
        root,
        dirs=["long/nested/dir", "copy", "c1", "c2"],
        files=[
            # Same digest d_cur_b: shortest path has NO history, longer path has history linked to s1!
            ("b.cex", "cex", d_cur_b, d_cur_b, 2, 2),
            ("long/nested/dir/orig.cex", "cex", d_cur_b, d_orig_a, 1, 2),
            # Stale copy of original bytes d_orig_a elsewhere: confirmed continuation must win in ecLinks!
            ("copy/orig.cex", "cex", d_orig_a, d_orig_a, 1, 1),
            # Conflicting multi-path evidence (s1 vs s2): must NOT silently pick shortest path!
            ("c1/x.cex", "cex", d_conf_cur, d_conf_cur, 2, 2),
            ("c2/longer/x.cex", "cex", d_conf_cur, d_conf_cur, 2, 2),
            # Multi-path exclusion conflict (excluded vs explicit restore): must NOT hide as excluded!
            ("ex1.cex", "cex", d_ex_cur, d_ex_cur, 2, 2),
            ("ex2/longer.cex", "cex", d_ex_cur, d_ex_cur, 2, 2),
            # Ignored EIS file to verify relativePath/kind on ignored entries too
            ("ign.txt", "EIS", d_ign, d_ign, 1, 1),
        ],
        version=2,
    )
    with engine.db.transaction() as conn:
        conn.executemany(
            "INSERT INTO ec_watch_history(file_id, root_id, key, digest, since_version, until_version) VALUES (?, ?, ?, ?, ?, ?)",
            [
                (fids["long/nested/dir/orig.cex"], root_id, path_key("long/nested/dir/orig.cex"), d_orig_a, 1, 2),
                (fids["c1/x.cex"], root_id, path_key("c1/x.cex"), d_conf_1, 1, 2),
                (fids["c2/longer/x.cex"], root_id, path_key("c2/longer/x.cex"), d_conf_2, 1, 2),
                (fids["ex1.cex"], root_id, path_key("ex1.cex"), d_ex_old, 1, 2),
                (fids["ex2/longer.cex"], root_id, path_key("ex2/longer.cex"), d_ex_rest, 1, 2),
            ],
        )

    _seed_ec_link(engine, s1, d_orig_a, root_key=r_key, rel_path="long/nested/dir/orig.cex")
    _seed_ec_link(engine, s1, d_conf_1, root_key=r_key, rel_path="c1/x.cex")
    _seed_ec_link(engine, s2, d_conf_2, root_key=r_key, rel_path="c2/longer/x.cex")
    _seed_annotation(engine, d_ex_old, excluded=1, root_key=r_key, rel_path="ex1.cex")
    _seed_annotation(engine, d_ex_rest, excluded=0, root_key=r_key, rel_path="ex2/longer.cex")
    _seed_ignore(engine, d_ign, root_key=r_key, rel_path="ign.txt")

    hub = engine.handle("hub.load", {"rootId": root_id})
    assert hub["ok"], hub
    resolved = hub["data"]["resolvedEcByFileId"]

    # Shortest path with no history inherits unique binding AND carries relativePath/kind/sampleName/linkId!
    short_b = resolved[str(fids["b.cex"])]
    assert short_b["sampleId"] == s1
    assert short_b["sampleName"] == "Alpha"
    assert short_b["linkId"] == d_orig_a
    assert short_b["relativePath"] == "b.cex"
    assert short_b["kind"] == "cex"
    assert short_b["digest"] == d_cur_b

    # Ignored entry also carries relativePath and kind.
    ign_b = resolved[str(fids["ign.txt"])]
    assert ign_b["ignored"] is True
    assert ign_b["sampleId"] is None
    assert ign_b["sampleName"] is None
    assert ign_b["linkId"] is None
    assert ign_b["relativePath"] == "ign.txt"
    assert ign_b["kind"] == "EIS"

    # Confirmed continuation beats stale copy of original bytes in ecLinks online resolution!
    link = next(lnk for lnk in hub["data"]["ecLinks"] if lnk["digest"] == d_orig_a)
    assert link["currentFileId"] == fids["long/nested/dir/orig.cex"]
    assert link["currentDigest"] == d_cur_b
    assert link["currentRelPath"] == "long/nested/dir/orig.cex"

    # Ledger merges multi-path bindings: d_cur_b is linked (not pending!), d_conf_cur stays pending, d_ex_cur stays pending!
    inbox = engine.handle("hub.inbox_load", {"rootId": root_id})
    assert inbox["ok"], inbox
    by_digest = {it["digest"]: it for it in inbox["data"]["ecItems"]}
    assert by_digest[d_cur_b]["state"] == "linked"
    assert by_digest[d_cur_b]["linkedSampleId"] == s1
    assert by_digest[d_conf_cur]["state"] == "pending"
    assert by_digest[d_ex_cur]["state"] == "pending"
