"""Read-only adapter for the verified LANDCex V7.4 Windows x64 ABI."""

from __future__ import annotations

import ctypes as C
import math
import os
import re
import struct
import sys
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from ..services.data_store import sha256_of_file

DLL_FILENAME = "LANDCex_x64.dll"
DLL_SHA256 = "7f2c81bd86d7cd09a85963e4c312824fc8eeb122a947d95861b936273816f7cb"
_LAND_DIR_RE = re.compile(r"(land|lanhe|蓝电)", re.IGNORECASE)
REST_MODE = 0x70
CEX_MAGIC = b"\x10\x11\x09\x88"
CEX_HEADER_BYTES = 64
_CEX_MASS_OFFSET = 0x1C
_CEX_CHECKSUM_OFFSET = 0x3C


def patch_cex_mass_header(
    header: bytes,
    current_mass_g: float | None,
    new_mass_g: float,
) -> bytes:
    """Validate LAND CEX v7 header layout and return a 64-byte header with updated mass."""
    if len(header) < CEX_HEADER_BYTES:
        raise CexError("CEX 文件头不完整，无法修改活性物质质量")
    if header[:4] != CEX_MAGIC:
        raise CexError("当前 CEX 文件头格式不受支持，无法直接写回")
    buf = bytearray(header[:CEX_HEADER_BYTES])
    expected_sum = sum(struct.unpack_from("<30H", buf, 0))
    stored_sum = struct.unpack_from("<I", buf, _CEX_CHECKSUM_OFFSET)[0]
    if stored_sum != expected_sum:
        raise CexError("CEX 文件头校验和异常，已取消写入以保护原文件")
    stored_mass = struct.unpack_from("<f", buf, _CEX_MASS_OFFSET)[0]
    expected_mass = 0.0 if current_mass_g is None else float(current_mass_g)
    if not math.isfinite(stored_mass) or abs(stored_mass - expected_mass) > max(1e-5, abs(expected_mass) * 1e-4):
        raise CexError("当前 CEX 文件的活性物质存储位置与预期不一致，已取消写入")
    if not math.isfinite(new_mass_g) or not 0.0 <= new_mass_g <= 1e6:
        raise CexError("活性物质质量超出合理范围")
    struct.pack_into("<f", buf, _CEX_MASS_OFFSET, float(new_mass_g))
    # Verify float32 round-trip stays finite
    written_mass = struct.unpack_from("<f", buf, _CEX_MASS_OFFSET)[0]
    if not math.isfinite(written_mass):
        raise CexError("活性物质质量数值无效")
    new_sum = sum(struct.unpack_from("<30H", buf, 0))
    struct.pack_into("<I", buf, _CEX_CHECKSUM_OFFSET, new_sum)
    return bytes(buf)


class CexError(ValueError):
    """A CEX file or request that the viewer cannot open or process."""


@dataclass(frozen=True)
class Column:
    code: int
    label: str
    unit: str = ""

    @property
    def heading(self) -> str:
        return f"{self.label} ({self.unit})" if self.unit else self.label


CYCLE_COLUMNS = {
    "qCharge": Column(0x1001, "充电容量", "mAh"),
    "qDischarge": Column(0x1002, "放电容量", "mAh"),
    "sqCharge": Column(0x1003, "充电比容量", "mAh/g"),
    "sqDischarge": Column(0x1004, "放电比容量", "mAh/g"),
    "efficiency": Column(0x1005, "库仑效率", "%"),
    "retention": Column(0x1016, "容量保持率", "%"),
    "eCharge": Column(0x1006, "充电能量", "mWh"),
    "eDischarge": Column(0x1007, "放电能量", "mWh"),
    "chargeTime": Column(0x101A, "充电时间", "s"),
    "dischargeTime": Column(0x101B, "放电时间", "s"),
    "chargeEndV": Column(0x1019, "充电终压", "V"),
    "dischargeEndV": Column(0x1015, "放电终压", "V"),
}

STEP_COLUMNS = {
    "seconds": Column(0x2003, "工步时间", "s"),
    "capacity": Column(0x2004, "容量", "mAh"),
    "specificCapacity": Column(0x2005, "比容量", "mAh/g"),
    "energy": Column(0x2006, "能量", "mWh"),
    "startV": Column(0x200A, "起始电压", "V"),
    "endV": Column(0x200B, "结束电压", "V"),
    "startI": Column(0x200F, "起始电流", "mA"),
    "endI": Column(0x2010, "结束电流", "mA"),
}

RECORD_COLUMNS = {
    "time": Column(0x4002, "测试时间", "s"),
    "stepTime": Column(0x4003, "工步时间", "s"),
    "current": Column(0x4004, "电流", "mA"),
    "capacity": Column(0x4005, "容量", "mAh"),
    "specificCapacity": Column(0x4006, "比容量", "mAh/g"),
    "voltage": Column(0x4008, "电压", "V"),
    "energy": Column(0x4009, "能量", "mWh"),
}

MODE_NAMES = {
    0x02: "恒流放电",
    0x03: "恒流充电",
    0x05: "恒压充电",
    REST_MODE: "静置",
    0x75: "倍率放电",
    0x76: "倍率充电",
}

# LAND uses indices from zero and inclusive last-row indices at all three levels.
CYCLE_SPANS = {
    "records": ("GetFirstRecOfCycle", "GetLastRecOfCycle"),
    "steps": ("GetFirstStepOfCycle", "GetLastStepOfCycle"),
    "charge": ("GetFirstChargeStepOfCycle", "GetLastChargeStepOfCycle"),
    "discharge": ("GetFirstDischStepOfCycle", "GetLastDischStepOfCycle"),
}
STEP_SPAN = ("GetFirstRecOfStep", "GetLastRecOfStep")
UNIT_MULTIPLIERS = {
    "mA": {"ma": 1, "a": 1000, "ua": 0.001},
    "mAh": {"mah": 1, "ah": 1000, "uah": 0.001},
    "mWh": {"mwh": 1, "wh": 1000, "uwh": 0.001},
    "mAh/g": {"mah/g": 1, "ah/kg": 1, "ah/g": 1000},
    "V": {"v": 1, "mv": 0.001},
    "%": {"%": 1},
}


def _finite(value: float) -> float | None:
    return value if math.isfinite(value) else None


def _timestamp(seconds: int) -> str:
    return datetime.fromtimestamp(seconds).isoformat(sep=" ", timespec="seconds") if seconds else ""


def _resolve_dll_candidate(raw: str | Path | None) -> Path | None:
    """支持传入 LANDCex_x64.dll 文件路径或其所在目录（兼容一级子目录）。"""
    if not raw:
        return None
    text = str(raw).strip().strip('"').strip("'")
    if not text:
        return None
    try:
        p = Path(text)
    except OSError:
        return None
    if p.is_file():
        return p.resolve()
    if p.is_dir():
        direct = p / DLL_FILENAME
        if direct.is_file():
            return direct.resolve()
        try:
            with os.scandir(p) as entries:
                for entry in entries:
                    if entry.is_dir(follow_symlinks=False):
                        nested = Path(entry.path) / DLL_FILENAME
                        if nested.is_file():
                            return nested.resolve()
        except OSError:
            pass
    return None


def _iter_fixed_drives() -> list[Path]:
    """返回当前 Windows 上已挂载的本地磁盘根路径（跳过软驱、光驱和网络盘，避免卡顿）。"""
    if os.name != "nt":
        return []
    drives: list[Path] = []
    try:
        kernel32 = C.windll.kernel32
        mask = int(kernel32.GetLogicalDrives())
        for idx in range(2, 26):  # 从 C: 开始跳过 A:/B:
            if not (mask & (1 << idx)):
                continue
            root = f"{chr(65 + idx)}:\\"
            # 2 = DRIVE_REMOVABLE, 3 = DRIVE_FIXED
            if int(kernel32.GetDriveTypeW(root)) in (2, 3):
                drives.append(Path(root))
    except Exception:
        for letter in ("C", "D", "E", "F"):
            root = Path(f"{letter}:\\")
            if root.exists():
                drives.append(root)
    return drives


def _extract_dir_from_command(cmd: str) -> Path | None:
    text = (cmd or "").strip()
    if not text:
        return None
    if text.startswith('"'):
        end = text.find('"', 1)
        exe = text[1:end] if end > 1 else text.strip('"')
    else:
        exe = text.split()[0]
    exe = exe.split(",", 1)[0].strip().strip('"')
    if not exe:
        return None
    try:
        p = Path(exe)
        return p if p.is_dir() else p.parent
    except OSError:
        return None


def _search_registry_land_dirs() -> list[Path]:
    """从 Windows 注册表（.cex 关联、卸载项、App Paths）查找蓝电安装目录。"""
    if os.name != "nt":
        return []
    try:
        import winreg
    except ImportError:
        return []

    dirs: list[Path] = []
    seen: set[str] = set()

    def _add(p: Path | None) -> None:
        if p is None:
            return
        for cand in (p, p.parent):
            key = str(cand).casefold()
            if key and key not in seen and cand.is_dir():
                seen.add(key)
                dirs.append(cand)

    # 1. .cex 文件关联
    try:
        with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, ".cex") as k:
            prog_id, _ = winreg.QueryValueEx(k, "")
        if isinstance(prog_id, str) and prog_id.strip():
            with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, f"{prog_id.strip()}\\shell\\open\\command") as ck:
                cmd, _ = winreg.QueryValueEx(ck, "")
            if isinstance(cmd, str):
                _add(_extract_dir_from_command(cmd))
    except OSError:
        pass

    # 2. 卸载信息（HKLM / WOW6432Node / HKCU）
    uninstall_roots = (
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
    )
    for hive, sub in uninstall_roots:
        try:
            with winreg.OpenKey(hive, sub) as root_key:
                count = winreg.QueryInfoKey(root_key)[0]
                for i in range(count):
                    try:
                        name = winreg.EnumKey(root_key, i)
                        with winreg.OpenKey(root_key, name) as item:
                            display = ""
                            try:
                                val, _ = winreg.QueryValueEx(item, "DisplayName")
                                display = str(val or "")
                            except OSError:
                                pass
                            if not (_LAND_DIR_RE.search(display) or _LAND_DIR_RE.search(name)):
                                continue
                            for field in ("InstallLocation", "DisplayIcon", "UninstallString"):
                                try:
                                    raw, _ = winreg.QueryValueEx(item, field)
                                    if isinstance(raw, str) and raw.strip():
                                        _add(_extract_dir_from_command(raw))
                                except OSError:
                                    pass
                    except OSError:
                        continue
        except OSError:
            continue

    # 3. App Paths
    for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            with winreg.OpenKey(hive, r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths") as ap:
                count = winreg.QueryInfoKey(ap)[0]
                for i in range(count):
                    try:
                        name = winreg.EnumKey(ap, i)
                        if not _LAND_DIR_RE.search(name):
                            continue
                        with winreg.OpenKey(ap, name) as item:
                            for field in ("Path", ""):
                                try:
                                    raw, _ = winreg.QueryValueEx(item, field)
                                    if isinstance(raw, str) and raw.strip():
                                        _add(_extract_dir_from_command(raw))
                                except OSError:
                                    pass
                    except OSError:
                        continue
        except OSError:
            continue

    return dirs


def _search_common_land_dirs() -> list[Path]:
    """扫描各本地磁盘与常见安装目录下的蓝电目录（浅层扫描，耗时数毫秒）。"""
    roots: list[Path] = []
    seen_roots: set[str] = set()

    def _add_root(p: Path) -> None:
        key = str(p).casefold()
        if key not in seen_roots and p.is_dir():
            seen_roots.add(key)
            roots.append(p)

    for drive in _iter_fixed_drives():
        _add_root(drive)
        for sub in ("Program Files", "Program Files (x86)", "Software", "Program", "Apps"):
            _add_root(drive / sub)
    for env_var in ("LOCALAPPDATA", "APPDATA", "ProgramFiles", "ProgramFiles(x86)"):
        val = os.environ.get(env_var)
        if val:
            base = Path(val)
            _add_root(base)
            _add_root(base / "Programs")

    candidates: list[Path] = []
    seen_dirs: set[str] = set()

    def _add_dir(p: Path) -> None:
        key = str(p).casefold()
        if key not in seen_dirs and p.is_dir():
            seen_dirs.add(key)
            candidates.append(p)

    common_names = ("LAND", "LANDdt", "LANDt", "Lanhe", "LANDdtV7", "LANDV7", "蓝电")
    for root in roots:
        for name in common_names:
            _add_dir(root / name)
        try:
            with os.scandir(root) as entries:
                for entry in entries:
                    if entry.is_dir(follow_symlinks=False) and _LAND_DIR_RE.search(entry.name):
                        _add_dir(Path(entry.path))
        except OSError:
            continue
    return candidates


def find_land_dll(
    *,
    configured_path: str | None = None,
    extra_dirs: list[Path] | None = None,
) -> tuple[Path | None, str]:
    """按优先级自动定位蓝电 64 位组件 LANDCex_x64.dll。

    优先级：
      1. 设置页手动保存的路径 (config)
      2. 环境变量 XRD_LAND_DLL (env)
      3. 软件运行目录 / 数据目录旁放置的 DLL (bundled)
      4. Windows 注册表（.cex 关联 / 卸载信息 / App Paths）(registry)
      5. 各本地盘符与常见安装目录下的蓝电目录 (auto)
    """
    hit = _resolve_dll_candidate(configured_path)
    if hit is not None:
        return hit, "config"

    hit = _resolve_dll_candidate(os.environ.get("XRD_LAND_DLL"))
    if hit is not None:
        return hit, "env"

    bundled_dirs: list[Path] = []
    for d in extra_dirs or []:
        bundled_dirs.extend([d, d / "land"])
    exe_dir = Path(sys.executable).resolve().parent
    bundled_dirs.extend([exe_dir, exe_dir.parent, exe_dir / "land", exe_dir.parent / "land"])
    for d in bundled_dirs:
        hit = _resolve_dll_candidate(d)
        if hit is not None:
            return hit, "bundled"

    for d in _search_registry_land_dirs():
        hit = _resolve_dll_candidate(d)
        if hit is not None:
            return hit, "registry"

    for d in _search_common_land_dirs():
        hit = _resolve_dll_candidate(d)
        if hit is not None:
            return hit, "auto"

    return None, "missing"


class LandCex:
    def __init__(self, path: Path):
        if os.name != "nt" or C.sizeof(C.c_void_p) != 8:
            raise CexError("读取蓝电 CEX 需要 Windows x64")
        if not path.is_file():
            raise CexError("未找到蓝电 LANDCex_x64.dll，请在「设置 → 数据」中指定路径或设置环境变量 XRD_LAND_DLL")
        try:
            self.dll = C.WinDLL(str(path))
            self._bind()
        except AttributeError as exc:
            raise CexError("当前蓝电 DLL 缺少必需接口，请升级至蓝电 LANDdt V7 及以上 64 位版本") from exc
        except OSError as exc:
            winerr = getattr(exc, "winerror", None)
            if winerr == 193:
                raise CexError("所选文件不是 64 位组件，请选择蓝电目录中的 LANDCex_x64.dll（而非 32 位 LANDCex.dll）") from exc
            raise CexError(f"无法加载蓝电读取组件：{exc}") from exc
        self.path = path.resolve()
        self.verified = sha256_of_file(self.path) == DLL_SHA256
        self.modes = dict(MODE_NAMES)

    def _bind(self) -> None:
        handle, word, integer, byte = C.c_void_p, C.c_ushort, C.c_int, C.c_ubyte
        pointer = C.POINTER
        signatures = {
            "EnableSilentForLoadData": ([byte], byte),
            "LoadData": ([C.c_char_p, integer], handle),
            "FreeData": ([handle], None),
            "GetRows": ([handle, word], integer),
            "GetDataAsDouble": ([handle, word, integer], C.c_double),
            "GetUnitNameOfColumn": ([handle, word, handle], None),
            "GetDescriptionOfMode": ([byte, handle], None),
            "GetCycleFromStep": ([handle, integer], integer),
            "GetCycleFromRec": ([handle, integer, pointer(integer)], integer),
            "GetActMaterialMass": ([handle, pointer(C.c_float)], C.c_float),
            "GetChannel": ([handle, pointer(byte), pointer(byte), pointer(integer), pointer(word)], byte),
            "GetStartTime": ([handle], C.c_uint32),
            "GetEndTime": ([handle], C.c_uint32),
            "GetBattNo": ([handle, handle], byte),
            "GetBattBatchNo": ([handle, handle], byte),
            "GetChlNote": ([handle, handle], byte),
            "GetNumOfProcedure": ([handle], integer),
            "GetProcedureName": ([handle, handle, integer, handle], byte),
        }
        for pair in (*CYCLE_SPANS.values(), STEP_SPAN):
            for name in pair:
                signatures[name] = ([handle, integer], integer)
        for name, (args, result) in signatures.items():
            fn = getattr(self.dll, name)
            fn.argtypes = args
            fn.restype = result
        self.clear_variant = C.OleDLL("oleaut32").VariantClear
        self.clear_variant.argtypes = [handle]
        self.clear_variant.restype = C.c_long
        self.dll.EnableSilentForLoadData(1)

    def text(self, name: str, *args, after: tuple = ()) -> str:
        variant = C.create_string_buffer(24)
        try:
            getattr(self.dll, name)(*args, variant, *after)
            kind = struct.unpack_from("<H", variant, 0)[0]
            pointer = struct.unpack_from("<Q", variant, 8)[0]
            return C.wstring_at(pointer).strip() if kind == 8 and pointer else ""
        finally:
            self.clear_variant(variant)

    def mode_name(self, mode: int) -> str:
        if mode not in self.modes:
            description = self.text("GetDescriptionOfMode", mode)
            self.modes[mode] = (
                description if description and "?" not in description else f"工步模式 0x{mode:02X}"
            )
        return self.modes[mode]

    def open(self, working_copy: Path) -> CexFile:
        try:
            encoded = str(working_copy).encode("gbk")
        except UnicodeEncodeError as exc:
            raise CexError("蓝电组件无法读取项目库路径，请使用可用 GBK 表示的目录") from exc
        handle = self.dll.LoadData(encoded, 0)
        if not handle:
            raise CexError("蓝电组件无法打开此 CEX，文件可能损坏或格式不受当前版本支持")
        try:
            return CexFile(self, handle)
        except Exception:
            self.dll.FreeData(handle)
            raise


class CexFile:
    def __init__(self, api: LandCex, handle: int):
        self.api = api
        self.dll = api.dll
        self.handle = handle
        self.counts = {
            "cycles": self.dll.GetRows(handle, 0x1001),
            "steps": self.dll.GetRows(handle, 0x2001),
            "records": self.dll.GetRows(handle, 0x4001),
        }
        if min(self.counts.values()) < 0:
            raise CexError("无法读取此 CEX 的数据表")
        self._multipliers: dict[int, float] = {}
        mass = _finite(self.dll.GetActMaterialMass(handle, None))
        self.mass_mg = mass * 1000 if mass is not None and mass > 0 else None

    def close(self) -> None:
        if self.handle:
            self.dll.FreeData(self.handle)
            self.handle = 0

    def session_info(self) -> dict:
        rack, channel, device, flags = C.c_ubyte(), C.c_ubyte(), C.c_int(), C.c_ushort()
        has_channel = self.dll.GetChannel(
            self.handle, C.byref(rack), C.byref(channel), C.byref(device), C.byref(flags),
        )
        n = self.dll.GetNumOfProcedure(self.handle)
        if not 0 <= n <= 10000:
            raise CexError("蓝电测试工艺版本数异常")
        programs = []
        for index in range(n):
            started = C.c_uint32()
            title = self.api.text("GetProcedureName", self.handle, after=(index, C.byref(started)))
            programs.append({"name": title, "startTime": _timestamp(started.value)})
        return {
            "channel": f"{rack.value + 1:03d}_{channel.value + 1}" if has_channel else "",
            "barcode": self.api.text("GetBattNo", self.handle),
            "batch": self.api.text("GetBattBatchNo", self.handle),
            "note": self.api.text("GetChlNote", self.handle),
            "massMg": self.mass_mg,
            "startTime": _timestamp(self.dll.GetStartTime(self.handle)),
            "endTime": _timestamp(self.dll.GetEndTime(self.handle)),
            "programs": programs,
        }

    def multiplier(self, column: Column) -> float:
        factors = UNIT_MULTIPLIERS.get(column.unit)
        if not factors:
            return 1
        if column.code not in self._multipliers:
            unit = self.api.text("GetUnitNameOfColumn", self.handle, column.code)
            key = unit.lower().replace("μ", "u").replace("µ", "u").replace(" ", "")
            if key not in factors:
                raise CexError(f"无法确认蓝电数据列的单位（{column.label}，{unit or '缺失'}）")
            self._multipliers[column.code] = factors[key]
        return self._multipliers[column.code]

    def value(self, column: Column, index: int) -> float | None:
        value = _finite(self.dll.GetDataAsDouble(self.handle, column.code, index))
        if value is None or (column.unit == "mAh/g" and value == 0 and self.mass_mg is None):
            return None
        return value * self.multiplier(column)

    def values(self, columns: dict[str, Column], index: int) -> dict:
        return {key: self.value(column, index) for key, column in columns.items()}

    def _span(self, pairs: tuple[str, str], index: int, size: int) -> tuple[int, int]:
        start, last = (getattr(self.dll, name)(self.handle, index) for name in pairs)
        if start == -1 and last == -1:
            return (0, 0)
        if not 0 <= start <= last < size:
            raise CexError("CEX 中的工步或采样记录范围无效")
        return (start, last + 1)

    def cycle_span(self, index: int, level: str) -> tuple[int, int]:
        size = self.counts["records" if level == "records" else "steps"]
        return self._span(CYCLE_SPANS[level], index, size)

    def step_span(self, index: int) -> tuple[int, int]:
        return self._span(STEP_SPAN, index, self.counts["records"])

    def step_mode(self, index: int) -> int:
        return int(self.dll.GetDataAsDouble(self.handle, 0x2002, index))

    def cycle_row(self, index: int) -> dict:
        first_step, end_step = self.cycle_span(index, "steps")
        first_record, end_record = self.cycle_span(index, "records")
        return {
            "number": index + 1,
            "firstStep": first_step,
            "stepCount": end_step - first_step,
            "firstRecord": first_record,
            "recordCount": end_record - first_record,
            **self.values(CYCLE_COLUMNS, index),
        }

    def step_row(self, index: int) -> dict:
        start, end = self.step_span(index)
        mode = self.step_mode(index)
        cycle = self.dll.GetCycleFromStep(self.handle, index)
        return {
            "number": index + 1,
            "cycle": cycle + 1 if cycle >= 0 else None,
            "mode": self.api.mode_name(mode),
            "firstRecord": start,
            "recordCount": end - start,
            **self.values(STEP_COLUMNS, index),
        }

    def record_row(self, index: int) -> dict:
        return {"number": index + 1, **self.values(RECORD_COLUMNS, index)}

    def locate(self, record: int) -> dict:
        step = C.c_int(-1)
        cycle = self.dll.GetCycleFromRec(self.handle, record, C.byref(step))
        return {
            "cycle": cycle + 1 if 0 <= cycle < self.counts["cycles"] else None,
            "step": self.step_row(step.value) if 0 <= step.value < self.counts["steps"] else None,
        }
