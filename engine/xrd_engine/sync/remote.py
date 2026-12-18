"""远端同步存储传输层（WebDAV 与 S3 兼容对象存储）。

仅依赖 Python 标准库（http.client / ssl / hmac / hashlib / xml.etree），
零新增第三方运行时依赖，保证 PyInstaller sidecar 打包体积与稳定性。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import http.client
import ssl
import xml.etree.ElementTree as ET
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Protocol
from urllib.parse import quote, unquote, urlparse

_CHUNK_SIZE = 256 * 1024


class RemoteError(Exception):
    """远端存储交互失败（携带中文原因与技术细节）。"""

    def __init__(self, reason: str, detail: str = ""):
        super().__init__(reason)
        self.reason = reason
        self.detail = detail


class RemotePreconditionError(RemoteError):
    """条件写失败（如 412 Precondition Failed）。"""


@dataclass
class RemoteConfig:
    protocol: str  # "webdav" | "s3"
    endpoint: str
    bucket: str = ""
    prefix: str = "xrd-studio"
    username: str = ""
    password: str = ""
    region: str = "us-east-1"
    path_style: bool = True
    verify_tls: bool = True


class RemoteStore(Protocol):
    def test(self) -> dict: ...

    def exists(self, key: str) -> bool: ...

    def get_bytes(self, key: str, *, allow_missing: bool = False) -> bytes | None: ...

    def put_bytes(
        self,
        key: str,
        data: bytes,
        *,
        content_type: str = "application/octet-stream",
        if_none_match: bool = False,
    ) -> None: ...

    def download_file(
        self,
        key: str,
        dest: Path,
        *,
        progress_cb: Callable[[int, int | None], None] | None = None,
    ) -> None: ...

    def upload_file(
        self,
        key: str,
        src: Path,
        *,
        progress_cb: Callable[[int, int | None], None] | None = None,
    ) -> None: ...

    def list_keys(self, prefix: str) -> list[str]: ...

    def delete(self, key: str) -> None: ...


def _ssl_context(verify_tls: bool) -> ssl.SSLContext:
    ctx = ssl.create_default_context()
    if not verify_tls:
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
    return ctx


def _normalize_prefix(prefix: str) -> str:
    return "/".join(part for part in (prefix or "").strip().split("/") if part)


def _normalize_key(key: str) -> str:
    parts = [part for part in key.strip().split("/") if part and part not in (".", "..")]
    return "/".join(parts)


def _sha256_file(path: Path) -> tuple[str, int]:
    h = hashlib.sha256()
    size = 0
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1 << 20)
            if not chunk:
                break
            h.update(chunk)
            size += len(chunk)
    return h.hexdigest(), size


class _HttpClientMixin:
    def __init__(self, endpoint: str, verify_tls: bool, timeout: float = 30.0):
        parsed = urlparse((endpoint or "").strip())
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise RemoteError("服务器地址格式无效，请以 http:// 或 https:// 开头")
        self._scheme = parsed.scheme
        self._host_header = parsed.netloc
        self._hostname = parsed.hostname or ""
        self._port = parsed.port or (443 if parsed.scheme == "https" else 80)
        self._base_path = unquote(parsed.path.rstrip("/"))
        self._verify_tls = verify_tls
        self._timeout = timeout

    def _connect(self) -> http.client.HTTPConnection:
        if self._scheme == "https":
            return http.client.HTTPSConnection(
                self._hostname,
                self._port,
                timeout=self._timeout,
                context=_ssl_context(self._verify_tls),
            )
        return http.client.HTTPConnection(self._hostname, self._port, timeout=self._timeout)

    def _request_bytes(
        self,
        method: str,
        target: str,
        headers: dict[str, str],
        body: bytes | None = None,
    ) -> tuple[int, dict[str, str], bytes]:
        conn = self._connect()
        try:
            conn.request(method, target, body=body, headers=headers)
            resp = conn.getresponse()
            raw = resp.read()
            resp_headers = {k.lower(): v for k, v in resp.getheaders()}
            return resp.status, resp_headers, raw
        except ssl.SSLError as exc:
            raise RemoteError("TLS 证书校验失败，如使用自签名证书可在设置中关闭证书校验", str(exc)) from exc
        except OSError as exc:
            raise RemoteError(f"无法连接同步服务器：{exc}", str(exc)) from exc
        finally:
            conn.close()

    def _stream_upload(
        self,
        method: str,
        target: str,
        headers: dict[str, str],
        src: Path,
        total_size: int,
        progress_cb: Callable[[int, int | None], None] | None = None,
    ) -> tuple[int, bytes]:
        conn = self._connect()
        try:
            has_host = any(k.lower() == "host" for k in headers)
            has_len = any(k.lower() == "content-length" for k in headers)
            conn.putrequest(method, target, skip_host=has_host)
            for k, v in headers.items():
                conn.putheader(k, v)
            if not has_len:
                conn.putheader("Content-Length", str(total_size))
            conn.endheaders()
            sent = 0
            with src.open("rb") as fh:
                while True:
                    chunk = fh.read(_CHUNK_SIZE)
                    if not chunk:
                        break
                    conn.send(chunk)
                    sent += len(chunk)
                    if progress_cb:
                        progress_cb(sent, total_size)
            resp = conn.getresponse()
            raw = resp.read()
            return resp.status, raw
        except ssl.SSLError as exc:
            raise RemoteError("TLS 证书校验失败，如使用自签名证书可在设置中关闭证书校验", str(exc)) from exc
        except OSError as exc:
            raise RemoteError(f"上传到同步服务器失败：{exc}", str(exc)) from exc
        finally:
            conn.close()

    def _stream_download(
        self,
        method: str,
        target: str,
        headers: dict[str, str],
        dest: Path,
        progress_cb: Callable[[int, int | None], None] | None = None,
    ) -> int:
        conn = self._connect()
        tmp = dest.with_suffix(dest.suffix + ".part")
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            conn.request(method, target, headers=headers)
            resp = conn.getresponse()
            if resp.status >= 400:
                _ = resp.read()
                return resp.status
            length_hdr = resp.getheader("Content-Length")
            total = int(length_hdr) if length_hdr and length_hdr.isdigit() else None
            received = 0
            with tmp.open("wb") as out:
                while True:
                    chunk = resp.read(_CHUNK_SIZE)
                    if not chunk:
                        break
                    out.write(chunk)
                    received += len(chunk)
                    if progress_cb:
                        progress_cb(received, total)
            tmp.replace(dest)
            return resp.status
        except ssl.SSLError as exc:
            raise RemoteError("TLS 证书校验失败，如使用自签名证书可在设置中关闭证书校验", str(exc)) from exc
        except OSError as exc:
            raise RemoteError(f"从同步服务器下载失败：{exc}", str(exc)) from exc
        finally:
            tmp.unlink(missing_ok=True)
            conn.close()


class WebDAVRemote(_HttpClientMixin):
    """标准 WebDAV 客户端（支持 Basic Auth、MKCOL 建目录、PROPFIND 列表）。"""

    def __init__(self, cfg: RemoteConfig):
        super().__init__(cfg.endpoint, cfg.verify_tls)
        self._prefix = _normalize_prefix(cfg.prefix)
        self._auth = ""
        if cfg.username or cfg.password:
            token = base64.b64encode(f"{cfg.username}:{cfg.password}".encode()).decode("ascii")
            self._auth = f"Basic {token}"
        self._known_dirs: set[str] = set()

    def _headers(self, extra: dict[str, str] | None = None) -> dict[str, str]:
        hdrs = {"Host": self._host_header}
        if self._auth:
            hdrs["Authorization"] = self._auth
        if extra:
            hdrs.update(extra)
        return hdrs

    def _full_rel(self, key: str) -> str:
        k = _normalize_key(key)
        return f"{self._prefix}/{k}" if self._prefix and k else (self._prefix or k)

    def _url_path(self, key: str, *, trailing_slash: bool = False) -> str:
        rel = self._full_rel(key)
        joined = f"{self._base_path}/{rel}" if rel else (self._base_path or "/")
        encoded = quote(joined, safe="/")
        if trailing_slash and not encoded.endswith("/"):
            encoded += "/"
        return encoded

    def _raise_auth_error(self, method: str, status: int, action: str) -> None:
        if status == 401:
            raise RemoteError("WebDAV 认证失败，请检查用户名与密码（或应用专用密码）", f"{method} 401")
        raise RemoteError(f"WebDAV {action}权限不足（HTTP {status}），请检查目录权限", f"{method} {status}")

    def _ensure_parent_dirs(self, key: str) -> None:
        rel = self._full_rel(key)
        parts = [p for p in rel.split("/") if p][:-1]
        cur = ""
        for part in parts:
            cur = f"{cur}/{part}" if cur else part
            if cur in self._known_dirs:
                continue
            path = quote(f"{self._base_path}/{cur}/", safe="/")
            status, _, _ = self._request_bytes("MKCOL", path, self._headers())
            if status in (200, 201, 204, 301, 405):
                self._known_dirs.add(cur)
            elif status in (401, 403):
                self._raise_auth_error("MKCOL", status, "目录创建/写")
            elif status >= 400:
                raise RemoteError(f"WebDAV 创建目录失败（HTTP {status}）", f"MKCOL {path}")

    def test(self) -> dict:
        self._ensure_parent_dirs("repo.json")
        probe_key = ".probe_xrd_studio"
        self.put_bytes(probe_key, b"ok")
        got = self.get_bytes(probe_key)
        self.delete(probe_key)
        if got != b"ok":
            raise RemoteError("WebDAV 读写校验失败")
        return {"protocol": "webdav", "endpoint": f"{self._scheme}://{self._host_header}{self._url_path('')}"}

    def exists(self, key: str) -> bool:
        status, _, _ = self._request_bytes("HEAD", self._url_path(key), self._headers())
        if status in (200, 204):
            return True
        if status == 404:
            return False
        if status in (401, 403):
            self._raise_auth_error("HEAD", status, "读取")
        raise RemoteError(f"WebDAV 查询失败（HTTP {status}）")

    def get_bytes(self, key: str, *, allow_missing: bool = False) -> bytes | None:
        status, _, raw = self._request_bytes("GET", self._url_path(key), self._headers())
        if status == 200:
            return raw
        if status == 404 and allow_missing:
            return None
        if status in (401, 403):
            self._raise_auth_error("GET", status, "读取")
        if status == 404:
            raise RemoteError(f"远端文件不存在：{key}")
        raise RemoteError(f"WebDAV 读取失败（HTTP {status}）", key)

    def put_bytes(
        self,
        key: str,
        data: bytes,
        *,
        content_type: str = "application/octet-stream",
        if_none_match: bool = False,
    ) -> None:
        self._ensure_parent_dirs(key)
        extra = {"Content-Type": content_type, "Content-Length": str(len(data))}
        if if_none_match:
            extra["If-None-Match"] = "*"
        status, _, _ = self._request_bytes("PUT", self._url_path(key), self._headers(extra), body=data)
        if status == 412 and if_none_match:
            raise RemotePreconditionError("远端对象已被其他设备创建", key)
        if status in (401, 403):
            self._raise_auth_error("PUT", status, "写")
        if status not in (200, 201, 204):
            raise RemoteError(f"WebDAV 写入失败（HTTP {status}）", key)

    def download_file(
        self,
        key: str,
        dest: Path,
        *,
        progress_cb: Callable[[int, int | None], None] | None = None,
    ) -> None:
        status = self._stream_download("GET", self._url_path(key), self._headers(), dest, progress_cb)
        if status in (401, 403):
            self._raise_auth_error("GET", status, "读取")
        if status == 404:
            raise RemoteError(f"远端文件不存在：{key}")
        if status >= 400:
            raise RemoteError(f"WebDAV 下载失败（HTTP {status}）", key)

    def upload_file(
        self,
        key: str,
        src: Path,
        *,
        progress_cb: Callable[[int, int | None], None] | None = None,
    ) -> None:
        self._ensure_parent_dirs(key)
        size = src.stat().st_size
        status, _ = self._stream_upload(
            "PUT",
            self._url_path(key),
            self._headers({"Content-Type": "application/octet-stream"}),
            src,
            size,
            progress_cb,
        )
        if status in (401, 403):
            self._raise_auth_error("PUT", status, "写")
        if status not in (200, 201, 204):
            raise RemoteError(f"WebDAV 上传失败（HTTP {status}）", key)

    def list_keys(self, prefix: str) -> list[str]:
        norm_p = _normalize_key(prefix)
        target = self._url_path(norm_p, trailing_slash=True)
        body = (
            b'<?xml version="1.0" encoding="utf-8" ?>'
            b'<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>'
        )
        status, _, raw = self._request_bytes(
            "PROPFIND",
            target,
            self._headers({"Depth": "infinity", "Content-Type": "application/xml"}),
            body=body,
        )
        if status == 404:
            return []
        # 部分服务器不允许 Depth: infinity，降级为 Depth: 1 递归列举
        if status in (400, 403, 405, 501):
            return self._list_depth_one(norm_p)
        if status in (401,):
            raise RemoteError("WebDAV 认证失败", f"PROPFIND {status}")
        if status not in (200, 207):
            raise RemoteError(f"WebDAV 目录列举失败（HTTP {status}）", norm_p)
        return self._parse_propfind(raw, norm_p)

    def _list_depth_one(self, prefix: str) -> list[str]:
        keys: list[str] = []
        queue = [prefix]
        seen: set[str] = set()
        body = (
            b'<?xml version="1.0" encoding="utf-8" ?>'
            b'<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>'
        )
        while queue:
            cur = queue.pop(0)
            if cur in seen:
                continue
            seen.add(cur)
            target = self._url_path(cur, trailing_slash=True)
            status, _, raw = self._request_bytes(
                "PROPFIND",
                target,
                self._headers({"Depth": "1", "Content-Type": "application/xml"}),
                body=body,
            )
            if status == 404:
                continue
            if status not in (200, 207):
                raise RemoteError(f"WebDAV 目录列举失败（HTTP {status}）", cur)
            files, dirs = self._parse_propfind_entries(raw, cur)
            keys.extend(files)
            queue.extend(d for d in dirs if d not in seen)
        return sorted(set(keys))

    def _strip_repo_base(self, href: str) -> tuple[str, bool]:
        parsed = urlparse(href)
        path = unquote(parsed.path)
        is_dir = path.endswith("/")
        path_norm = path.rstrip("/")
        repo_root = f"{self._base_path}/{self._prefix}".rstrip("/") if self._prefix else self._base_path.rstrip("/")
        if repo_root and path_norm == repo_root:
            return "", True
        if repo_root and path_norm.startswith(repo_root + "/"):
            return path_norm[len(repo_root) + 1 :], is_dir
        if not repo_root:
            return path_norm.lstrip("/"), is_dir
        return "", is_dir

    def _parse_propfind_entries(self, raw: bytes, self_prefix: str) -> tuple[list[str], list[str]]:
        try:
            root = ET.fromstring(raw)
        except ET.ParseError as exc:
            raise RemoteError("WebDAV 返回的目录 XML 无法解析", str(exc)) from exc
        files: list[str] = []
        dirs: list[str] = []
        for resp in root.iter():
            if not resp.tag.endswith("}response") and resp.tag != "response":
                continue
            href_el = next((el for el in resp if el.tag.endswith("}href") or el.tag == "href"), None)
            if href_el is None or not href_el.text:
                continue
            rel, ends_slash = self._strip_repo_base(href_el.text)
            if not rel or rel == self_prefix:
                continue
            is_col = ends_slash or any(
                el.tag.endswith("}collection") or el.tag == "collection" for el in resp.iter()
            )
            if is_col:
                dirs.append(rel)
            else:
                files.append(rel)
        return files, dirs

    def _parse_propfind(self, raw: bytes, self_prefix: str) -> list[str]:
        files, _ = self._parse_propfind_entries(raw, self_prefix)
        return sorted(set(files))

    def delete(self, key: str) -> None:
        status, _, _ = self._request_bytes("DELETE", self._url_path(key), self._headers())
        if status in (200, 202, 204, 404):
            return
        if status in (401, 403):
            self._raise_auth_error("DELETE", status, "删除")
        raise RemoteError(f"WebDAV 删除失败（HTTP {status}）", key)


class S3Remote(_HttpClientMixin):
    """S3 兼容对象存储客户端（AWS SigV4，支持 MinIO / RustFS / OSS / AWS S3）。"""

    def __init__(self, cfg: RemoteConfig):
        super().__init__(cfg.endpoint, cfg.verify_tls)
        self._bucket = (cfg.bucket or "").strip().strip("/")
        if not self._bucket:
            raise RemoteError("请填写 S3 存储桶名称（Bucket）")
        self._prefix = _normalize_prefix(cfg.prefix)
        self._access_key = (cfg.username or "").strip()
        self._secret_key = cfg.password or ""
        if not self._access_key or not self._secret_key:
            raise RemoteError("请填写 S3 Access Key 与 Secret Key")
        self._region = (cfg.region or "us-east-1").strip() or "us-east-1"
        self._path_style = bool(cfg.path_style)
        if not self._path_style:
            self._hostname = f"{self._bucket}.{self._hostname}"
            self._host_header = f"{self._bucket}.{self._host_header}"

    def _object_key(self, key: str) -> str:
        k = _normalize_key(key)
        return f"{self._prefix}/{k}" if self._prefix and k else (self._prefix or k)

    def _uri_path(self, object_key: str) -> str:
        if self._path_style:
            parts = [self._base_path, self._bucket, object_key]
        else:
            parts = [self._base_path, object_key]
        joined = "/".join(p.strip("/") for p in parts if p and p.strip("/"))
        return "/" + quote(joined, safe="/~") if joined else "/"

    def _signed_headers(
        self,
        method: str,
        uri_path: str,
        query_params: list[tuple[str, str]],
        payload_sha256: str,
        extra_headers: dict[str, str] | None = None,
    ) -> tuple[str, dict[str, str]]:
        now = datetime.now(UTC)
        amz_date = now.strftime("%Y%m%dT%H%M%SZ")
        date_stamp = now.strftime("%Y%m%d")

        headers: dict[str, str] = {
            "host": self._host_header,
            "x-amz-content-sha256": payload_sha256,
            "x-amz-date": amz_date,
        }
        if extra_headers:
            for k, v in extra_headers.items():
                headers[k.lower()] = v.strip()

        sorted_q = sorted((quote(k, safe="~"), quote(v, safe="~")) for k, v in query_params)
        canonical_query = "&".join(f"{k}={v}" for k, v in sorted_q)

        signed_names = sorted(headers)
        canonical_headers = "".join(f"{k}:{headers[k]}\n" for k in signed_names)
        signed_headers_str = ";".join(signed_names)

        canonical_request = "\n".join([
            method,
            uri_path,
            canonical_query,
            canonical_headers,
            signed_headers_str,
            payload_sha256,
        ])
        scope = f"{date_stamp}/{self._region}/s3/aws4_request"
        string_to_sign = "\n".join([
            "AWS4-HMAC-SHA256",
            amz_date,
            scope,
            hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
        ])

        def _sign(key_bytes: bytes, msg: str) -> bytes:
            return hmac.new(key_bytes, msg.encode("utf-8"), hashlib.sha256).digest()

        k_date = _sign(("AWS4" + self._secret_key).encode("utf-8"), date_stamp)
        k_region = _sign(k_date, self._region)
        k_service = _sign(k_region, "s3")
        k_signing = _sign(k_service, "aws4_request")
        signature = hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

        headers["authorization"] = (
            f"AWS4-HMAC-SHA256 Credential={self._access_key}/{scope}, "
            f"SignedHeaders={signed_headers_str}, Signature={signature}"
        )
        target = f"{uri_path}?{canonical_query}" if canonical_query else uri_path
        return target, headers

    def test(self) -> dict:
        self.list_keys(".probe")
        probe_key = ".probe_xrd_studio"
        self.put_bytes(probe_key, b"ok")
        got = self.get_bytes(probe_key)
        self.delete(probe_key)
        if got != b"ok":
            raise RemoteError("S3 读写校验失败")
        return {"protocol": "s3", "bucket": self._bucket, "prefix": self._prefix}

    def exists(self, key: str) -> bool:
        uri = self._uri_path(self._object_key(key))
        empty_hash = hashlib.sha256(b"").hexdigest()
        target, hdrs = self._signed_headers("HEAD", uri, [], empty_hash)
        status, _, _ = self._request_bytes("HEAD", target, hdrs)
        if status == 200:
            return True
        if status == 404:
            return False
        if status in (401, 403):
            raise RemoteError("S3 鉴权失败，请检查 Access Key / Secret Key / Region", f"HEAD {status}")
        raise RemoteError(f"S3 查询失败（HTTP {status}）")

    def get_bytes(self, key: str, *, allow_missing: bool = False) -> bytes | None:
        uri = self._uri_path(self._object_key(key))
        empty_hash = hashlib.sha256(b"").hexdigest()
        target, hdrs = self._signed_headers("GET", uri, [], empty_hash)
        status, _, raw = self._request_bytes("GET", target, hdrs)
        if status == 200:
            return raw
        if status == 404 and allow_missing:
            return None
        if status in (401, 403):
            raise RemoteError("S3 鉴权失败，请检查密钥与权限", f"GET {status}")
        if status == 404:
            raise RemoteError(f"远端对象不存在：{key}")
        raise RemoteError(f"S3 读取失败（HTTP {status}）", key)

    def put_bytes(
        self,
        key: str,
        data: bytes,
        *,
        content_type: str = "application/octet-stream",
        if_none_match: bool = False,
    ) -> None:
        uri = self._uri_path(self._object_key(key))
        payload_hash = hashlib.sha256(data).hexdigest()
        extra = {"content-type": content_type, "content-length": str(len(data))}
        if if_none_match:
            extra["if-none-match"] = "*"
        target, hdrs = self._signed_headers("PUT", uri, [], payload_hash, extra)
        status, _, raw = self._request_bytes("PUT", target, hdrs, body=data)
        if status == 412 and if_none_match:
            raise RemotePreconditionError("远端对象已被其他设备创建", key)
        if status in (401, 403):
            raise RemoteError("S3 鉴权或写权限不足", raw.decode("utf-8", "replace")[:200])
        if status not in (200, 201, 204):
            raise RemoteError(f"S3 写入失败（HTTP {status}）", raw.decode("utf-8", "replace")[:200])

    def download_file(
        self,
        key: str,
        dest: Path,
        *,
        progress_cb: Callable[[int, int | None], None] | None = None,
    ) -> None:
        uri = self._uri_path(self._object_key(key))
        empty_hash = hashlib.sha256(b"").hexdigest()
        target, hdrs = self._signed_headers("GET", uri, [], empty_hash)
        status = self._stream_download("GET", target, hdrs, dest, progress_cb)
        if status in (401, 403):
            raise RemoteError("S3 鉴权失败", f"GET {status}")
        if status == 404:
            raise RemoteError(f"远端对象不存在：{key}")
        if status >= 400:
            raise RemoteError(f"S3 下载失败（HTTP {status}）", key)

    def upload_file(
        self,
        key: str,
        src: Path,
        *,
        progress_cb: Callable[[int, int | None], None] | None = None,
    ) -> None:
        digest, size = _sha256_file(src)
        uri = self._uri_path(self._object_key(key))
        target, hdrs = self._signed_headers(
            "PUT", uri, [], digest, {"content-type": "application/octet-stream"}
        )
        status, raw = self._stream_upload("PUT", target, hdrs, src, size, progress_cb)
        if status in (401, 403):
            raise RemoteError("S3 鉴权或写权限不足", raw.decode("utf-8", "replace")[:200])
        if status not in (200, 201, 204):
            raise RemoteError(f"S3 上传失败（HTTP {status}）", raw.decode("utf-8", "replace")[:200])

    def list_keys(self, prefix: str) -> list[str]:
        full_prefix = self._object_key(prefix)
        bucket_uri = self._uri_path("")
        empty_hash = hashlib.sha256(b"").hexdigest()
        keys: list[str] = []
        token: str | None = None
        repo_prefix = f"{self._prefix}/" if self._prefix else ""

        while True:
            params: list[tuple[str, str]] = [("list-type", "2")]
            if full_prefix:
                params.append(("prefix", full_prefix))
            if token:
                params.append(("continuation-token", token))
            target, hdrs = self._signed_headers("GET", bucket_uri, params, empty_hash)
            status, _, raw = self._request_bytes("GET", target, hdrs)
            if status in (401, 403):
                raise RemoteError("S3 鉴权失败，请检查 Bucket 与密钥权限", f"LIST {status}")
            if status == 404:
                raise RemoteError(f"S3 存储桶不存在：{self._bucket}")
            if status != 200:
                raise RemoteError(f"S3 列举失败（HTTP {status}）", raw.decode("utf-8", "replace")[:200])

            try:
                root = ET.fromstring(raw)
            except ET.ParseError as exc:
                raise RemoteError("S3 返回的列表 XML 无法解析", str(exc)) from exc

            for contents in root.iter():
                if contents.tag.endswith("}Contents") or contents.tag == "Contents":
                    key_el = next((el for el in contents if el.tag.endswith("}Key") or el.tag == "Key"), None)
                    if key_el is not None and key_el.text:
                        val = key_el.text
                        if repo_prefix and val.startswith(repo_prefix):
                            val = val[len(repo_prefix):]
                        keys.append(val)

            trunc_el = next((el for el in root.iter() if el.tag.endswith("}IsTruncated") or el.tag == "IsTruncated"), None)
            next_el = next(
                (el for el in root.iter() if el.tag.endswith("}NextContinuationToken") or el.tag == "NextContinuationToken"),
                None,
            )
            if trunc_el is not None and (trunc_el.text or "").lower() == "true" and next_el is not None and next_el.text:
                token = next_el.text
            else:
                break
        return sorted(set(keys))

    def delete(self, key: str) -> None:
        uri = self._uri_path(self._object_key(key))
        empty_hash = hashlib.sha256(b"").hexdigest()
        target, hdrs = self._signed_headers("DELETE", uri, [], empty_hash)
        status, _, _ = self._request_bytes("DELETE", target, hdrs)
        if status in (200, 202, 204, 404):
            return
        if status in (401, 403):
            raise RemoteError("S3 鉴权或删除权限不足", f"DELETE {status}")
        raise RemoteError(f"S3 删除失败（HTTP {status}）", key)


def create_remote(cfg: RemoteConfig) -> RemoteStore:
    proto = (cfg.protocol or "").strip().lower()
    if proto == "webdav":
        return WebDAVRemote(cfg)
    if proto == "s3":
        return S3Remote(cfg)
    raise RemoteError("请选择有效的同步协议（WebDAV 或 S3）")
