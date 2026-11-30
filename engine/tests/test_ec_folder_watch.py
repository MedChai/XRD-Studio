import os
import time
from pathlib import Path
from threading import Event

import pytest

from xrd_engine.api.commands import Engine
from xrd_engine.electrochem import folder_scan

EMPTY = {"new": 0, "updated": 0}
EIS = b"A.C. Impedance\nInstrument Model: CHI760E\n"


def call(engine, name, **payload):
    result = engine.handle(f"ec.watch_{name}", payload)
    assert result["ok"], result
    return result["data"]


def wait(engine, task, expected="complete"):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        result = call(engine, "status", taskId=task["id"])
        if result["status"] not in {"queued", "running", "cancelling"}:
            assert result["status"] == expected, result
            return call(engine, "state")["root"]
        time.sleep(0.01)
    pytest.fail("Folder scan did not finish")


def refresh(engine, expected="complete"):
    root = call(engine, "state")["root"]
    return wait(engine, call(engine, "start", rootId=root["id"]), expected)


def mark(engine, root, key="", subtree=True):
    return call(engine, "seen", rootId=root["id"], key=key, subtree=subtree, version=root["version"])["root"]


def listing(engine, root, key=""):
    return {row["key"]: row for row in call(engine, "listing", rootId=root["id"], key=key)["entries"]}


@pytest.fixture
def engine(tmp_path):
    instance = Engine(tmp_path / "library")
    yield instance
    instance.close()


def test_baseline_restart_and_mixed_changelog(tmp_path, engine):
    root = tmp_path / "source"
    cex = root / "cycles" / "A01.CEX"
    cex.parent.mkdir(parents=True)
    eis = root / "eis" / "B02.txt"
    eis.parent.mkdir()
    cex.write_bytes(b"initial")
    (root / "xrd.txt").write_text("1,2\n3,4\n")
    (root / "unsupported.csv").write_bytes(b"Linear Sweep Voltammetry\n")
    (root / "cv.csv").write_bytes(b"Cyclic Voltammetry\n")
    baseline = wait(engine, call(engine, "select", path=str(root))["task"])
    assert baseline["changes"] == EMPTY
    assert set(listing(engine, baseline)) == {"cycles", "eis", "cv.csv"}
    assert not engine.handle("ec.watch_select", {"path": root.anchor})["ok"]
    assert call(engine, "state")["root"]["id"] == baseline["id"]

    eis.write_bytes(EIS)
    cex.write_bytes(b"initial and new cycles")
    engine.close()
    with_restarted = Engine(tmp_path / "library")
    try:
        snapshot = refresh(with_restarted)
        assert snapshot["changes"] == {"new": 1, "updated": 1}
        branches = listing(with_restarted, snapshot)
        assert branches["cycles"]["changes"] == {"new": 0, "updated": 1}
        assert branches["eis"]["changes"] == {"new": 1, "updated": 0}
        assert [row["name"] for row in listing(with_restarted, snapshot, "eis").values()] == ["B02.txt"]
        assert mark(with_restarted, snapshot, "cycles")["changes"] == {"new": 1, "updated": 0}

        eis.write_bytes(EIS + b"bigger")
        snapshot = refresh(with_restarted)
        assert snapshot["changes"] == {"new": 1, "updated": 0}
        assert mark(with_restarted, snapshot)["changes"] == EMPTY
        mtime = eis.stat().st_mtime_ns + 1_000_000
        os.utime(eis, ns=(mtime, mtime))
        assert refresh(with_restarted)["changes"] == EMPTY
        eis.write_bytes(EIS)
        assert refresh(with_restarted)["changes"] == {"new": 0, "updated": 1}
        eis.write_bytes(EIS + b"bigger")
        assert refresh(with_restarted)["changes"] == EMPTY
    finally:
        with_restarted.close()


def test_stale_directory_ack_and_move_preserve_exact_seen_content(tmp_path, engine):
    root = tmp_path / "source"
    group = root / "group"
    group.mkdir(parents=True)
    path = group / "a.cex"
    path.write_bytes(b"baseline")
    wait(engine, call(engine, "select", path=str(root))["task"])
    path.write_bytes(b"new scan content")
    shown = refresh(engine)
    renamed = root / "moved.cex"
    path.rename(renamed)
    assert refresh(engine)["changes"] == {"new": 0, "updated": 1}
    assert mark(engine, shown, "group")["changes"] == EMPTY

    renamed.write_bytes(b"second revision of file")
    shown = refresh(engine)
    renamed.write_bytes(b"a further update after UI request")
    latest = refresh(engine)
    assert mark(engine, shown, "moved.cex", subtree=False)["changes"] == {"new": 0, "updated": 1}
    assert mark(engine, latest)["changes"] == EMPTY
    assert mark(engine, shown)["changes"] == EMPTY
    (root / "copy.cex").write_bytes(renamed.read_bytes())
    assert refresh(engine)["changes"] == {"new": 1, "updated": 0}
    renamed.unlink()
    assert refresh(engine)["removed"] == 1


def test_unavailable_subtree_is_deferred_then_recovered(tmp_path, engine, monkeypatch):
    root = tmp_path / "source"
    blocked = root / "blocked"
    blocked.mkdir(parents=True)
    source = blocked / "old.cex"
    source.write_bytes(b"first")
    scandir = os.scandir
    deny = True

    def controlled(path):
        if deny and Path(path) == blocked:
            raise PermissionError("denied")
        return scandir(path)

    monkeypatch.setattr(folder_scan.os, "scandir", controlled)
    baseline = wait(engine, call(engine, "select", path=str(root))["task"])
    assert baseline["issues"] == ["blocked"]
    assert baseline["changes"] == EMPTY
    deny = False
    assert refresh(engine)["changes"] == EMPTY
    assert set(listing(engine, baseline, "blocked")) == {"blocked/old.cex"}
    source.write_bytes(b"first and second")
    assert refresh(engine)["changes"] == {"new": 0, "updated": 1}
    deny = True
    partial = refresh(engine)
    assert partial["changes"] == {"new": 0, "updated": 1}
    assert partial["removed"] == 0
    assert partial["issues"] == ["blocked"]
    root.rename(tmp_path / "detached")
    offline = refresh(engine, "unavailable")
    assert offline == partial


def test_cancel_before_first_commit_and_serialize_root_switch(tmp_path, engine, monkeypatch):
    first, second = tmp_path / "first", tmp_path / "second"
    first.mkdir()
    second.mkdir()
    (first / "source.cex").write_bytes(b"initial scan")
    entered = Event()
    proceed = Event()
    read = folder_scan._read_candidate

    def controlled(candidate, progress):
        if candidate.path.parent == first:
            entered.set()
            assert proceed.wait(5)
        return read(candidate, progress)

    monkeypatch.setattr(folder_scan, "_read_candidate", controlled)
    start = call(engine, "select", path=str(first))
    assert entered.wait(5)
    assert call(engine, "start", rootId=start["root"]["id"])["id"] == start["task"]["id"]
    assert call(engine, "cancel", taskId=start["task"]["id"])["status"] == "cancelling"
    switched = call(engine, "select", path=str(second))
    assert switched["task"]["status"] == "queued"
    proceed.set()
    assert wait(engine, switched["task"])["changes"] == EMPTY
    assert call(engine, "status", taskId=start["task"]["id"])["status"] == "superseded"
    again = call(engine, "select", path=str(first))
    assert again["root"]["version"] == 0
    assert wait(engine, again["task"])["changes"] == EMPTY


def test_ack_while_worker_is_reading_does_not_clear_a_later_update(tmp_path, engine, monkeypatch):
    root = tmp_path / "source"
    root.mkdir()
    path = root / "a.cex"
    path.write_bytes(b"initial version")
    wait(engine, call(engine, "select", path=str(root))["task"])
    path.write_bytes(b"second, readable in the sidebar")
    shown = refresh(engine)
    path.write_bytes(b"third, currently being scanned")
    reading = Event()
    proceed = Event()
    read = folder_scan._read_candidate

    def pause(candidate, progress):
        reading.set()
        assert proceed.wait(5)
        return read(candidate, progress)

    monkeypatch.setattr(folder_scan, "_read_candidate", pause)
    task = call(engine, "start", rootId=shown["id"])
    assert reading.wait(5)
    try:
        assert mark(engine, shown)["changes"] == EMPTY
    finally:
        proceed.set()
    assert wait(engine, task)["changes"] == {"new": 0, "updated": 1}


def test_changed_file_during_read_keeps_previous_snapshot(tmp_path, engine, monkeypatch):
    source = tmp_path / "source"
    source.mkdir()
    path = source / "a.cex"
    path.write_bytes(b"first")
    wait(engine, call(engine, "select", path=str(source))["task"])
    path.write_bytes(b"second version")
    read = folder_scan.ScanProgress.read

    def grow_during_read(self, size):
        read(self, size)
        if self.bytes_read == size:
            with path.open("ab") as target:
                target.write(b" appended")

    with monkeypatch.context() as patch:
        patch.setattr(folder_scan.ScanProgress, "read", grow_during_read)
        deferred = refresh(engine)
    assert deferred["changes"] == EMPTY
    assert deferred["issues"] == ["a.cex"]
    assert refresh(engine)["changes"] == {"new": 0, "updated": 1}
