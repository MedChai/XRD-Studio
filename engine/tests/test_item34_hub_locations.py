import pytest

from tests.test_hub_store import _d, _hub, _seed_dataset, _seed_root
from xrd_engine.api.commands import Engine


@pytest.fixture
def library(tmp_path):
    eng = Engine(tmp_path / "lib")
    try:
        scheme = _hub(eng, "scheme_save", name="P")["scheme"]["id"]
        sid = _hub(eng, "sample_save", schemeId=scheme, name="S")["sample"]["id"]
        yield eng, sid
    finally:
        eng.close()


def test_paths_and_old_root(library, tmp_path, monkeypatch):
    eng, sid = library
    root = tmp_path / "中文, 目录"
    names = ["A/data/1.cex", "A/data/2.cex", "B/data/3.cex", "4.cex"]
    rid, files = _seed_root(eng, root, files=[(name, "cex", _d(name), 1, 1) for name in names])
    _hub(eng, "ec_link_by_files", sampleId=sid, rootId=rid, fileIds=list(files.values()))
    monkeypatch.setattr(eng.hub_store, "load", lambda *_: pytest.fail("must not hydrate"))
    rows = _hub(eng, "locations", sampleId=sid)["locations"]
    assert len(rows) == 4 and len({r["folderKey"] for r in rows}) == 3
    assert all(r["status"] == "available" for r in rows)
    assert {r["parent"] for r in rows} == {str(root / name) for name in ("A/data", "B/data", "")}
    new, _ = _seed_root(eng, tmp_path / "elsewhere")
    (root / names[0]).unlink()
    last = _hub(eng, "locations", linkDigest=_d(names[0]))["locations"][0]
    assert last["origin"] == "last" and last["status"] == "parent_only"
    assert last["displayPath"] == str(root / names[0])
    assert eng.hub_store._resolve_root(None)[0] == new
    assert not _hub(eng, "locations", fileId=files[names[0]], rootId=rid, expectedDigest=_d("other"))["locations"]
    assert not eng.handle("hub.locations", {"sampleId": sid, "path": str(root)})["ok"]
    assert not eng.handle("hub.locations", {"sampleId": sid, "fileId": 1})["ok"]


@pytest.mark.parametrize("raw", ["../x", "a/../b", r"c:\x", "a/C:x", "a:b", "a\x00b", "//server/share/x", r"\\?\C:\x", "aux.txt"])
def test_untrusted(library, tmp_path, raw):
    eng, _ = library
    rid, files = _seed_root(eng, tmp_path / "watch", files=[("x.cex", "cex", _d("x"), 1, 1)])
    eng.db.execute("UPDATE ec_watch_files SET path=?", (raw,))
    args = dict(rootId=rid, fileId=files["x.cex"])
    row = _hub(eng, "locations", **args)["locations"][0]
    assert row["status"] == "unavailable" and not row["parent"]
    eng.db.execute("UPDATE ec_watch_files SET key=NULL")
    assert not _hub(eng, "locations", **args)["locations"]


def test_xrd_batch(library, tmp_path):
    eng, sid = library
    did = _seed_dataset(eng)
    src = tmp_path / "source.xy"
    src.touch()
    copy = eng.store.abs_path("raw/d1.xy")
    copy.parent.mkdir(exist_ok=True)
    copy.touch()
    eng.db.execute("UPDATE datasets SET source_path=?", (str(src),))
    _hub(eng, "xrd_link", sampleId=sid, datasetIds=[did])
    assert [r["displayPath"] for r in _hub(eng, "locations", datasetId=did)["locations"]] == [str(src), str(copy)]
    src.unlink()
    assert [r["status"] for r in _hub(eng, "locations", sampleId=sid)["locations"]] == ["parent_only", "available"]
    eng.db.execute("INSERT INTO batches(sample_id,name,deleted_at) SELECT sample_id,'b','now' FROM datasets")
    eng.db.execute("UPDATE datasets SET batch_id=(SELECT id FROM batches)")
    assert not _hub(eng, "locations", datasetId=did)["locations"]
    assert not _hub(eng, "load")["xrdLinks"]
    assert not _hub(eng, "inbox_load")["xrdItems"]


def test_reassign_rechecks_expected_digest_and_owner(library, tmp_path):
    eng, sid = library
    other = _hub(eng, "sample_save", schemeId=1, name="other")["sample"]["id"]
    rid, files = _seed_root(eng, tmp_path / "watch", files=[("x.cex", "cex", _d("x"), 1, 1)])
    fid = files["x.cex"]
    args = dict(rootId=rid, fileIds=[fid], sampleId=sid)
    assert _hub(eng, "ec_link_by_files", **args, expectedDigests={str(fid): _d("y")})["missingFileIds"] == [fid]
    assert _hub(eng, "ec_link_by_files", **args)["linked"] == 1
    args.update(sampleId=other, overwriteExisting=True)
    assert _hub(eng, "ec_link_by_files", **args, confirmedOwners={})["conflicts"]
    assert _hub(eng, "ec_link_by_files", **args, confirmedOwners="bad")["conflicts"]
    assert _hub(eng, "ec_link_by_files", **args, confirmedOwners={str(fid): True})["conflicts"]
    assert _hub(eng, "ec_link_by_files", **args, confirmedOwners={str(fid): sid})["reassigned"] == 1


def test_remote_unc_deferred_until_dataset_lookup(library, monkeypatch):
    eng, sid = library
    did = _seed_dataset(eng)
    eng.db.execute("UPDATE datasets SET source_path=?", (r"\\foreign-host\share\scan.xy",))
    _hub(eng, "xrd_link", sampleId=sid, datasetIds=[did])

    from xrd_engine.electrochem import hub_locations

    probed = []
    real_probe = hub_locations._probe

    def spy_probe(store, origin, raw, root):
        probed.append((origin, raw))
        return real_probe(store, origin, raw, root)

    monkeypatch.setattr(hub_locations, "_probe", spy_probe)
    sample_rows = _hub(eng, "locations", sampleId=sid)["locations"]
    src_row = next(r for r in sample_rows if r["origin"] == "source")
    assert src_row["status"] == "unavailable"
    assert src_row["reason"] == "remote"
    assert src_row["datasetId"] == did
    assert not any(origin == "source" for origin, _ in probed)

    # Deliberate datasetId lookup is allowed to probe the source path.
    probed.clear()
    monkeypatch.setattr(
        hub_locations,
        "_probe",
        lambda store, origin, raw, root: (
            probed.append((origin, raw))
            or dict(displayPath=raw, parent=r"\\foreign-host\share", folderKey="unc", status="missing", reason=None)
        ),
    )
    ds_rows = _hub(eng, "locations", datasetId=did)["locations"]
    assert any(origin == "source" for origin, _ in probed)
    assert next(r for r in ds_rows if r["origin"] == "source")["reason"] is None


def test_ec_link_preserves_last_root_key_and_handles_none(library, tmp_path):
    eng, sid = library
    root_a = tmp_path / "root_a"
    root_b = tmp_path / "root_b"
    rid_a, files_a = _seed_root(eng, root_a, files=[("cell1.cex", "cex", _d("cell1"), 1, 1)])
    _hub(eng, "ec_link_by_files", sampleId=sid, rootId=rid_a, fileIds=[files_a["cell1.cex"]])
    link_before = _hub(eng, "load")["ecLinks"][0]
    old_root_key = link_before["lastRootKey"]
    rid_b, _ = _seed_root(eng, root_b)
    _hub(eng, "ec_unlink", digest=_d("cell1"))
    # Restoring from undo while root B is active keeps root A's key.
    _hub(
        eng,
        "ec_link",
        sampleId=sid,
        rootId=rid_b,
        items=[{
            "digest": _d("cell1"),
            "kind": "cex",
            "role": "cycling",
            "lastRootKey": old_root_key,
            "relativePath": "cell1.cex",
            "fileName": "cell1.cex",
        }],
    )
    restored = _hub(eng, "load")["ecLinks"][0]
    assert restored["lastRootKey"] == old_root_key
    # Passing lastRootKey=None falls back to active root_key instead of literal "None".
    _hub(
        eng,
        "ec_link",
        sampleId=sid,
        rootId=rid_b,
        items=[{
            "digest": _d("cell2"),
            "kind": "cex",
            "role": "cycling",
            "lastRootKey": None,
            "relativePath": "cell2.cex",
            "fileName": "cell2.cex",
        }],
    )
    cell2 = next(x for x in _hub(eng, "load")["ecLinks"] if x["digest"] == _d("cell2"))
    assert cell2["lastRootKey"] != "None" and cell2["lastRootKey"] != old_root_key
