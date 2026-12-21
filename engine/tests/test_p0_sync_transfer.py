"""G01–G04：只使用临时 SQLite 库和内存对象存储。"""

from __future__ import annotations

import gzip
import json
import subprocess
import sys
import threading
import time
from pathlib import Path
from zipfile import ZipFile

import pytest

from xrd_engine.database.db import SCHEMA_VERSION, SYNC_TABLES, Database
from xrd_engine.services.data_store import DataStore, sha256_of_file
from xrd_engine.sync import engine_sync, transfer
from xrd_engine.sync.engine_sync import SyncManager
from xrd_engine.sync.serialization import snapshot_library
from xrd_engine.sync.transfer import TransferError, TransferManager


class MemoryRemote:
    def __init__(self):
        self.objects = {}
        self.pause = threading.Event()
        self.resume = threading.Event()
        self.resume.set()

    def list_keys(self, prefix):
        return [key for key in self.objects if key.startswith(prefix)]

    def get_bytes(self, key, *, allow_missing=False):
        return self.objects.get(key) if allow_missing else self.objects[key]

    def put_bytes(self, key, data, *, content_type, if_none_match=False):
        if if_none_match and key in self.objects:
            raise AssertionError(key)
        if key.startswith("ops/"):
            op = json.loads(gzip.decompress(data))
            for table in ("datasets", "ec_cells", "chi_datasets"):
                for row in op["upserts"][table]:
                    digest = row.get("file_hash") or row["sha256"]
                    assert self.exists(engine_sync._blob_key(digest))
        self.objects[key] = data

    def upload_file(self, key, src):
        self.pause.set()
        assert self.resume.wait(10)
        self.objects[key] = src.read_bytes()

    def download_file(self, key, dest):
        dest.write_bytes(self.objects[key])

    def exists(self, key):
        return key in self.objects

    def delete(self, key):
        del self.objects[key]

    def ops(self):
        return [json.loads(gzip.decompress(self.objects[k])) for k in sorted(self.list_keys("ops/"))]

    def inject(self, seq, tombstones, upserts=None):
        op = {"tombstones": tombstones, "upserts": upserts or {}}
        self.objects[f"ops/{seq:08d}_other.json.gz"] = gzip.compress(json.dumps(op).encode())


def wait(manager, started, status="done"):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        task = manager.status(started["taskId"])
        if task["status"] not in {"running", "queued"}:
            assert task["status"] == status, task
            return task
        time.sleep(0.01)
    pytest.fail("任务超时")


class Device:
    def __init__(self, root):
        self.store = DataStore(root)
        self.db = Database(self.store.db_path)
        self.sync = SyncManager(self.store, self.db)
        self.transfer = TransferManager(self.store, self.db, app_version="test")
        self.select()

    def select(self, *uuids):
        self.sync.config_set({"protocol": "webdav", "endpoint": "https://mock.invalid",
                              "selectedProjectUuids": list(uuids)})

    def run(self, **params):
        return wait(self.sync, self.sync.start(params))["result"]

    def export(self, path, status="done"):
        return wait(self.transfer, self.transfer.export_start({"path": str(path)}), status)

    def restore(self, path, status="done"):
        return wait(self.transfer, self.transfer.import_start({"path": str(path), "mode": "restore"}), status)

    def dataset(self, pid, sid, label, bid=None):
        name = label + ".xy"
        rel, sha = self.store.import_bytes(label.encode(), name, name, {},
                                           project_folder=self.db.project_storage_folder(pid))
        return self.db.insert(
            """INSERT INTO datasets(sample_id,batch_id,name,original_filename,stored_path,file_hash)
               VALUES(?,?,?,?,?,?)""", (sid, bid, label, name, rel, sha),
        )

    def seed(self, label):
        db = self.db
        pid = db.insert("INSERT INTO projects(name) VALUES (?)", (label,))
        sid = db.insert("INSERT INTO samples(project_id,name) VALUES (?,?)", (pid, label))
        bid = db.insert("INSERT INTO batches(sample_id,name) VALUES (?,?)", (sid, label))
        did = self.dataset(pid, sid, label, bid)
        pr = db.insert("INSERT INTO analysis_presets(project_id,name) VALUES (?,?)", (pid, label))
        mp = db.insert("INSERT INTO material_profiles(project_id,name,reference_dataset_id) VALUES (?,?,?)",
                       (pid, label, did))
        aid = db.insert("INSERT INTO analyses(dataset_id,preset_id) VALUES (?,?)", (did, pr))
        db.insert("INSERT INTO peaks(analysis_id,position,intensity) VALUES (?,18,100)", (aid,))
        db.insert("INSERT INTO domain_results(analysis_id,profile_id,domain,result_json) VALUES (?,?,'d','{}')",
                  (aid, mp))
        folder = db.project_storage_folder(pid)
        cex = self.store.root / (label + ".cex")
        cex.write_bytes(b"cex-" + label.encode())
        rel, sha = self.store.import_sample_cex(cex, folder, db.sample_storage_folder(sid), label)
        cell = db.insert("INSERT INTO ec_cells(sample_id,name,original_filename,stored_path,file_hash) "
                         "VALUES (?,?,?,?,?)", (sid, label, cex.name, rel, sha))
        db.insert("INSERT INTO ec_cycles(cell_id,cycle_index) VALUES (?,1)", (cell,))
        db.insert("INSERT INTO ec_analyses(cell_id,kind,params_hash,result_json) VALUES (?,'d','abc','{}')", (cell,))
        name = label + ".txt"
        rel, sha = self.store.import_bytes(b"chi-" + label.encode(), name, name, {}, project_folder=folder)
        db.insert("INSERT INTO chi_datasets(sample_id,kind,name,source_path,stored_path,sha256,point_count) "
                  "VALUES (?,'CV',?,?,?,?,2)", (sid, label, name, rel, sha))
        return pid, sid, db.query_one("SELECT uuid FROM projects WHERE id=?", (pid,))[0]

    def state(self):
        tables = (*SYNC_TABLES, "ec_cycles", "sync_meta", "sync_tombstones", "sync_conflicts", "sqlite_sequence")
        rows = {t: [tuple(r) for r in self.db.query_all(f"SELECT * FROM {t} ORDER BY rowid")] for t in tables}
        files = {p: p.read_bytes() for p in (self.store.root / "projects").rglob("*") if p.is_file()}
        return rows, files

    def check_files(self):
        _, refs = snapshot_library(self.db, include_trash=True)
        assert refs
        for blob in refs:
            assert sha256_of_file(self.store.abs_path(blob["stored_path"])) == blob["sha256"]


@pytest.fixture
def pair(tmp_path, monkeypatch):
    remote = MemoryRemote()
    monkeypatch.setattr(engine_sync, "create_remote", lambda cfg: remote)
    a, b = Device(tmp_path / "a"), Device(tmp_path / "b")
    try:
        yield a, b, remote
    finally:
        remote.resume.set()
        a.db.close()
        b.db.close()


def queue_old_events(device):
    device.db.set_meta("last_remote_seq", "1")
    device.db.set_meta("need_replay", "1")
    device.db.record_tombstone("projects", device.db.query_one("SELECT uuid FROM projects")[0])
    device.db.execute("INSERT INTO sync_conflicts(entity_type,entity_uuid,title,local_json,remote_json) "
                      "VALUES ('analyses','stale','old','{}','{}')")


@pytest.mark.parametrize("table", ["datasets", "ec_cells", "chi_datasets"])
def test_missing_original_blocks_export_and_auto_backup(pair, tmp_path, table):
    a, b, _ = pair
    a.seed("A")
    b.seed("B")
    target = tmp_path / "valid.xrdpkg"
    b.export(target)
    before = target.read_bytes()
    rel = a.db.query_one(f"SELECT stored_path FROM {table}")[0]
    a.store.abs_path(rel).unlink()
    failed = a.export(target, "error")
    assert failed["result"]["missingFiles"] == [Path(rel).name]
    assert target.read_bytes() == before
    queue_old_events(a)
    state = a.state()
    assert a.restore(target, "error")["result"]["missingFiles"] == [Path(rel).name]
    assert a.state() == state
    assert not list((a.store.root / "backups").iterdir())


@pytest.mark.parametrize("fault", ["missing", "hash", "manifest", "size", "schema", "format", "index"])
def test_corrupt_package_rejected_before_backup(pair, tmp_path, fault):
    a, b, _ = pair
    a.seed("A")
    b.seed("B")
    queue_old_events(b)
    state = b.state()
    path = tmp_path / "ok.xrdpkg"
    a.export(path)
    with ZipFile(path) as zf:
        entries = {k: zf.read(k) for k in zf.namelist()}
    manifest = json.loads(entries["manifest.json"])
    assert manifest["schema_version"] == SCHEMA_VERSION
    digest = next(iter(manifest["blobs"]))
    key = "blobs/" + digest
    if fault == "missing":
        del entries[key]
    elif fault == "hash":
        entries[key] = b"!" * len(entries[key])
    elif fault == "manifest":
        del manifest["blobs"][digest]
        del entries[key]
    elif fault == "size":
        manifest["blobs"][digest]["size"] += 1
    elif fault == "index":
        del manifest["data_sha256"]
    else:
        manifest[fault + "_version"] = 999
    entries["manifest.json"] = json.dumps(manifest).encode()
    broken = tmp_path / "broken.xrdpkg"
    with ZipFile(broken, "w") as zf:
        for k, v in entries.items():
            zf.writestr(k, v)
    with pytest.raises(TransferError):
        b.transfer.inspect_package(str(broken))
    with pytest.raises(TransferError):
        b.transfer.import_start({"path": str(broken), "mode": "restore"})
    assert b.state() == state
    assert not list((b.store.root / "backups").iterdir())


@pytest.mark.parametrize("phase", ["stage", "switch"])
def test_restore_failure_retains_verified_backup_and_old_state(pair, tmp_path, monkeypatch, phase):
    a, b, _ = pair
    a.seed("A")
    b.seed("B")
    path = tmp_path / "restore.xrdpkg"
    a.export(path)
    queue_old_events(b)
    before = b.state()
    if phase == "stage":
        original = transfer.apply_serialized_payload

        def fail(db, store, *args, **kwargs):
            assert db.db_path != b.db.db_path
            original(db, store, *args, **kwargs)
            raise OSError("stage fault")

        monkeypatch.setattr(transfer, "apply_serialized_payload", fail)
    else:
        b.db.execute("CREATE TRIGGER fail BEFORE INSERT ON ec_cells BEGIN SELECT RAISE(ABORT,'switch fault'); END")
    failed = b.restore(path, "error")
    assert phase + " fault" in failed["error"]
    backup = failed["result"]["backupPath"]
    assert b.transfer.inspect_package(backup)["projects"][0]["name"] == "B"
    assert b.state() == before
    assert not list((b.store.root / "cache").iterdir())


def test_process_exit_before_commit_leaves_old_library_and_allows_retry(pair, tmp_path):
    a, b, _ = pair
    a.seed("A")
    b.seed("B")
    queue_old_events(b)
    package = tmp_path / "restore.xrdpkg"
    a.export(package)
    before, files = b.state()
    script = """
import os, sys
from pathlib import Path
from xrd_engine.database.db import Database
from xrd_engine.services.data_store import DataStore
from xrd_engine.sync.transfer import TransferManager, TransferTask
store = DataStore(sys.argv[1])
manager = TransferManager(store, Database(store.db_path), app_version='test',
                          on_library_mutated=lambda: os._exit(91))
manager._run_import(TransferTask(kind='import'), Path(sys.argv[2]), 'restore', 'skip', None)
"""
    result = subprocess.run([sys.executable, "-c", script, str(b.store.root), str(package)],
                            cwd=Path(__file__).resolve().parents[1], timeout=30, check=False)
    assert result.returncode == 91
    assert b.state()[0] == before
    assert all(file.read_bytes() == data for file, data in files.items())
    backups = list((b.store.root / "backups").glob("*.xrdpkg"))
    assert len(backups) == 1
    assert b.transfer.inspect_package(str(backups[0]))["projects"][0]["name"] == "B"
    b.restore(package)
    b.check_files()
    assert b.db.query_one("SELECT name FROM projects")[0] == "A"


def test_edit_during_staging_cancels_switch(pair, tmp_path, monkeypatch):
    a, b, _ = pair
    a.seed("A")
    b.seed("B")
    package = tmp_path / "restore.xrdpkg"
    a.export(package)
    original = b.transfer._switch_library

    def edit_then_switch(*args):
        other = Database(b.store.db_path)
        try:
            other.execute("UPDATE projects SET name='concurrent', sync_rev=sync_rev+1, dirty=1")
        finally:
            other.close()
        original(*args)

    monkeypatch.setattr(b.transfer, "_switch_library", edit_then_switch)
    failed = b.restore(package, "error")
    assert "已变更" in failed["error"]
    assert Path(failed["result"]["backupPath"]).is_file()
    assert b.db.query_one("SELECT name FROM projects")[0] == "concurrent"
    b.check_files()


def test_restore_then_sync_preserves_both_devices(pair, tmp_path):
    a, b, remote = pair
    pid, _, uuid = a.seed("A")
    a.run()
    b.run()
    pkg = tmp_path / "archive.xrdpkg"
    a.export(pkg)
    a.db.execute("UPDATE projects SET name='modified', dirty=1, sync_rev=sync_rev+1 WHERE id=?", (pid,))
    queue_old_events(a)
    result = a.restore(pkg)["result"]
    assert a.transfer.inspect_package(result["backupPath"])["projects"][0]["name"] == "modified"
    assert not a.db.query_all("SELECT * FROM sync_tombstones")
    assert not a.db.query_all("SELECT * FROM sync_conflicts")
    assert a.db.get_meta("last_remote_seq") == "1"
    a.run()
    b.run()
    a.run()
    assert all(not op["tombstones"] for op in remote.ops())
    for device in (a, b):
        assert tuple(device.db.query_one("SELECT uuid,name FROM projects")) == (uuid, "A")
        assert device.db.query_one("SELECT COUNT(*) FROM ec_cycles")[0] == 1
        device.check_files()


def test_scope_filters_all_deletes_both_ways(pair):
    a, b, remote = pair
    _, _, project_a = a.seed("A")
    pid_b, _, project_b = a.seed("B")
    a.run()
    b.run()
    a.select(project_a)
    b.select(project_a)
    for path in a.db.purge_project(pid_b):
        a.store.remove_stored(path)
    pending = [dict(r) for r in a.db.query_all("SELECT * FROM sync_tombstones")]
    assert {r["project_uuid"] for r in pending} == {project_b}
    assert {r["entity_type"] for r in pending} == engine_sync._TOMBSTONE_TABLES
    assert a.run()["dirtyCount"] == 0
    assert len(remote.ops()) == 1
    remote.inject(2, pending + [dict(r, project_uuid=project_a) for r in pending]
                  + [dict(r, project_uuid=None) for r in pending])
    assert not b.run()["pulled"]["deleted"]
    a.run()
    for table in SYNC_TABLES:
        assert b.db.query_one(f"SELECT COUNT(*) FROM {table}")[0] == 2
    assert a.db.query_one("SELECT COUNT(*) FROM sync_tombstones WHERE synced=0")[0] == len(pending)
    b.check_files()


def test_scope_expansion_replays_pending_deletes_without_resurrection(pair):
    a, b, remote = pair
    _, _, project_a = a.seed("A")
    _, _, project_b = a.seed("B")
    a.run()
    b.run()
    a.select(project_a)
    b.select(project_a)
    pid = b.db.query_one("SELECT id FROM projects WHERE uuid=?", (project_b,))[0]
    for path in b.db.purge_project(pid):
        b.store.remove_stored(path)
    b.run()
    assert len(remote.ops()) == 1
    b.select()
    b.run()
    assert len(remote.ops()) == 2
    assert {r["project_uuid"] for r in remote.ops()[1]["tombstones"]} == {project_b}
    assert not a.run()["pulled"]["deleted"]
    assert a.db.query_one("SELECT COUNT(*) FROM projects")[0] == 2
    a.select()
    assert a.run()["pulled"]["deleted"] > 0
    for device in (a, b):
        assert [row[0] for row in device.db.query_all("SELECT uuid FROM projects")] == [project_a]
        device.check_files()


def test_legacy_and_same_batch_deletions_are_isolated(pair):
    a, b, remote = pair
    _, _, uuid = a.seed("A")
    a.db.execute("INSERT INTO sync_tombstones(entity_type,entity_uuid) VALUES ('projects','old')")
    a.db.record_tombstone("projects", uuid)
    a.run()
    assert remote.ops()[0]["tombstones"] == []
    b.run()
    tomb = {"entity_type": "projects", "entity_uuid": uuid, "deleted_at": "2099-01-01", "project_uuid": uuid}
    remote.inject(2, [tomb], {"projects": remote.ops()[0]["upserts"]["projects"]})
    remote.inject(3, [dict(tomb, project_uuid=None)])
    remote.inject(4, [tomb], {"datasets": remote.ops()[0]["upserts"]["datasets"]})
    assert b.run()["pulled"]["deleted"] == 0
    b.check_files()


def test_legacy_queue_migration_is_idempotent(tmp_path):
    path = tmp_path / "old.db"
    db = Database(path)
    db.execute("ALTER TABLE sync_tombstones DROP COLUMN project_uuid")
    db.execute("INSERT INTO sync_tombstones(entity_type,entity_uuid) VALUES ('projects','unknown')")
    db.close()
    for _ in range(2):
        db = Database(path)
        assert db.query_one("SELECT project_uuid FROM sync_tombstones")[0] is None
        assert db.query_one("PRAGMA user_version")[0] == SCHEMA_VERSION
        db.close()


def test_edit_and_new_dataset_during_upload_survive_first_ack(pair, monkeypatch):
    a, b, remote = pair
    pid, sid, _ = a.seed("A")
    monkeypatch.setattr(engine_sync, "_COMPACT_EVERY_OPS", 1)
    remote.resume.clear()
    started = a.sync.start()
    try:
        assert remote.pause.wait(5)
        for table in ("samples", "analyses", "peaks", "domain_results"):
            a.db.execute(f"UPDATE {table} SET sync_rev=sync_rev+1,dirty=1")
        a.db.execute("UPDATE samples SET temperature='800' WHERE id=?", (sid,))
        new_id = a.dataset(pid, sid, "new")
    finally:
        remote.resume.set()
    wait(a.sync, started)
    for table in ("samples", "analyses", "peaks", "domain_results"):
        assert a.db.query_one(f"SELECT dirty FROM {table}")[0] == 1
    assert a.db.query_one("SELECT dirty FROM datasets WHERE id=?", (new_id,))[0] == 1
    assert not remote.list_keys("manifests/")
    b.run()
    assert b.db.query_one("SELECT temperature FROM samples")[0] == ""
    assert b.db.query_one("SELECT COUNT(*) FROM datasets")[0] == 1
    assert a.run()["dirtyCount"] == 0
    b.run()
    assert b.db.query_one("SELECT temperature FROM samples")[0] == "800"
    assert b.db.query_one("SELECT COUNT(*) FROM datasets")[0] == 2
    b.check_files()


def test_locked_snapshot_uploads_new_blob(pair, monkeypatch):
    a, b, remote = pair
    pid, sid, _ = a.seed("A")
    acquire = a.sync._acquire_lock

    def concurrent_op(store, device):
        remote.inject(1, [])
        a.dataset(pid, sid, "late")
        acquire(store, device)

    monkeypatch.setattr(a.sync, "_acquire_lock", concurrent_op)
    assert a.run()["pushed"]["blobs"] == 4
    assert b.run()["pulled"]["datasets"] == 2
    b.check_files()


@pytest.mark.parametrize("fault", ["local", "remote"])
def test_missing_upload_never_publishes_op(pair, monkeypatch, fault):
    a, _, remote = pair
    a.seed("A")
    if fault == "local":
        rel = a.db.query_one("SELECT stored_path FROM datasets")[0]
        a.store.abs_path(rel).unlink()
    else:
        monkeypatch.setattr(remote, "upload_file", lambda key, src: None)
    failed = wait(a.sync, a.sync.start(), "error")
    assert "原件" in failed["error"]
    assert not remote.ops()
    assert a.db.query_one("SELECT dirty FROM datasets")[0] == 1
