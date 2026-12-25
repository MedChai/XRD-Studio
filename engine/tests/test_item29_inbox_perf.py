"""Regression tests for Item 29 backend: ec_tier1_summary, B1/M5 5-state parity, overview sync write, and hydrate=False."""

from __future__ import annotations

import sqlite3
from contextlib import closing
from pathlib import Path

import pytest

from tests.test_ec_cache import FakeNative, _watch
from tests.test_ec_cache import sdk as _sdk_fixture
from tests.test_ec_overview import _cmd, _make_cycle
from tests.test_item28_inbox_archive import _d, _make_sample, _seed_root
from xrd_engine.api.commands import Engine
from xrd_engine.database.db import SCHEMA_VERSION
from xrd_engine.electrochem.ec_cache import (
    _SCHEMA,
    CACHE_DB_FILENAME,
    CACHE_DB_VERSION,
    CEX_TIER1_SCHEMA_VER,
    EcDiskCache,
    _encode,
    extract_cex_tier1,
)

sdk = _sdk_fixture


class _TimedFakeNative(FakeNative):
    def __init__(self, cycles, *, mass_mg: float = 2.0, channel: str = "002_1", start_time: str = "2026-11-20 10:00:00"):
        super().__init__(cycles, mass_mg=mass_mg)
        self._channel = channel
        self._start_time = start_time

    def session_info(self):
        return {"channel": self._channel, "massMg": self.mass_mg, "startTime": self._start_time, "note": "试验"}


def _sample_tier1_payload(
    *,
    end_cap: float = 0.32,
    mass_mg: float = 2.0,
    cycle_count: int = 6,
    channel: str = "002_1",
    start_time: str = "2026-11-20 10:00:00",
) -> dict:
    cycles = [
        _make_cycle(0.4, 0.35 - i * 0.005, i_dis=0.04 if i == 0 else 0.2, v50=3.8 - i * 0.05)
        for i in range(cycle_count)
    ]
    if cycles:
        cycles[-1]["discharge_capacity"] = end_cap
    return extract_cex_tier1(_TimedFakeNative(cycles, mass_mg=mass_mg, channel=channel, start_time=start_time))


def _dead_tier1_payload(*, channel: str = "003_1", start_time: str = "2026-11-20 11:00:00") -> dict:
    cycles = [_make_cycle(0.02, 0.005, i_dis=0.04, v50=3.2) for _ in range(3)]
    return extract_cex_tier1(_TimedFakeNative(cycles, mass_mg=2.0, channel=channel, start_time=start_time))


def _no_discharge_tier1_payload(*, channel: str = "004_1", start_time: str = "2026-11-20 12:00:00") -> dict:
    cycles = [_make_cycle(0.3, 0.0, i_dis=0.0, v50=3.8)]
    return extract_cex_tier1(_TimedFakeNative(cycles, mass_mg=2.0, channel=channel, start_time=start_time))


def _count_tuple_unlinked(d: dict) -> tuple:
    return (
        d["totalPendingEcCount"],
        d["validPendingEcCount"],
        d["noDischargePendingCount"],
        d["deadPendingCount"],
        d["snapshotDupPendingCount"],
        d["snapshotDupAllPendingCount"],
        d["ignoredEcCount"],
        d["excludedUnlinkedEcCount"],
    )


def _count_tuple_inbox(c: dict) -> tuple:
    return (
        c["ecPending"],
        c["ecValidPending"],
        c["ecNoDischargePending"],
        c["ecDeadPending"],
        c["ecSnapshotDupPending"],
        c["ecSnapshotDupAllPending"],
        c["ecIgnored"],
        c["excludedUnlinkedEcCount"],
    )


def test_versions_frozen_and_synchronous_normal(tmp_path: Path) -> None:
    assert SCHEMA_VERSION == 16
    assert CEX_TIER1_SCHEMA_VER == 1
    assert CACHE_DB_VERSION == 1
    with closing(Engine(tmp_path / "data")) as eng:
        sync_mode = eng.db.query_one("PRAGMA synchronous")[0]
        # SQLite PRAGMA synchronous: 1 = NORMAL
        assert int(sync_mode) == 1


def test_legacy_cache_db_preserves_tier1_and_creates_summary_table_idempotently(tmp_path: Path) -> None:
    cache_dir = tmp_path / "cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache_path = cache_dir / CACHE_DB_FILENAME
    # Simulate an existing user cache DB created before Item 29 (no ec_tier1_summary table).
    with sqlite3.connect(cache_path) as conn:
        conn.executescript(_SCHEMA)
        conn.execute(f"PRAGMA user_version = {CACHE_DB_VERSION}")
        enc = _encode(_sample_tier1_payload())
        conn.execute(
            "INSERT INTO ec_tier1_cache VALUES (?, ?, ?, ?, ?, ?, ?, 1.0, 1.0)",
            (_d("legacy"), "cex", CEX_TIER1_SCHEMA_VER, *enc),
        )
        conn.commit()

    cache = EcDiskCache(cache_dir)
    try:
        # Must NOT wipe existing ec_tier1_cache rows.
        row = cache._connection().execute(
            "SELECT count(*) FROM ec_tier1_cache WHERE content_sha256 = ?", (_d("legacy"),)
        ).fetchone()
        assert row[0] == 1
        # Must idempotently add ec_tier1_summary table.
        tbl = cache._connection().execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='ec_tier1_summary'"
        ).fetchone()
        assert tbl is not None
    finally:
        cache.close()


def test_ec_tier1_summary_lazy_backfill_warm_hit_and_invalidation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_dir = tmp_path / "data"
    root_dir = tmp_path / "汇总"
    d1, d2 = _d("cell1"), _d("cell2")

    with closing(Engine(data_dir)) as eng:
        root_id, _ = _seed_root(
            eng,
            root_dir,
            files=[
                ("方案A/cell1.cex", "cex", d1, None, 0),
                ("方案A/cell2.cex", "cex", d2, None, 0),
            ],
        )
        eng.cex.disk_cache.put_batch(
            [],
            [
                (d1, "cex", CEX_TIER1_SCHEMA_VER, _sample_tier1_payload(end_cap=0.33, channel="001_1")),
                (d2, "cex", CEX_TIER1_SCHEMA_VER, _sample_tier1_payload(end_cap=0.31, channel="002_1")),
            ],
        )
        assert eng.cex.disk_cache.get_summary_batch([(d1, "cex"), (d2, "cex")]) == {}

        # First inbox_load lazily computes and persists light summaries into ec_tier1_summary.
        res = eng.handle("hub.inbox_load", {"rootId": root_id})
        assert res["ok"], res
        assert res["data"]["counts"]["ecPending"] == 2
        assert res["data"]["counts"]["ecValidPending"] == 2
        assert all(item["cacheReady"] and item["summary"] for item in res["data"]["ecItems"])

        cached_summaries = eng.cex.disk_cache.get_summary_batch([(d1, "cex"), (d2, "cex")])
        assert set(cached_summaries.keys()) == {(d1, "cex"), (d2, "cex")}

    # Fresh Engine (warm disk, cold memory LRU): neither inbox_load nor unlinked_count may decompress Tier-1.
    with closing(Engine(data_dir)) as eng2:
        monkeypatch.setattr(
            eng2.cex.disk_cache,
            "get_tier1",
            lambda *a, **kw: pytest.fail("warm summary hit must not call disk_cache.get_tier1"),
        )
        u_res = eng2.handle("hub.unlinked_count", {"rootId": root_id})
        assert u_res["ok"], u_res
        assert u_res["data"]["totalPendingEcCount"] == 2
        assert u_res["data"]["validPendingEcCount"] == 2

        i_res = eng2.handle("hub.inbox_load", {"rootId": root_id})
        assert i_res["ok"], i_res
        assert i_res["data"]["counts"]["ecValidPending"] == 2
        assert all(item["summary"] is not None for item in i_res["data"]["ecItems"])

        # Overwriting ec_tier1_cache via put_batch invalidates stale ec_tier1_summary.
        eng2.cex.disk_cache.put_batch(
            [],
            [(d1, "cex", CEX_TIER1_SCHEMA_VER, _sample_tier1_payload(end_cap=0.25, channel="001_1"))],
        )
        after_overwrite = eng2.cex.disk_cache.get_summary_batch([(d1, "cex"), (d2, "cex")])
        assert (d1, "cex") not in after_overwrite
        assert (d2, "cex") in after_overwrite

        # Deleting a row from ec_tier1_cache cascades cleanup via AFTER DELETE trigger.
        conn = eng2.cex.disk_cache._connection()
        conn.execute("DELETE FROM ec_tier1_cache WHERE content_sha256 = ?", (d2,))
        conn.commit()
        after_del = eng2.cex.disk_cache.get_summary_batch([(d2, "cex")])
        assert (d2, "cex") not in after_del


def test_unlinked_count_matches_inbox_load_across_all_five_cache_states(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """B1 + M5: COLD_EMPTY, WARM_T1_COLD_SUM, PARTIAL_SUM_HIT, CORRUPT_JSON, WARM_SUM must match 100%."""
    data_dir = tmp_path / "data"
    root_dir = tmp_path / "汇总"
    d_ok = _d("keeper_ok")
    d_dup = _d("snap_dup")
    d_dead = _d("dead_cell")
    d_nodis = _d("no_dis")

    # 1. COLD_EMPTY: empty cache -> zero get_tier1 calls, exact parity.
    with closing(Engine(data_dir)) as eng:
        root_id, _ = _seed_root(
            eng,
            root_dir,
            files=[
                ("方案B/keeper.cex", "cex", d_ok, None, 0),
                ("方案B/keeper_old.cex", "cex", d_dup, None, 0),
                ("方案B/dead.cex", "cex", d_dead, None, 0),
                ("方案B/nodis.cex", "cex", d_nodis, None, 0),
            ],
        )
        monkeypatch.setattr(
            eng.cex.disk_cache,
            "get_tier1",
            lambda *a, **kw: pytest.fail("COLD_EMPTY must not call disk_cache.get_tier1"),
        )
        u_cold = eng.handle("hub.unlinked_count", {"rootId": root_id})
        i_cold = eng.handle("hub.inbox_load", {"rootId": root_id})
        assert u_cold["ok"] and i_cold["ok"]
        assert _count_tuple_unlinked(u_cold["data"]) == _count_tuple_inbox(i_cold["data"]["counts"]) == (4, 4, 0, 0, 0, 0, 0, 0)

    # Seed ec_tier1_cache WITHOUT ec_tier1_summary (simulating legacy DB upgrade: WARM_T1_COLD_SUM).
    with closing(Engine(data_dir)) as eng:
        eng.cex.disk_cache.put_batch(
            [],
            [
                (d_ok, "cex", CEX_TIER1_SCHEMA_VER, _sample_tier1_payload(cycle_count=10, channel="009_1")),
                (d_dup, "cex", CEX_TIER1_SCHEMA_VER, _sample_tier1_payload(cycle_count=4, channel="009_1")),
                (d_dead, "cex", CEX_TIER1_SCHEMA_VER, _dead_tier1_payload()),
                (d_nodis, "cex", CEX_TIER1_SCHEMA_VER, _no_discharge_tier1_payload()),
            ],
        )

    # 2. WARM_T1_COLD_SUM: unlinked_count backfills gaps and matches inbox_load 100%.
    expected = (4, 1, 1, 1, 1, 1, 0, 0)
    with closing(Engine(data_dir)) as eng:
        u_res = eng.handle("hub.unlinked_count", {"rootId": root_id})
        i_res = eng.handle("hub.inbox_load", {"rootId": root_id})
        assert u_res["ok"] and i_res["ok"]
        assert _count_tuple_unlinked(u_res["data"]) == expected
        assert _count_tuple_inbox(i_res["data"]["counts"]) == expected

    # 3. WARM_SUM (fresh Engine, cold mem LRU): neither unlinked_count nor inbox_load calls get_tier1!
    with closing(Engine(data_dir)) as eng:
        monkeypatch.setattr(
            eng.cex.disk_cache,
            "get_tier1",
            lambda *a, **kw: pytest.fail("WARM_SUM must never decompress Tier-1"),
        )
        u_warm = eng.handle("hub.unlinked_count", {"rootId": root_id})
        i_warm = eng.handle("hub.inbox_load", {"rootId": root_id})
        assert u_warm["ok"] and i_warm["ok"]
        assert _count_tuple_unlinked(u_warm["data"]) == expected
        assert _count_tuple_inbox(i_warm["data"]["counts"]) == expected

    # 4. PARTIAL_SUM_HIT: delete 2 of 4 summaries -> only those 2 call get_tier1, never the 2 cached ones!
    with closing(Engine(data_dir)) as eng:
        conn = eng.cex.disk_cache._connection()
        conn.execute("DELETE FROM ec_tier1_summary WHERE content_sha256 IN (?, ?)", (d_dead, d_nodis))
        conn.commit()
    with closing(Engine(data_dir)) as eng:
        decompressed: list[str] = []
        orig_get_tier1 = eng.cex.disk_cache.get_tier1

        def spy_get_tier1(sha: str, kind: str, *a, **kw):
            decompressed.append(sha)
            return orig_get_tier1(sha, kind, *a, **kw)

        monkeypatch.setattr(eng.cex.disk_cache, "get_tier1", spy_get_tier1)
        u_part = eng.handle("hub.unlinked_count", {"rootId": root_id})
        i_part = eng.handle("hub.inbox_load", {"rootId": root_id})
        assert u_part["ok"] and i_part["ok"]
        assert set(decompressed) == {d_dead, d_nodis}
        assert _count_tuple_unlinked(u_part["data"]) == expected
        assert _count_tuple_inbox(i_part["data"]["counts"]) == expected

    # 5. CORRUPT_JSON (M5): corrupt summary_json -> unlinked_count self-heals immediately & persists valid JSON!
    with closing(Engine(data_dir)) as eng:
        conn = eng.cex.disk_cache._connection()
        conn.execute("UPDATE ec_tier1_summary SET summary_json = '{broken' WHERE content_sha256 = ?", (d_dead,))
        conn.commit()
    with closing(Engine(data_dir)) as eng:
        u_heal = eng.handle("hub.unlinked_count", {"rootId": root_id})
        assert u_heal["ok"]
        assert _count_tuple_unlinked(u_heal["data"]) == expected
        # Confirm repaired JSON was persisted back to ec_tier1_summary.
        healed = eng.cex.disk_cache.get_summary(d_dead, "cex")
        assert healed is not None and healed.get("healthFlag") == "dead"


def test_overview_batch_put_batch_populates_ec_tier1_summary_synchronously(
    tmp_path: Path, sdk, monkeypatch: pytest.MonkeyPatch
) -> None:
    """B1: overview.py put_batch must write ec_tier1_summary alongside ec_tier1_cache."""
    data_dir = tmp_path / "library"
    with closing(Engine(data_dir)) as eng:
        args = _watch(eng, tmp_path, {"cell_a.cex": b"cell-a", "cell_b.cex": b"cell-b"})
        res = _cmd(eng, "ec.overview_batch", **args, options={})
        assert all(item["status"] == "ok" for item in res["items"])
        digests = [item["digest"] for item in res["items"]]
        # Immediately populated in ec_tier1_summary without ever running hub.inbox_load!
        summaries = eng.cex.disk_cache.get_summary_batch([(d, "cex") for d in digests])
        assert len(summaries) == 2

    # Restart with fresh Engine: unlinked_count must hit ec_tier1_summary with ZERO get_tier1 calls!
    with closing(Engine(data_dir)) as eng2:
        monkeypatch.setattr(
            eng2.cex.disk_cache,
            "get_tier1",
            lambda *a, **kw: pytest.fail("overview-warmed ec_tier1_summary must avoid get_tier1 on restart"),
        )
        u_res = eng2.handle("hub.unlinked_count", {"rootId": args["rootId"]})
        assert u_res["ok"], u_res
        assert u_res["data"]["totalPendingEcCount"] == 2


def test_ec_link_hydrate_false_skips_resolve_and_persists(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with closing(Engine(tmp_path / "data")) as eng:
        d1, d2 = _d("fast_a"), _d("fast_b")
        root_id, _ = _seed_root(
            eng,
            tmp_path / "汇总",
            files=[
                ("方案C/a.cex", "cex", d1, None, 0),
                ("方案C/b.cex", "cex", d2, None, 0),
            ],
        )
        sample_id = _make_sample(eng, "方案C", "Sample-Fast")

        orig_resolve = eng.hub_store._resolve_ec_bindings
        monkeypatch.setattr(
            eng.hub_store,
            "_resolve_ec_bindings",
            lambda *a, **kw: pytest.fail("ec_link(hydrate=False) must not call _resolve_ec_bindings"),
        )
        fast = eng.handle(
            "hub.ec_link",
            {
                "sampleId": sample_id,
                "rootId": root_id,
                "hydrate": False,
                "items": [{"digest": d1, "kind": "cex", "relativePath": "方案C/a.cex", "fileName": "a.cex"}],
            },
        )
        assert fast["ok"], fast
        assert "links" not in fast["data"]
        assert fast["data"]["evictedFromSamples"] == []
        assert len(fast["data"]["undoOps"]) == 1

        # Restore resolver and confirm link persisted + default hydrate=True still returns links.
        monkeypatch.setattr(eng.hub_store, "_resolve_ec_bindings", orig_resolve)
        inbox = eng.handle("hub.inbox_load", {"rootId": root_id})
        assert inbox["ok"], inbox
        assert inbox["data"]["counts"]["ecLinked"] == 1
        assert inbox["data"]["counts"]["ecPending"] == 1

        hydrated = eng.handle(
            "hub.ec_link",
            {
                "sampleId": sample_id,
                "rootId": root_id,
                "items": [{"digest": d2, "kind": "cex", "relativePath": "方案C/b.cex", "fileName": "b.cex"}],
            },
        )
        assert hydrated["ok"], hydrated
        assert len(hydrated["data"]["links"]) == 1
        assert hydrated["data"]["links"][0]["digest"] == d2
