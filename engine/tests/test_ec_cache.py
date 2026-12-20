"""Exercise the real watch/overview/viewer path, replacing only the native SDK."""

from __future__ import annotations

import hashlib
import os
import sqlite3
import struct
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path

import pytest

from tests.test_ec_overview import (
    FakeCexFile,
    _cmd,
    _make_cycle,
    _sample_fit_dict,
    _synth_cv,
    _synth_eis,
    _wait_watch,
)
from xrd_engine.api.commands import Engine
from xrd_engine.database.db import SCHEMA_VERSION
from xrd_engine.electrochem import ec_cache, overview
from xrd_engine.electrochem.cex_native import CEX_MAGIC, CexError, LandCex
from xrd_engine.electrochem.cex_protocol import build_procedure_payload
from xrd_engine.electrochem.cex_viewer import CexViewer
from xrd_engine.electrochem.ec_cache import EcDiskCache


class FakeNative(FakeCexFile):
    def session_info(self):
        return {"channel": "001_2", "massMg": self.mass_mg, "note": "试验"}

    def test_events(self):
        return []

    def read_procedures(self):
        return []

    def close(self):
        pass


@pytest.fixture
def sdk(monkeypatch):
    opened = []
    cycles = [_make_cycle(0.4, 0.35 - i * 0.01, i_dis=0.04 if i == 0 else 0.2, v50=3.8 - i * 0.1)
              for i in range(6)]

    def native_open(self, path):
        blob = path.read_bytes()
        opened.append(blob)
        if blob.startswith(b"bad"):
            raise CexError("模拟文件被锁定")
        mass = struct.unpack_from("<f", blob, 0x1C)[0] * 1000 if blob.startswith(CEX_MAGIC) else 2.0
        return FakeNative(cycles, mass_mg=mass)

    monkeypatch.setattr(CexViewer, "resolve_dll", lambda self: (Path("fake.dll"), "test"))
    monkeypatch.setattr(LandCex, "__init__", lambda self, path: None)
    monkeypatch.setattr(LandCex, "open", native_open)
    return opened, cycles


def _watch(engine, tmp_path, files=None):
    root = tmp_path / "sources"
    root.mkdir()
    files = files or {"cell.cex": b"cell"}
    for name, blob in files.items():
        (root / name).write_bytes(blob)
    watch = _wait_watch(engine, _cmd(engine, "ec.watch_select", path=str(root))["task"])
    items = _cmd(engine, "ec.overview_list", rootId=watch["id"])["items"]
    assert len(items) == len(files)
    return {"rootId": watch["id"], "ids": [i["fileId"] for i in items]}


def _batch(engine, args, **options):
    items = _cmd(engine, "ec.overview_batch", **args, options=options)["items"]
    assert all(i["status"] == "ok" for i in items), items
    return items


def _counts(cache):
    return tuple(cache._connection().execute(
        "SELECT (SELECT count(*) FROM ec_file_index), (SELECT count(*) FROM ec_tier1_cache)"
    ).fetchone())


def test_restart_options_and_cache_invalidation(tmp_path, sdk, monkeypatch):
    opened, _ = sdk
    root = tmp_path / "library"
    with closing(Engine(root)) as e:
        args = _watch(e, tmp_path)
        cold = _batch(e, args)[0]
        assert cold["cacheSource"] == "none" and not cold["cached"]
        assert len(opened) == 1
        assert e.cex.disk_cache.path == root / "cache" / "ec_cache.db"
        assert e.db.query_one("PRAGMA user_version")[0] == SCHEMA_VERSION
        assert not e.db.query_one("SELECT 1 FROM sqlite_master WHERE name='ec_file_index'")
    with closing(Engine(root)) as e:
        monkeypatch.setattr(overview, "sha256_of_file", lambda p: pytest.fail("warm full read"))
        warm = _batch(e, args)[0]
        assert warm == {**cold, "cached": True, "cacheSource": "disk"}
        changed = _batch(e, args, cutoffCycle=4, ref1cMaG=200, activationLimitMaG=25,
                         excludeLastCycle=True, baseCycleOverrides={"cell.cex": 3})[0]
        assert changed["cacheSource"] == "memory"
        summary = changed["summary"]
        assert summary["baseCycle"] == 3 and summary["endCycle"] == 4
        assert summary["autoBaseCycle"] == 2
        assert summary["lastV50"] == pytest.approx(3.5)
        assert summary["voltageDecayMv"] == pytest.approx(100)
        assert [r["rateKey"] for r in summary["rateStages"]] == ["0.1C#1", "0.5C#1"]
        assert _batch(e, args, excludeLastCycle=True)[0]["summary"]["endCycle"] == 5
        e._invalidate_all_caches()
        assert not (e.cex.tier1_cache or e.cex.activation_cache or e.cex.protocol_cache or e.ec_overview._cache)
        assert _batch(e, args)[0] == warm
        assert len(opened) == 1


def test_procedure_memory_disk_and_duplicate_content(tmp_path, sdk):
    opened, cycles = sdk
    with closing(Engine(tmp_path / "library")) as e:
        args = _watch(e, tmp_path, {"a.cex": b"same", "copy.cex": b"same"})
        sql = []
        e.cex.disk_cache._connection().set_trace_callback(sql.append)
        a, b = _batch(e, args)
        assert sql.count("BEGIN IMMEDIATE") == sql.count("COMMIT") == 1
        assert a["summary"] == b["summary"]
        assert len(opened) == 1 and _counts(e.cex.disk_cache) == (2, 1)
        expected = build_procedure_payload(FakeNative(cycles))
        doc = _cmd(e, "cex.open", path=b["path"])
        for level in ("memory", "procedure", "disk"):
            if level == "disk":
                e.cex.clear_summary_caches()
            payload = _cmd(e, "cex.procedure", id=doc["id"])
            assert payload == expected
            payload["testEvents"].append({})
        assert len(opened) == 1
        e.cex.close_document(doc["id"])
    with closing(Engine(tmp_path / "library")) as e:
        assert all(i["cached"] for i in _batch(e, args))
        e._invalidate_all_caches()
        Path(b["path"]).rename(tmp_path / "sources" / "renamed.cex")
        watch = _wait_watch(e, _cmd(e, "ec.watch_select", path=str(tmp_path / "sources"))["task"])
        rows = _cmd(e, "ec.overview_list", rootId=watch["id"])["items"]
        renamed = next(r for r in rows if r["fileName"] == "renamed.cex")
        assert _batch(e, {"rootId": watch["id"], "ids": [renamed["fileId"]]})[0]["cacheSource"] == "disk"
        assert len(opened) == 1


def test_append_and_same_stamp_replacement_with_open_tab(tmp_path, sdk):
    opened, _ = sdk
    with closing(Engine(tmp_path / "library")) as e:
        args = _watch(e, tmp_path, {"cell.cex": bytes(8192)})
        first = _batch(e, args)[0]
        path = Path(first["path"])
        old = _cmd(e, "cex.open", path=str(path))
        for pos in (28, -1):
            st = path.stat()
            blob = bytearray(path.read_bytes())
            blob[pos] += 1
            path.write_bytes(blob)
            os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns))
            changed = _batch(e, args)[0]
            assert changed["stale"] and changed["digest"] == hashlib.sha256(blob).hexdigest()
            assert opened[-1] == blob
        assert e.cex.documents[old["id"]].digest == first["digest"]
        with path.open("ab") as f:
            f.write(b"append")
        assert _batch(e, args)[0]["stale"] and len(opened) == 4
        assert _batch(e, args)[0]["stale"] and len(opened) == 4


def test_change_during_hash_never_reuses_a_duplicate_or_writes_torn_index(tmp_path, sdk, monkeypatch):
    with closing(Engine(tmp_path / "library")) as e:
        args = _watch(e, tmp_path, {"a.cex": b"same", "b.cex": b"same"})
        original = overview.sha256_of_file

        def append_while_hashing(source):
            digest = original(source)
            if source.name == "b.cex":
                with source.open("ab") as stream:
                    stream.write(b"changed")
            return digest

        with monkeypatch.context() as m:
            m.setattr(overview, "sha256_of_file", append_while_hashing)
            items = _cmd(e, "ec.overview_batch", **args)["items"]
        assert [i["status"] for i in items] == ["ok", "error"]
        assert sdk[0] == [b"same", b"samechanged"]
        assert _counts(e.cex.disk_cache) == (1, 1)
        assert _batch(e, args)[1]["digest"] == hashlib.sha256(b"samechanged").hexdigest()
        assert _counts(e.cex.disk_cache) == (2, 2)


def test_failed_open_and_failed_extraction_never_persist(tmp_path, sdk, monkeypatch):
    with closing(Engine(tmp_path / "library")) as e:
        args = _watch(e, tmp_path, {"cell.cex": b"bad"})
        assert _cmd(e, "ec.overview_batch", **args)["items"][0]["status"] == "error"
        assert _counts(e.cex.disk_cache) == (0, 0)
        (tmp_path / "sources" / "cell.cex").write_bytes(b"fixed")
        with monkeypatch.context() as m:
            def fail(file, i):
                raise CexError("解析失败")
            m.setattr(overview, "compute_cycle_v50", fail)
            assert _cmd(e, "ec.overview_batch", **args)["items"][0]["status"] == "error"
            assert _counts(e.cex.disk_cache) == (0, 0)
        assert not e.cex.documents and not e.cex.tier1_cache
        assert _batch(e, args)[0]["cacheSource"] == "none"
        assert _counts(e.cex.disk_cache) == (1, 1)


def test_set_mass_invalidates_only_affected_index(tmp_path, sdk):
    blob = bytearray(64)
    blob[:4] = CEX_MAGIC
    struct.pack_into("<f", blob, 0x1C, 0.002)
    struct.pack_into("<I", blob, 0x3C, sum(struct.unpack_from("<30H", blob)))
    with closing(Engine(tmp_path / "library")) as e:
        args = _watch(e, tmp_path, {"cell.cex": blob, "copy.cex": blob})
        old = _batch(e, args)[0]
        doc = _cmd(e, "cex.open", path=old["path"])
        opened = e.cex._document(doc["id"])
        previous = e.cex._file(opened)
        old_fp = opened.quick_fp
        _cmd(e, "cex.set_mass", id=doc["id"], massMg=4)
        assert opened.quick_fp != old_fp and e.cex._file(opened) is not previous
        assert _cmd(e, "cex.open", path=old["path"])["id"] == doc["id"]
        assert not e.ec_overview._cache and not e.cex.tier1_cache
        assert _counts(e.cex.disk_cache) == (1, 1)
        items = _batch(e, args)
        assert items[0]["summary"]["massMg"] == pytest.approx(4)
        assert items[1]["summary"]["massMg"] == pytest.approx(2)


@pytest.mark.parametrize("damage", ["file", "version", "blob", "schema"])
def test_rebuild_and_version_gate(tmp_path, sdk, monkeypatch, damage):
    root = tmp_path / "library"
    with closing(Engine(root)) as e:
        args = _watch(e, tmp_path)
        first = _batch(e, args)[0]
        path = e.cex.disk_cache.path
    if damage == "file":
        path.write_bytes(b"not sqlite" * 100)
    elif damage == "schema":
        monkeypatch.setattr(ec_cache, "CEX_TIER1_SCHEMA_VER", 2)
    else:
        with closing(sqlite3.connect(path, isolation_level=None)) as conn:
            conn.execute("PRAGMA user_version=99" if damage == "version" else "UPDATE ec_tier1_cache SET payload=x'00'")
    with closing(Engine(root)) as e:
        assert _batch(e, args)[0] == first
        assert len(sdk[0]) == 2
        assert e.cex.disk_cache.get_tier1(first["digest"], "cex") is not None


def test_prune_and_hits_are_throttled(tmp_path, monkeypatch):
    with closing(EcDiskCache(tmp_path)) as disk:
        conn = disk._connection()
        assert conn.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
        assert conn.execute("PRAGMA synchronous").fetchone()[0] == 1
        disk.put_batch([(k, 9, 1, "fp", k, "CV") for k in "abcd"],
                       [(k, "CV", 1, {"pointCount": 6}) for k in "abcde"])
        now = time.time()
        count = conn.total_changes
        disk.touch_hits(["a"], [("a", "CV", 1)], now + 3500)
        assert count == conn.total_changes
        disk.touch_hits(["a"], [("a", "CV", 1)], now + 3700)
        assert count + 2 == conn.total_changes
        conn.execute("UPDATE ec_file_index SET last_hit_at=0 WHERE path_key='b'")
        assert disk.prune() == 3  # expired path b, orphaned b and e
        assert _counts(disk) == (3, 3)
        monkeypatch.setattr(ec_cache, "MAX_CACHE_ENTRIES", 1)
        disk.prune()
        assert _counts(disk) == (1, 1) and disk.get_tier1("a", "CV")
        monkeypatch.setattr(ec_cache, "MAX_CACHE_BYTES", 1)
        disk.prune()
        assert _counts(disk) == (0, 0)


def test_chi_restart_no_parse_and_dynamic_fit(tmp_path, monkeypatch):
    root = tmp_path / "library"
    with closing(Engine(root)) as e:
        args = _watch(e, tmp_path, {"cv.txt": _synth_cv(), "eis.txt": _synth_eis()})
        cold = _batch(e, args)
    with closing(Engine(root)) as e:
        with monkeypatch.context() as m:
            m.setattr(e.chi, "load_path", lambda p: pytest.fail("reparsed CHI"))
            warm = _batch(e, args)
        assert warm == [{**i, "cached": True, "cacheSource": "disk"} for i in cold]
        eis = next(i for i in warm if i["kind"] == "EIS")
        data = e.cex.disk_cache.get_tier1(eis["digest"], "EIS")
        assert not any(k.startswith("fit") for k in data)
        doc = _cmd(e, "chi.open", path=eis["path"])
        for rs in [4.1, 8.2]:
            e.chi.documents[doc["id"]].fit = _sample_fit_dict(rs=rs)
            fit = next(i for i in _batch(e, args) if i["kind"] == "EIS")["summary"]
            assert fit["fitSource"] == "session" and fit["fitRsOhm"] == rs


def test_lazy_v50_persists_only_required_cycles(tmp_path, sdk, monkeypatch):
    opened, cycles = sdk
    cycles.extend([cycles[-1]] * (1200 - len(cycles)))
    calls = []

    def v50(file, i):
        calls.append(i)
        return i / 1000, None

    monkeypatch.setattr(overview, "compute_cycle_v50", v50)
    root = tmp_path / "library"
    with closing(Engine(root)) as e:
        args = _watch(e, tmp_path)
        first = _batch(e, args)[0]
        assert calls == sorted({0, first["summary"]["autoBaseCycle"] - 1, 1199})
        calls.clear()
        sql = []
        e.cex.disk_cache._connection().set_trace_callback(sql.append)
        changed = _batch(e, args, cutoffCycle=50, baseCycle=10)[0]
        assert sql.count("BEGIN IMMEDIATE") == sql.count("COMMIT") == 1
        assert changed["summary"]["lastV50"] == 0.049
        assert calls == [9, 49] and len(opened) == 2
        data = e.cex.disk_cache.get_tier1(first["digest"], "cex")["cycles"]
        assert data["v50Mode"] == "lazy" and data["v50"]["49"] == 0.049
    with closing(Engine(root)) as e:
        assert _batch(e, args, cutoffCycle=50, baseCycle=10)[0]["summary"] == changed["summary"]
        assert calls == [9, 49] and len(opened) == 2


def test_concurrent_batches_and_prune(tmp_path):
    with closing(Engine(tmp_path / "library")) as e:
        args = _watch(e, tmp_path, {f"{i}.txt": _synth_cv(scan_rate=0.01 * i) for i in range(1, 17)})
        disk = e.cex.disk_cache

        def run(fid):
            try:
                if fid is None:
                    disk.prune()
                else:
                    _batch(e, {**args, "ids": [fid]})
            finally:
                e.db.close()

        with ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(run, [v for fid in args["ids"] for v in (fid, None)]))
        assert _counts(disk) == (16, 16)
        assert disk._connection().execute("PRAGMA integrity_check").fetchone()[0] == "ok"
