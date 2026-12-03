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


def test_watch_rename_file_and_folder_updates_disk_watch_archive_and_sessions(tmp_path, engine):
    root = tmp_path / "source"
    cycles = root / "cycles"
    eis_dir = root / "eis"
    cycles.mkdir(parents=True)
    eis_dir.mkdir()
    cex = cycles / "A01.cex"
    eis = eis_dir / "B02.txt"
    cex.write_bytes(b"cex-data")
    eis.write_text('A.C. Impedance\nInstrument Model: CHI760E\nFreq/Hz, Z\'/ohm, Z"/ohm, Z/ohm, Phase/deg\n1000, 10, -2, 10.2, -11.3\n100, 15, -5, 15.8, -18.4\n')

    baseline = wait(engine, call(engine, "select", path=str(root))["task"])

    proj = engine.handle("projects.create", {"name": "P1"})["data"]["projectId"]
    sample = engine.handle("samples.create", {"project_id": proj, "name": "S1"})["data"]["sampleId"]
    opened_chi = engine.handle("chi.open", {"path": str(eis)})
    assert opened_chi["ok"], opened_chi
    archived = engine.handle("ec.archive", {"sample_id": sample, "items": [{"path": str(eis), "name": "B02"}]})
    assert archived["ok"] and len(archived["data"]["imported"]) == 1
    chi_id = archived["data"]["imported"][0]["chiId"]

    # 重命名文件（传不含扩展名的名称也会自动保留原扩展名）
    renamed = call(engine, "rename", rootId=baseline["id"], key="eis/b02.txt", newName="B02_renamed")
    new_eis = eis_dir / "B02_renamed.txt"
    assert not eis.exists() and new_eis.is_file()
    assert renamed["newName"] == "B02_renamed.txt"

    eis_entries = listing(engine, renamed["root"], "eis")
    assert set(eis_entries) == {"eis/b02_renamed.txt"}
    assert eis_entries["eis/b02_renamed.txt"]["changes"] == EMPTY
    assert eis_entries["eis/b02_renamed.txt"]["archived"]["sample"] == "S1"

    # 归档记录的原始路径与已打开的 CHI 文档同步更新
    located = engine.handle("meta.file_path", {"table": "chi_datasets", "id": chi_id, "kind": "source"})
    assert located["ok"] and Path(located["data"]["path"]) == new_eis
    chi_doc = engine.chi.documents[opened_chi["data"]["id"]]
    assert Path(chi_doc.source) == new_eis
    assert chi_doc.filename == "B02_renamed.txt"

    # Windows 下仅改大小写也应成功
    case_res = call(engine, "rename", rootId=baseline["id"], key="eis/b02_renamed.txt", newName="b02_renamed.txt")
    assert case_res["newName"] == "b02_renamed.txt"

    # 非法名称、扩展名不一致或重名冲突均拒绝
    assert not engine.handle("ec.watch_rename", {"rootId": baseline["id"], "key": "eis/b02_renamed.txt", "newName": "bad.csv"})["ok"]
    assert not engine.handle("ec.watch_rename", {"rootId": baseline["id"], "key": "eis/b02_renamed.txt", "newName": "a/b.txt"})["ok"]
    (eis_dir / "other.txt").write_bytes(b"x")
    assert not engine.handle("ec.watch_rename", {"rootId": baseline["id"], "key": "eis/b02_renamed.txt", "newName": "other.txt"})["ok"]

    # 重命名子文件夹，子文件跟着同步且不误报 New
    folder_res = call(engine, "rename", rootId=baseline["id"], key="cycles", newName="cycles_v2")
    assert not cycles.exists() and (root / "cycles_v2" / "A01.cex").is_file()
    root_entries = listing(engine, folder_res["root"])
    assert "cycles_v2" in root_entries and "cycles" not in root_entries
    assert listing(engine, folder_res["root"], "cycles_v2")["cycles_v2/a01.cex"]["changes"] == EMPTY


def test_watch_copy_file_and_folder_with_provenance_badges_and_conflicts(tmp_path, engine):
    root = tmp_path / "source"
    raw = root / "raw"
    selected = root / "selected"
    raw.mkdir(parents=True)
    selected.mkdir()
    eis = raw / "eis_01.txt"
    eis.write_bytes(EIS)
    outside = tmp_path / "outside"
    outside.mkdir()

    baseline = wait(engine, call(engine, "select", path=str(root))["task"])

    # 复制单个文件到外部目录
    copied = call(engine, "copy", rootId=baseline["id"], key="raw/eis_01.txt", targetDir=str(outside))
    assert copied["status"] == "copied"
    assert (outside / "eis_01.txt").is_file()
    raw_entries = listing(engine, copied["root"], "raw")
    assert raw_entries["raw/eis_01.txt"]["copiedTo"]["count"] == 1
    assert Path(raw_entries["raw/eis_01.txt"]["copiedTo"]["lastTarget"]) == outside / "eis_01.txt"

    # 冲突检测：ask 返回 conflict；rename 保留两者；overwrite 覆盖
    conflict = call(engine, "copy", rootId=baseline["id"], key="raw/eis_01.txt", targetDir=str(outside), conflict="ask")
    assert conflict["status"] == "conflict" and conflict["name"] == "eis_01.txt"

    keep_both = call(engine, "copy", rootId=baseline["id"], key="raw/eis_01.txt", targetDir=str(outside), conflict="rename")
    assert keep_both["status"] == "copied"
    assert (outside / "eis_01 (副本).txt").is_file()
    assert listing(engine, keep_both["root"], "raw")["raw/eis_01.txt"]["copiedTo"]["count"] == 2

    overwrite = call(engine, "copy", rootId=baseline["id"], key="raw/eis_01.txt", targetDir=str(outside), conflict="overwrite")
    assert overwrite["status"] == "copied"

    # 不能将文件夹复制到自身或其子目录
    assert not engine.handle("ec.watch_copy", {"rootId": baseline["id"], "key": "raw", "targetDir": str(raw)})["ok"]

    # 复制文件夹到当前监控目录的 selected 子目录下：目标不误标 New，且有副本标识与文件夹计数
    folder_copy = call(engine, "copy", rootId=baseline["id"], key="raw", targetDir=str(selected))
    assert folder_copy["status"] == "copied" and folder_copy["copiedCount"] == 1
    assert folder_copy["root"]["changes"] == EMPTY
    sel_entries = listing(engine, folder_copy["root"], "selected")
    assert sel_entries["selected/raw"]["copiedInCount"] == 1
    assert sel_entries["selected/raw"]["changes"] == EMPTY
    copied_inner = listing(engine, folder_copy["root"], "selected/raw")["selected/raw/eis_01.txt"]
    assert copied_inner["changes"] == EMPTY
    assert Path(copied_inner["copiedFrom"]["sourcePath"]) == eis

    # 重命名复制后的目录，复制标识跟随同步
    renamed_copy = call(engine, "rename", rootId=baseline["id"], key="selected/raw", newName="raw_v2")
    renamed_inner = listing(engine, renamed_copy["root"], "selected/raw_v2")["selected/raw_v2/eis_01.txt"]
    assert Path(renamed_inner["copiedFrom"]["sourcePath"]) == eis
    assert any(Path(p) == selected / "raw_v2" / "eis_01.txt"
               for p in listing(engine, renamed_copy["root"], "raw")["raw/eis_01.txt"]["copiedTo"]["targets"])

    # 切换到外部目标目录，刷新或首次扫描也保留复制副本标识且不标 New
    out_root = wait(engine, call(engine, "select", path=str(outside))["task"])
    assert out_root["changes"] == EMPTY
    out_entries = listing(engine, out_root)
    assert Path(out_entries["eis_01.txt"]["copiedFrom"]["sourcePath"]) == eis
    assert Path(out_entries["eis_01 (副本).txt"]["copiedFrom"]["sourcePath"]) == eis

    # 右键「清除复制提示」：单文件清除目标副本提示，不影响同目录另一副本
    cleared_one = call(engine, "clear_copy", rootId=out_root["id"], key="eis_01.txt")["root"]
    out_after = listing(engine, cleared_one)
    assert "copiedFrom" not in out_after["eis_01.txt"]
    assert "copiedFrom" in out_after["eis_01 (副本).txt"]

    # 切回 source 目录，对文件夹清除复制提示会清掉其下副本标识，对源文件清除会清掉「已复制」标识
    src_root = wait(engine, call(engine, "select", path=str(root))["task"])
    cleared_dir = call(engine, "clear_copy", rootId=src_root["id"], key="selected")["root"]
    assert "copiedInCount" not in listing(engine, cleared_dir, "selected")["selected/raw_v2"]
    assert "copiedFrom" not in listing(engine, cleared_dir, "selected/raw_v2")["selected/raw_v2/eis_01.txt"]

    cleared_src = call(engine, "clear_copy", rootId=src_root["id"], key="raw/eis_01.txt")["root"]
    assert "copiedTo" not in listing(engine, cleared_src, "raw")["raw/eis_01.txt"]
