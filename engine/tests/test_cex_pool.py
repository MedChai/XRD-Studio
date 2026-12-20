"""Production watch/cache path; fake only the SDK or the spawn boundary where needed."""

from __future__ import annotations

import os
import sqlite3
import threading
import time
from concurrent.futures import Future
from contextlib import closing
from datetime import UTC, datetime

import pytest

from tests.test_cex_viewer import official_samples as official_samples
from tests.test_ec_cache import _batch, _cmd, _counts, _watch
from tests.test_ec_cache import sdk as sdk
from tests.test_ec_folder_watch import call, mark, refresh
from xrd_engine.api.commands import Engine
from xrd_engine.database.db import SYNC_TABLES
from xrd_engine.electrochem import cex_pool, ec_cache, overview
from xrd_engine.electrochem.cex_native import CexError, LandCex


def _list(e, args):
    result = _cmd(e, "ec.overview_list", rootId=args["rootId"])
    assert result["items"] == result["rows"]
    return result["items"]


def test_watch_first_seen_migrate_move_copy_and_flags(tmp_path, sdk):
    db_root = tmp_path / "db"
    source = tmp_path / "sources"
    with closing(Engine(db_root)) as e:
        args = _watch(e, tmp_path)
        db_path = e.db.db_path
        assert e.db.query_one("PRAGMA user_version")[0] == 16
        assert "ec_watch_files" not in SYNC_TABLES
        first = _list(e, args)[0]
        assert first["seenRevision"] == 1 and first["changeKind"] == "seen"
        assert datetime.fromisoformat(first["firstSeenAt"]).tzinfo == UTC
    with closing(sqlite3.connect(db_path, isolation_level=None)) as conn:
        conn.execute("ALTER TABLE ec_watch_files DROP COLUMN first_seen_at")
        conn.execute("PRAGMA user_version=15")
    with closing(Engine(db_root)) as e:
        assert _list(e, args)[0]["firstSeenAt"] is None
        (source / "cell.cex").write_bytes(b"updated")
        (source / "fresh.cex").write_bytes(b"new")
        refresh(e)
        old, fresh = _list(e, args)
        assert old["firstSeenAt"] is None and old["changeKind"] == "updated"
        assert fresh["changeKind"] == "new" and fresh["seenRevision"] == 0
        joined = fresh["firstSeenAt"]
        assert datetime.fromisoformat(joined).tzinfo == UTC
        (source / "fresh.cex").rename(source / "renamed.cex")
        snapshot = refresh(e)
        assert _list(e, args)[1]["firstSeenAt"] == joined
        items = _batch(e, {"rootId": args["rootId"], "ids": [old["fileId"], fresh["fileId"]]})
        assert [(x["changeKind"], x["firstSeenAt"]) for x in items] == [("updated", None), ("new", joined)]
        mark(e, snapshot)
        assert all(r["changeKind"] == "seen" for r in _list(e, args))
        dest = source / "copies"
        dest.mkdir()
        call(e, "copy", rootId=args["rootId"], key="renamed.cex", targetDir=str(dest))
        copy = next(r for r in _list(e, args) if r["folderPath"] == "copies")
        assert datetime.fromisoformat(copy["firstSeenAt"]).tzinfo == UTC
        assert copy["changeKind"] == "seen"
    with closing(Engine(db_root)) as e:
        assert _list(e, args)[0]["firstSeenAt"] is None


@pytest.mark.parametrize(("events", "expected"), [
    ([], "unknown"), ([{"category": "complete"}], "completed"),
    ([{"category": "complete"}, {"category": "user_stop"}, {"category": "mass_changed"}], "user_stopped"),
    ([{"category": "abnormal_end", "code": 1}], "unknown"),
    ([{"category": "abnormal_end", "code": 1028}], "protected_or_abnormal"),
    ([{"category": "complete"}, {"category": "restart_info"}], "unknown"),
    *[([{"category": cat}], "protected_or_abnormal") for cat in
      ("voltage_protect", "safety_protect", "pc_protect", "abnormal_exit", "cv_inherit_fail")],
])
def test_terminal_events_and_no_discharge_priority(events, expected):
    data = {"testEvents": events, "cycles": {"qDischarge": [None, 0, -1]}}
    assert overview._terminal(data) == "no_discharge"
    data["cycles"]["qDischarge"].append(0.1)
    assert overview._terminal(data) == expected


def test_full_file_discharge_independent_of_cutoff_and_restart(tmp_path, sdk, monkeypatch):
    source = tmp_path / "db"
    with closing(Engine(source)) as e:
        args = _watch(e, tmp_path, {"a.cex": b"unit1", "b.cex": b"unit2"})
        original = overview.extract_cex_tier1

        def extract(native, **kw):
            data = original(native, **kw)
            data["testEvents"] = [{"category": "complete"}]
            data["cycles"]["qDischarge"] = [0] * 6
            if len(sdk[0]) == 2:
                data["cycles"]["qDischarge"][-1] = 0.1
            return data

        monkeypatch.setattr(overview, "extract_cex_tier1", extract)
        items = _batch(e, args, cutoffCycle=1, excludeLastCycle=True)
        assert [(i["terminalStatus"], i["hasNoDischarge"]) for i in items] == [
            ("no_discharge", True), ("completed", False),
        ]
        assert [i["cacheHint"] for i in _list(e, args)] == ["memory", "memory"]
    with closing(Engine(source)) as e:
        assert [i["cacheHint"] for i in _list(e, args)] == ["disk", "disk"]
        assert [i["terminalStatus"] for i in _batch(e, args)] == ["no_discharge", "completed"]


def _submitter(monkeypatch, e, callback=None):
    submitted = []

    def submit(candidate, dll):
        future = Future()
        submitted.append(candidate)
        try:
            data = ec_cache.extract_cex_tier1(LandCex(dll).open(candidate.path))
        except CexError as exc:
            future.set_exception(exc)
        else:
            if callback:
                callback(candidate)
            future.set_result((data, None))
        return future

    monkeypatch.setattr(e.ec_overview.pool, "submit", submit)
    monkeypatch.setattr(e.ec_overview.pool, "workers", 4)
    return submitted


def test_parallel_sort_dedup_one_transaction_errors_and_torn_snapshot(tmp_path, sdk, monkeypatch):
    with closing(Engine(tmp_path / "db")) as e:
        args = _watch(e, tmp_path, {"a.cex": b"longest", "b.cex": b"x", "c.cex": b"x",
                                    "d.cex": b"bad", "e.cex": b"grow"})

        def append(candidate):
            if candidate.path.name == "e.cex":
                candidate.path.write_bytes(b"growing")

        submitted = _submitter(monkeypatch, e, append)
        sql = []
        e.cex.disk_cache._connection().set_trace_callback(sql.append)
        items = _cmd(e, "ec.overview_batch", **args)["items"]
        assert [i["fileId"] for i in items] == args["ids"]
        assert [i["status"] for i in items] == ["ok", "ok", "ok", "error", "error"]
        assert [i.stamp[2] for i in submitted] == [1, 3, 4, 7]
        assert sql.count("BEGIN IMMEDIATE") == sql.count("COMMIT") == 1
        assert _counts(e.cex.disk_cache) == (3, 2)
        assert [i["cacheHint"] for i in _list(e, args)] == ["memory"] * 3 + ["none"] * 2
        assert len(_batch(e, {**args, "ids": args["ids"][:3]})) == 3
        assert len(submitted) == 4


def test_spawn_unavailable_falls_back_to_serial(tmp_path, sdk, monkeypatch):
    with closing(Engine(tmp_path / "db")) as e:
        args = _watch(e, tmp_path, {f"{i}.cex": bytes(i + 1) for i in range(3)})

        def unavailable(*args):
            raise OSError("spawn unavailable")

        monkeypatch.setattr(e.ec_overview.pool, "submit", unavailable)
        assert len(_batch(e, args)) == len(sdk[0]) == 3
        assert _counts(e.cex.disk_cache) == (3, 3)


def test_crashed_child_does_not_fail_siblings_or_retry_bad_input_in_engine(tmp_path, sdk, monkeypatch):
    with closing(Engine(tmp_path / "db")) as e:
        args = _watch(e, tmp_path, {"a.cex": b"a", "b.cex": b"b", "c.cex": b"c"})
        pool = e.ec_overview.pool
        _submitter(monkeypatch, e)
        healthy = pool.submit

        def failed():
            future = Future()
            future.set_exception(cex_pool.BrokenProcessPool("simulated crash"))
            return future

        monkeypatch.setattr(pool, "submit_batch", lambda items, dll: {i.digest: failed() for i in items})
        monkeypatch.setattr(pool, "submit", lambda i, dll: failed() if i.path.name == "b.cex" else healthy(i, dll))
        items = _cmd(e, "ec.overview_batch", **args)["items"]
        assert [item["status"] for item in items] == ["ok", "error", "ok"]
        assert _counts(e.cex.disk_cache) == (2, 2)
        assert sdk[0] == [b"a", b"c"]


def _wait_idle(e):
    deadline = time.monotonic() + 5
    while e.ec_overview._threads and time.monotonic() < deadline:
        time.sleep(0.01)
    assert not e.ec_overview._threads


def test_prewarm_yields_cancels_and_reuses_cache(tmp_path, sdk, monkeypatch):
    with closing(Engine(tmp_path / "db")) as e:
        _watch(e, tmp_path, {"a.cex": b"aa", "b.cex": b"b"})
        root = tmp_path / "sources"
        submitted = _submitter(monkeypatch, e)
        warm = "ec.overview_prewarm"
        with e.ec_overview.pool.foreground():
            assert _cmd(e, warm, rootPath=str(root)) == {"started": True, "queued": 2, "alreadyCached": 0}
            assert _cmd(e, warm, cancel=True)["cancelled"]
            _wait_idle(e)
            assert not submitted
            assert _cmd(e, warm, rootPath=str(root))["started"]
            assert _cmd(e, warm, folder=str(root), paths=["b.cex", "../outside.cex"])["queued"] == 1
            assert not submitted
        _wait_idle(e)
        assert [c.path.name for c in submitted] == ["b.cex"]
        assert _cmd(e, warm, rootPath=str(root))["alreadyCached"] == 1
        _wait_idle(e)
        assert _cmd(e, warm, rootPath=str(root)) == {"started": False, "queued": 0, "alreadyCached": 2}
        assert _counts(e.cex.disk_cache) == (2, 2)


def test_prewarm_inflight_cancel_no_publish_and_foreground_priority(tmp_path, sdk, monkeypatch):
    with closing(Engine(tmp_path / "db")) as e:
        args = _watch(e, tmp_path, {"a.cex": b"a", "b.cex": b"bb"})
        pool = e.ec_overview.pool
        monkeypatch.setattr(pool, "background", 1)
        started = threading.Event()
        job = Future()

        def submit(item, dll):
            started.set()
            return job

        monkeypatch.setattr(pool, "submit", submit)
        assert _cmd(e, "ec.overview_prewarm", rootPath=str(tmp_path / "sources"))["started"]
        assert started.wait(3)
        assert _cmd(e, "ec.overview_prewarm", cancel=True)["cancelled"]
        job.set_result(({}, None))
        _wait_idle(e)
        assert _counts(e.cex.disk_cache) == (0, 0)
        original = e.cex.open

        def observe(p):
            assert not pool.available.is_set()
            return original(p)

        monkeypatch.setattr(e.cex, "open", observe)
        _batch(e, args)
        assert pool.available.is_set()
        _cmd(e, "cex.open", path=str(tmp_path / "sources" / "a.cex"))
        assert pool.available.is_set()


def test_viewer_lru_same_stamp_replacement_and_release(tmp_path, sdk):
    with closing(Engine(tmp_path / "db")) as e:
        docs = []
        for i in range(4):
            path = tmp_path / f"{i}.cex"
            path.write_bytes(bytes(i + 1))
            docs.append(_cmd(e, "cex.open", path=str(path)))
        v = e.cex
        a = v._document(docs[0]["id"])
        assert v._file(a) is v._handles[a.id][0]
        assert len(sdk[0]) == 4
        assert _cmd(e, "cex.open", path=str(a.source))["id"] == a.id
        old = a.source.stat()
        a.source.write_bytes(b"x")
        os.utime(a.source, ns=(old.st_atime_ns, old.st_mtime_ns))
        changed = _cmd(e, "cex.open", path=str(a.source))
        assert changed["id"] != a.id and len(v._handles) == 4
        assert docs[1]["id"] not in v._handles
        assert a.path.read_bytes() == b"\x00"
        assert v.get_tier1(a.digest) is not None
        v.close_document(a.id)
        assert a.id not in v._handles and not a.path.exists()
    assert not v._handles


def test_real_spawn_first_view_and_shutdown(tmp_path, official_samples, monkeypatch):
    monkeypatch.setenv("XRD_CEX_WORKERS", "2")
    monkeypatch.setattr(cex_pool, "_IDLE_SECONDS", 0.15)
    files = {p.name: p.read_bytes() for p in sorted(official_samples.glob("*.cex"), key=lambda p: p.stat().st_size)[:5]}
    with closing(Engine(tmp_path / "db")) as e:
        args = _watch(e, tmp_path, files)
        items = _batch(e, args)
        assert len({i["digest"] for i in items}) >= 3
        assert _counts(e.cex.disk_cache)[0] == len(files)
        assert e.cex.disk_cache._connection().execute("SELECT count(*) FROM ec_cex_display").fetchone()[0] >= 1
        source = next(i for i in items if i["summary"]["totalCycles"])
        doc = _cmd(e, "cex.open", path=source["path"])
        did = doc["id"]
        plots = {kind: _cmd(e, "cex.plot", id=did, kind=kind) for kind in ("time", "cycles")}
        page = _cmd(e, "cex.page", id=did, level="cycles", count=60)
        assert not e.cex._handles
        e.cex.clear_summary_caches()
        e.cex.plot_cache.clear()
        monkeypatch.setattr(e.cex, "_first_view", lambda doc: None)
        monkeypatch.setattr(e.cex, "_session_tier1", lambda digest: None)
        assert plots == {kind: _cmd(e, "cex.plot", id=did, kind=kind) for kind in plots}
        assert page == _cmd(e, "cex.page", id=did, level="cycles", count=60)
        assert did in e.cex._handles
        deadline = time.monotonic() + 5
        while e.ec_overview.pool._executor is not None and time.monotonic() < deadline:
            time.sleep(0.02)
        assert e.ec_overview.pool._executor is None
    assert not any(t.name == "cex-prewarm" for t in threading.enumerate())
