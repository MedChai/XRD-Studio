"""按文件头识别电化学数据类型(只读前 4 KB)。

XRD 与辰华(CHI)工作站都导出 `.txt/.csv`,只看扩展名分不清。更危险的是
CHI 的 CV 导出只有「电位, 电流」两列数字,XRD 文本解析器会把它当成
2θ/强度静默导入成一张「谱」。所以所有入口(文件夹浏览、拖放、文件选择、
XRD 导入命令本身)都先过这里。

识别规则与 `chi.parse_chi` 保持一致:前 30 行内出现技术名行。
- `Cyclic Voltammetry` → CV,`A.C. Impedance` → EIS(可打开、可归档);
- 其他辰华技术名,或出现 `Instrument Model: CHI...` → `chi_unsupported`
  (确认是辰华数据但本软件不处理,文件夹视图不显示,XRD 导入照样拒绝);
- 其余 → `unknown`。

结果按「路径 + 大小 + 修改时间」缓存:XRD 数据文件夹里常有上千个 `.txt`,
文件夹每展开/刷新一次都重读文件头会很慢,网络盘上尤甚。
"""

from __future__ import annotations

import os
import re
import threading
from collections import OrderedDict
from pathlib import Path

HEAD_BYTES = 4096
CHI_SUFFIXES = {".txt", ".csv"}

_SUPPORTED = {"cyclic voltammetry": "CV", "a.c. impedance": "EIS"}
# 辰华软件导出文本第二行的技术名(小写)。只用于把「确认是辰华、但不支持」
# 的文件和普通文本区分开,不需要穷举 —— `Instrument Model: CHI` 也能兜住。
_OTHER_TECHNIQUES = {
    "linear sweep voltammetry": "LSV",
    "amperometric i-t curve": "i-t",
    "chronoamperometry": "CA",
    "chronopotentiometry": "CP",
    "chronocoulometry": "CC",
    "open circuit potential - time": "OCP",
    "tafel plot": "Tafel",
    "differential pulse voltammetry": "DPV",
    "square wave voltammetry": "SWV",
    "normal pulse voltammetry": "NPV",
    "a.c. voltammetry": "ACV",
    "impedance - time": "IMPT",
    "impedance - potential": "IMPE",
    "bulk electrolysis with coulometry": "BE",
    "multi-potential steps": "STEP",
    "sweep-step functions": "SSF",
}
_INSTRUMENT = re.compile(r"^\s*instrument model\s*[:=]\s*chi", re.IGNORECASE)

_CACHE_LIMIT = 20000
_cache: OrderedDict[tuple[str, int, int], dict] = OrderedDict()
_lock = threading.Lock()


def _decode_head(blob: bytes) -> str:
    # 技术名和 Instrument Model 都是 ASCII。截断在多字节字符中间时
    # utf-8 / gb18030 严格解码会失败,所以非 UTF-16 一律按 latin-1 解 ——
    # 它不会失败,且 ASCII 字节原样保留。
    if blob.startswith((b"\xff\xfe", b"\xfe\xff")):
        return blob.decode("utf-16", errors="replace")
    return blob.decode("latin-1")


def classify_head(blob: bytes) -> dict:
    """对文件头字节分类,返回 {"kind": ..., "technique": ...}。"""
    lines = _decode_head(blob[:HEAD_BYTES]).splitlines()[:30]
    chi = False
    for line in lines:
        text = line.strip().lower()
        if text in _SUPPORTED:
            return {"kind": _SUPPORTED[text], "technique": _SUPPORTED[text]}
        if text in _OTHER_TECHNIQUES:
            return {"kind": "chi_unsupported", "technique": _OTHER_TECHNIQUES[text]}
        if _INSTRUMENT.match(line):
            chi = True
    if chi:
        return {"kind": "chi_unsupported", "technique": ""}
    return {"kind": "unknown", "technique": ""}


def classify_path(path: str | Path) -> dict:
    """识别单个路径。返回 kind ∈ folder/cex/CV/EIS/chi_unsupported/unknown/missing。"""
    path = Path(path)
    try:
        if path.is_dir():
            return {"kind": "folder", "technique": ""}
        stat = path.stat()
    except OSError:
        return {"kind": "missing", "technique": ""}
    suffix = path.suffix.casefold()
    if suffix == ".cex":
        return {"kind": "cex", "technique": "CEX"}
    if suffix not in CHI_SUFFIXES:
        return {"kind": "unknown", "technique": ""}
    key = (os.path.normcase(os.path.abspath(path)), stat.st_size, stat.st_mtime_ns)
    with _lock:
        hit = _cache.get(key)
        if hit is not None:
            _cache.move_to_end(key)
            return dict(hit)
    try:
        with path.open("rb") as source:
            result = classify_head(source.read(HEAD_BYTES))
    except OSError:
        return {"kind": "missing", "technique": ""}
    with _lock:
        _cache[key] = result
        while len(_cache) > _CACHE_LIMIT:
            _cache.popitem(last=False)
    return dict(result)


def is_chi_file(path: str | Path) -> bool:
    """XRD 导入用:任何确认是辰华的数据(含不支持的技术)都应拒绝。"""
    return classify_path(path)["kind"] in ("CV", "EIS", "chi_unsupported")


def clear_cache() -> None:
    with _lock:
        _cache.clear()
