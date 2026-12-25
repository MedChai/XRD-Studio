"""Regression tests for Item 31 backend: v2 Hub CEX summary fields & zero-reparse Tier-1 backfill."""

from __future__ import annotations

from contextlib import closing
from pathlib import Path

import pytest

from tests.test_ec_cache import FakeNative, _watch
from tests.test_ec_cache import sdk as _sdk_fixture
from tests.test_ec_overview import _cmd, _make_cycle
from tests.test_item28_inbox_archive import _d, _seed_root
from xrd_engine.api.commands import Engine
from xrd_engine.database.db import SCHEMA_VERSION
from xrd_engine.electrochem.ec_cache import (
    CEX_TIER1_SCHEMA_VER,
    extract_cex_tier1,
)
from xrd_engine.electrochem.hub_store import (
    HUB_CEX_SUMMARY_VER,
    cex_tier1_to_hub_summary,
)

sdk = _sdk_fixture


class _ProgramFakeNative(FakeNative):
    def __init__(self, cycles, *, mass_mg: float = 2.0, channel: str = "006_1", start_time: str = "2026-11-20 10:00:00"):
        super().__init__(cycles, mass_mg=mass_mg)
        self._channel = channel
        self._start_time = start_time

    def session_info(self):
        return {
            "channel": self._channel,
            "massMg": self.mass_mg,
            "startTime": self._start_time,
            "note": "Item31",
            "programs": [{"name": "0.1C活化3圈-0.5C循环200圈", "startTime": self._start_time}],
        }


def _cycling_tier1_payload(*, mass_mg: float = 2.0) -> dict:
    # 3 activation cycles at 0.1C (0.04 mA) + 5 formal cycling cycles at 0.5C (0.20 mA)
    cycles = [
        _make_cycle(0.42, 0.36, i_dis=0.04, v50=3.80),
        _make_cycle(0.37, 0.365, i_dis=0.04, v50=3.80),
        _make_cycle(0.368, 0.364, i_dis=0.04, v50=3.80),
        _make_cycle(0.36, 0.35, i_dis=0.20, v50=3.75),
        _make_cycle(0.352, 0.346, i_dis=0.20, v50=3.74),
        _make_cycle(0.348, 0.342, i_dis=0.20, v50=3.73),
        _make_cycle(0.344, 0.338, i_dis=0.20, v50=3.72),
        _make_cycle(0.340, 0.315, i_dis=0.20, v50=3.71),
    ]
    return extract_cex_tier1(_ProgramFakeNative(cycles, mass_mg=mass_mg))


def test_schema_versions_unchanged_for_item31() -> None:
    assert SCHEMA_VERSION == 16
    assert CEX_TIER1_SCHEMA_VER == 1
    assert HUB_CEX_SUMMARY_VER == 2


def test_cex_tier1_to_hub_summary_emits_v2_cycling_fields() -> None:
    payload = _cycling_tier1_payload(mass_mg=2.0)
    summary = cex_tier1_to_hub_summary(payload)

    assert summary["v"] == 2
    assert summary["totalCycles"] == 8
    # First cycle charge = 0.42 mAh / 0.002 g = 210.0 mAh/g
    assert summary["firstSqCharge"] == pytest.approx(210.0, abs=0.2)
    # First cycle discharge = 0.36 mAh / 0.002 g = 180.0 mAh/g
    assert summary["firstSqDischarge"] == pytest.approx(180.0, abs=0.2)
    assert summary["ice"] == pytest.approx(180.0 / 210.0 * 100.0, abs=0.2)
    # Activation = 3 cycles, formal cycling starts at cycle 4 (0.35 mAh -> 175.0 mAh/g)
    assert summary["activationCount"] == 3
    assert summary["baseCycle"] == 4
    assert summary["baseSqDischarge"] == pytest.approx(175.0, abs=0.2)
    # End cycle = 8 (0.315 mAh -> 157.5 mAh/g), retention = 157.5 / 175.0 = 90.0%
    assert summary["endCycle"] == 8
    assert summary["endSqDischarge"] == pytest.approx(157.5, abs=0.2)
    assert summary["retention"] == pytest.approx(90.0, abs=0.2)


def test_prefetch_summaries_backfills_v1_from_tier1_without_land_reparse(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_dir = tmp_path / "data"
    d1 = _d("legacy_v1_cell")
    tier1 = _cycling_tier1_payload(mass_mg=2.0)

    with closing(Engine(data_dir)) as eng:
        root_id, _ = _seed_root(
            eng,
            tmp_path / "汇总",
            files=[("方案A/legacy_v1.cex", "cex", d1, None, 0)],
        )
        # Seed Tier-1 cache AND an old v=1 summary missing the 5 new Item 31 fields
        eng.cex.disk_cache.put_batch([], [(d1, "cex", CEX_TIER1_SCHEMA_VER, tier1)])
        legacy_summary = {
            "v": 1,
            "programType": "cycling",
            "programTypeLabel": "常规循环",
            "totalCycles": 8,
            "firstSqDischarge": 180.0,
            "endSqDischarge": 157.5,
            "ice": 85.7,
            "retention": 90.0,
            "healthFlag": "ok",
            "healthReasons": [],
        }
        eng.cex.disk_cache.put_summary_batch([(d1, "cex", legacy_summary)])

        # Guard: LAND native parser must NEVER be invoked during backfill!
        monkeypatch.setattr(
            eng.cex,
            "open",
            lambda *a, **kw: pytest.fail("v1->v2 backfill must use ec_tier1_cache and never call LAND open"),
        )

        # Prefetch via hub_store should lazily upgrade v1 -> v2 from ec_tier1_cache
        summaries = eng.hub_store._prefetch_summaries([(d1, "cex")])
        upgraded = summaries[(d1, "cex")]
        assert upgraded["v"] == 2
        assert upgraded["firstSqCharge"] == pytest.approx(210.0, abs=0.2)
        assert upgraded["baseCycle"] == 4
        assert upgraded["baseSqDischarge"] == pytest.approx(175.0, abs=0.2)
        assert upgraded["endCycle"] == 8
        assert upgraded["activationCount"] == 3

        # Confirm upgraded v=2 summary was persisted back to ec_tier1_summary
        persisted = eng.cex.disk_cache.get_summary_batch([(d1, "cex")])[(d1, "cex")]
        assert persisted["v"] == 2
        assert persisted["baseSqDischarge"] == pytest.approx(175.0, abs=0.2)

        # Second call hits ec_tier1_summary directly with ZERO get_tier1 calls!
        monkeypatch.setattr(
            eng.cex.disk_cache,
            "get_tier1",
            lambda *a, **kw: pytest.fail("fresh v2 summary must not re-read ec_tier1_cache"),
        )
        inbox = eng.handle("hub.inbox_load", {"rootId": root_id})
        assert inbox["ok"], inbox
        assert inbox["data"]["counts"]["ecPending"] == 1


def test_overview_batch_writes_v2_summary_to_cache(tmp_path: Path, sdk) -> None:
    data_dir = tmp_path / "data"
    with closing(Engine(data_dir)) as eng:
        args = _watch(eng, tmp_path, {"v2_cell.cex": b"v2-cell"})
        res = _cmd(eng, "ec.overview_batch", **args, options={})
        assert all(item["status"] == "ok" for item in res["items"])
        digest = res["items"][0]["digest"]
        stored = eng.cex.disk_cache.get_summary_batch([(digest, "cex")])[(digest, "cex")]
        assert stored["v"] == 2
        for key in ("firstSqCharge", "baseCycle", "baseSqDischarge", "endCycle", "activationCount"):
            assert key in stored
