/** 比容量–电压平均电压、极化压差计算、样品简称解析与 Origin 3 行表头 CSV 生成器。 */

import type { CexCycle, CexDocument } from "./model";

export interface VqCycleSummary {
  cycle: number;
  label?: string;
  sqCharge: number | null;
  sqDischarge: number | null;
  qCharge: number | null;
  qDischarge: number | null;
  efficiency: number | null;
  avgChargeV: number | null;
  avgDischargeV: number | null;
  polarizationMv: number | null;
}

/** 由循环能量 (mWh) 与容量 (mAh) 计算平均充/放电电压 (V) 与极化压差 ΔV (mV)。 */
export function computeVoltageMetrics(row: Pick<
  CexCycle,
  "qCharge" | "qDischarge" | "eCharge" | "eDischarge"
>): {
  avgChargeV: number | null;
  avgDischargeV: number | null;
  polarizationMv: number | null;
} {
  const avgChargeV =
    row.eCharge != null && row.qCharge != null && row.qCharge > 0 && Number.isFinite(row.eCharge / row.qCharge)
      ? row.eCharge / row.qCharge
      : null;
  const avgDischargeV =
    row.eDischarge != null && row.qDischarge != null && row.qDischarge > 0 && Number.isFinite(row.eDischarge / row.qDischarge)
      ? row.eDischarge / row.qDischarge
      : null;
  const polarizationMv =
    avgChargeV != null && avgDischargeV != null
      ? (avgChargeV - avgDischargeV) * 1000
      : null;
  return { avgChargeV, avgDischargeV, polarizationMv };
}

export function buildVqSummaryRow(row: CexCycle, label?: string): VqCycleSummary {
  const { avgChargeV, avgDischargeV, polarizationMv } = computeVoltageMetrics(row);
  return {
    cycle: row.number,
    label,
    sqCharge: row.sqCharge,
    sqDischarge: row.sqDischarge,
    qCharge: row.qCharge,
    qDischarge: row.qDischarge,
    efficiency: row.efficiency,
    avgChargeV,
    avgDischargeV,
    polarizationMv,
  };
}

/** 为蓝电文件生成清爽默认简称：优先采用总样品库样品名，否则剥离前缀日期与扩展名。 */
export function suggestShortSampleName(
  doc: Pick<CexDocument, "name" | "filename">,
  hubSampleName?: string | null,
): string {
  if (hubSampleName && hubSampleName.trim()) return hubSampleName.trim();
  const base = (doc.name || doc.filename || "").replace(/\.cex$/i, "").trim();
  const stripped = base
    .replace(/^\d{6,8}[_-]+/, "")
    .replace(/[_-]+\d{1,3}_\d{1,2}$/, "")
    .trim();
  return stripped || base || doc.filename;
}

/** 为宽表导出中的重名样品标签消歧（首次保持原名，重复项依次追加 _2 / _3）。 */
export function disambiguateLabels(names: readonly string[]): string[] {
  const counts = new Map<string, number>();
  const used = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const base = raw.trim() || "Sample";
    const nextCount = (counts.get(base) ?? 0) + 1;
    counts.set(base, nextCount);
    let cand: string;
    if (nextCount === 1 && !used.has(base)) {
      cand = base;
    } else {
      let suffix = Math.max(2, nextCount);
      while (used.has(`${base}_${suffix}`)) suffix += 1;
      cand = `${base}_${suffix}`;
    }
    used.add(cand);
    out.push(cand);
  }
  return out;
}

function isFiniteNumberText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const val = Number(trimmed);
  return Number.isFinite(val);
}

/** 防止 CSV 公式注入：非合法有限数值且以 =/+/-/@/\t/\r 开头的文本统一前置单引号。 */
export function sanitizeCsvText(text: string): string {
  if (!text) return "";
  if (text[0] === "\t" || text[0] === "\r") return `'${text}`;
  const trimmedStart = text.trimStart();
  if (
    (trimmedStart.startsWith("=")
      || trimmedStart.startsWith("+")
      || trimmedStart.startsWith("-")
      || trimmedStart.startsWith("@"))
    && !isFiniteNumberText(trimmedStart)
  ) {
    return `'${text}`;
  }
  return text;
}

function csvCell(value: string | number | null | undefined): string {
  if (value == null) return "";
  const text = typeof value === "number"
    ? (Number.isFinite(value) ? String(value) : "")
    : sanitizeCsvText(String(value));
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export interface OriginColumnSpec {
  longName: string;
  unit: string;
  comment: string;
  values: (string | number | null)[];
}

/** 生成标准 Origin 3 行表头宽表 CSV（Long Name / Units / Comments），采用 CRLF + UTF-8 BOM。 */
export function buildOriginWideCsv(columns: readonly OriginColumnSpec[]): string {
  const maxRows = columns.reduce((max, col) => Math.max(max, col.values.length), 0);
  const lines: string[] = [
    columns.map((c) => csvCell(c.longName)).join(","),
    columns.map((c) => csvCell(c.unit)).join(","),
    columns.map((c) => csvCell(c.comment)).join(","),
  ];
  for (let i = 0; i < maxRows; i++) {
    lines.push(columns.map((c) => csvCell(i < c.values.length ? c.values[i] : null)).join(","));
  }
  return "\uFEFF" + lines.join("\r\n");
}
