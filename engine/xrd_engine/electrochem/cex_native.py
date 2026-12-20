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
    0x04: "恒压放电",
    0x05: "恒压充电",
    REST_MODE: "静置",
    0x75: "倍率放电",
    0x76: "倍率充电",
}

_PROC_MAGIC = bytes.fromhex("22110988")
_PROC_FORMAT_VERSION = 55
_PROC_MODE_LABELS = {
    0x02: "恒流放",
    0x03: "恒流充",
    0x04: "恒压放",
    0x05: "恒压充",
    0x70: "静置",
    0x75: "倍率放",
    0x76: "倍率充",
}
_PROC_COND_UNITS = {1: "s", 2: "V", 6: "cycle_counter"}
_PROC_COND_LABELS = {1: "时间", 2: "电压", 6: "全局计数"}
_PROC_KIND_LABELS = {
    1: "控制",
    2: "工步",
    5: "文本",
    11: "条件跳转",
    19: "扩展配置",
    21: "配置",
}
_RATE_MODES = frozenset({0x75, 0x76})
_CC_MODES = frozenset({0x02, 0x03})
_CV_MODES = frozenset({0x04, 0x05})
_CHARGE_STEP_MODES = frozenset({0x03, 0x76})
_DISCHARGE_STEP_MODES = frozenset({0x02, 0x75})


def _fmt_num(val: float, digits: int = 4) -> str:
    if not math.isfinite(val):
        return "—"
    rounded = round(val, digits)
    if abs(rounded - round(rounded)) < 1e-6:
        return str(round(rounded))
    return f"{rounded:.{digits}f}".rstrip("0").rstrip(".")


def _format_proc_duration(seconds: float) -> str:
    if not math.isfinite(seconds) or seconds < 0:
        return "—"
    if seconds >= 3600 and abs(seconds % 3600) < 1e-3:
        return f"{round(seconds)} s ({_fmt_num(seconds / 3600, 1)} h)"
    return f"{_fmt_num(seconds, 2)} s"


def _step_mode_label(mode: int) -> str:
    if mode in _PROC_MODE_LABELS:
        return _PROC_MODE_LABELS[mode]
    if mode & 0x4000:
        base = mode & 0x3FFF
        base_label = _PROC_MODE_LABELS.get(base)
        if base_label:
            return f"继承{base_label} (0x{mode:04X})"
    return f"模式 0x{mode:04X}"


_EVENT_CODE_MAP: dict[int, tuple[str, str]] = {
    1: ("abnormal_end", "测试非正常结束或正在继续..."),
    3: ("start", "数据记录正常开始"),
    7: ("time_error", "数据记录时间<<错误"),
    11: ("time_error", "数据记录时间错误"),
    14: ("ignored_record", "不可识别的记录被忽略"),
    23: ("restart_info", "发现: 再生启动信息 *"),
    257: ("complete", "测试完成"),
    259: ("user_stop", "用户终止测试"),
    260: ("voltage_protect", "安全保护停止"),
    284: ("cv_inherit_fail", "不能得到有效的工步继承主参数"),
    290: ("pc_protect", "电脑严重卡机保护停止"),
    515: ("channel_recover", "通道恢复运行"),
    1025: ("force_jump", "通道强制跳转"),
    1026: ("other", "通道测试参数重置"),
    1028: ("abnormal_end", "通道被下位机停止"),
    2050: ("abnormal_exit", "测试中退出程序"),
    2051: ("abnormal_exit", "测试非正常退出"),
    2054: ("mass_changed", "测试中修改活性物质参数"),
}


def _classify_event(code: int, message: str) -> str:
    if code in _EVENT_CODE_MAP:
        return _EVENT_CODE_MAP[code][0]
    msg = message or ""
    if "测试完成" in msg:
        return "complete"
    if "用户终止" in msg:
        return "user_stop"
    if "电压保护" in msg or "安全保护" in msg:
        return "voltage_protect"
    if "卡机保护" in msg:
        return "pc_protect"
    if "通道恢复" in msg:
        return "channel_recover"
    if "修改活性物质" in msg:
        return "mass_changed"
    if "继承主参数" in msg:
        return "cv_inherit_fail"
    if "强制跳转" in msg or "跳转" in msg:
        return "force_jump"
    if "非正常结束" in msg or "正在继续" in msg:
        return "abnormal_end"
    if "非正常退出" in msg or "测试中退出" in msg:
        return "abnormal_exit"
    if "时间错误" in msg or "时间<<" in msg:
        return "time_error"
    if "忽略" in msg or "不可识别" in msg:
        return "ignored_record"
    if "再生启动" in msg:
        return "restart_info"
    if "正常开始" in msg:
        return "start"
    return "other"


def _normalize_event_message(code: int, raw_message: str) -> str:
    msg = (raw_message or "").strip()
    if code in _EVENT_CODE_MAP and (not msg or "??" in msg):
        label = _EVENT_CODE_MAP[code][1]
        # Preserve readable ASCII suffixes such as "-> Step:4 [2012/03/02 08:09:38]"
        arrow = msg.find("->")
        bracket = msg.find("[")
        suffix_parts: list[str] = []
        if arrow >= 0:
            suffix_parts.append(msg[arrow:].strip())
        elif bracket >= 0:
            suffix_parts.append(msg[bracket:].strip())
        return f"{label} {' '.join(suffix_parts)}".strip()
    return msg


def _extract_procedure_structure(entries: list[dict]) -> dict:
    """Summarize verified Format 55 executable steps into cycle blocks and pulse info."""
    exec_items = [e for e in entries if e.get("withinExecutable") and e.get("kind") in (2, 11)]
    steps = [e for e in exec_items if e.get("kind") == 2 and e.get("parseStatus") == "ok"]
    unverified_steps = [
        e for e in exec_items
        if e.get("kind") == 2 and (e.get("mode") not in _PROC_MODE_LABELS or e.get("parseStatus") != "ok")
    ]
    cv_steps = [
        e for e in steps
        if e.get("mode") in _CV_MODES
    ]
    has_special_steps = bool(unverified_steps or cv_steps)
    unverified_conds = any(
        c.get("unit") is None
        for e in steps
        for c in (e.get("conditions") or [])
    )
    has_unverified = bool(has_special_steps or unverified_conds)

    rest_secs = [
        c["value"]
        for e in steps
        if e.get("mode") == REST_MODE
        for c in (e.get("conditions") or [])
        if c.get("kindCode") == 1
    ]
    charges = [e for e in steps if e.get("mode") in _CHARGE_STEP_MODES]
    discharges = [e for e in steps if e.get("mode") in _DISCHARGE_STEP_MODES]

    # Collect timed current pulses (kindCode == 1 on charge/discharge steps).
    timed_pulses = [
        e for e in steps
        if e.get("mode") in (_CHARGE_STEP_MODES | _DISCHARGE_STEP_MODES)
        and any(c.get("kindCode") == 1 for c in (e.get("conditions") or []))
    ]

    # Collect conventional global-cycle blocks: discharge with voltage cutoff followed by jump(kindCode=6).
    blocks: list[dict] = []
    previous_stop = -1
    linear_ok = True
    for idx, entry in enumerate(exec_items):
        if entry.get("kind") != 2 or entry.get("mode") not in _DISCHARGE_STEP_MODES:
            continue
        conds = entry.get("conditions") or []
        if not conds or conds[0].get("kindCode") != 2:
            continue
        nxt = exec_items[idx + 1] if idx + 1 < len(exec_items) else None
        if nxt is None or nxt.get("kind") != 11:
            continue
        jcond = nxt.get("condition") or {}
        if jcond.get("kindCode") != 6:
            continue
        raw_stop = jcond.get("value")
        if raw_stop is None or not math.isfinite(raw_stop):
            linear_ok = False
            break
        stop = round(raw_stop)
        if abs(stop - raw_stop) > 1e-5 or stop <= previous_stop:
            linear_ok = False
            break
        target = nxt.get("target")
        if target is None or target >= entry["directoryIndex"]:
            linear_ok = False
            break
        charge = next(
            (c for c in reversed(charges) if c["directoryIndex"] < entry["directoryIndex"]),
            None,
        )
        upper_v = None
        chg_rate = None
        if charge is not None:
            chg_rate = round(charge["parameter"], 6) if charge.get("parameter") is not None else None
            upper_cond = next((c for c in (charge.get("conditions") or []) if c.get("kindCode") == 2), None)
            if upper_cond is not None:
                upper_v = round(upper_cond["value"], 6)
        dis_rate = round(entry["parameter"], 6) if entry.get("parameter") is not None else None
        lower_v = round(conds[0]["value"], 6)
        count = stop - previous_stop
        blocks.append({
            "index": len(blocks) + 1,
            "mode": entry["mode"],
            "rateC": dis_rate if entry["mode"] in _RATE_MODES else None,
            "chargeRateC": chg_rate if (charge and charge.get("mode") in _RATE_MODES) else None,
            "currentA": dis_rate if entry["mode"] in _CC_MODES else None,
            "cycles": count,
            "startCycle": previous_stop + 2,  # 1-based planned cycle start
            "endCycle": stop + 1,  # 1-based planned cycle end (inclusive)
            "targetStep": target,
            "chargeStep": charge["directoryIndex"] if charge is not None else None,
            "dischargeStep": entry["directoryIndex"],
            "jumpStep": nxt["directoryIndex"],
            "upperVoltageV": upper_v,
            "lowerVoltageV": lower_v,
        })
        previous_stop = stop

    if not linear_ok:
        blocks = []

    pulse_info = None
    if timed_pulses and rest_secs:
        pulse_secs = sorted({
            round(c["value"], 3)
            for e in timed_pulses
            for c in (e.get("conditions") or [])
            if c.get("kindCode") == 1
        })
        # Find pulse rest durations positioned strictly after the first timed pulse.
        first_pulse_idx = timed_pulses[0]["directoryIndex"]
        pulse_rests = sorted({
            round(c["value"], 3)
            for e in steps
            if e.get("mode") == REST_MODE and e["directoryIndex"] > first_pulse_idx
            for c in (e.get("conditions") or [])
            if c.get("kindCode") == 1
        })
        first_p = timed_pulses[0]
        pulse_info = {
            "firstStep": first_p["directoryIndex"],
            "mode": first_p["mode"],
            "rateC": round(first_p["parameter"], 6) if first_p["mode"] in _RATE_MODES else None,
            "currentA": round(first_p["parameter"], 6) if first_p["mode"] in _CC_MODES else None,
            "pulseSeconds": pulse_secs,
            "restSeconds": pulse_rests,
        }

    # Determine conservative structural family (never from title!).
    if has_special_steps:
        family = "special"
    elif not charges and not discharges and steps:
        family = "rest_only"
    elif pulse_info is not None:
        family = "pulse_rest"
    elif len(blocks) >= 3:
        family = "rate_test"
    elif len(blocks) == 2:
        family = "cycling"
    elif len(blocks) == 1:
        family = "single_stage"
    else:
        family = "unknown"

    # Build human-readable summary string.
    parts: list[str] = []
    for b in blocks:
        if b["rateC"] is not None:
            parts.append(f"{_fmt_num(b['rateC'], 4)}C×{b['cycles']}")
        elif b["currentA"] is not None:
            parts.append(f"{_fmt_num(b['currentA'] * 1000, 3)}mA×{b['cycles']}")
        else:
            parts.append(f"×{b['cycles']}")
    if pulse_info is not None:
        p_rate = f"{_fmt_num(pulse_info['rateC'], 4)}C " if pulse_info.get("rateC") is not None else (
            f"{_fmt_num(pulse_info['currentA'] * 1000, 3)}mA " if pulse_info.get("currentA") is not None else ""
        )
        p_sec = "/".join(_fmt_num(s, 1) for s in pulse_info["pulseSeconds"])
        r_sec = "/".join(_fmt_num(s, 1) for s in pulse_info["restSeconds"])
        if r_sec:
            parts.append(f"{p_rate}脉冲 {p_sec} s / 静置 {r_sec} s")
        else:
            parts.append(f"{p_rate}脉冲 {p_sec} s")
    elif not parts and steps:
        if has_special_steps:
            parts.append("含恒压/特殊工步（详见步骤表）")
        elif family == "rest_only":
            parts.append("纯静置")
        else:
            parts.append(f"{len(steps)} 个工步")

    return {
        "family": family,
        "blocks": blocks,
        "pulseInfo": pulse_info,
        "restSeconds": rest_secs,
        "summaryText": " → ".join(parts) if parts else "未识别循环结构",
        "hasUnverifiedCodes": has_unverified,
    }


def parse_procedure_buffer(raw: bytes) -> dict:
    """Decode a LAND GetProcedure Format 55 binary buffer safely without guessing unknown codes."""
    if len(raw) < 64 or raw[:4] != _PROC_MAGIC:
        raise ValueError("不支持的原生程序缓冲头")
    version, declared_size = struct.unpack_from("<HH", raw, 4)
    if version != _PROC_FORMAT_VERSION:
        raise ValueError(f"不支持的原生程序格式 {version}（仅已验证格式 {_PROC_FORMAT_VERSION}）")
    if declared_size != len(raw):
        raise ValueError("程序缓冲长度与头声明不一致")
    count, executable_end = struct.unpack_from("<HH", raw, 12)
    table_end = 64 + count * 8
    if not 0 < count <= 4096 or table_end > len(raw) or not 0 < executable_end <= count:
        raise ValueError("程序目录表结构无效")
    offsets = [64 + struct.unpack_from("<H", raw, 64 + i * 8)[0] for i in range(count)]
    if any(o < table_end or o >= len(raw) for o in offsets):
        raise ValueError("程序条目偏移越界")
    if offsets != sorted(set(offsets)):
        raise ValueError("程序条目偏移未严格递增")

    entries: list[dict] = []
    for i, offset in enumerate(offsets):
        end = offsets[i + 1] if i + 1 < count else len(raw)
        body = raw[offset:end]
        kind = raw[64 + i * 8 + 2]
        item: dict = {
            "directoryIndex": i,
            "kind": kind,
            "kindLabel": _PROC_KIND_LABELS.get(kind, f"类型 {kind}"),
            "withinExecutable": i < executable_end,
            "parseStatus": "ok",
        }
        if kind == 2:
            if len(body) < 36:
                item["parseStatus"] = "truncated"
                item["modeLabel"] = "工步（截断）"
                entries.append(item)
                continue
            mode = struct.unpack_from("<I", body, 0)[0]
            ncond = struct.unpack_from("<I", body, 32)[0]
            parameter = struct.unpack_from("<f", body, 4)[0]
            param_val = _finite(parameter)
            param_unit: str | None
            if mode in _RATE_MODES:
                param_unit = "C"
            elif mode in _CC_MODES:
                param_unit = "A"
            elif mode in _CV_MODES:
                param_unit = "V"
            else:
                param_unit = None
            item.update(
                mode=mode,
                modeLabel=_step_mode_label(mode),
                parameter=param_val,
                parameterUnit=param_unit,
                conditionCount=ncond,
            )
            if ncond == 1 and len(body) >= 56:
                kind_code = body[41]
                comp_code = body[42]
                value = _finite(struct.unpack_from("<f", body, 44)[0])
                unit = _PROC_COND_UNITS.get(kind_code)
                item["conditions"] = [{
                    "kindCode": kind_code,
                    "kindLabel": _PROC_COND_LABELS.get(kind_code, f"条件码 {kind_code}"),
                    "comparisonCode": comp_code,
                    "value": value,
                    "unit": unit,
                }]
            elif ncond == 0:
                item["conditions"] = []
            else:
                item["parseStatus"] = "raw_unparsed"
                item["conditions"] = []
        elif kind == 11:
            if len(body) < 24:
                item["parseStatus"] = "truncated"
                item["modeLabel"] = "条件跳转（截断）"
                entries.append(item)
                continue
            target = struct.unpack_from("<H", body, 0)[0]
            kind_code = body[17]
            comp_code = body[18]
            value = _finite(struct.unpack_from("<f", body, 20)[0])
            item.update(
                modeLabel="条件跳转",
                target=target,
                condition={
                    "kindCode": kind_code,
                    "kindLabel": _PROC_COND_LABELS.get(kind_code, f"条件码 {kind_code}"),
                    "comparisonCode": comp_code,
                    "value": value,
                    "unit": _PROC_COND_UNITS.get(kind_code),
                },
            )
        entries.append(item)

    structure = _extract_procedure_structure(entries)
    return {
        "nativeFormat": version,
        "size": len(raw),
        "executableEnd": executable_end,
        "entries": entries,
        **structure,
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
        # Optional exports for raw procedure decoding, step parameters, plan step mapping, and test events.
        optional_signatures = {
            "GetProcedure": ([handle, integer], handle),
            "DllFreeMemory": ([handle], None),
            "GetProcedureNote": ([handle, handle, integer], byte),
            "GetNominalStdCap": ([handle, integer], C.c_float),
            "GetAbsParametersOfStep": ([handle, integer, pointer(C.c_float), pointer(C.c_float)], byte),
            "GetStepIdAndDesc": ([handle, integer, handle, byte], integer),
            "GetNumOfTestEvents": ([handle], integer),
            "GetTestEvent": ([handle, integer, handle, handle, byte], word),
        }
        self.optional_exports: set[str] = set()
        for name, (args, result) in optional_signatures.items():
            try:
                fn = getattr(self.dll, name)
            except AttributeError:
                continue
            fn.argtypes = args
            fn.restype = result
            self.optional_exports.add(name)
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

    def _has_export(self, name: str) -> bool:
        return name in getattr(self.api, "optional_exports", ())

    def read_procedures(self) -> list[dict]:
        """Read all saved procedure versions, decoding Format 55 when GetProcedure is available."""
        n = self.dll.GetNumOfProcedure(self.handle)
        if not 0 <= n <= 10000:
            raise CexError("蓝电测试工艺版本数异常")
        can_proc = self._has_export("GetProcedure") and self._has_export("DllFreeMemory")
        can_note = self._has_export("GetProcedureNote")
        can_nom = self._has_export("GetNominalStdCap")
        results: list[dict] = []
        for index in range(n):
            started = C.c_uint32()
            title = self.api.text("GetProcedureName", self.handle, after=(index, C.byref(started)))
            note = ""
            if can_note:
                try:
                    note = self.api.text("GetProcedureNote", self.handle, after=(index,))
                except Exception:
                    note = ""
            nominal_ah = None
            if can_nom:
                try:
                    val = _finite(float(self.dll.GetNominalStdCap(self.handle, index)))
                    nominal_ah = val if val is not None and val > 0 else None
                except Exception:
                    nominal_ah = None
            item: dict = {
                "index": index,
                "name": title,
                "startTime": _timestamp(started.value),
                "note": note,
                "nominalCapacityAh": nominal_ah,
                "available": False,
                "nativeFormat": None,
                "size": None,
                "executableEnd": None,
                "entries": [],
                "family": "unknown",
                "blocks": [],
                "pulseInfo": None,
                "restSeconds": [],
                "summaryText": "",
                "hasUnverifiedCodes": False,
                "decodeError": None,
            }
            if can_proc:
                raw: bytes | None = None
                try:
                    pointer = self.dll.GetProcedure(self.handle, index)
                    if pointer:
                        try:
                            header = C.string_at(pointer, 8)
                            size = struct.unpack_from("<H", header, 6)[0]
                            if size < 64:
                                raise ValueError("原生程序缓冲过短")
                            raw = C.string_at(pointer, size)
                        finally:
                            self.dll.DllFreeMemory(pointer)
                    else:
                        item["decodeError"] = "GetProcedure 返回空指针"
                except Exception as exc:
                    item["decodeError"] = str(exc)
                if raw is not None:
                    try:
                        parsed = parse_procedure_buffer(raw)
                        item.update(parsed, available=True)
                    except ValueError as exc:
                        item["decodeError"] = str(exc)
            results.append(item)
        return results

    def step_abs_parameters(self, index: int) -> dict | None:
        """Read native absolute step parameters, interpreting units by step mode."""
        if not self._has_export("GetAbsParametersOfStep"):
            return None
        try:
            p1, p2 = C.c_float(), C.c_float()
            code = int(self.dll.GetAbsParametersOfStep(self.handle, index, C.byref(p1), C.byref(p2)))
            mode = self.step_mode(index)
            v1, v2 = _finite(float(p1.value)), _finite(float(p2.value))
            if mode in _RATE_MODES:
                return {
                    "parameterCode": code,
                    "absCurrentA": v1,
                    "cRate": v2,
                    "voltageV": None,
                }
            if mode in _CC_MODES:
                return {
                    "parameterCode": code,
                    "absCurrentA": v1,
                    "cRate": None,
                    "voltageV": None,
                }
            if mode in _CV_MODES:
                # In CV mode GetAbsParametersOfStep returns voltage (V), never current (A).
                return {
                    "parameterCode": code,
                    "absCurrentA": None,
                    "cRate": None,
                    "voltageV": v1,
                }
            return {
                "parameterCode": code,
                "absCurrentA": None,
                "cRate": None,
                "voltageV": None,
                "raw1": v1,
                "raw2": v2,
            }
        except Exception:
            return None

    def step_id_and_desc(self, index: int) -> dict:
        """Return native plan step mapping for an executed step, or mark unavailable when -1."""
        if not self._has_export("GetStepIdAndDesc"):
            return {"planStepId": None, "description": "", "available": False}
        variant = C.create_string_buffer(24)
        try:
            plan_id = int(self.dll.GetStepIdAndDesc(self.handle, index, variant, 0))
            kind = struct.unpack_from("<H", variant, 0)[0]
            pointer = struct.unpack_from("<Q", variant, 8)[0]
            desc = C.wstring_at(pointer).strip() if kind == 8 and pointer else ""
            if plan_id < 0:
                return {"planStepId": None, "description": desc, "available": False}
            return {"planStepId": plan_id, "description": desc, "available": True}
        except Exception:
            return {"planStepId": None, "description": "", "available": False}
        finally:
            self.api.clear_variant(variant)

    def test_events(self) -> list[dict]:
        """Read native test events with safe degradation when exports are missing."""
        if not (self._has_export("GetNumOfTestEvents") and self._has_export("GetTestEvent")):
            return []
        try:
            count = int(self.dll.GetNumOfTestEvents(self.handle))
        except Exception:
            return []
        if not 0 <= count < 100000:
            return []
        events: list[dict] = []
        for idx in range(count):
            variant = C.create_string_buffer(24)
            rec = C.c_uint32()
            try:
                code = int(self.dll.GetTestEvent(self.handle, idx, variant, C.byref(rec), 1))
                kind = struct.unpack_from("<H", variant, 0)[0]
                pointer = struct.unpack_from("<Q", variant, 8)[0]
                raw_message = C.wstring_at(pointer).strip() if kind == 8 and pointer else ""
                message = _normalize_event_message(code, raw_message)
                events.append({
                    "code": code,
                    "message": message,
                    "recordIndex": int(rec.value),
                    "category": _classify_event(code, message),
                })
            except Exception:
                continue
            finally:
                self.api.clear_variant(variant)
        return events
