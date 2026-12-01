"""本机同步凭据存储（不入 SQLite、不入导出归档包）。

Windows 上使用 DPAPI（CryptProtectData / CryptUnprotectData）按当前用户加密；
非 Windows 环境（如 CI/测试）退化为 0600 权限 JSON 文件。
"""

from __future__ import annotations

import base64
import json
import os
import sys
from pathlib import Path

_SECRETS_FILENAME = "sync_secrets.dat"


def _protect_windows(raw: bytes) -> bytes:
    import ctypes
    from ctypes import wintypes

    class _DataBlob(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_ubyte))]

    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    buf = (ctypes.c_ubyte * len(raw)).from_buffer_copy(raw)
    in_blob = _DataBlob(len(raw), buf)
    out_blob = _DataBlob()
    if not crypt32.CryptProtectData(
        ctypes.byref(in_blob), "XRDStudioSync", None, None, None, 0x01, ctypes.byref(out_blob)
    ):
        raise ctypes.WinError()
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        kernel32.LocalFree(out_blob.pbData)


def _unprotect_windows(enc: bytes) -> bytes:
    import ctypes
    from ctypes import wintypes

    class _DataBlob(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_ubyte))]

    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    buf = (ctypes.c_ubyte * len(enc)).from_buffer_copy(enc)
    in_blob = _DataBlob(len(enc), buf)
    out_blob = _DataBlob()
    if not crypt32.CryptUnprotectData(
        ctypes.byref(in_blob), None, None, None, None, 0x01, ctypes.byref(out_blob)
    ):
        raise ctypes.WinError()
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        kernel32.LocalFree(out_blob.pbData)


def save_secrets(data_root: Path, secrets: dict[str, str]) -> None:
    """将同步密钥安全持久化到本地 data_root 外挂文件。"""
    target = Path(data_root) / _SECRETS_FILENAME
    raw = json.dumps(secrets, ensure_ascii=False).encode("utf-8")
    if sys.platform == "win32":
        payload = {"scheme": "dpapi", "data": base64.b64encode(_protect_windows(raw)).decode("ascii")}
    else:
        payload = {"scheme": "plain", "data": base64.b64encode(raw).decode("ascii")}
    tmp = target.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload), encoding="utf-8")
    if os.name != "nt":
        os.chmod(tmp, 0o600)
    tmp.replace(target)


def load_secrets(data_root: Path) -> dict[str, str]:
    """读取本机保存的同步密钥；文件不存在或损坏时返回空字典。"""
    target = Path(data_root) / _SECRETS_FILENAME
    if not target.is_file():
        return {}
    try:
        envelope = json.loads(target.read_text(encoding="utf-8"))
        blob = base64.b64decode(envelope["data"])
        if envelope.get("scheme") == "dpapi" and sys.platform == "win32":
            raw = _unprotect_windows(blob)
        elif envelope.get("scheme") == "plain":
            raw = blob
        else:
            return {}
        parsed = json.loads(raw.decode("utf-8"))
        return {str(k): str(v) for k, v in parsed.items() if v is not None}
    except Exception:
        return {}


def clear_secrets(data_root: Path) -> None:
    target = Path(data_root) / _SECRETS_FILENAME
    target.unlink(missing_ok=True)
