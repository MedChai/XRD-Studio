"""Local persistence and safe multi-sheet export for Item 15 replicate statistics."""

from __future__ import annotations

import csv
import json
import math
import re
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from ..database.db import Database
from .cex_viewer import _csv_value
from .folder_scan import path_key
from .folder_watch import (
    FolderWatchError,
    _replace_prefix,
    multi_scope_sql,
    normalize_scope_selection,
    parse_scope_params,
)

_DIGEST_RE = re.compile(r"^[0-9a-f]{64}$")
_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
_CUSTOM_GROUP_KEY_RE = re.compile(r"^custom:([1-9][0-9]*)$")
_HUB_GROUP_KEY_RE = re.compile(r"^hub:([1-9][0-9]*)$")

MAX_ANNOTATE_BATCH = 500
MAX_TEXT_LEN = 1000
MAX_GROUP_NAME_LEN = 80
MAX_GROUP_KEY_LEN = 1024
_SUPPORTED_KINDS = ("cex", "CV", "EIS")


def _now_iso() -> str:
    now = datetime.now(UTC)
    return f"{now.strftime('%Y-%m-%dT%H:%M:%S.')}{now.microsecond // 1000:03d}Z"


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _norm_digest(raw: object) -> str:
    if not isinstance(raw, str):
        raise FolderWatchError("无效的文件指纹")
    digest = raw.strip().lower()
    if not _DIGEST_RE.match(digest):
        raise FolderWatchError("无效的文件指纹")
    return digest


def _norm_rel_path(raw: object) -> tuple[str, str]:
    if not isinstance(raw, str):
        return "", ""
    cleaned = raw.replace("\\", "/").strip("/")
    if not cleaned:
        return "", ""
    return cleaned, path_key(cleaned)


def _norm_scope_key(raw: object) -> str:
    if raw is None or raw == "":
        return ""
    if not isinstance(raw, str):
        raise FolderWatchError("目录范围参数无效")
    return _norm_rel_path(raw)[1]


def _norm_color(raw: object) -> str | None:
    if raw is None or raw == "":
        return None
    if not isinstance(raw, str):
        raise FolderWatchError("颜色格式无效")
    val = raw.strip()
    if not _COLOR_RE.match(val):
        raise FolderWatchError("颜色格式无效")
    return val.lower()


def _norm_text(raw: object, *, label: str = "原因或备注") -> str:
    if not isinstance(raw, str):
        raise FolderWatchError(f"{label}必须是文本")
    if len(raw) > MAX_TEXT_LEN:
        raise FolderWatchError(f"原因或备注过长（最多 {MAX_TEXT_LEN} 字）")
    return raw


def _norm_group_name(raw: object) -> str:
    if not isinstance(raw, str):
        raise FolderWatchError("配方组名称须为 1–80 个字符")
    name = raw.strip()
    if not (1 <= len(name) <= MAX_GROUP_NAME_LEN):
        raise FolderWatchError("配方组名称须为 1–80 个字符")
    return name


def _norm_group_key(raw: object) -> str:
    if not isinstance(raw, str):
        raise FolderWatchError("无效的配方组键")
    key = raw.strip()
    if not key or len(key) > MAX_GROUP_KEY_LEN:
        raise FolderWatchError("无效的配方组键")
    if key.startswith("folder:"):
        suffix = key[len("folder:"):]
        if suffix == "__ROOT__" or not suffix.strip("/\\"):
            return "folder:__ROOT__"
        return f"folder:{_norm_rel_path(suffix)[1]}"
    if _CUSTOM_GROUP_KEY_RE.match(key) or _HUB_GROUP_KEY_RE.match(key):
        return key
    raise FolderWatchError("无效的配方组键")


def _parse_history(raw: str | None) -> list[dict]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return []
    if not isinstance(parsed, list):
        return []
    out: list[dict] = []
    for entry in parsed:
        if isinstance(entry, dict) and entry.get("action") in ("exclude", "restore"):
            out.append({
                "action": entry["action"],
                "reason": str(entry.get("reason") or ""),
                "at": str(entry.get("at") or ""),
            })
    return out


def _annotation_dict(row, *, last_kind: str | None = None) -> dict:
    return {
        "digest": row["digest"],
        "starred": bool(row["starred"]),
        "starredAt": row["starred_at"],
        "excluded": bool(row["excluded"]),
        "excludeReason": row["exclude_reason"] or "",
        "excludedAt": row["excluded_at"],
        "restoredAt": row["restored_at"],
        "excludeHistory": _parse_history(row["exclude_history_json"]),
        "note": row["note"] or "",
        "canonicalRelPath": row["canonical_rel_key"],
        "lastRootKey": row["last_root_key"] or "",
        "lastRelPath": row["last_rel_path"] or "",
        "lastFileName": row["last_file_name"] or "",
        "lastKind": last_kind,
        "updatedAt": row["updated_at"] or "",
    }


def _group_dict(row, member_digests: list[str]) -> dict:
    return {
        "id": int(row["id"]),
        "uuid": row["uuid"],
        "originRootKey": row["origin_root_key"] or "",
        "name": row["name"],
        "color": row["color"],
        "note": row["note"] or "",
        "sortOrder": int(row["sort_order"] or 0),
        "memberDigests": member_digests,
        "createdAt": row["created_at"] or "",
        "updatedAt": row["updated_at"] or "",
    }


def _pref_dict(row) -> dict:
    return {
        "groupKey": row["group_key"],
        "repDigest": row["rep_digest"],
        "note": row["note"] or "",
        "updatedAt": row["updated_at"] or "",
    }


def _table_exists(conn, name: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        (name,),
    ).fetchone()
    return row is not None


def _parse_member_entries(raw: object) -> list[tuple[str, str, str]]:
    """Return list of (digest, rel_path, rel_key) preserving input order (deduped by digest)."""
    if not isinstance(raw, list):
        raise FolderWatchError("成员列表格式无效")
    seen: dict[str, tuple[str, str, str]] = {}
    for item in raw:
        if not isinstance(item, dict):
            raise FolderWatchError("成员条目格式无效")
        digest = _norm_digest(item.get("digest"))
        rel_path, rel_key = _norm_rel_path(item.get("relativePath"))
        if digest in seen:
            # Keep the most informative path if duplicated inside the same request.
            prev_digest, prev_path, _prev_key = seen[digest]
            if not prev_path and rel_path:
                seen[digest] = (prev_digest, rel_path, rel_key)
        else:
            seen[digest] = (digest, rel_path, rel_key)
    return list(seen.values())


def _validate_sheet(raw: object, *, label: str) -> tuple[list[str], list[list]]:
    if not isinstance(raw, dict):
        raise FolderWatchError(f"{label}数据格式无效")
    columns = raw.get("columns")
    rows = raw.get("rows")
    if not isinstance(columns, list) or not columns or not all(isinstance(c, str) for c in columns):
        raise FolderWatchError(f"{label}列名列表无效")
    if not isinstance(rows, list):
        raise FolderWatchError(f"{label}行数据无效")

    ncols = len(columns)
    sanitized_rows: list[list] = []
    for row in rows:
        if not isinstance(row, list) or len(row) != ncols:
            raise FolderWatchError(f"{label}行列数量不一致")
        out_row: list = []
        for value in row:
            if value is None or isinstance(value, (bool, int)):
                out_row.append(value)
            elif isinstance(value, float):
                out_row.append(value if math.isfinite(value) else None)
            elif isinstance(value, str):
                out_row.append(_csv_value(value))
            else:
                raise FolderWatchError("导出单元格仅支持文本、数值、布尔或空值")
        sanitized_rows.append(out_row)

    safe_headers = [_csv_value(col) for col in columns]
    return safe_headers, sanitized_rows


def _write_csv_atomic(target: Path, headers: list[str], rows: list[list]) -> None:
    staging = target.with_name(f".{target.name}.{uuid4().hex}.tmp")
    try:
        with staging.open("x", encoding="utf-8-sig", newline="") as stream:
            writer = csv.writer(stream, delimiter=",")
            writer.writerow(headers)
            writer.writerows(rows)
        staging.replace(target)
    finally:
        staging.unlink(missing_ok=True)


def _write_xlsx_atomic(
    target: Path,
    sheets: list[tuple[str, list[str], list[list]]],
) -> None:
    from openpyxl import Workbook

    staging = target.with_name(f".{target.name}.{uuid4().hex}.tmp")
    try:
        book = Workbook(write_only=True)
        try:
            for title, headers, rows in sheets:
                ws = book.create_sheet(title=title)
                ws.append(headers)
                for row in rows:
                    ws.append(row)
            book.save(staging)
        finally:
            book.close()
        staging.replace(target)
    finally:
        staging.unlink(missing_ok=True)


def sync_renamed_paths(
    conn,
    renamed_files: list[tuple[str, str]],
    *,
    root_path: Path | None = None,
    renamed_dir: tuple[str, str] | None = None,
) -> None:
    """Keep replicate annotations, memberships, and folder group prefs aligned on rename."""
    if root_path is None:
        return
    if not renamed_files and renamed_dir is None:
        return

    has_ann = _table_exists(conn, "ec_cell_annotations")
    has_members = _table_exists(conn, "ec_group_members")
    has_prefs = _table_exists(conn, "ec_group_prefs")
    if not (has_ann or has_members or has_prefs):
        return

    root_key = path_key(str(root_path))

    if renamed_files and (has_ann or has_members):
        for old_abs, new_abs in renamed_files:
            try:
                old_rel = Path(old_abs).relative_to(root_path).as_posix()
                new_rel = Path(new_abs).relative_to(root_path).as_posix()
            except ValueError:
                continue
            _, old_rk = _norm_rel_path(old_rel)
            new_rp, new_rk = _norm_rel_path(new_rel)
            if not old_rk or not new_rk:
                continue
            new_fn = new_rp.rpartition("/")[2]
            if has_ann:
                conn.execute(
                    """UPDATE ec_cell_annotations
                       SET last_rel_key = ?, last_rel_path = ?, last_file_name = ?
                       WHERE last_root_key = ? AND last_rel_key = ?""",
                    (new_rk, new_rp, new_fn, root_key, old_rk),
                )
                conn.execute(
                    """UPDATE ec_cell_annotations
                       SET canonical_rel_key = ?
                       WHERE last_root_key = ? AND canonical_rel_key = ?""",
                    (new_rk, root_key, old_rk),
                )
            if has_members:
                conn.execute(
                    """UPDATE ec_group_members
                       SET last_rel_key = ?, last_rel_path = ?
                       WHERE last_root_key = ? AND last_rel_key = ?""",
                    (new_rk, new_rp, root_key, old_rk),
                )

    if renamed_dir is not None and has_prefs:
        old_dir_key, new_dir_key = renamed_dir
        if old_dir_key and new_dir_key and old_dir_key != new_dir_key:
            old_gkey = f"folder:{old_dir_key}"
            old_prefix = f"folder:{old_dir_key}/"
            old_end = f"folder:{old_dir_key}0"
            rows = conn.execute(
                """SELECT group_key, rep_digest, note, updated_at FROM ec_group_prefs
                   WHERE group_key = ? OR (group_key >= ? AND group_key < ?)""",
                (old_gkey, old_prefix, old_end),
            ).fetchall()
            # Delete old rows first so case-only or overlapping renames never collide.
            for row in rows:
                conn.execute("DELETE FROM ec_group_prefs WHERE group_key = ?", (row["group_key"],))
            for row in rows:
                suffix = row["group_key"][len("folder:"):]
                new_gkey = f"folder:{_replace_prefix(suffix, old_dir_key, new_dir_key)}"
                conn.execute(
                    """INSERT INTO ec_group_prefs(group_key, rep_digest, note, updated_at)
                       VALUES (?, ?, ?, ?)
                       ON CONFLICT(group_key) DO UPDATE SET
                           rep_digest = excluded.rep_digest,
                           note = excluded.note,
                           updated_at = excluded.updated_at""",
                    (new_gkey, row["rep_digest"], row["note"], row["updated_at"]),
                )


def _resolve_inherit_sources(
    conn,
    *,
    root_id: int | None,
    root_key: str,
    rel_key: str,
    digest: str,
    explicit_inherit: str | None,
) -> tuple[str | None, str | None]:
    """Resolve (annotation_source_digest, member_source_digest) for a new digest."""
    if explicit_inherit is not None:
        if explicit_inherit == digest:
            return None, None
        return explicit_inherit, explicit_inherit

    if root_id is None or not rel_key:
        return None, None

    # Tier 2: ec_watch_history same-(root_id, key) evolution chain.
    history_rows = conn.execute(
        """SELECT digest FROM ec_watch_history
           WHERE root_id = ? AND key = ?
           ORDER BY until_version DESC, since_version DESC""",
        (root_id, rel_key),
    ).fetchall()
    seen: set[str] = set()
    for hrow in history_rows:
        old_d = (hrow["digest"] or "").strip().lower()
        if not old_d or old_d == digest or old_d in seen:
            continue
        seen.add(old_d)
        has_ann = conn.execute(
            "SELECT 1 FROM ec_cell_annotations WHERE digest = ?",
            (old_d,),
        ).fetchone()
        has_mem = conn.execute(
            "SELECT 1 FROM ec_group_members WHERE digest = ?",
            (old_d,),
        ).fetchone()
        if has_ann is not None or has_mem is not None:
            return old_d, old_d

    # Tier 3: relative path fallback within the same root.
    ann_row = conn.execute(
        """SELECT digest FROM ec_cell_annotations
           WHERE last_root_key = ? AND last_rel_key = ? AND digest <> ?
           ORDER BY updated_at DESC, digest ASC
           LIMIT 1""",
        (root_key, rel_key, digest),
    ).fetchone()
    mem_row = conn.execute(
        """SELECT digest FROM ec_group_members
           WHERE last_root_key = ? AND last_rel_key = ? AND digest <> ?
           ORDER BY added_at DESC, digest ASC
           LIMIT 1""",
        (root_key, rel_key, digest),
    ).fetchone()
    ann_src = str(ann_row["digest"]).lower() if ann_row is not None else None
    mem_src = str(mem_row["digest"]).lower() if mem_row is not None else None
    return ann_src, mem_src


class ReplicateStore:
    """CRUD, 3-tier fallback resolution, and safe export for replicate statistics."""

    def __init__(self, db: Database):
        self.db = db

    def _resolve_root(self, root_id: object, *, required: bool = False) -> tuple[int | None, str]:
        if root_id is None:
            if required:
                raise FolderWatchError("跟踪文件夹不存在")
            return None, ""
        if not _is_int(root_id) or root_id <= 0:
            raise FolderWatchError("跟踪文件夹不存在")
        row = self.db.query_one("SELECT id, path_key FROM ec_watch_roots WHERE id = ?", (root_id,))
        if row is None:
            raise FolderWatchError("跟踪文件夹不存在")
        return int(row["id"]), str(row["path_key"])

    def _infer_annotation_kinds(self, ann_rows, *, preferred_root_id: int | None = None) -> dict[str, str | None]:
        """Infer optional file kind ('cex'/'CV'/'EIS') for annotation entries."""
        if not ann_rows:
            return {}
        kind_by_digest_live: dict[str, str] = {}
        kind_by_digest_any: dict[str, str] = {}
        kind_by_rel: dict[tuple[str, str], str] = {}
        wf_rows = self.db.query_all(
            """SELECT f.digest, f.kind, f.key, f.root_id, r.path_key AS root_key
               FROM ec_watch_files f
               JOIN ec_watch_roots r ON r.id = f.root_id
               WHERE f.kind IN ('cex', 'CV', 'EIS')
               ORDER BY (f.root_id = ?) DESC, (f.key IS NOT NULL) DESC, f.id DESC""",
            (preferred_root_id if preferred_root_id is not None else -1,),
        )
        for w in wf_rows:
            d = (w["digest"] or "").strip().lower()
            k = str(w["kind"])
            if d:
                kind_by_digest_any.setdefault(d, k)
                if w["key"] is not None:
                    kind_by_digest_live.setdefault(d, k)
            if w["key"] is not None and w["root_key"]:
                kind_by_rel.setdefault((str(w["root_key"]), str(w["key"])), k)

        hub_kind_by_digest: dict[str, str] = {}
        has_hub_links = self.db.query_one(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'hub_ec_links'"
        )
        if has_hub_links is not None:
            for hr in self.db.query_all("SELECT digest, kind FROM hub_ec_links WHERE kind IN ('cex', 'CV', 'EIS')"):
                d = (hr["digest"] or "").strip().lower()
                if d:
                    hub_kind_by_digest[d] = str(hr["kind"])

        result: dict[str, str | None] = {}
        for row in ann_rows:
            d = row["digest"].lower()
            r_key = row["last_root_key"] or ""
            rel_key = row["last_rel_key"] or ""
            inferred = (
                kind_by_digest_live.get(d)
                or (kind_by_rel.get((r_key, rel_key)) if r_key and rel_key else None)
                or kind_by_digest_any.get(d)
                or hub_kind_by_digest.get(d)
            )
            if inferred is None:
                fname = (row["last_file_name"] or row["last_rel_path"] or "").lower()
                if fname.endswith(".cex"):
                    inferred = "cex"
            result[d] = inferred
        return result

    def load_meta(self, p: dict) -> dict:
        root_id, root_key = self._resolve_root(p.get("rootId"), required=False)
        scope_keys, direct_keys, raw_scope_key = parse_scope_params(p, fallback_field="scopeKey")
        scope_key = _norm_scope_key(raw_scope_key)
        is_legacy, norm_scopes, norm_directs = normalize_scope_selection(scope_keys, direct_keys, scope_key)

        ann_rows = self.db.query_all(
            "SELECT * FROM ec_cell_annotations ORDER BY updated_at DESC, digest ASC"
        )
        kinds_by_digest = self._infer_annotation_kinds(ann_rows, preferred_root_id=root_id)
        annotations_by_digest: dict[str, dict] = {}
        ann_by_rel: dict[tuple[str, str], str] = {}
        for row in ann_rows:
            digest = row["digest"].lower()
            annotations_by_digest[digest] = _annotation_dict(row, last_kind=kinds_by_digest.get(digest))
            r_key = row["last_root_key"] or ""
            rel_key = row["last_rel_key"] or ""
            if r_key and rel_key and (r_key, rel_key) not in ann_by_rel:
                ann_by_rel[(r_key, rel_key)] = digest

        member_rows = self.db.query_all(
            "SELECT * FROM ec_group_members ORDER BY added_at DESC, digest ASC"
        )
        member_group_by_digest: dict[str, int] = {}
        members_by_group: dict[int, list[str]] = {}
        member_by_rel: dict[tuple[str, str], tuple[str, int]] = {}
        for row in member_rows:
            digest = row["digest"].lower()
            gid = int(row["group_id"])
            member_group_by_digest[digest] = gid
            members_by_group.setdefault(gid, []).append(digest)
            r_key = row["last_root_key"] or ""
            rel_key = row["last_rel_key"] or ""
            if r_key and rel_key and (r_key, rel_key) not in member_by_rel:
                member_by_rel[(r_key, rel_key)] = (digest, gid)

        group_rows = self.db.query_all(
            "SELECT * FROM ec_custom_groups ORDER BY sort_order ASC, id ASC"
        )
        groups = [
            _group_dict(row, sorted(members_by_group.get(int(row["id"]), [])))
            for row in group_rows
        ]

        pref_rows = self.db.query_all("SELECT * FROM ec_group_prefs")
        group_prefs = {row["group_key"]: _pref_dict(row) for row in pref_rows}

        resolved_by_file_id: dict[str, dict] = {}
        if root_id is not None:
            scope_sql, scope_args = multi_scope_sql(
                scope_keys, direct_keys, fallback_key=scope_key, key_col="key", parent_col="parent",
            )
            hist_scope_sql, hist_scope_args = multi_scope_sql(
                scope_keys, direct_keys, fallback_key=scope_key, key_col="key", parent_col=None,
            )
            placeholders = ",".join("?" for _ in _SUPPORTED_KINDS)
            file_rows = self.db.query_all(
                f"""SELECT id, key, path, digest FROM ec_watch_files
                    WHERE root_id = ? AND kind IN ({placeholders}) AND {scope_sql}""",
                (root_id, *_SUPPORTED_KINDS, *scope_args),
            )
            history_rows = self.db.query_all(
                f"""SELECT key, digest FROM ec_watch_history
                    WHERE root_id = ? AND {hist_scope_sql}
                    ORDER BY until_version DESC, since_version DESC""",
                (root_id, *hist_scope_args),
            )
            history_by_key: dict[str, list[str]] = {}
            for hrow in history_rows:
                h_key = hrow["key"]
                h_digest = (hrow["digest"] or "").strip().lower()
                if not h_digest:
                    continue
                bucket = history_by_key.setdefault(h_key, [])
                if h_digest not in bucket:
                    bucket.append(h_digest)

            for frow in file_rows:
                file_id = int(frow["id"])
                digest = (frow["digest"] or "").strip().lower()
                file_key = frow["key"] or _norm_rel_path(frow["path"])[1]

                # Tier 1: exact SHA-256 content digest match.
                if digest in annotations_by_digest or digest in member_group_by_digest:
                    resolved_by_file_id[str(file_id)] = {
                        "fileId": file_id,
                        "digest": digest,
                        "matchedDigest": digest,
                        "matchSource": "digest",
                        "annotation": annotations_by_digest.get(digest),
                        "customGroupId": member_group_by_digest.get(digest),
                    }
                    continue

                # Tier 2: ec_watch_history same-(root_id, key) evolution chain.
                matched_hist = next(
                    (
                        old_d
                        for old_d in history_by_key.get(file_key, ())
                        if old_d in annotations_by_digest or old_d in member_group_by_digest
                    ),
                    None,
                )
                if matched_hist is not None:
                    resolved_by_file_id[str(file_id)] = {
                        "fileId": file_id,
                        "digest": digest,
                        "matchedDigest": matched_hist,
                        "matchSource": "history",
                        "annotation": annotations_by_digest.get(matched_hist),
                        "customGroupId": member_group_by_digest.get(matched_hist),
                    }
                    continue

                # Tier 3: relative path fallback within the same root.
                rel_pair = (root_key, file_key)
                ann_rel_digest = ann_by_rel.get(rel_pair)
                mem_rel = member_by_rel.get(rel_pair)
                if ann_rel_digest is not None or mem_rel is not None:
                    matched_rel = ann_rel_digest if ann_rel_digest is not None else mem_rel[0]
                    resolved_by_file_id[str(file_id)] = {
                        "fileId": file_id,
                        "digest": digest,
                        "matchedDigest": matched_rel,
                        "matchSource": "rel_path",
                        "annotation": annotations_by_digest.get(ann_rel_digest) if ann_rel_digest else None,
                        "customGroupId": mem_rel[1] if mem_rel else None,
                    }

        out = {
            "rootId": root_id,
            "rootKey": root_key,
            "annotationsByDigest": annotations_by_digest,
            "resolvedByFileId": resolved_by_file_id,
            "groups": groups,
            "groupPrefs": group_prefs,
        }
        if not is_legacy:
            out["scopeKeys"] = norm_scopes
            out["directKeys"] = norm_directs
        return out

    def annotate(self, p: dict) -> dict:
        root_id, root_key = self._resolve_root(p.get("rootId"), required=False)
        items = p.get("items")
        if not isinstance(items, list):
            raise FolderWatchError("标注列表格式无效")
        if len(items) > MAX_ANNOTATE_BATCH:
            raise FolderWatchError(f"单次最多批量标注 {MAX_ANNOTATE_BATCH} 个电池")
        if not items:
            return {"updated": []}

        now = _now_iso()
        updated_rows: list = []
        with self.db.transaction() as conn:
            for item in items:
                if not isinstance(item, dict):
                    raise FolderWatchError("标注项格式无效")
                digest = _norm_digest(item.get("digest"))

                existing = conn.execute(
                    "SELECT * FROM ec_cell_annotations WHERE digest = ?",
                    (digest,),
                ).fetchone()

                req_rel_path = ""
                req_rel_key = ""
                if "relativePath" in item and item["relativePath"] is not None:
                    req_rel_path, req_rel_key = _norm_rel_path(item["relativePath"])

                mem_src_digest: str | None = None
                if existing is not None:
                    starred = int(existing["starred"])
                    starred_at = existing["starred_at"]
                    excluded = int(existing["excluded"])
                    exclude_reason = existing["exclude_reason"] or ""
                    excluded_at = existing["excluded_at"]
                    restored_at = existing["restored_at"]
                    history = _parse_history(existing["exclude_history_json"])
                    note = existing["note"] or ""
                    canonical_rel_key = existing["canonical_rel_key"]
                    last_root_key = existing["last_root_key"] or ""
                    last_rel_key = existing["last_rel_key"] or ""
                    last_rel_path = existing["last_rel_path"] or ""
                    last_file_name = existing["last_file_name"] or ""
                    last_size = existing["last_size"]
                    last_mtime_ns = existing["last_mtime_ns"]
                    created_at = existing["created_at"] or now
                    was_excluded = bool(excluded)
                else:
                    raw_inherit = item.get("inheritFromDigest")
                    explicit_inherit = (
                        _norm_digest(raw_inherit)
                        if (raw_inherit is not None and raw_inherit != "")
                        else None
                    )
                    ann_src_digest, mem_src_digest = _resolve_inherit_sources(
                        conn,
                        root_id=root_id,
                        root_key=root_key,
                        rel_key=req_rel_key,
                        digest=digest,
                        explicit_inherit=explicit_inherit,
                    )
                    inherited = (
                        conn.execute(
                            "SELECT * FROM ec_cell_annotations WHERE digest = ?",
                            (ann_src_digest,),
                        ).fetchone()
                        if ann_src_digest is not None
                        else None
                    )
                    if inherited is not None:
                        starred = int(inherited["starred"])
                        starred_at = inherited["starred_at"]
                        excluded = int(inherited["excluded"])
                        exclude_reason = inherited["exclude_reason"] or ""
                        excluded_at = inherited["excluded_at"]
                        restored_at = inherited["restored_at"]
                        history = _parse_history(inherited["exclude_history_json"])
                        note = inherited["note"] or ""
                        canonical_rel_key = inherited["canonical_rel_key"]
                        was_excluded = bool(excluded)
                    else:
                        starred = 0
                        starred_at = None
                        excluded = 0
                        exclude_reason = ""
                        excluded_at = None
                        restored_at = None
                        history = []
                        note = ""
                        canonical_rel_key = None
                        was_excluded = False
                    last_root_key = ""
                    last_rel_key = ""
                    last_rel_path = ""
                    last_file_name = ""
                    last_size = None
                    last_mtime_ns = None
                    created_at = now

                if root_key:
                    last_root_key = root_key
                if "relativePath" in item and item["relativePath"] is not None:
                    last_rel_path = req_rel_path
                    last_rel_key = req_rel_key
                    if ("fileName" not in item or item["fileName"] is None) and req_rel_path:
                        last_file_name = req_rel_path.rpartition("/")[2]
                if "fileName" in item and item["fileName"] is not None:
                    if not isinstance(item["fileName"], str):
                        raise FolderWatchError("文件名必须是文本")
                    last_file_name = item["fileName"]
                if "size" in item:
                    size_val = item["size"]
                    if size_val is not None and not _is_int(size_val):
                        raise FolderWatchError("文件大小无效")
                    last_size = size_val
                if "mtimeNs" in item:
                    mtime_val = item["mtimeNs"]
                    if mtime_val is not None and not _is_int(mtime_val):
                        raise FolderWatchError("文件修改时间无效")
                    last_mtime_ns = mtime_val
                if "canonicalRelPath" in item:
                    can_val = item["canonicalRelPath"]
                    if can_val is None or can_val == "":
                        canonical_rel_key = None
                    else:
                        canonical_rel_key = _norm_rel_path(can_val)[1] or None

                if "starred" in item:
                    if not isinstance(item["starred"], bool):
                        raise FolderWatchError("星标状态必须是布尔值")
                    if item["starred"]:
                        if not starred or starred_at is None:
                            starred_at = now
                        starred = 1
                    else:
                        starred = 0
                        starred_at = None

                has_reason = "excludeReason" in item and item["excludeReason"] is not None
                reason_val = _norm_text(item["excludeReason"], label="剔除理由").strip() if has_reason else None

                if "excluded" in item:
                    if not isinstance(item["excluded"], bool):
                        raise FolderWatchError("剔除状态必须是布尔值")
                    if item["excluded"]:
                        excluded = 1
                        excluded_at = now
                        if has_reason:
                            exclude_reason = reason_val
                        if not was_excluded or has_reason:
                            history.append({"action": "exclude", "reason": exclude_reason, "at": now})
                    else:
                        # Restoring MUST preserve exclude_reason for audit traceability.
                        excluded = 0
                        restored_at = now
                        if was_excluded:
                            history.append({"action": "restore", "reason": exclude_reason, "at": now})
                elif has_reason:
                    exclude_reason = reason_val

                if "note" in item and item["note"] is not None:
                    note = _norm_text(item["note"], label="备注")

                history_json = json.dumps(history, ensure_ascii=False)
                conn.execute(
                    """INSERT INTO ec_cell_annotations (
                           digest, starred, starred_at, excluded, exclude_reason,
                           excluded_at, restored_at, exclude_history_json, note,
                           canonical_rel_key, last_root_key, last_rel_key,
                           last_rel_path, last_file_name, last_size, last_mtime_ns,
                           created_at, updated_at
                       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                       ON CONFLICT(digest) DO UPDATE SET
                           starred = excluded.starred,
                           starred_at = excluded.starred_at,
                           excluded = excluded.excluded,
                           exclude_reason = excluded.exclude_reason,
                           excluded_at = excluded.excluded_at,
                           restored_at = excluded.restored_at,
                           exclude_history_json = excluded.exclude_history_json,
                           note = excluded.note,
                           canonical_rel_key = excluded.canonical_rel_key,
                           last_root_key = excluded.last_root_key,
                           last_rel_key = excluded.last_rel_key,
                           last_rel_path = excluded.last_rel_path,
                           last_file_name = excluded.last_file_name,
                           last_size = excluded.last_size,
                           last_mtime_ns = excluded.last_mtime_ns,
                           updated_at = excluded.updated_at""",
                    (
                        digest, starred, starred_at, excluded, exclude_reason,
                        excluded_at, restored_at, history_json, note,
                        canonical_rel_key, last_root_key, last_rel_key,
                        last_rel_path, last_file_name, last_size, last_mtime_ns,
                        created_at, now,
                    ),
                )
                # Copy custom group membership from inherited digest without touching the old record.
                if existing is None and mem_src_digest is not None:
                    has_new_member = conn.execute(
                        "SELECT 1 FROM ec_group_members WHERE digest = ?",
                        (digest,),
                    ).fetchone()
                    if has_new_member is None:
                        src_member = conn.execute(
                            """SELECT group_id, last_root_key, last_rel_key, last_rel_path
                               FROM ec_group_members WHERE digest = ?""",
                            (mem_src_digest,),
                        ).fetchone()
                        if src_member is not None:
                            conn.execute(
                                """INSERT INTO ec_group_members (
                                       digest, group_id, last_root_key, last_rel_key, last_rel_path, added_at
                                   ) VALUES (?, ?, ?, ?, ?, ?)""",
                                (
                                    digest,
                                    int(src_member["group_id"]),
                                    last_root_key or src_member["last_root_key"],
                                    last_rel_key or src_member["last_rel_key"],
                                    last_rel_path or src_member["last_rel_path"],
                                    now,
                                ),
                            )
                row = conn.execute(
                    "SELECT * FROM ec_cell_annotations WHERE digest = ?",
                    (digest,),
                ).fetchone()
                updated_rows.append(row)

        kinds = self._infer_annotation_kinds(updated_rows, preferred_root_id=root_id)
        updated = [_annotation_dict(row, last_kind=kinds.get(row["digest"].lower())) for row in updated_rows]
        return {"updated": updated}

    def save_group(self, p: dict) -> dict:
        _, root_key = self._resolve_root(p.get("rootId"), required=False)
        group_id_raw = p.get("id")
        now = _now_iso()

        has_members = "members" in p and p["members"] is not None
        parsed_members = _parse_member_entries(p["members"]) if has_members else []

        evicted: set[int] = set()
        with self.db.transaction() as conn:
            if group_id_raw is None:
                name = _norm_group_name(p.get("name"))
                color = _norm_color(p.get("color"))
                note = _norm_text(p.get("note", ""), label="备注") if p.get("note") is not None else ""
                if "sortOrder" in p and p["sortOrder"] is not None:
                    if not _is_int(p["sortOrder"]):
                        raise FolderWatchError("排序序号无效")
                    sort_order = int(p["sortOrder"])
                else:
                    row_max = conn.execute(
                        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM ec_custom_groups"
                    ).fetchone()
                    sort_order = int(row_max[0])
                cur = conn.execute(
                    """INSERT INTO ec_custom_groups (
                           uuid, origin_root_key, name, color, note, sort_order, created_at, updated_at
                       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                    (str(uuid4()), root_key, name, color, note, sort_order, now, now),
                )
                group_id = int(cur.lastrowid)
            else:
                if not _is_int(group_id_raw) or group_id_raw <= 0:
                    raise FolderWatchError("自定义配方组不存在")
                group_id = int(group_id_raw)
                existing = conn.execute(
                    "SELECT * FROM ec_custom_groups WHERE id = ?",
                    (group_id,),
                ).fetchone()
                if existing is None:
                    raise FolderWatchError("自定义配方组不存在")
                name = _norm_group_name(p["name"]) if "name" in p else existing["name"]
                color = _norm_color(p["color"]) if "color" in p else existing["color"]
                if "note" in p and p["note"] is not None:
                    note = _norm_text(p["note"], label="备注")
                else:
                    note = existing["note"] or ""
                if "sortOrder" in p and p["sortOrder"] is not None:
                    if not _is_int(p["sortOrder"]):
                        raise FolderWatchError("排序序号无效")
                    sort_order = int(p["sortOrder"])
                else:
                    sort_order = int(existing["sort_order"] or 0)
                conn.execute(
                    """UPDATE ec_custom_groups
                       SET name = ?, color = ?, note = ?, sort_order = ?, updated_at = ?
                       WHERE id = ?""",
                    (name, color, note, sort_order, now, group_id),
                )
                if "note" in p and p["note"] is not None:
                    conn.execute(
                        "UPDATE ec_group_prefs SET note = ?, updated_at = ? WHERE group_key = ?",
                        (note, now, f"custom:{group_id}"),
                    )

            if has_members and parsed_members:
                for digest, rel_path, rel_key in parsed_members:
                    prev = conn.execute(
                        "SELECT group_id FROM ec_group_members WHERE digest = ?",
                        (digest,),
                    ).fetchone()
                    if prev is not None and int(prev["group_id"]) != group_id:
                        evicted.add(int(prev["group_id"]))
                    conn.execute(
                        """INSERT INTO ec_group_members (
                               digest, group_id, last_root_key, last_rel_key, last_rel_path, added_at
                           ) VALUES (?, ?, ?, ?, ?, ?)
                           ON CONFLICT(digest) DO UPDATE SET
                               group_id = excluded.group_id,
                               last_root_key = CASE WHEN excluded.last_root_key <> '' THEN excluded.last_root_key ELSE ec_group_members.last_root_key END,
                               last_rel_key = CASE WHEN excluded.last_rel_key <> '' THEN excluded.last_rel_key ELSE ec_group_members.last_rel_key END,
                               last_rel_path = CASE WHEN excluded.last_rel_path <> '' THEN excluded.last_rel_path ELSE ec_group_members.last_rel_path END,
                               added_at = excluded.added_at""",
                        (digest, group_id, root_key, rel_key, rel_path, now),
                    )

            group_row = conn.execute(
                "SELECT * FROM ec_custom_groups WHERE id = ?",
                (group_id,),
            ).fetchone()
            member_rows = conn.execute(
                "SELECT digest FROM ec_group_members WHERE group_id = ? ORDER BY digest ASC",
                (group_id,),
            ).fetchall()
            member_digests = [r["digest"] for r in member_rows]

        return {
            "group": _group_dict(group_row, member_digests),
            "evictedFromGroups": sorted(evicted),
        }

    def delete_group(self, p: dict) -> dict:
        group_id = p.get("id")
        if not _is_int(group_id) or group_id <= 0:
            raise FolderWatchError("自定义配方组不存在")
        mode = p.get("mode", "revert")
        if mode not in ("revert", "merge"):
            raise FolderWatchError("无效的删除模式")
        target_id = p.get("targetGroupId")

        now = _now_iso()
        with self.db.transaction() as conn:
            existing = conn.execute(
                "SELECT id FROM ec_custom_groups WHERE id = ?",
                (group_id,),
            ).fetchone()
            if existing is None:
                raise FolderWatchError("自定义配方组不存在")

            src_pref_key = f"custom:{group_id}"
            if mode == "merge":
                if not _is_int(target_id) or target_id <= 0 or target_id == group_id:
                    raise FolderWatchError("目标配方组不存在或与当前组相同")
                target_row = conn.execute(
                    "SELECT id FROM ec_custom_groups WHERE id = ?",
                    (target_id,),
                ).fetchone()
                if target_row is None:
                    raise FolderWatchError("目标配方组不存在或与当前组相同")

                cur = conn.execute(
                    "UPDATE ec_group_members SET group_id = ? WHERE group_id = ?",
                    (target_id, group_id),
                )
                moved_count = int(cur.rowcount)

                src_pref = conn.execute(
                    "SELECT rep_digest FROM ec_group_prefs WHERE group_key = ?",
                    (src_pref_key,),
                ).fetchone()
                if src_pref is not None and src_pref["rep_digest"]:
                    dst_pref_key = f"custom:{target_id}"
                    dst_pref = conn.execute(
                        "SELECT rep_digest FROM ec_group_prefs WHERE group_key = ?",
                        (dst_pref_key,),
                    ).fetchone()
                    if dst_pref is None:
                        conn.execute(
                            """INSERT INTO ec_group_prefs (group_key, rep_digest, note, updated_at)
                               VALUES (?, ?, '', ?)""",
                            (dst_pref_key, src_pref["rep_digest"], now),
                        )
                    elif not dst_pref["rep_digest"]:
                        conn.execute(
                            "UPDATE ec_group_prefs SET rep_digest = ?, updated_at = ? WHERE group_key = ?",
                            (src_pref["rep_digest"], now, dst_pref_key),
                        )

                conn.execute("DELETE FROM ec_group_prefs WHERE group_key = ?", (src_pref_key,))
                conn.execute("DELETE FROM ec_custom_groups WHERE id = ?", (group_id,))
                return {
                    "deletedId": int(group_id),
                    "movedCount": moved_count,
                    "targetGroupId": int(target_id),
                }

            member_count = int(
                conn.execute(
                    "SELECT COUNT(*) FROM ec_group_members WHERE group_id = ?",
                    (group_id,),
                ).fetchone()[0]
            )
            conn.execute("DELETE FROM ec_group_prefs WHERE group_key = ?", (src_pref_key,))
            conn.execute("DELETE FROM ec_custom_groups WHERE id = ?", (group_id,))
            return {
                "deletedId": int(group_id),
                "movedCount": member_count,
                "targetGroupId": None,
            }

    def assign_members(self, p: dict) -> dict:
        root_id, root_key = self._resolve_root(p.get("rootId"), required=False)
        reset_all = bool(p.get("resetAll"))
        prune_empty = bool(p.get("pruneEmptyGroups"))
        raw_members = p.get("members")
        parsed_members = _parse_member_entries(raw_members) if raw_members is not None else []
        now = _now_iso()

        affected_digests: list[str] = []
        pruned_group_ids: list[int] = []
        touched_group_ids: set[int] = set()

        with self.db.transaction() as conn:
            if reset_all:
                if parsed_members:
                    digests = [m[0] for m in parsed_members]
                    placeholders = ",".join("?" for _ in digests)
                    rows = conn.execute(
                        f"SELECT digest, group_id FROM ec_group_members WHERE digest IN ({placeholders})",
                        tuple(digests),
                    ).fetchall()
                    affected_digests = [r["digest"] for r in rows]
                    touched_group_ids.update(int(r["group_id"]) for r in rows)
                    conn.execute(
                        f"DELETE FROM ec_group_members WHERE digest IN ({placeholders})",
                        tuple(digests),
                    )
                elif root_id is not None:
                    rows = conn.execute(
                        """SELECT m.digest, m.group_id FROM ec_group_members m
                           WHERE m.last_root_key = ?
                              OR m.digest IN (
                                  SELECT lower(f.digest) FROM ec_watch_files f
                                  WHERE f.root_id = ? AND f.key IS NOT NULL
                              )""",
                        (root_key, root_id),
                    ).fetchall()
                    affected_digests = [r["digest"] for r in rows]
                    touched_group_ids.update(int(r["group_id"]) for r in rows)
                    if affected_digests:
                        placeholders = ",".join("?" for _ in affected_digests)
                        conn.execute(
                            f"DELETE FROM ec_group_members WHERE digest IN ({placeholders})",
                            tuple(affected_digests),
                        )
                else:
                    rows = conn.execute("SELECT digest, group_id FROM ec_group_members").fetchall()
                    affected_digests = [r["digest"] for r in rows]
                    touched_group_ids.update(int(r["group_id"]) for r in rows)
                    conn.execute("DELETE FROM ec_group_members")
            else:
                if not parsed_members:
                    return {"affectedDigests": [], "prunedGroupIds": []}
                group_id = p.get("groupId")
                digests = [m[0] for m in parsed_members]
                placeholders = ",".join("?" for _ in digests)
                if group_id is None:
                    rows = conn.execute(
                        f"SELECT digest, group_id FROM ec_group_members WHERE digest IN ({placeholders})",
                        tuple(digests),
                    ).fetchall()
                    touched_group_ids.update(int(r["group_id"]) for r in rows)
                    conn.execute(
                        f"DELETE FROM ec_group_members WHERE digest IN ({placeholders})",
                        tuple(digests),
                    )
                    affected_digests = [r["digest"] for r in rows]
                else:
                    if not _is_int(group_id) or group_id <= 0:
                        raise FolderWatchError("自定义配方组不存在")
                    exists = conn.execute(
                        "SELECT id FROM ec_custom_groups WHERE id = ?",
                        (group_id,),
                    ).fetchone()
                    if exists is None:
                        raise FolderWatchError("自定义配方组不存在")
                    for digest, rel_path, rel_key in parsed_members:
                        prev = conn.execute(
                            "SELECT group_id FROM ec_group_members WHERE digest = ?",
                            (digest,),
                        ).fetchone()
                        if prev is not None and int(prev["group_id"]) != group_id:
                            touched_group_ids.add(int(prev["group_id"]))
                        conn.execute(
                            """INSERT INTO ec_group_members (
                                   digest, group_id, last_root_key, last_rel_key, last_rel_path, added_at
                               ) VALUES (?, ?, ?, ?, ?, ?)
                               ON CONFLICT(digest) DO UPDATE SET
                                   group_id = excluded.group_id,
                                   last_root_key = CASE WHEN excluded.last_root_key <> '' THEN excluded.last_root_key ELSE ec_group_members.last_root_key END,
                                   last_rel_key = CASE WHEN excluded.last_rel_key <> '' THEN excluded.last_rel_key ELSE ec_group_members.last_rel_key END,
                                   last_rel_path = CASE WHEN excluded.last_rel_path <> '' THEN excluded.last_rel_path ELSE ec_group_members.last_rel_path END,
                                   added_at = excluded.added_at""",
                            (digest, group_id, root_key, rel_key, rel_path, now),
                        )
                    affected_digests = digests

            if prune_empty:
                candidate_ids = set(touched_group_ids)
                if reset_all and root_id is not None:
                    empty_root_rows = conn.execute(
                        """SELECT id FROM ec_custom_groups
                           WHERE origin_root_key = ?
                             AND id NOT IN (SELECT DISTINCT group_id FROM ec_group_members)""",
                        (root_key,),
                    ).fetchall()
                    candidate_ids.update(int(r["id"]) for r in empty_root_rows)
                elif reset_all and root_id is None:
                    empty_all_rows = conn.execute(
                        """SELECT id FROM ec_custom_groups
                           WHERE id NOT IN (SELECT DISTINCT group_id FROM ec_group_members)"""
                    ).fetchall()
                    candidate_ids.update(int(r["id"]) for r in empty_all_rows)
                for gid in sorted(candidate_ids):
                    cnt = int(
                        conn.execute(
                            "SELECT COUNT(*) FROM ec_group_members WHERE group_id = ?",
                            (gid,),
                        ).fetchone()[0]
                    )
                    if cnt == 0:
                        conn.execute("DELETE FROM ec_group_prefs WHERE group_key = ?", (f"custom:{gid}",))
                        conn.execute("DELETE FROM ec_custom_groups WHERE id = ?", (gid,))
                        pruned_group_ids.append(gid)

        return {
            "affectedDigests": sorted(affected_digests),
            "prunedGroupIds": pruned_group_ids,
        }

    def set_group_rep(self, p: dict) -> dict:
        group_key = _norm_group_key(p.get("groupKey"))
        now = _now_iso()
        with self.db.transaction() as conn:
            existing = conn.execute(
                "SELECT * FROM ec_group_prefs WHERE group_key = ?",
                (group_key,),
            ).fetchone()
            if "repDigest" in p:
                raw_rep = p["repDigest"]
                rep_digest = None if (raw_rep is None or raw_rep == "") else _norm_digest(raw_rep)
            else:
                rep_digest = existing["rep_digest"] if existing is not None else None

            if "note" in p and p["note"] is not None:
                note = _norm_text(p["note"], label="组备注")
            else:
                note = existing["note"] if existing is not None else ""

            conn.execute(
                """INSERT INTO ec_group_prefs (group_key, rep_digest, note, updated_at)
                   VALUES (?, ?, ?, ?)
                   ON CONFLICT(group_key) DO UPDATE SET
                       rep_digest = excluded.rep_digest,
                       note = excluded.note,
                       updated_at = excluded.updated_at""",
                (group_key, rep_digest, note, now),
            )
            row = conn.execute(
                "SELECT * FROM ec_group_prefs WHERE group_key = ?",
                (group_key,),
            ).fetchone()
        return {"pref": _pref_dict(row)}

    def export_workbook(self, target: Path, fmt: str, p: dict) -> dict:
        suffix = fmt.strip().lower()
        if suffix not in ("xlsx", "csv"):
            raise FolderWatchError("导出格式须为 xlsx 或 csv")
        if target.suffix.lower() != f".{suffix}":
            raise FolderWatchError("保存文件的扩展名与导出格式不一致")

        sum_headers, sum_rows = _validate_sheet(p.get("summarySheet"), label="配方统计汇总表")
        det_headers, det_rows = _validate_sheet(p.get("detailSheet"), label="明细与淘汰清单")
        sheets: list[tuple[str, list[str], list[list]]] = [
            ("配方统计汇总", sum_headers, sum_rows),
            ("明细与淘汰清单", det_headers, det_rows),
        ]
        meta_raw = p.get("metaSheet")
        if meta_raw is not None:
            meta_headers, meta_rows = _validate_sheet(meta_raw, label="统计口径说明")
            sheets.append(("统计口径说明", meta_headers, meta_rows))

        extra_paths: list[str] = []
        try:
            if suffix == "xlsx":
                _write_xlsx_atomic(target, sheets)
            else:
                detail_target = target.with_name(f"{target.stem}_明细与淘汰清单.csv")
                if not bool(p.get("overwrite")) and detail_target.exists():
                    raise FolderWatchError(f"附表文件已存在，未覆盖：{detail_target.name}")
                _write_csv_atomic(target, sum_headers, sum_rows)
                _write_csv_atomic(detail_target, det_headers, det_rows)
                extra_paths.append(str(detail_target))
        except OSError as exc:
            raise FolderWatchError(f"无法保存平行电池报告：{exc}") from exc

        return {
            "path": str(target),
            "extraPaths": extra_paths,
            "summaryRows": len(sum_rows),
            "detailRows": len(det_rows),
        }
