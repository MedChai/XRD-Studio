"""Read-only Hub location lookup. Only database identities cross the native boundary."""
from __future__ import annotations

import hashlib
import os
import re
import stat
from concurrent.futures import ThreadPoolExecutor, wait
from pathlib import Path

from .folder_watch import FolderWatchError
from .hub_store import _load_json_dict, _norm_digest, _positive_id

_PROBES = ThreadPoolExecutor(max_workers=4, thread_name_prefix="hub-location")


def _parts(raw: str) -> list[str]:
    parts = raw.replace("\\", "/").split("/")
    if any(not part or part.endswith((".", " ")) or any(ch in part for ch in ':\0<>"|?*')
           or re.match(r"(?i)^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(\.|$)", part) for part in parts):
        raise ValueError("invalid path component")
    return parts


def _absolute(raw: str) -> Path:
    path = Path(raw)
    if not path.is_absolute() or raw.replace("/", "\\").startswith(("\\\\?\\", "\\\\.\\")):
        raise ValueError("invalid root")
    if path.parts[1:]:
        _parts("/".join(path.parts[1:]))
    return path


def _probe(store, origin, raw, root):
    try:
        if origin == "source":
            path = _absolute(raw)
        else:
            rel = Path(*_parts(raw))
            if origin == "stored":
                path = store.abs_path(str(rel))
            else:
                base = _absolute(root)
                path = base / rel
                # Root paths are resolved at registration. Reject a root replaced by a junction.
                if base.resolve() != base:
                    raise ValueError("root changed")
                path.resolve().relative_to(base)
        parent = path.parent
        status = "available"
        try:
            if not stat.S_ISREG(path.stat().st_mode):
                status = "parent_only"
        except (FileNotFoundError, NotADirectoryError):
            status = "parent_only" if parent.is_dir() else "missing"
        return dict(displayPath=str(path), parent=str(parent), folderKey=os.path.normcase(str(parent.resolve())),
                    status=status, reason=None)
    except (ValueError, RuntimeError):
        return dict(status="unavailable", reason="invalid")
    except OSError:
        return dict(status="unavailable", reason="access")


def locations(hub, store, p: dict) -> dict:
    targets = {"sampleId", "linkDigest", "datasetId", "fileId"}.intersection(p)
    if len(targets) != 1:
        raise FolderWatchError("请选择一个定位对象")
    target = targets.pop()
    optional = {"rootId", "expectedDigest"} if target == "fileId" else (set() if target == "datasetId" else {"rootId"})
    if set(p) - {target} - optional or (target == "fileId" and p.get("rootId") is None):
        raise FolderWatchError("定位参数无效")
    value = _norm_digest(p[target]) if target == "linkDigest" else _positive_id(p[target])
    entries = []
    jobs = {}

    def add(identity, kind, role, origin, raw, root="", match=None, excluded=False, digest="", hint=""):
        raw = raw or ""
        display = raw or hint
        if origin in ("current", "last") and root and raw:
            display = str(Path(root) / raw)
        if origin == "stored" and raw:
            display = str(store.root / raw)
        key = hashlib.sha256(repr((identity, origin, display, digest)).encode()).hexdigest()
        entry = dict(identity=identity, kind=kind, role=role, origin=origin, matchSource=match,
                     displayPath=display, parent="", folderKey="", locationKey=key, excluded=excluded,
                     status="unrecorded" if not raw else "unavailable", reason=None)
        entries.append(entry)
        # Imported source paths can point at foreign shares. A sample click does not
        # authorize contacting a remote server. Only a deliberate source lookup does.
        if origin == "source" and raw.replace(chr(92), "/").startswith("//") and target != "datasetId":
            entry["reason"] = "remote"
            entry["datasetId"] = int(identity.split(":")[1])
        elif raw and (root or origin in ("source", "stored")):
            jobs.setdefault((origin, raw, root), []).append(entry)

    if target in ("sampleId", "datasetId"):
        clause = "d.id = ?" if target == "datasetId" else "d.id IN (SELECT dataset_id FROM hub_xrd_links WHERE sample_id = ?)"
        for row in hub.db.query_all(f"""SELECT d.id, d.source_path, d.stored_path FROM datasets d
                JOIN samples s ON s.id = d.sample_id JOIN projects p ON p.id = s.project_id
                LEFT JOIN batches b ON b.id = d.batch_id AND b.deleted_at IS NULL
                WHERE d.deleted_at IS NULL AND s.deleted_at IS NULL AND p.deleted_at IS NULL
                AND (d.batch_id IS NULL OR b.id IS NOT NULL) AND {clause}""", (value,)):
            for origin in ("source", "stored"):
                add(f"xrd:{row['id']}", "xrd", "xrd", origin, row[origin + "_path"])

    if target != "datasetId":
        rid, key, root = hub._resolve_root(p.get("rootId"))
        history = {}
        bindings, current, files = hub._resolve_ec_bindings(
            rid, key, root, file_ids=[value] if target == "fileId" else None, out_history=history,
        )
        excluded = hub._resolve_excluded_by_file_id(rid, key, files, "", history_by_key=history)
        if target == "fileId":
            for row in files:
                digest = row["digest"].lower()
                if p.get("expectedDigest") and digest != _norm_digest(p["expectedDigest"]):
                    continue
                add(f"file:{rid}:{value}", row["kind"], "auto", "current", row["path"], root,
                    "digest", value in excluded, digest)
        else:
            roots = {r["path_key"]: r["path"] for r in hub.db.query_all("SELECT path_key,path FROM ec_watch_roots")}
            old_excluded = {r[0] for r in hub.db.query_all("SELECT digest FROM ec_cell_annotations WHERE excluded=1")}
            field = "sample_id" if target == "sampleId" else "digest"
            links = hub.db.query_all(f"SELECT * FROM hub_ec_links WHERE {field}=?", (value,))
            copies = {}
            for row in files:
                binding = bindings.get(str(row["id"]))
                if binding and binding.get("sampleId"):
                    copies.setdefault(binding["matchedDigest"], []).append(row)
            for link in links:
                digest = link["digest"]
                info = current.get(digest)
                role = link["role"]
                if role == "auto":
                    role = _load_json_dict(link["summary_json"]).get("programType") or role
                common = (digest, link["kind"], role)
                is_ex = info["currentFileId"] in excluded if info else digest in old_excluded
                seen = set()
                if info:
                    add(*common, "current", info["currentRelPath"], root, info["matchSource"], is_ex, info["currentDigest"])
                    seen.add((key, info["currentRelPath"]))
                for row in copies.get(digest, []):
                    if (key, row["path"]) not in seen:
                        add(*common, "last", row["path"], root, "copy", is_ex, row["digest"])
                        seen.add((key, row["path"]))
                old_key, rel = link["last_root_key"], link["last_rel_path"]
                if (old_key, rel) not in seen and (rel or not info):
                    old = roots.get(old_key, "")
                    if not old and rel and old_key and Path(old_key).is_absolute():
                        rel = str(Path(old_key) / rel)  # text only, never authorize from a key
                    add(*common, "last", rel, old, "offline", is_ex, hint=link["last_file_name"])

    # Workers receive immutable strings and the path helper, never a database connection.
    pending = {_PROBES.submit(_probe, store, *args): rows for args, rows in jobs.items()}
    done, late = wait(pending, timeout=1.2)
    for job in late:
        job.cancel()
    for job, rows in pending.items():
        result = job.result() if job in done else dict(status="unavailable", reason="timeout")
        for entry in rows:
            entry.update(result)
    return {"locations": entries}
