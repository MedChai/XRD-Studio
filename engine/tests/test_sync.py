"""WebDAV 与 S3（SigV4）多端增量同步端到端测试。"""

from __future__ import annotations

import gzip
import json
import threading
import time
import xml.etree.ElementTree as ET
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

import pytest

from xrd_engine.api.commands import Engine
from xrd_engine.sync.secrets import load_secrets, save_secrets


def _wait_sync(engine: Engine, task_id: str, timeout: float = 10.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        r = engine.handle("sync.status", {"taskId": task_id})
        assert r["ok"], r
        if r["data"]["status"] in ("done", "error", "cancelled"):
            return r["data"]
        time.sleep(0.05)
    raise AssertionError("同步任务超时")


class _MockWebDAVServer:
    """本地内存 WebDAV 测试服务端（支持 Basic Auth、MKCOL、PROPFIND、If-None-Match）。"""

    def __init__(self):
        self.files: dict[str, bytes] = {}
        self.dirs: set[str] = {"/dav", "/dav/"}
        self.lock = threading.Lock()
        parent = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format, *args):
                return

            def _send(self, code: int, body: bytes = b"", ctype: str = "application/octet-stream"):
                self.send_response(code)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Content-Type", ctype)
                self.end_headers()
                if body and self.command != "HEAD":
                    self.wfile.write(body)

            def _check_auth(self) -> bool:
                if len(self.headers.get_all("Host") or []) != 1:
                    self._send(400, b"duplicate host header")
                    return False
                if self.headers.get("Authorization") != "Basic dXNlcjpwYXNz":
                    self._send(401, b"unauthorized")
                    return False
                return True

            def do_MKCOL(self):
                if not self._check_auth():
                    return
                path = unquote(urlparse(self.path).path).rstrip("/")
                with parent.lock:
                    if path in parent.dirs:
                        self._send(405)
                    else:
                        parent.dirs.add(path)
                        self._send(201)

            def do_HEAD(self):
                if not self._check_auth():
                    return
                path = unquote(urlparse(self.path).path).rstrip("/")
                with parent.lock:
                    if path in parent.files:
                        self.send_response(200)
                        self.send_header("Content-Length", str(len(parent.files[path])))
                        self.end_headers()
                    else:
                        self._send(404)

            def do_GET(self):
                if not self._check_auth():
                    return
                path = unquote(urlparse(self.path).path).rstrip("/")
                with parent.lock:
                    data = parent.files.get(path)
                if data is None:
                    self._send(404)
                else:
                    self._send(200, data)

            def do_PUT(self):
                if not self._check_auth():
                    return
                path = unquote(urlparse(self.path).path).rstrip("/")
                length = int(self.headers.get("Content-Length") or 0)
                data = self.rfile.read(length)
                with parent.lock:
                    if self.headers.get("If-None-Match") == "*" and path in parent.files:
                        self._send(412)
                        return
                    created = path not in parent.files
                    parent.files[path] = data
                self._send(201 if created else 204)

            def do_DELETE(self):
                if not self._check_auth():
                    return
                path = unquote(urlparse(self.path).path).rstrip("/")
                with parent.lock:
                    parent.files.pop(path, None)
                self._send(204)

            def do_PROPFIND(self):
                if not self._check_auth():
                    return
                length = int(self.headers.get("Content-Length") or 0)
                if length:
                    self.rfile.read(length)
                req_path = unquote(urlparse(self.path).path).rstrip("/")
                with parent.lock:
                    matches = [
                        k for k in parent.files if k == req_path or k.startswith(req_path + "/")
                    ]
                root = ET.Element("{DAV:}multistatus")
                for k in sorted(matches):
                    resp = ET.SubElement(root, "{DAV:}response")
                    href = ET.SubElement(resp, "{DAV:}href")
                    href.text = k
                    ps = ET.SubElement(resp, "{DAV:}propstat")
                    ET.SubElement(ps, "{DAV:}prop").append(ET.Element("{DAV:}resourcetype"))
                xml_bytes = ET.tostring(root, encoding="utf-8", xml_declaration=True)
                self._send(207, xml_bytes, "application/xml")

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    @property
    def endpoint(self) -> str:
        host, port = self.httpd.server_address
        return f"http://{host}:{port}/dav"

    def close(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


class _MockS3Server:
    """本地内存 S3 测试服务端（校验 AWS4-HMAC-SHA256 授权头存在、支持 ListObjectsV2）。"""

    def __init__(self, bucket: str = "lab-bucket"):
        self.bucket = bucket
        self.objects: dict[str, bytes] = {}
        self.lock = threading.Lock()
        parent = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format, *args):
                return

            def _send(self, code: int, body: bytes = b"", ctype: str = "application/octet-stream"):
                self.send_response(code)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Content-Type", ctype)
                self.end_headers()
                if body and self.command != "HEAD":
                    self.wfile.write(body)

            def _check_sigv4(self) -> bool:
                if len(self.headers.get_all("Host") or []) != 1:
                    self._send(400, b"<Error><Code>BadRequest</Code></Error>", "application/xml")
                    return False
                auth = self.headers.get("Authorization") or ""
                if not auth.startswith("AWS4-HMAC-SHA256 Credential=ak_test/"):
                    self._send(403, b"<Error><Code>AccessDenied</Code></Error>", "application/xml")
                    return False
                return True

            def _parse_key(self) -> tuple[str, str, dict[str, list[str]]]:
                parsed = urlparse(self.path)
                path = unquote(parsed.path).lstrip("/")
                parts = path.split("/", 1)
                bkt = parts[0] if parts else ""
                key = parts[1] if len(parts) > 1 else ""
                return bkt, key, parse_qs(parsed.query)

            def do_HEAD(self):
                if not self._check_sigv4():
                    return
                bkt, key, _ = self._parse_key()
                if bkt != parent.bucket:
                    self._send(404)
                    return
                with parent.lock:
                    data = parent.objects.get(key)
                if data is None:
                    self._send(404)
                else:
                    self.send_response(200)
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()

            def do_GET(self):
                if not self._check_sigv4():
                    return
                bkt, key, query = self._parse_key()
                if bkt != parent.bucket:
                    self._send(404)
                    return
                if not key and query.get("list-type") == ["2"]:
                    prefix = (query.get("prefix") or [""])[0]
                    with parent.lock:
                        matched = sorted(k for k in parent.objects if k.startswith(prefix))
                    root = ET.Element("{http://s3.amazonaws.com/doc/2006-03-01/}ListBucketResult")
                    ET.SubElement(root, "IsTruncated").text = "false"
                    for k in matched:
                        c = ET.SubElement(root, "Contents")
                        ET.SubElement(c, "Key").text = k
                    self._send(200, ET.tostring(root, encoding="utf-8", xml_declaration=True), "application/xml")
                    return
                with parent.lock:
                    data = parent.objects.get(key)
                if data is None:
                    self._send(404)
                else:
                    self._send(200, data)

            def do_PUT(self):
                if not self._check_sigv4():
                    return
                bkt, key, _ = self._parse_key()
                if bkt != parent.bucket:
                    self._send(404)
                    return
                length = int(self.headers.get("Content-Length") or 0)
                data = self.rfile.read(length)
                with parent.lock:
                    if self.headers.get("If-None-Match") == "*" and key in parent.objects:
                        self._send(412)
                        return
                    parent.objects[key] = data
                self._send(200)

            def do_DELETE(self):
                if not self._check_sigv4():
                    return
                _bkt, key, _ = self._parse_key()
                with parent.lock:
                    parent.objects.pop(key, None)
                self._send(204)

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    @property
    def endpoint(self) -> str:
        host, port = self.httpd.server_address
        return f"http://{host}:{port}"

    def close(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


class TestSyncWebDavAndS3:
    def test_secrets_roundtrip(self, tmp_path):
        save_secrets(tmp_path, {"password": "s3cr3t-password-中文"})
        loaded = load_secrets(tmp_path)
        assert loaded["password"] == "s3cr3t-password-中文"

    def test_webdav_two_device_sync_and_tombstone(self, tmp_path, fixtures_dir):
        xy = fixtures_dir / "lfp_500c_scan01.xy"
        if not xy.exists():
            pytest.skip("fixture 未生成")
        dav = _MockWebDAVServer()
        eng_a = Engine(tmp_path / "pc_lab")
        eng_b = Engine(tmp_path / "pc_home")
        try:
            cfg = {
                "protocol": "webdav",
                "endpoint": dav.endpoint,
                "prefix": "xrd-sync",
                "username": "user",
                "password": "pass",
            }
            assert eng_a.handle("sync.config_set", cfg)["ok"]
            assert eng_b.handle("sync.config_set", cfg)["ok"]
            assert eng_a.handle("sync.test", {})["ok"]

            # 设备 A 建项目 + 导入 XRD + 寻峰 + 归档 CHI
            pid = eng_a.handle("projects.create", {"name": "高镍正极"})["data"]["projectId"]
            imp = eng_a.handle(
                "datasets.import",
                {"paths": [str(xy)], "project_id": pid, "new_sample": {"name": "NCM-750C", "temperature": "750"}},
            )
            ds_id = imp["data"]["imported"][0]["id"]
            sid = imp["data"]["sampleId"]
            eng_a.handle("analysis.commit", {"dataset_id": ds_id, "pipeline": {"background": {"enabled": True}}})
            eng_a.handle("peaks.detect", {"dataset_id": ds_id})

            chi_file = tmp_path / "eis.txt"
            chi_file.write_text(
                "A.C. Impedance\n"
                "Instrument Model: CHI760E\n"
                "Freq/Hz, Z'/ohm, Z\"/ohm, Z/ohm, Phase/deg\n"
                "1000, 10, -2, 10.2, -11\n"
                "100, 20, -5, 20.6, -14\n",
                encoding="utf-8",
            )
            chi_doc = eng_a.handle("chi.open", {"path": str(chi_file)})["data"]["id"]
            eng_a.handle("ec.archive", {"sample_id": sid, "items": [{"chi_doc": chi_doc, "name": "EIS-1"}]})

            # 设备 A 推送
            s1 = _wait_sync(eng_a, eng_a.handle("sync.start", {})["data"]["taskId"])
            assert s1["status"] == "done", s1
            assert s1["result"]["pushed"]["blobs"] == 2
            assert eng_a.handle("sync.state", {})["data"]["dirtyCount"] == 0

            # 设备 B 拉取
            s2 = _wait_sync(eng_b, eng_b.handle("sync.start", {})["data"]["taskId"])
            assert s2["status"] == "done", s2
            assert s2["result"]["pulled"]["datasets"] == 1
            assert s2["result"]["pulled"]["chi_datasets"] == 1

            b_tree = eng_b.handle("library.tree", {})["data"]
            assert len(b_tree["samples"]) == 1
            b_sample = b_tree["samples"][0]
            assert b_sample["temperature"] == "750"
            assert b_sample["electrochem_count"] == 1
            b_ds_id = b_sample["datasets"][0]["id"]
            b_state = eng_b.handle("analysis.state", {"dataset_id": b_ds_id})["data"]
            assert b_state["pipeline"]["background"]["enabled"] is True
            assert len(b_state["peaks"]) > 0

            # 设备 B 重命名样品并彻底删除 CHI，然后推送；设备 A 拉取后应同步重命名与删除
            eng_b.handle("meta.rename", {"table": "samples", "id": b_sample["id"], "name": "NCM-750C-更新"})
            b_chi_id = eng_b.handle("ec.items", {"sample_id": b_sample["id"]})["data"]["items"][0]["id"]
            eng_b.handle("meta.soft_delete", {"table": "chi_datasets", "id": b_chi_id})
            eng_b.handle("meta.purge", {"table": "chi_datasets", "id": b_chi_id})
            s3 = _wait_sync(eng_b, eng_b.handle("sync.start", {})["data"]["taskId"])
            assert s3["status"] == "done", s3

            s4 = _wait_sync(eng_a, eng_a.handle("sync.start", {})["data"]["taskId"])
            assert s4["status"] == "done", s4
            a_tree = eng_a.handle("library.tree", {})["data"]
            assert a_tree["samples"][0]["name"] == "NCM-750C-更新"
            assert a_tree["samples"][0]["electrochem_count"] == 0
        finally:
            eng_a.close()
            eng_b.close()
            dav.close()

    def test_cex_sync_and_transfer_roundtrip(self, tmp_path):
        dav = _MockWebDAVServer()
        eng_a = Engine(tmp_path / "cex_a")
        eng_b = Engine(tmp_path / "cex_b")
        try:
            cfg = {
                "protocol": "webdav",
                "endpoint": dav.endpoint,
                "prefix": "cex-repo",
                "username": "user",
                "password": "pass",
            }
            eng_a.handle("sync.config_set", cfg)
            eng_b.handle("sync.config_set", cfg)

            pid = eng_a.handle("projects.create", {"name": "电化学项目"})["data"]["projectId"]
            sid = eng_a.handle("samples.create", {"project_id": pid, "name": "Cell-01"})["data"]["sampleId"]
            raw_cex = tmp_path / "sample.cex"
            raw_cex.write_bytes(b"MOCK_CEX_BINARY_PAYLOAD_123456")
            proj_folder = eng_a.db.project_storage_folder(pid)
            samp_folder = eng_a.db.sample_storage_folder(sid)
            stored, digest = eng_a.store.import_sample_cex(raw_cex, proj_folder, samp_folder, "1C循环")
            cell_id = eng_a.db.insert(
                """INSERT INTO ec_cells
                   (sample_id, name, original_filename, source_path, stored_path, file_hash, format, active_mass_mg)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (sid, "1C循环", "sample.cex", str(raw_cex), stored, digest, "cex", 12.5),
            )
            eng_a.db.insert(
                "INSERT INTO ec_cycles (cell_id, cycle_index, q_charge, q_discharge, ce) VALUES (?,?,?,?,?)",
                (cell_id, 1, 180.2, 165.4, 0.9178),
            )
            eng_a.db.insert(
                "INSERT INTO ec_analyses (cell_id, kind, params_json, params_hash, result_json) VALUES (?,?,?,?,?)",
                (cell_id, "dqdv", '{"grid_mv":5}', "h1", '{"peaks":[3.45]}'),
            )

            s1 = _wait_sync(eng_a, eng_a.handle("sync.start", {})["data"]["taskId"])
            assert s1["status"] == "done", s1
            assert s1["result"]["pushed"]["blobs"] == 1

            s2 = _wait_sync(eng_b, eng_b.handle("sync.start", {})["data"]["taskId"])
            assert s2["status"] == "done", s2
            assert s2["result"]["pulled"]["ec_cells"] == 1

            b_samples = eng_b.handle("library.tree", {})["data"]["samples"]
            assert b_samples[0]["electrochem_count"] == 1
            b_items = eng_b.handle("ec.items", {"sample_id": b_samples[0]["id"]})["data"]["items"]
            assert len(b_items) == 1
            assert b_items[0]["kind"] == "cex"
            assert b_items[0]["cycleCount"] == 1
            assert b_items[0]["massMg"] == 12.5
            b_cell = eng_b.db.query_one("SELECT stored_path, file_hash FROM ec_cells WHERE id = ?", (b_items[0]["id"],))
            assert eng_b.store.abs_path(b_cell["stored_path"]).read_bytes() == b"MOCK_CEX_BINARY_PAYLOAD_123456"
            b_ea = eng_b.db.query_one("SELECT result_json FROM ec_analyses WHERE cell_id = ?", (b_items[0]["id"],))
            assert json.loads(b_ea["result_json"])["peaks"] == [3.45]
        finally:
            eng_a.close()
            eng_b.close()
            dav.close()

    def test_s3_sync_and_analysis_conflict_resolution(self, tmp_path, fixtures_dir):
        xy = fixtures_dir / "lfp_500c_scan01.xy"
        if not xy.exists():
            pytest.skip("fixture 未生成")
        s3 = _MockS3Server("lab-bucket")
        eng_a = Engine(tmp_path / "pc_a")
        eng_b = Engine(tmp_path / "pc_b")
        try:
            cfg = {
                "protocol": "s3",
                "endpoint": s3.endpoint,
                "bucket": "lab-bucket",
                "prefix": "team",
                "username": "ak_test",
                "password": "sk_test_secret",
                "region": "us-east-1",
                "pathStyle": True,
            }
            eng_a.handle("sync.config_set", cfg)
            eng_b.handle("sync.config_set", cfg)
            assert eng_a.handle("sync.test", {})["ok"]

            # A 建立基础数据并同步给 B
            pid = eng_a.handle("projects.create", {"name": "S3项目"})["data"]["projectId"]
            imp = eng_a.handle(
                "datasets.import",
                {"paths": [str(xy)], "project_id": pid, "new_sample": {"name": "S1"}},
            )
            ds_a = imp["data"]["imported"][0]["id"]
            assert _wait_sync(eng_a, eng_a.handle("sync.start", {})["data"]["taskId"])["status"] == "done"
            assert _wait_sync(eng_b, eng_b.handle("sync.start", {})["data"]["taskId"])["status"] == "done"
            ds_b = eng_b.handle("library.tree", {})["data"]["samples"][0]["datasets"][0]["id"]

            # A 和 B 各自离线修改同一数据集的分析参数 -> 制造并发冲突
            eng_a.handle("analysis.commit", {"dataset_id": ds_a, "pipeline": {"smoothing": {"enabled": True, "window_length": 9}}})
            eng_b.handle("analysis.commit", {"dataset_id": ds_b, "pipeline": {"background": {"enabled": True, "order": 4}}})

            assert _wait_sync(eng_a, eng_a.handle("sync.start", {})["data"]["taskId"])["status"] == "done"
            s_b = _wait_sync(eng_b, eng_b.handle("sync.start", {})["data"]["taskId"])
            assert s_b["status"] == "done", s_b
            assert s_b["result"]["pulled"]["conflicts"] == 1

            conflicts = eng_b.handle("sync.conflicts_list", {})["data"]["conflicts"]
            assert len(conflicts) == 1
            # 解决冲突：采用远端（A 的平滑参数）
            res = eng_b.handle("sync.conflict_resolve", {"id": conflicts[0]["id"], "choice": "remote"})
            assert res["ok"], res
            assert eng_b.handle("sync.conflicts_list", {})["data"]["conflicts"] == []
            st = eng_b.handle("analysis.state", {"dataset_id": ds_b})["data"]
            assert st["pipeline"]["smoothing"]["enabled"] is True

            # 校验远端 ops 确实已压缩写入 S3
            assert any(k.startswith("team/ops/") for k in s3.objects)
            # 验证 op 内容为合法 gzip JSON
            op_key = next(k for k in s3.objects if k.startswith("team/ops/"))
            assert json.loads(gzip.decompress(s3.objects[op_key]).decode("utf-8"))["seq"] >= 1
        finally:
            eng_a.close()
            eng_b.close()
            s3.close()
