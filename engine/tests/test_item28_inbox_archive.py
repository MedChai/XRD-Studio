"""Regression tests for Item 28 backend: folder-based inbox packs and changeKind propagation."""

from __future__ import annotations

from pathlib import Path

from xrd_engine.api.commands import Engine
from xrd_engine.database.db import SCHEMA_VERSION
from xrd_engine.electrochem.ec_cache import CEX_TIER1_SCHEMA_VER
from xrd_engine.electrochem.folder_scan import path_key


def _d(label: str) -> str:
    raw = label.lower().encode("utf-8").hex()
    return (raw * ((64 // len(raw)) + 1))[:64]


def _seed_root(
    engine: Engine,
    root_path: Path,
    *,
    files: list[tuple] = (),
    version: int = 2,
    seen_revision: int = 3,
) -> tuple[int, dict[str, int]]:
    """files: (rel_path, kind, digest, seen_digest | None, seen_version)."""
    root_path.mkdir(parents=True, exist_ok=True)
    r_key = path_key(str(root_path))
    fids: dict[str, int] = {}
    with engine.db.transaction() as conn:
        conn.execute("UPDATE ec_watch_roots SET active = 0 WHERE active = 1")
        root_id = int(
            conn.execute(
                """INSERT INTO ec_watch_roots(path_key, path, active, version, seen_revision)
                   VALUES (?, ?, 1, ?, ?)""",
                (r_key, str(root_path), version, seen_revision),
            ).lastrowid
        )
        for rel_file, kind, digest, seen_digest, seen_version in files:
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
                       ) VALUES (?, ?, ?, ?, ?, 4, 1000, ?, ?, ?, ?, ?)""",
                    (
                        root_id,
                        fk,
                        fk.rpartition("/")[0],
                        rel_file,
                        kind,
                        digest,
                        version,
                        seen_digest,
                        seen_version,
                        "2026-01-01T00:00:00.000Z",
                    ),
                ).lastrowid
            )
            fids[rel_file] = fid
    return root_id, fids


def _make_sample(engine: Engine, scheme_name: str, sample_name: str) -> int:
    scheme_res = engine.handle("hub.scheme_save", {"name": scheme_name})
    assert scheme_res["ok"], scheme_res
    scheme_id = scheme_res["data"]["scheme"]["id"]
    sample_res = engine.handle("hub.sample_save", {"schemeId": scheme_id, "name": sample_name})
    assert sample_res["ok"], sample_res
    return int(sample_res["data"]["sample"]["id"])


def _link(engine: Engine, sample_id: int, digest: str, root_key: str, rel_path: str, kind: str = "cex") -> None:
    fk = path_key(rel_path)
    with engine.db.transaction() as conn:
        conn.execute(
            """INSERT INTO hub_ec_links(
                   digest, sample_id, kind, role, is_primary, note,
                   last_root_key, last_rel_key, last_rel_path, last_file_name
               ) VALUES (?, ?, ?, 'auto', 0, '', ?, ?, ?, ?)""",
            (digest, sample_id, kind, root_key, fk, rel_path, rel_path.rpartition("/")[2]),
        )


def test_versions_frozen_for_item28() -> None:
    assert SCHEMA_VERSION == 16
    assert CEX_TIER1_SCHEMA_VER == 1


def test_packs_group_by_state_and_direct_folder_only(tmp_path: Path) -> None:
    eng = Engine(tmp_path / "data")
    try:
        root_dir = tmp_path / "汇总"
        d_linked = _d("linked")
        d_new_a = _d("newa")
        d_new_b = _d("newb")
        d_upd = _d("updated")
        d_root = _d("rootfile")
        root_id, _fids = _seed_root(
            eng,
            root_dir,
            files=[
                # Older archived file in the same folder must not join the pending pack.
                ("课题/9.24-Nb-0.5/old_linked.cex", "cex", d_linked, d_linked, 1),
                # Two pending files with different filename prefixes still share one folder pack.
                ("课题/9.24-Nb-0.5/scan_a_001.cex", "cex", d_new_a, None, 0),
                ("课题/9.24-Nb-0.5/cycle_b_002.cex", "cex", d_new_b, None, 0),
                # Updated pending file in a different subfolder gets its own pack.
                ("课题/10.28-AlMg1bi1+Mo/updated.cex", "cex", d_upd, _d("old"), 1),
                # Root-direct pending file falls into the root pack.
                ("root_cell.cex", "cex", d_root, None, 0),
            ],
        )
        r_key = path_key(str(root_dir))
        sample_id = _make_sample(eng, "方案", "Nb-0.5")
        _link(eng, sample_id, d_linked, r_key, "课题/9.24-Nb-0.5/old_linked.cex")

        inbox = eng.handle("hub.inbox_load", {"rootId": root_id})["data"]
        clusters = inbox["ecClusters"]
        by_key = {c["clusterKey"]: c for c in clusters}

        pending_a = path_key("课题/9.24-Nb-0.5")
        assert f"pending::{pending_a}" in by_key
        pack_a = by_key[f"pending::{pending_a}"]
        assert pack_a["title"] == "9.24-Nb-0.5"
        assert pack_a["subtitle"] == "课题/9.24-Nb-0.5"
        assert set(pack_a["itemKeys"]) == {f"ec:{d_new_a}", f"ec:{d_new_b}"}
        assert f"ec:{d_linked}" not in pack_a["itemKeys"]
        assert pack_a["programCounts"]
        if "unknown" in pack_a["programCounts"]:
            assert pack_a["programCounts"]["unknown"] == 2
            assert sum(pack_a["programCounts"].values()) == 2
        assert pack_a["validCount"] == 2

        linked_key = f"linked::{pending_a}"
        assert linked_key in by_key
        assert by_key[linked_key]["title"] == "9.24-Nb-0.5"
        assert by_key[linked_key]["itemKeys"] == [f"ec:{d_linked}"]

        pending_b = path_key("课题/10.28-AlMg1bi1+Mo")
        assert by_key[f"pending::{pending_b}"]["title"] == "10.28-AlMg1bi1+Mo"
        assert by_key[f"pending::{pending_b}"]["subtitle"] == "课题/10.28-AlMg1bi1+Mo"
        assert by_key[f"pending::{pending_b}"]["itemKeys"] == [f"ec:{d_upd}"]

        root_pack = by_key["pending::__root__"]
        assert root_pack["title"] == "根目录直属文件"
        assert root_pack["subtitle"] == "根目录"
        assert root_pack["itemKeys"] == [f"ec:{d_root}"]

        # Every item receives a clusterKey and changeKind.
        items = {it["itemKey"]: it for it in inbox["ecItems"]}
        assert items[f"ec:{d_new_a}"]["changeKind"] == "new"
        assert items[f"ec:{d_upd}"]["changeKind"] == "updated"
        assert items[f"ec:{d_linked}"]["changeKind"] == "seen"
        assert items[f"ec:{d_root}"]["changeKind"] == "new"
        assert items[f"ec:{d_linked}"]["state"] == "linked"
        assert items[f"ec:{d_linked}"]["clusterKey"] == linked_key
    finally:
        eng.close()


def test_change_kind_flows_through_hub_load_and_unread_summary(tmp_path: Path) -> None:
    eng = Engine(tmp_path / "data")
    try:
        root_dir = tmp_path / "汇总"
        d_link_seen = _d("linkseen")
        d_link_new = _d("linknew")
        d_link_upd = _d("linkupd")
        d_pend_new = _d("pendnew")
        d_pend_upd = _d("pendupd")
        root_id, fids = _seed_root(
            eng,
            root_dir,
            files=[
                ("A/link_seen.cex", "cex", d_link_seen, d_link_seen, 1),
                ("A/link_new.cex", "cex", d_link_new, None, 0),
                ("A/link_upd.cex", "cex", d_link_upd, _d("prev"), 1),
                ("B/pend_new.cex", "cex", d_pend_new, None, 0),
                ("B/pend_upd.cex", "cex", d_pend_upd, _d("prev2"), 1),
            ],
        )
        r_key = path_key(str(root_dir))
        sample_id = _make_sample(eng, "方案", "样品")
        _link(eng, sample_id, d_link_seen, r_key, "A/link_seen.cex")
        _link(eng, sample_id, d_link_new, r_key, "A/link_new.cex")
        _link(eng, sample_id, d_link_upd, r_key, "A/link_upd.cex")

        loaded = eng.handle("hub.load", {"rootId": root_id})["data"]
        links = {lk["digest"]: lk for lk in loaded["ecLinks"]}
        assert links[d_link_seen]["changeKind"] == "seen"
        assert links[d_link_new]["changeKind"] == "new"
        assert links[d_link_upd]["changeKind"] == "updated"
        resolved = loaded["resolvedEcByFileId"]
        assert resolved[str(fids["A/link_seen.cex"])]["changeKind"] == "seen"
        assert resolved[str(fids["A/link_new.cex"])]["changeKind"] == "new"
        assert resolved[str(fids["A/link_upd.cex"])]["changeKind"] == "updated"

        inbox = eng.handle("hub.inbox_load", {"rootId": root_id})["data"]
        inbox_items = {it["itemKey"]: it for it in inbox["ecItems"]}
        assert inbox_items[f"ec:{d_pend_new}"]["changeKind"] == "new"
        assert inbox_items[f"ec:{d_pend_upd}"]["changeKind"] == "updated"

        summary = eng.handle("ec.watch_unread_summary", {"rootId": str(root_id), "scopeKeys": ["A", "B"]})["data"]
        assert summary["total"] == 4
        assert summary["newCount"] == 2  # link_new + pend_new
        assert summary["updatedCount"] == 2  # link_upd + pend_upd
        assert summary["pendingNewCount"] == 1  # pend_new unclassified
        assert summary["linkedNewCount"] == 1  # link_new archived
        assert summary["linkedUpdatedCount"] == 1  # link_upd archived
        assert summary["pendingNewCount"] + summary["linkedNewCount"] == summary["newCount"]
        assert summary["linkedUpdatedCount"] <= summary["updatedCount"]
    finally:
        eng.close()


def _seed_annotation(engine: Engine, digest: str, *, excluded: int, root_key: str, rel_path: str) -> None:
    with engine.db.transaction() as conn:
        conn.execute(
            """INSERT OR REPLACE INTO ec_cell_annotations(
                   digest, starred, excluded, exclude_reason, note,
                   last_root_key, last_rel_key, updated_at
               ) VALUES (?, 0, ?, '', '', ?, ?, '2026-01-01T00:00:00.000Z')""",
            (digest, excluded, root_key, path_key(rel_path)),
        )


def test_b1_unread_reconciles_ignored_excluded_and_linked_changes(tmp_path: Path) -> None:
    eng = Engine(tmp_path / "data")
    try:
        root_dir = tmp_path / "汇总"
        d_pend_new = _d("pendnew")
        d_ign_new = _d("ignnew")
        d_ex_new = _d("exnew")
        d_link_new = _d("linknew")
        d_link_upd = _d("linkupd")
        d_link_ex_new = _d("linkexnew")
        d_link_ex_upd = _d("linkexupd")
        root_id, fids = _seed_root(
            eng,
            root_dir,
            files=[
                ("A/pending_new.cex", "cex", d_pend_new, None, 0),
                ("A/ignored_new.cex", "cex", d_ign_new, None, 0),
                ("A/excluded_new.cex", "cex", d_ex_new, None, 0),
                ("B/linked_new.cex", "cex", d_link_new, None, 0),
                ("B/linked_upd.cex", "cex", d_link_upd, _d("prev_u"), 1),
                ("B/linked_ex_new.cex", "cex", d_link_ex_new, None, 0),
                ("B/linked_ex_upd.cex", "cex", d_link_ex_upd, _d("prev_eu"), 1),
            ],
        )
        r_key = path_key(str(root_dir))
        sample_id = _make_sample(eng, "方案", "样品")
        for rel_path, digest in (
            ("B/linked_new.cex", d_link_new),
            ("B/linked_upd.cex", d_link_upd),
            ("B/linked_ex_new.cex", d_link_ex_new),
            ("B/linked_ex_upd.cex", d_link_ex_upd),
        ):
            _link(eng, sample_id, digest, r_key, rel_path)
        # 已忽略未链接的新文件
        with eng.db.transaction() as conn:
            conn.execute(
                """INSERT INTO hub_inbox_ignores(
                       item_key, item_kind, digest, reason_code, reason,
                       last_root_key, last_rel_key, last_rel_path, last_file_name
                   ) VALUES (?, 'ec', ?, 'manual', '', ?, ?, ?, ?)""",
                (f"ec:{d_ign_new}", d_ign_new, r_key, path_key("A/ignored_new.cex"),
                 "A/ignored_new.cex", "ignored_new.cex"),
            )
        # 已剔除：未链接的新文件 + 已归档的新文件/已更新文件
        _seed_annotation(eng, d_ex_new, excluded=1, root_key=r_key, rel_path="A/excluded_new.cex")
        _seed_annotation(eng, d_link_ex_new, excluded=1, root_key=r_key, rel_path="B/linked_ex_new.cex")
        _seed_annotation(eng, d_link_ex_upd, excluded=1, root_key=r_key, rel_path="B/linked_ex_upd.cex")

        summary = eng.handle("ec.watch_unread_summary", {"rootId": str(root_id)})["data"]
        assert summary["total"] == 7
        assert summary["newCount"] == 5
        assert summary["updatedCount"] == 2
        assert summary["excludedOrIgnoredCount"] == 4  # ign_new + ex_new + link_ex_new + link_ex_upd
        assert summary["activeCount"] == 3
        assert summary["pendingNewCount"] == 1  # 只剩 A/pending_new 真正待归类
        assert summary["linkedNewCount"] == 1  # linked_new；已剔除的 linked_ex_new 不计
        assert summary["linkedUpdatedCount"] == 1  # linked_upd；已剔除的 linked_ex_upd 不计

        # 与收件箱 ledgers 对账：pendingNewCount == inbox 的 pending 项数
        inbox = eng.handle("hub.inbox_load", {"rootId": root_id})["data"]
        pending_items = [it for it in inbox["ecItems"] if it["state"] == "pending"]
        assert len(pending_items) == summary["pendingNewCount"] == 1
        states = {it["fileId"]: it["state"] for it in inbox["ecItems"]}
        assert states[fids["A/ignored_new.cex"]] == "ignored"
        assert states[fids["A/excluded_new.cex"]] == "excluded"
        assert inbox["counts"]["excludedUnlinkedEcCount"] == 1
        pending_pack_keys = [
            key for cluster in inbox["ecClusters"] if cluster["clusterKey"].startswith("pending::")
            for key in cluster["itemKeys"]
        ]
        assert pending_pack_keys == [f"ec:{d_pend_new}"]

        # hub.load 下发全根 excluded 标记（不受范围限制）
        loaded = eng.handle("hub.load", {"rootId": root_id})["data"]
        links = {lk["digest"]: lk for lk in loaded["ecLinks"]}
        assert links[d_link_new]["excluded"] is False
        assert links[d_link_ex_new]["excluded"] is True
        assert links[d_link_ex_upd]["excluded"] is True
        assert loaded["resolvedEcByFileId"][str(fids["B/linked_ex_upd.cex"])]["excluded"] is True
        assert loaded["resolvedEcByFileId"][str(fids["B/linked_new.cex"])]["excluded"] is False
        # 即使 replicate_meta_load 被限制在窄目录 A，hub.load 的 excluded 仍按全根历史链解析 B 目录
        narrow_meta = eng.handle("ec.replicate_meta_load", {"rootId": root_id, "scopeKeys": ["A"]})["data"]
        assert str(fids["B/linked_ex_upd.cex"]) not in narrow_meta["resolvedByFileId"]
        # 未链接且未忽略的文件没有绑定（不在 resolvedEcByFileId 里），但 ecLinks 仍标记 excluded
        assert str(fids["A/excluded_new.cex"]) not in loaded["resolvedEcByFileId"]
        assert str(fids["A/pending_new.cex"]) not in loaded["resolvedEcByFileId"]
    finally:
        eng.close()
