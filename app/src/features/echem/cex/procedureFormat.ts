/** 纯格式化工具：蓝电原始程序设定、执行摘要、活化圈号与测试事件展示（供 CexInfoDialog 与 Node 测试共用）。 */

import type {
  CexExecutionBlock,
  CexProcedureCondition,
  CexProcedureEntry,
  CexProtocolAnalysis,
} from "./model";

export function formatCycleNumbers(numbers: number[]): string {
  if (!numbers.length) return "无";
  const ordered = [...new Set(numbers)].sort((a, b) => a - b);
  const parts: string[] = [];
  let start = ordered[0];
  let prev = ordered[0];
  for (let i = 1; i < ordered.length; i += 1) {
    const n = ordered[i];
    if (n === prev + 1) {
      prev = n;
      continue;
    }
    parts.push(start === prev ? `C${start}` : `C${start}–C${prev}`);
    start = prev = n;
  }
  parts.push(start === prev ? `C${start}` : `C${start}–C${prev}`);
  return parts.join("、");
}

export function formatActivationLabel(analysis: Pick<CexProtocolAnalysis, "activationCycles" | "leadingAnomalyCycles">): string {
  const act = formatCycleNumbers(analysis.activationCycles);
  if (analysis.leadingAnomalyCycles.length > 0) {
    return `${act}（排除 ${formatCycleNumbers(analysis.leadingAnomalyCycles)} 异常半圈）`;
  }
  return act;
}

export function formatConditionText(cond: CexProcedureCondition | undefined): string {
  if (!cond) return "—";
  const val = cond.value == null || !Number.isFinite(cond.value)
    ? "—"
    : Number(cond.value.toPrecision(6)).toString();
  if (cond.kindCode === 6) {
    return `全局计数 ${val}（比较码 ${cond.comparisonCode}）`;
  }
  if (cond.unit === "s") {
    return `时间 ${val} s（比较码 ${cond.comparisonCode}）`;
  }
  if (cond.unit === "V") {
    return `电压 ${val} V（比较码 ${cond.comparisonCode}）`;
  }
  // Unverified condition codes must stay honest and raw (never guess units).
  return `原码 ${cond.kindCode} = ${val}（比较码 ${cond.comparisonCode}，未验证单位）`;
}

export function formatEntryParameter(entry: CexProcedureEntry): string {
  if (entry.kind === 11) {
    return entry.target != null ? `→ 步 ${entry.target}` : "—";
  }
  if (entry.kind !== 2 || entry.parameter == null || !Number.isFinite(entry.parameter)) {
    return "—";
  }
  if (entry.mode === 0x70) return "—";
  const val = Number(entry.parameter.toPrecision(5));
  if (entry.parameterUnit === "C") return `${val}C`;
  if (entry.parameterUnit === "A") return `${Number((entry.parameter * 1000).toPrecision(5))} mA`;
  if (entry.parameterUnit === "V") return `${val} V`;
  return String(val);
}

export function formatDurationCompact(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—";
  if (seconds >= 3600) {
    const h = seconds / 3600;
    return `${h >= 10 ? h.toFixed(0) : h.toFixed(1)} h (${Math.round(seconds)} s)`;
  }
  if (seconds >= 60) {
    return `${Math.round(seconds)} s`;
  }
  return `${Number(seconds.toFixed(2))} s`;
}

export function formatExecutionCycleRange(block: CexExecutionBlock): string {
  if (block.cycleStart == null || block.cycleEnd == null) return "—";
  return block.cycleStart === block.cycleEnd
    ? `C${block.cycleStart}`
    : `C${block.cycleStart}–C${block.cycleEnd}`;
}
