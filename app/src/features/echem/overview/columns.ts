/** 电化学性能总览：三类列定义、分组、一键场景预设、动态倍率阶梯列生成与列配置持久化。 */

import { t } from "../../../i18n";
import {
  findRateStage,
  formatCompactNum,
  formatFreqRange,
  formatNum,
  formatPotentialRange,
  isCexSummary,
  isCvSummary,
  isEisSummary,
  type CexOverviewSummary,
  type CellScalar,
  type EisOverviewSummary,
  type OverviewKind,
  type OverviewRow,
  type RateColumnMeta,
} from "./model";

export const OVERVIEW_COLUMN_SCHEMA_VERSION = 2;

export type OverviewColumnPresetId = "compact" | "cycle_voltage" | "rate" | "all";

export interface OverviewColumnPreset {
  id: OverviewColumnPresetId;
  label: string;
  description: string;
}

export interface OverviewColumnDef {
  id: string;
  label: string;
  shortLabel?: string;
  unit?: string;
  group: string;
  defaultVisible: boolean;
  numeric?: boolean;
  chartable?: boolean;
  align?: "left" | "right";
  minWidth?: number;
  getSortValue: (row: OverviewRow) => CellScalar | undefined;
  getExportValue: (row: OverviewRow) => CellScalar;
  format: (row: OverviewRow) => string;
  isRate?: boolean;
  rateKey?: string;
}

export function columnHeader(col: OverviewColumnDef): string {
  return col.unit ? `${col.label} (${col.unit})` : col.label;
}

export function formatActivationSummary(summary: CexOverviewSummary): string {
  const pType = summary.programType;
  const anomalyPrefix = summary.leadingAnomalyCycles?.length
    ? `排C${summary.leadingAnomalyCycles.join("/")} · `
    : "";
  if (pType === "standalone_activation" || pType === "special_activation") {
    const tag = pType === "special_activation" ? "专项激活" : "纯活化";
    if (!summary.activationRange || !summary.activationCount) return tag;
    return `${tag} ${summary.activationRange}圈`;
  }
  if (pType === "gitt" && summary.gittQuality === "abnormal") {
    const act = summary.activationRange && summary.activationCount ? `${summary.activationRange}圈 · ` : "";
    return `${act}脉冲异常`;
  }
  if (!summary.activationRange || !summary.activationCount) {
    if (pType === "gitt") return "无前置活化";
    if (summary.baseCycle == null && summary.totalCycles > 0 && !summary.endCycle) return "待放电";
    return "无活化";
  }
  if (summary.activationLastDischargeSq != null && Number.isFinite(summary.activationLastDischargeSq)) {
    return `${anomalyPrefix}${summary.activationRange}圈 · 末${formatNum(summary.activationLastDischargeSq, 1)}`;
  }
  if (summary.activationLastDischargeQ != null && Number.isFinite(summary.activationLastDischargeQ)) {
    return `${anomalyPrefix}${summary.activationRange}圈 · 末${formatNum(summary.activationLastDischargeQ, 3)}mAh`;
  }
  return `${anomalyPrefix}${summary.activationRange}圈`;
}

export function formatEisFitSummary(summary: EisOverviewSummary): string {
  if (summary.fitAmbiguous) return "多条归档(未关联)";
  if (!summary.fitModel) return "-";
  const parts = [summary.fitModel];
  if (summary.fitRsOhm != null && Number.isFinite(summary.fitRsOhm)) {
    parts.push(`Rs ${formatCompactNum(summary.fitRsOhm, 3)}`);
  }
  if (summary.fitR1Ohm != null && Number.isFinite(summary.fitR1Ohm)) {
    parts.push(`R1 ${formatCompactNum(summary.fitR1Ohm, 3)}`);
  }
  return parts.join(" · ");
}

function numCol(
  id: string,
  group: string,
  label: string,
  unit: string,
  digits: number,
  defaultVisible: boolean,
  extract: (row: OverviewRow) => number | null | undefined,
  opts?: { chartable?: boolean; compact?: boolean; minWidth?: number; shortLabel?: string },
): OverviewColumnDef {
  return {
    id,
    group,
    label,
    shortLabel: opts?.shortLabel,
    unit,
    defaultVisible,
    numeric: true,
    chartable: opts?.chartable ?? true,
    align: "right",
    minWidth: opts?.minWidth ?? 92,
    getSortValue: (row) => {
      const val = extract(row);
      return val != null && Number.isFinite(val) ? val : null;
    },
    getExportValue: (row) => {
      const val = extract(row);
      return val != null && Number.isFinite(val) ? val : null;
    },
    format: (row) => {
      const val = extract(row);
      if (val == null || !Number.isFinite(val)) return "-";
      return opts?.compact ? formatCompactNum(val, digits) : formatNum(val, digits);
    },
  };
}

function textCol(
  id: string,
  group: string,
  label: string,
  defaultVisible: boolean,
  extract: (row: OverviewRow) => string | null | undefined,
  minWidth = 100,
  opts?: { shortLabel?: string },
): OverviewColumnDef {
  return {
    id,
    group,
    label,
    shortLabel: opts?.shortLabel,
    defaultVisible,
    align: "left",
    minWidth,
    getSortValue: (row) => {
      const val = extract(row);
      return val && val.length > 0 ? val : null;
    },
    getExportValue: (row) => extract(row) ?? "",
    format: (row) => {
      const val = extract(row);
      return val && val.length > 0 ? val : "-";
    },
  };
}

function intCol(
  id: string,
  group: string,
  label: string,
  defaultVisible: boolean,
  extract: (row: OverviewRow) => number | null | undefined,
  opts?: { chartable?: boolean; minWidth?: number; unit?: string },
): OverviewColumnDef {
  return {
    id,
    group,
    label,
    unit: opts?.unit,
    defaultVisible,
    numeric: true,
    chartable: opts?.chartable ?? false,
    align: "right",
    minWidth: opts?.minWidth ?? 72,
    getSortValue: (row) => {
      const val = extract(row);
      return val != null && Number.isFinite(val) ? val : null;
    },
    getExportValue: (row) => {
      const val = extract(row);
      return val != null && Number.isFinite(val) ? val : null;
    },
    format: (row) => {
      const val = extract(row);
      return val != null && Number.isFinite(val) ? String(val) : "-";
    },
  };
}

export const CEX_COLUMN_GROUPS = ["基础信息", "活化与首圈", "循环与保持", "电压特性", "倍率阶梯"] as const;
export const CV_COLUMN_GROUPS = ["基础信息", "扫描与极值", "扩展元数据"] as const;
export const EIS_COLUMN_GROUPS = ["基础信息", "阻抗特征", "已保存拟合"] as const;

export const CEX_STATIC_COLUMNS: OverviewColumnDef[] = [
  // 默认精简总览 8 列
  textCol("fileName", "基础信息", "样品/文件", true, (r) => r.fileName, 175),
  numCol("firstSqDischarge", "活化与首圈", "首放比容量", "mAh/g", 1, true, (r) => isCexSummary(r) ? r.summary.firstSqDischarge : null, { minWidth: 96 }),
  numCol("ice", "活化与首圈", "首效 ICE", "%", 2, true, (r) => isCexSummary(r) ? r.summary.ice : null, { minWidth: 84 }),
  {
    id: "activationSummary",
    group: "活化与首圈",
    label: "活化表现",
    defaultVisible: true,
    align: "left",
    minWidth: 132,
    getSortValue: (r) => (isCexSummary(r) ? r.summary.activationLastDischargeSq ?? r.summary.activationCount : null),
    getExportValue: (r) => (isCexSummary(r) ? formatActivationSummary(r.summary) : null),
    format: (r) => (isCexSummary(r) ? formatActivationSummary(r.summary) : "-"),
  },
  numCol("baseSqDischarge", "循环与保持", t.ecOverview.baseSq, "mAh/g", 1, true, (r) => isCexSummary(r) ? r.summary.baseSqDischarge : null, { minWidth: 112 }),
  numCol("endSqDischarge", "循环与保持", t.ecOverview.endSq, "mAh/g", 1, true, (r) => isCexSummary(r) ? r.summary.endSqDischarge : null, { minWidth: 120 }),
  numCol("retention", "循环与保持", t.ecOverview.retention, "%", 2, true, (r) => isCexSummary(r) ? r.summary.retention : null, { minWidth: 94 }),
  numCol("meanEfficiency", "循环与保持", "平均 CE", "%", 2, true, (r) => isCexSummary(r) ? r.summary.meanEfficiency : null, { minWidth: 88 }),

  // 可选列：基础信息
  textCol("folderPath", "基础信息", "相对目录", false, (r) => r.folderPath || "根目录", 110),
  numCol("massMg", "基础信息", "活性物质质量", "mg", 3, false, (r) => isCexSummary(r) ? r.summary.massMg : null),
  textCol("channel", "基础信息", "通道", false, (r) => isCexSummary(r) ? r.summary.channel : null, 80),
  textCol("barcode", "基础信息", "条码", false, (r) => isCexSummary(r) ? r.summary.barcode : null, 100),
  textCol("batch", "基础信息", "批次", false, (r) => isCexSummary(r) ? r.summary.batch : null, 95),
  textCol("startTime", "基础信息", "开始时间", false, (r) => isCexSummary(r) ? r.summary.startTime : null, 138),
  textCol("endTime", "基础信息", "结束时间", false, (r) => isCexSummary(r) ? r.summary.endTime : null, 138),
  textCol("programTypeLabel", "基础信息", "测试类型", false, (r) => isCexSummary(r) ? (r.summary.programTypeLabel ?? null) : null, 88),
  textCol("plannedRateLabel", "基础信息", "程序设定倍率", false, (r) => isCexSummary(r) ? (r.summary.plannedRateLabel || null) : null, 98),
  textCol("voltageWindow", "基础信息", "电压窗口", false, (r) => isCexSummary(r) ? (r.summary.voltageWindow || null) : null, 92),
  textCol("measuredVoltageWindow", "基础信息", "实测电压范围", false, (r) => isCexSummary(r) ? (r.summary.measuredVoltageWindow || null) : null, 102),
  textCol("healthFlag", "基础信息", "健康状态", false, (r) => {
    if (!isCexSummary(r)) return null;
    const hf = r.summary.healthFlag;
    if (hf === "no_discharge") return "未放电";
    if (hf === "dead") return "疑为废电池";
    if (hf === "warning") return "需复核";
    if (hf === "ok") return "正常";
    return null;
  }, 88),
  textCol("plannedSummary", "基础信息", "计划程序", false, (r) => isCexSummary(r) ? (r.summary.plannedSummary || null) : null, 180),
  textCol("warnings", "基础信息", "警告", false, (r) => (
    isCexSummary(r) && r.summary.warnings.length ? r.summary.warnings.join("；") : null
  ), 160),

  // 可选列：活化与首圈
  numCol("firstSqCharge", "活化与首圈", "首充比容量", "mAh/g", 1, false, (r) => isCexSummary(r) ? r.summary.firstSqCharge : null),
  textCol("activationRange", "活化与首圈", "活化圈范围", false, (r) => {
    if (!isCexSummary(r)) return null;
    return r.summary.activationRange ? `${r.summary.activationRange}（${r.summary.activationCount}圈）` : "无活化";
  }, 105),
  numCol("activationLastDischargeSq", "活化与首圈", "活化末圈放电比容量", "mAh/g", 1, false, (r) => isCexSummary(r) ? r.summary.activationLastDischargeSq : null),
  numCol("activationAvgDischargeSq", "活化与首圈", "活化平均放电比容量", "mAh/g", 1, false, (r) => isCexSummary(r) ? r.summary.activationAvgDischargeSq : null),
  numCol("activationAvgCe", "活化与首圈", "活化平均 CE", "%", 2, false, (r) => isCexSummary(r) ? r.summary.activationAvgCe : null),
  numCol("firstQCharge", "活化与首圈", "首圈充电容量", "mAh", 4, false, (r) => isCexSummary(r) ? r.summary.firstQCharge : null),
  numCol("firstQDischarge", "活化与首圈", "首圈放电容量", "mAh", 4, false, (r) => isCexSummary(r) ? r.summary.firstQDischarge : null),
  numCol("activationLastDischargeQ", "活化与首圈", "活化末圈放电容量", "mAh", 4, false, (r) => isCexSummary(r) ? r.summary.activationLastDischargeQ : null),
  numCol("activationAvgDischargeQ", "活化与首圈", "活化平均放电容量", "mAh", 4, false, (r) => isCexSummary(r) ? r.summary.activationAvgDischargeQ : null),

  // 可选列：循环与保持
  intCol("totalCycles", "循环与保持", "总圈数", false, (r) => isCexSummary(r) ? r.summary.totalCycles : null, { chartable: true, minWidth: 68 }),
  intCol("baseCycle", "循环与保持", t.ecOverview.base, false, (r) => isCexSummary(r) ? r.summary.baseCycle : null, { minWidth: 68 }),
  intCol("endCycle", "循环与保持", t.ecOverview.end, false, (r) => isCexSummary(r) ? r.summary.endCycle : null, { minWidth: 64 }),
  numCol("baseQDischarge", "循环与保持", t.ecOverview.baseQ, "mAh", 4, false, (r) => isCexSummary(r) ? r.summary.baseQDischarge : null),
  numCol("endQDischarge", "循环与保持", t.ecOverview.endQ, "mAh", 4, false, (r) => isCexSummary(r) ? r.summary.endQDischarge : null),
  textCol("mixedCycles", "循环与保持", "混流/脉冲圈", false, (r) => (
    isCexSummary(r) && r.summary.mixedCycles.length ? r.summary.mixedCycles.join(", ") : null
  ), 95),

  // 可选列：电压特性
  numCol("baseV50", "电压特性", t.ecOverview.baseV50, "V", 3, false, (r) => isCexSummary(r) ? r.summary.baseV50 : null),
  numCol("lastV50", "电压特性", t.ecOverview.lastV50, "V", 3, false, (r) => isCexSummary(r) ? r.summary.lastV50 : null),
  numCol("voltageDecayMv", "电压特性", "电压衰减", "mV", 1, false, (r) => isCexSummary(r) ? r.summary.voltageDecayMv : null),
  numCol("firstV50", "电压特性", "首圈 V50", "V", 3, false, (r) => isCexSummary(r) ? r.summary.firstV50 : null),
  numCol("baseMeanDischargeVoltage", "电压特性", t.ecOverview.baseMean, "V", 3, false, (r) => isCexSummary(r) ? r.summary.baseMeanDischargeVoltage : null),
  numCol("lastMeanDischargeVoltage", "电压特性", t.ecOverview.lastMean, "V", 3, false, (r) => isCexSummary(r) ? r.summary.lastMeanDischargeVoltage : null),
];

export const CV_COLUMNS: OverviewColumnDef[] = [
  // 默认精简 6 列
  textCol("fileName", "基础信息", "样品/文件", true, (r) => r.fileName, 175),
  textCol("potentialRange", "扫描与极值", "电位范围 (V)", true, (r) => (
    isCvSummary(r) ? formatPotentialRange(r.summary.potentialMinV, r.summary.potentialMaxV) : null
  ), 120),
  numCol("scanRateVs", "扫描与极值", "扫速", "V/s", 4, true, (r) => isCvSummary(r) ? r.summary.scanRateVs : null, { compact: true }),
  intCol("measuredSegments", "扫描与极值", "实测段数", true, (r) => isCvSummary(r) ? r.summary.measuredSegments : null, { chartable: true }),
  numCol("maxCurrentMa", "扫描与极值", "最大电流", "mA", 3, true, (r) => isCvSummary(r) ? r.summary.maxCurrentMa : null, { compact: true }),
  numCol("minCurrentMa", "扫描与极值", "最小电流", "mA", 3, true, (r) => isCvSummary(r) ? r.summary.minCurrentMa : null, { compact: true }),

  // 可选列
  textCol("folderPath", "基础信息", "相对目录", false, (r) => r.folderPath || "根目录", 110),
  numCol("maxCurrentPotentialV", "扫描与极值", "最大电流电位", "V", 3, false, (r) => isCvSummary(r) ? r.summary.maxCurrentPotentialV : null),
  numCol("minCurrentPotentialV", "扫描与极值", "最小电流电位", "V", 3, false, (r) => isCvSummary(r) ? r.summary.minCurrentPotentialV : null),
  textCol("segmentExtrema", "扫描与极值", "分扫段极值", false, (r) => (
    isCvSummary(r)
      ? r.summary.segmentExtrema.map((seg) => (
          `段${seg.segment}(${seg.direction > 0 ? "正" : seg.direction < 0 ? "反" : "恒"}): ${formatCompactNum(seg.maxCurrentMa, 3)}@${formatNum(seg.maxCurrentPotentialV, 2)} / ${formatCompactNum(seg.minCurrentMa, 3)}@${formatNum(seg.minCurrentPotentialV, 2)} mA`
        )).join("；")
      : null
  ), 220),
  textCol("instrument", "扩展元数据", "仪器", false, (r) => isCvSummary(r) ? r.summary.instrument : null, 95),
  textCol("rawDate", "扩展元数据", "测量时间", false, (r) => isCvSummary(r) ? r.summary.rawDate : null, 140),
  intCol("pointCount", "扩展元数据", "点数", false, (r) => isCvSummary(r) ? r.summary.pointCount : null, { chartable: true }),
  intCol("plannedSegments", "扩展元数据", "计划段数", false, (r) => isCvSummary(r) ? r.summary.plannedSegments : null),
  textCol("warnings", "扩展元数据", "解析警告", false, (r) => (
    isCvSummary(r) && r.summary.warnings.length ? r.summary.warnings.join("；") : null
  ), 160),
];

export const EIS_COLUMNS: OverviewColumnDef[] = [
  // 默认精简 6 列
  textCol("fileName", "基础信息", "样品/文件", true, (r) => r.fileName, 175),
  textCol("freqRange", "阻抗特征", "频率范围 (Hz)", true, (r) => (
    isEisSummary(r) ? formatFreqRange(r.summary.freqMinHz, r.summary.freqMaxHz) : null
  ), 130),
  numCol("highFreqZRealOhm", "阻抗特征", "高频 Z′", "Ω", 3, true, (r) => isEisSummary(r) ? r.summary.highFreqZRealOhm : null, { compact: true }),
  numCol("lowFreqZMagOhm", "阻抗特征", "低频 |Z|", "Ω", 3, true, (r) => isEisSummary(r) ? r.summary.lowFreqZMagOhm : null, { compact: true }),
  numCol("maxNegZImagOhm", "阻抗特征", "最大 −Z″", "Ω", 3, true, (r) => isEisSummary(r) ? r.summary.maxNegZImagOhm : null, { compact: true }),
  textCol("fitSummary", "已保存拟合", "已保存拟合摘要", true, (r) => (
    isEisSummary(r) ? formatEisFitSummary(r.summary) : null
  ), 160),

  // 可选列
  textCol("folderPath", "基础信息", "相对目录", false, (r) => r.folderPath || "根目录", 110),
  textCol("instrument", "基础信息", "仪器", false, (r) => isEisSummary(r) ? r.summary.instrument : null, 95),
  textCol("warnings", "基础信息", "解析警告", false, (r) => (
    isEisSummary(r) && r.summary.warnings.length ? r.summary.warnings.join("；") : null
  ), 160),
  numCol("maxNegZImagFreqHz", "阻抗特征", "最大 −Z″ 频率", "Hz", 3, false, (r) => isEisSummary(r) ? r.summary.maxNegZImagFreqHz : null, { compact: true }),
  intCol("pointCount", "阻抗特征", "点数", false, (r) => isEisSummary(r) ? r.summary.pointCount : null, { chartable: true, minWidth: 68 }),
  textCol("phaseRange", "阻抗特征", "相位范围 (°)", false, (r) => (
    isEisSummary(r) ? `${formatNum(r.summary.phaseMinDeg, 1)} ~ ${formatNum(r.summary.phaseMaxDeg, 1)}` : null
  ), 115),
  textCol("zMagRange", "阻抗特征", "|Z| 范围 (Ω)", false, (r) => (
    isEisSummary(r) ? `${formatCompactNum(r.summary.zMagMinOhm, 3)} ~ ${formatCompactNum(r.summary.zMagMaxOhm, 3)}` : null
  ), 120),
  textCol("fitModel", "已保存拟合", "拟合模型", false, (r) => {
    if (!isEisSummary(r)) return null;
    if (r.summary.fitAmbiguous) return "多条归档(未关联)";
    return r.summary.fitModel ? `${r.summary.fitModel}${r.summary.fitSource === "session" ? "(会话)" : "(归档)"}` : null;
  }, 115),
  numCol("fitRsOhm", "已保存拟合", "拟合 Rs", "Ω", 3, false, (r) => isEisSummary(r) ? r.summary.fitRsOhm : null, { compact: true }),
  numCol("fitR1Ohm", "已保存拟合", "拟合 R1", "Ω", 3, false, (r) => isEisSummary(r) ? r.summary.fitR1Ohm : null, { compact: true }),
  numCol("fitR2Ohm", "已保存拟合", "拟合 R2", "Ω", 3, false, (r) => isEisSummary(r) ? r.summary.fitR2Ohm : null, { compact: true }),
  numCol("fitRelRmse", "已保存拟合", "拟合相对 RMSE", "%", 2, false, (r) => isEisSummary(r) ? r.summary.fitRelRmse : null),
];

export function makeRateColumn(meta: RateColumnMeta): OverviewColumnDef {
  const id = `rate:${meta.rateKey}`;
  return {
    id,
    group: "倍率阶梯",
    label: `倍率 ${meta.label}`,
    shortLabel: meta.label,
    unit: "mAh/g",
    defaultVisible: false,
    numeric: true,
    chartable: true,
    align: "right",
    minWidth: 108,
    isRate: true,
    rateKey: meta.rateKey,
    getSortValue: (row) => {
      if (!isCexSummary(row)) return null;
      const stage = findRateStage(row.summary, meta.rateKey);
      return stage?.meanDischargeSq ?? null;
    },
    getExportValue: (row) => {
      if (!isCexSummary(row)) return null;
      const stage = findRateStage(row.summary, meta.rateKey);
      return stage?.meanDischargeSq ?? null;
    },
    format: (row) => {
      if (!isCexSummary(row)) return "-";
      const stage = findRateStage(row.summary, meta.rateKey);
      if (!stage || stage.meanDischargeSq == null || !Number.isFinite(stage.meanDischargeSq)) return "-";
      return formatNum(stage.meanDischargeSq, 1);
    },
  };
}

export function getColumnGroups(kind: OverviewKind): readonly string[] {
  if (kind === "cex") return CEX_COLUMN_GROUPS;
  return kind === "CV" ? CV_COLUMN_GROUPS : EIS_COLUMN_GROUPS;
}

export function getColumnsForKind(kind: OverviewKind, rateColumns: RateColumnMeta[] = []): OverviewColumnDef[] {
  if (kind === "cex") {
    return [...CEX_STATIC_COLUMNS, ...rateColumns.map(makeRateColumn)];
  }
  return kind === "CV" ? CV_COLUMNS : EIS_COLUMNS;
}

export function getDefaultVisibleColumnIds(kind: OverviewKind): string[] {
  const cols = kind === "cex" ? CEX_STATIC_COLUMNS : kind === "CV" ? CV_COLUMNS : EIS_COLUMNS;
  return cols.filter((col) => col.defaultVisible).map((col) => col.id);
}

const CEX_CYCLE_VOLTAGE_IDS = [
  "fileName",
  "firstSqDischarge",
  "ice",
  "activationSummary",
  "baseSqDischarge",
  "endSqDischarge",
  "retention",
  "meanEfficiency",
  "baseV50",
  "lastV50",
  "voltageDecayMv",
  "firstV50",
  "baseMeanDischargeVoltage",
  "lastMeanDischargeVoltage",
];

const CEX_RATE_CORE_IDS = [
  "fileName",
  "firstSqDischarge",
  "ice",
  "activationSummary",
  "baseSqDischarge",
  "endSqDischarge",
];

export function getColumnPresets(kind: OverviewKind): OverviewColumnPreset[] {
  if (kind === "cex") {
    return [
      { id: "compact", label: "精简总览", description: t.ecOverview.preset },
      { id: "cycle_voltage", label: "循环 + 电压", description: "精简核心 + V50、电压衰减与均压" },
      { id: "rate", label: "倍率对比", description: "核心指标 + 全部动态倍率阶梯列" },
      { id: "all", label: "全部指标", description: "展开全部静态列与动态倍率列" },
    ];
  }
  return [
    { id: "compact", label: "精简默认", description: "默认 6 列核心指标" },
    { id: "all", label: "全部指标", description: "展开当前 Tab 全部指标列" },
  ];
}

export function resolvePresetColumnIds(
  kind: OverviewKind,
  presetId: OverviewColumnPresetId,
  rateColumns: RateColumnMeta[] = [],
): string[] {
  const allCols = getColumnsForKind(kind, rateColumns);
  const allIds = allCols.map((col) => col.id);
  if (presetId === "all") return allIds;
  if (kind !== "cex") return getDefaultVisibleColumnIds(kind);
  if (presetId === "cycle_voltage") return [...CEX_CYCLE_VOLTAGE_IDS];
  if (presetId === "rate") {
    return [...CEX_RATE_CORE_IDS, ...rateColumns.map((meta) => `rate:${meta.rateKey}`)];
  }
  return getDefaultVisibleColumnIds("cex");
}

function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) return false;
  for (const id of setA) {
    if (!setB.has(id)) return false;
  }
  return true;
}

export function detectActivePreset(
  kind: OverviewKind,
  visibleIds: readonly string[],
  rateColumns: RateColumnMeta[] = [],
): OverviewColumnPresetId | null {
  const validSet = new Set(getColumnsForKind(kind, rateColumns).map((c) => c.id));
  const normalized = visibleIds.filter((id) => validSet.has(id));
  for (const preset of getColumnPresets(kind)) {
    if (sameIdSet(normalized, resolvePresetColumnIds(kind, preset.id, rateColumns))) {
      return preset.id;
    }
  }
  return null;
}

export function columnPrefsStorageKey(kind: OverviewKind): string {
  return `xrd-ec-overview-cols:v${OVERVIEW_COLUMN_SCHEMA_VERSION}:${kind}`;
}

export function loadVisibleColumnIds(kind: OverviewKind, storage?: Pick<Storage, "getItem">): string[] {
  const defaults = getDefaultVisibleColumnIds(kind);
  const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
  if (!store) return defaults;
  try {
    const raw = store.getItem(columnPrefsStorageKey(kind));
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return defaults;
    const allowed = new Set((kind === "cex" ? CEX_STATIC_COLUMNS : kind === "CV" ? CV_COLUMNS : EIS_COLUMNS).map((c) => c.id));
    const filtered = parsed.filter(
      (id): id is string => typeof id === "string" && (allowed.has(id) || (kind === "cex" && id.startsWith("rate:"))),
    );
    if (!filtered.length) return defaults;
    return [...new Set(["fileName", ...filtered])];
  } catch {
    return defaults;
  }
}

export function saveVisibleColumnIds(
  kind: OverviewKind,
  ids: string[],
  storage?: Pick<Storage, "setItem">,
): void {
  const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
  if (!store) return;
  try {
    store.setItem(columnPrefsStorageKey(kind), JSON.stringify([...new Set(ids)]));
  } catch {
    /* ignore storage quota failures */
  }
}

export function defaultChartMetrics(kind: OverviewKind): { bar: string; x: string; y: string } {
  if (kind === "cex") return { bar: "endSqDischarge", x: "baseSqDischarge", y: "retention" };
  if (kind === "CV") return { bar: "maxCurrentMa", x: "scanRateVs", y: "maxCurrentMa" };
  return { bar: "lowFreqZMagOhm", x: "highFreqZRealOhm", y: "maxNegZImagOhm" };
}
