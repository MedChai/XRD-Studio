/** 电化学文件夹样品性能总览：共享类型与纯数据工具（与 engine/xrd_engine/electrochem/overview.py 一一对应）。 */

import { t } from "../../../i18n";

export type OverviewKind = "cex" | "CV" | "EIS";
export type OverviewChangeKind = "new" | "updated" | "seen";
export type OverviewCacheSource = "memory" | "disk" | "none";
export type OverviewTerminalStatus =
  | "completed"
  | "user_stopped"
  | "protected_or_abnormal"
  | "no_discharge"
  | "unknown";
export type ChangeFilter = "all" | "new" | "updated" | "new_or_updated";
export type TimeFilterField = "firstSeenAt" | "mtimeNs" | "startTime";
export type TimeFilterPreset = "all" | "today" | "3d" | "7d" | "30d" | "custom";
export type ProgramTypeFilter =
  | "all"
  | "cycling"
  | "rate_test"
  | "gitt"
  | "standalone_activation"
  | "special_activation"
  | "unknown";
export type TerminalStatusFilter = "all" | OverviewTerminalStatus;
export type RateBucketMode = "planned_c" | "measured_ma_g";
export type HubSchemeFilter = number | "all" | "unlinked";
export type HubSampleFilter = number | "all";
export type CellHealthFlag = "ok" | "no_discharge" | "dead" | "warning";

export interface OverviewPrewarmResponse {
  started: boolean;
  queued: number;
  alreadyCached: number;
  cancelled?: boolean;
}

export interface OverviewFolderCounts {
  total: number;
  cex: number;
  cv: number;
  eis: number;
}

export interface OverviewFolderNode {
  key: string;
  name: string;
  parent: string;
  depth: number;
  directCounts: OverviewFolderCounts;
  subtreeCounts: OverviewFolderCounts;
}

export interface OverviewFoldersResponse {
  rootId: number;
  rootName: string;
  version: number;
  rootDirectCounts: OverviewFolderCounts;
  totalCounts: OverviewFolderCounts;
  folders: OverviewFolderNode[];
}

export interface OverviewTarget {
  rootId: number;
  scopeKey: string;
  scopeName: string;
  version: number;
  scopeKeys?: string[];
  directKeys?: string[];
  customScope?: boolean;
}

export interface OverviewListItem {
  fileId: number;
  path: string;
  relativePath: string;
  folderPath: string;
  fileName: string;
  kind: OverviewKind;
  digest: string;
  size: number;
  mtimeNs: number;
  prevCycleCount?: number | null;
  prevLastDischargeSpecific?: number | null;
  changeKind?: OverviewChangeKind;
  seenRevision?: number | null;
  firstSeenAt?: string | null;
  cacheHint?: OverviewCacheSource;
}

export interface UnreadCounts {
  total: number;
  newCount: number;
  updatedCount: number;
  excludedOrIgnoredCount: number;
}

export interface OverviewListResponse {
  seenRevision?: number;
  unreadCounts?: UnreadCounts;
  version: number;
  rootId: number;
  scopeKey: string;
  scopeKeys?: string[];
  directKeys?: string[];
  total: number;
  items: OverviewListItem[];
  next: number | null;
}

export interface OverviewOptions {
  baseCycle: number | null;
  baseCycleOverrides: Record<string, number>;
  activationLimitMaG: number | null;
  cutoffCycle: number | null;
  excludeLastCycle: boolean;
  rateTolerancePct: number;
  ref1cMaG: number | null;
}

export const DEFAULT_OVERVIEW_OPTIONS: OverviewOptions = {
  baseCycle: null,
  baseCycleOverrides: {},
  activationLimitMaG: null,
  cutoffCycle: null,
  excludeLastCycle: false,
  rateTolerancePct: 5.0,
  ref1cMaG: null,
};

export interface OverviewFilters {
  search: string;
  folderFilter: string;
  groupByFolder: boolean;
  tableRate: string;
  chartRate: string;
  syncRates: boolean;
  hideErrors: boolean;
  minCycles: number;
  changeFilter: ChangeFilter;
  timeField: TimeFilterField;
  timePreset: TimeFilterPreset;
  timeFrom: string;
  timeTo: string;
  programTypeFilter: ProgramTypeFilter;
  terminalStatusFilter: TerminalStatusFilter;
  hideMissingMass: boolean;
  warningsOnly: boolean;
  includeExcluded: boolean;
  isolateProgramInReplicate: boolean;
  splitReplicateByRate: boolean;
  rateBucketMode: RateBucketMode;
  hubSchemeFilter: HubSchemeFilter;
  hubSampleFilter: HubSampleFilter;
  hideNoDischarge: boolean;
  hideDeadCells: boolean;
  collapseSnapshotDups: boolean;
}

export const DEFAULT_OVERVIEW_FILTERS: OverviewFilters = {
  search: "",
  folderFilter: "",
  groupByFolder: false,
  tableRate: "",
  chartRate: "",
  syncRates: true,
  hideErrors: false,
  minCycles: 0,
  changeFilter: "all",
  timeField: "firstSeenAt",
  timePreset: "all",
  timeFrom: "",
  timeTo: "",
  programTypeFilter: "all",
  terminalStatusFilter: "all",
  hideMissingMass: false,
  warningsOnly: false,
  includeExcluded: false,
  isolateProgramInReplicate: true,
  splitReplicateByRate: true,
  rateBucketMode: "planned_c",
  hubSchemeFilter: "all",
  hubSampleFilter: "all",
  hideNoDischarge: true,
  hideDeadCells: false,
  collapseSnapshotDups: true,
};

type Conditions = OverviewFilters & {
  tab: OverviewKind;
  options: OverviewOptions;
  hubSchemeNames?: ReadonlyMap<number, string>;
  hubSampleNames?: ReadonlyMap<number, string>;
};
export type ConditionKey = keyof OverviewFilters | keyof OverviewOptions;

function formatTimeChip(s: Pick<OverviewFilters, "timeField" | "timePreset" | "timeFrom" | "timeTo">): string | null {
  const text = t.ecOverview;
  if (s.timePreset === "all") return null;
  const fieldLabel = text.timeFieldShort[s.timeField];
  if (s.timePreset === "custom") {
    const from = s.timeFrom.trim();
    const to = s.timeTo.trim();
    if (!from && !to) return null;
    if (from && to) return `${fieldLabel} · ${from} ~ ${to}`;
    return from ? `${fieldLabel} · ≥ ${from}` : `${fieldLabel} · ≤ ${to}`;
  }
  return `${fieldLabel} · ${text.timePresets[s.timePreset]}`;
}

/** 只显示当前页签实际生效的条件，草稿在应用前不参与。 */
export function overviewChips(s: Conditions) {
  const text = t.ecOverview;
  const filters: { key: keyof OverviewFilters; label: string }[] = [];
  const rules: { key: keyof OverviewOptions; label: string }[] = [];
  if (s.search.trim()) filters.push({ key: "search", label: `“${s.search.trim()}”` });
  if (s.changeFilter !== "all") {
    filters.push({ key: "changeFilter", label: `${text.changeLabel} · ${text.changeOptions[s.changeFilter]}` });
  }
  const timeChip = formatTimeChip(s);
  if (timeChip) filters.push({ key: "timePreset", label: timeChip });
  if (s.folderFilter) filters.push({ key: "folderFilter", label: s.folderFilter === "__ROOT__" ? text.rootOnly : s.folderFilter });
  if (s.groupByFolder) filters.push({ key: "groupByFolder", label: text.group });
  if (s.hideErrors) filters.push({ key: "hideErrors", label: text.hideErrors });
  if (s.warningsOnly) filters.push({ key: "warningsOnly", label: text.warningsOnly });
  if (s.tab === "cex") {
    if (s.tableRate) filters.push({ key: "tableRate", label: `${text.rate} · ${s.tableRate}` });
    if (!s.syncRates) filters.push({ key: "syncRates", label: `${text.chartRate} · ${s.chartRate || text.allRates}` });
    if (s.programTypeFilter !== "all") {
      filters.push({ key: "programTypeFilter", label: `${text.programLabel} · ${text.programTypes[s.programTypeFilter]}` });
    }
    if (s.terminalStatusFilter !== "all") {
      filters.push({ key: "terminalStatusFilter", label: `${text.terminalLabel} · ${text.terminalStatuses[s.terminalStatusFilter]}` });
    }
    if (s.minCycles) filters.push({ key: "minCycles", label: `${text.minCycles} ${s.minCycles}` });
    if (s.hideMissingMass) filters.push({ key: "hideMissingMass", label: text.hideMissingMass });
    if (s.hubSchemeFilter === "unlinked") {
      filters.push({ key: "hubSchemeFilter", label: "仅看未归类" });
    } else if (typeof s.hubSchemeFilter === "number") {
      const name = s.hubSchemeNames?.get(s.hubSchemeFilter) ?? `#${s.hubSchemeFilter}`;
      filters.push({ key: "hubSchemeFilter", label: `方案 · ${name}` });
    }
    if (typeof s.hubSampleFilter === "number") {
      const name = s.hubSampleNames?.get(s.hubSampleFilter) ?? `#${s.hubSampleFilter}`;
      filters.push({ key: "hubSampleFilter", label: `样品 · ${name}` });
    }
    if (s.rateBucketMode !== "planned_c") {
      filters.push({ key: "rateBucketMode", label: "倍率分桶 · 实测电流 (mA/g)" });
    }
    if (!s.hideNoDischarge) filters.push({ key: "hideNoDischarge", label: "显示未放电文件" });
    if (s.hideDeadCells) filters.push({ key: "hideDeadCells", label: "隐藏疑似废电池" });
    if (!s.collapseSnapshotDups) filters.push({ key: "collapseSnapshotDups", label: "不合并同电池旧快照" });
    const o = s.options;
    if (o.baseCycle != null) rules.push({ key: "baseCycle", label: `${text.base} · ${text.cycles(o.baseCycle)}` });
    if (o.activationLimitMaG != null) rules.push({ key: "activationLimitMaG", label: `${text.limit} · ${o.activationLimitMaG}` });
    if (o.cutoffCycle != null) rules.push({ key: "cutoffCycle", label: text.cutoffChip(o.cutoffCycle) });
    if (o.excludeLastCycle) rules.push({ key: "excludeLastCycle", label: text.excludeLast });
    if (o.ref1cMaG != null) rules.push({ key: "ref1cMaG", label: `1C = ${o.ref1cMaG} mA/g` });
    if (o.rateTolerancePct !== DEFAULT_OVERVIEW_OPTIONS.rateTolerancePct) {
      rules.push({ key: "rateTolerancePct", label: text.toleranceChip(o.rateTolerancePct) });
    }
    const count = Object.keys(o.baseCycleOverrides).length;
    if (count) rules.push({ key: "baseCycleOverrides", label: text.overrideChip(count) });
  }
  return { filters, rules };
}

export function resetOverviewCondition(s: Conditions, key: ConditionKey | "filters" | "all"): Partial<OverviewFilters> & { options?: OverviewOptions } {
  if (key === "filters" || key === "all") {
    const filters: Partial<OverviewFilters> = s.tab === "cex"
      ? DEFAULT_OVERVIEW_FILTERS
      : {
          search: "",
          folderFilter: "",
          groupByFolder: false,
          hideErrors: false,
          warningsOnly: false,
          changeFilter: "all",
          timeField: DEFAULT_OVERVIEW_FILTERS.timeField,
          timePreset: "all",
          timeFrom: "",
          timeTo: "",
        };
    return key === "all" && overviewChips(s).rules.length
      ? { ...filters, options: { ...DEFAULT_OVERVIEW_OPTIONS } } : filters;
  }
  if (key === "tableRate" && s.syncRates) return { tableRate: "", chartRate: "" };
  if (key === "syncRates") return { syncRates: true, chartRate: s.tableRate };
  if (key === "timePreset" || key === "timeFrom" || key === "timeTo") {
    return { timePreset: "all", timeFrom: "", timeTo: "" };
  }
  if (key in DEFAULT_OVERVIEW_FILTERS) return { [key]: DEFAULT_OVERVIEW_FILTERS[key as keyof OverviewFilters] };
  return { options: { ...s.options, [key]: DEFAULT_OVERVIEW_OPTIONS[key as keyof OverviewOptions] } };
}

export interface ActivationCycle {
  cycle: number;
  qCharge: number | null;
  qDischarge: number | null;
  sqCharge: number | null;
  sqDischarge: number | null;
  ce: number | null;
  specificCurrentMaG: number | null;
  currentMa: number | null;
}

export interface RateStage {
  stageIndex: number;
  rateKey: string;
  label: string;
  currentMa: number;
  specificCurrentMaG: number | null;
  cRate: number | null;
  startCycle: number;
  endCycle: number;
  cycleCount: number;
  meanDischargeSq: number | null;
  stdDischargeSq: number | null;
  meanDischargeQ: number | null;
}

export interface CexOverviewSummary {
  channel: string;
  barcode: string;
  batch: string;
  startTime: string;
  endTime: string;
  massMg: number | null;
  totalCycles: number;
  cutoffCycle: number | null;
  cutoffReached: boolean | null;
  cutoffNote: string | null;
  excludeLastCycle: boolean;
  lastCycleExcluded: boolean;
  lastCycleMayBeRunning: boolean;
  baseCycle: number | null;
  autoBaseCycle: number | null;
  isBaseAuto: boolean;
  baseReason: string;
  endCycle: number | null;
  firstQCharge: number | null;
  firstQDischarge: number | null;
  firstSqCharge: number | null;
  firstSqDischarge: number | null;
  ice: number | null;
  firstV50: number | null;
  activationCount: number;
  activationRange: string | null;
  activationLastDischargeSq: number | null;
  activationLastDischargeQ: number | null;
  activationAvgDischargeSq: number | null;
  activationAvgDischargeQ: number | null;
  activationAvgCe: number | null;
  activationCycles: ActivationCycle[];
  activationCycleNumbers?: number[];
  leadingAnomalyCycles?: number[];
  programType?: string;
  programTypeLabel?: string;
  plannedSummary?: string;
  protocolEvidence?: string;
  gittFirstPulseStep?: number | null;
  gittFirstPulseCycle?: number | null;
  gittQuality?: "normal" | "abnormal" | null;
  plannedRateC?: number | null;
  plannedRateLabel?: string;
  plannedVoltageMinV?: number | null;
  plannedVoltageMaxV?: number | null;
  voltageWindow?: string;
  measuredVoltageWindow?: string;
  healthFlag?: CellHealthFlag;
  healthReasons?: string[];
  clockSuspicious?: boolean;
  baseSqDischarge: number | null;
  baseQDischarge: number | null;
  endSqDischarge: number | null;
  endQDischarge: number | null;
  retention: number | null;
  meanEfficiency: number | null;
  ceCount: number;
  baseV50: number | null;
  lastV50: number | null;
  voltageDecayMv: number | null;
  baseMeanDischargeVoltage: number | null;
  lastMeanDischargeVoltage: number | null;
  rateStages: RateStage[];
  mixedCycles: number[];
  warnings: string[];
}

export interface CvSegmentExtremum {
  segment: number;
  direction: number;
  start: number;
  end: number;
  maxCurrentMa: number;
  maxCurrentPotentialV: number;
  minCurrentMa: number;
  minCurrentPotentialV: number;
}

export interface CvOverviewSummary {
  pointCount: number;
  potentialMinV: number;
  potentialMaxV: number;
  scanRateVs: number | null;
  measuredSegments: number;
  plannedSegments: number | null;
  maxCurrentMa: number;
  maxCurrentPotentialV: number;
  minCurrentMa: number;
  minCurrentPotentialV: number;
  segmentExtrema: CvSegmentExtremum[];
  instrument?: string | null;
  rawDate?: string | null;
  warnings: string[];
}

export interface EisOverviewSummary {
  pointCount: number;
  freqMinHz: number;
  freqMaxHz: number;
  highFreqZRealOhm: number;
  lowFreqZMagOhm: number;
  maxNegZImagOhm: number;
  maxNegZImagFreqHz: number;
  phaseMinDeg: number;
  phaseMaxDeg: number;
  zMagMinOhm: number;
  zMagMaxOhm: number;
  instrument?: string | null;
  rawDate?: string | null;
  warnings: string[];
  fitModel: string | null;
  fitCircuit: string | null;
  fitSource: "session" | "archive" | null;
  fitRsOhm: number | null;
  fitR1Ohm: number | null;
  fitR2Ohm: number | null;
  fitRelRmse: number | null;
  fitAmbiguous: boolean;
  fitWarnings: string[];
}

export type OverviewSummary = CexOverviewSummary | CvOverviewSummary | EisOverviewSummary;

export interface OverviewBatchItem {
  fileId: number;
  path?: string;
  relativePath?: string;
  folderPath?: string;
  fileName?: string;
  kind?: OverviewKind;
  digest?: string;
  size?: number;
  mtimeNs?: number;
  status: "ok" | "error";
  stale: boolean;
  cached?: boolean;
  cacheSource?: OverviewCacheSource;
  terminalStatus?: OverviewTerminalStatus;
  hasNoDischarge?: boolean;
  prevCycleCount?: number | null;
  prevLastDischargeSpecific?: number | null;
  changeKind?: OverviewChangeKind;
  firstSeenAt?: string | null;
  summary?: OverviewSummary;
  error?: string;
}

export interface OverviewBatchResponse {
  seenRevision?: number;
  rootId: number;
  version: number;
  stale: boolean;
  items: OverviewBatchItem[];
}

export interface OverviewExportResult {
  path: string;
  rows: number;
}

export type OverviewRowState = "pending" | "loading" | "ok" | "error";

export interface OverviewRow {
  fileId: number;
  path: string;
  relativePath: string;
  folderPath: string;
  fileName: string;
  kind: OverviewKind;
  digest: string;
  size: number;
  mtimeNs: number;
  state: OverviewRowState;
  stale: boolean;
  cached?: boolean;
  cacheHint?: OverviewCacheSource;
  cacheSource?: OverviewCacheSource;
  prevCycleCount?: number | null;
  prevLastDischargeSpecific?: number | null;
  changeKind?: OverviewChangeKind;
  seenRevision?: number | null;
  firstSeenAt?: string | null;
  terminalStatus?: OverviewTerminalStatus;
  hasNoDischarge?: boolean;
  error?: string;
  summary?: OverviewSummary;
}

export type SortDirection = "asc" | "desc";

export interface SortSpec {
  columnId: string;
  direction: SortDirection;
}

export interface RateColumnMeta {
  rateKey: string;
  label: string;
  minStageIndex: number;
  sampleOrder: number;
}

export type CellScalar = string | number | boolean | null;

export function isCexSummary(row: OverviewRow): row is OverviewRow & { summary: CexOverviewSummary } {
  return row.kind === "cex" && row.state === "ok" && row.summary != null;
}

export function isCvSummary(row: OverviewRow): row is OverviewRow & { summary: CvOverviewSummary } {
  return row.kind === "CV" && row.state === "ok" && row.summary != null;
}

export function isEisSummary(row: OverviewRow): row is OverviewRow & { summary: EisOverviewSummary } {
  return row.kind === "EIS" && row.state === "ok" && row.summary != null;
}

export function formatNum(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "-";
  return value.toFixed(digits);
}

export function formatCompactNum(value: number | null | undefined, precision = 4): string {
  if (value == null || !Number.isFinite(value)) return "-";
  const abs = Math.abs(value);
  if (abs >= 1e5 || (abs > 0 && abs < 1e-3)) return value.toExponential(2);
  return Number(value.toPrecision(precision)).toString();
}

export function formatFreqRange(minHz: number, maxHz: number): string {
  return `${formatCompactNum(minHz, 3)} – ${formatCompactNum(maxHz, 3)}`;
}

export function formatPotentialRange(minV: number, maxV: number): string {
  return `${formatNum(minV, 2)} ~ ${formatNum(maxV, 2)}`;
}

export function findRateStage(summary: CexOverviewSummary | undefined, rateKey: string): RateStage | undefined {
  return summary?.rateStages.find((stage) => stage.rateKey === rateKey);
}

/** 按共同 rateKey 收集动态倍率阶梯列（不按第几段硬对齐，保留同电流回访次序）。 */
export function collectRateColumns(rows: OverviewRow[]): RateColumnMeta[] {
  const byKey = new Map<string, RateColumnMeta>();
  for (const row of rows) {
    if (!isCexSummary(row)) continue;
    for (const stage of row.summary.rateStages) {
      const existing = byKey.get(stage.rateKey);
      if (existing) {
        if (stage.stageIndex < existing.minStageIndex) existing.minStageIndex = stage.stageIndex;
      } else {
        byKey.set(stage.rateKey, {
          rateKey: stage.rateKey,
          label: stage.label,
          minStageIndex: stage.stageIndex,
          sampleOrder: byKey.size,
        });
      }
    }
  }
  return [...byKey.values()].sort(
    (a, b) => a.minStageIndex - b.minStageIndex || a.sampleOrder - b.sampleOrder,
  );
}

export function collectFolders(rows: OverviewRow[], kind: OverviewKind): string[] {
  const folders = new Set<string>();
  for (const row of rows) {
    if (row.kind === kind && row.folderPath) folders.add(row.folderPath);
  }
  return [...folders].sort((a, b) => a.localeCompare(b, "zh-CN"));
}

/** 解析 YYYY-MM-DD 为本地当天起止时间戳（毫秒）。 */
function parseLocalDateBound(value: string, endOfDay: boolean): number | null {
  const trimmed = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const dt = endOfDay
    ? new Date(year, month, day, 23, 59, 59, 999)
    : new Date(year, month, day, 0, 0, 0, 0);
  const ms = dt.getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** 计算当前时间筛选对应的本地起止时间戳（null 表示不限）。 */
export function resolveTimeRangeBounds(
  preset: TimeFilterPreset,
  timeFrom = "",
  timeTo = "",
  nowMs = Date.now(),
): { start: number | null; end: number | null } | null {
  if (preset === "all") return null;
  if (preset === "custom") {
    const start = parseLocalDateBound(timeFrom, false);
    const end = parseLocalDateBound(timeTo, true);
    if (start == null && end == null) return null;
    return { start, end };
  }
  const now = new Date(nowMs);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
  const backDays = preset === "today" ? 0 : preset === "3d" ? 2 : preset === "7d" ? 6 : 29;
  const start = new Date(startOfToday.getFullYear(), startOfToday.getMonth(), startOfToday.getDate() - backDays, 0, 0, 0, 0).getTime();
  return { start, end: endOfToday };
}

/** 解析测试时间字符串（兼容 "2026-12-01 09:00:00"、"2026/12/01 09:00:00" 与 ISO）。 */
function parseFlexibleTimestamp(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // 带时区或标准 ISO 直接交给 Date.parse
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }
  const localMatch = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/.exec(trimmed);
  if (localMatch) {
    const ms = new Date(
      Number(localMatch[1]),
      Number(localMatch[2]) - 1,
      Number(localMatch[3]),
      Number(localMatch[4] ?? 0),
      Number(localMatch[5] ?? 0),
      Number(localMatch[6] ?? 0),
    ).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  const fallback = Date.parse(trimmed);
  return Number.isFinite(fallback) ? fallback : null;
}

export function getRowTimestampMs(row: OverviewRow, field: TimeFilterField): number | null {
  if (field === "firstSeenAt") return parseFlexibleTimestamp(row.firstSeenAt);
  if (field === "mtimeNs") {
    if (!Number.isFinite(row.mtimeNs) || row.mtimeNs <= 0) return null;
    return Math.floor(row.mtimeNs / 1e6);
  }
  if (isCexSummary(row)) return parseFlexibleTimestamp(row.summary.startTime);
  if (isCvSummary(row) || isEisSummary(row)) return parseFlexibleTimestamp(row.summary.rawDate);
  return null;
}

export function resolveTerminalStatus(row: OverviewRow): OverviewTerminalStatus {
  if (
    row.terminalStatus === "completed"
    || row.terminalStatus === "user_stopped"
    || row.terminalStatus === "protected_or_abnormal"
    || row.terminalStatus === "no_discharge"
    || row.terminalStatus === "unknown"
  ) {
    return row.terminalStatus;
  }
  if (row.hasNoDischarge === true) return "no_discharge";
  if (isCexSummary(row)) {
    const s = row.summary;
    if (s.totalCycles === 0 || (s.endCycle == null && s.firstQDischarge == null && !s.lastCycleMayBeRunning)) {
      return "no_discharge";
    }
  }
  return "unknown";
}

export function resolveProgramType(row: OverviewRow): Exclude<ProgramTypeFilter, "all"> {
  if (!isCexSummary(row)) return "unknown";
  const pt = row.summary.programType;
  if (
    pt === "cycling"
    || pt === "rate_test"
    || pt === "gitt"
    || pt === "standalone_activation"
    || pt === "special_activation"
  ) {
    return pt;
  }
  return "unknown";
}

/** 检测机台启动时间是否异常（缺失或年份早于 2018，如 033 通道停在 2012 年）。 */
export function isClockSuspicious(startTime: string | null | undefined, explicit?: boolean): boolean {
  if (explicit === true) return true;
  if (explicit === false) return false;
  if (!startTime || !startTime.trim()) return true;
  const match = /^(\d{4})[-/]/.exec(startTime.trim());
  if (!match) return true;
  const year = Number(match[1]);
  return !Number.isFinite(year) || year < 2018;
}

/** 统一计算单颗 CEX 电池健康度（优先使用引擎透出字段，缺省时按同一口径兜底推断）。 */
export function resolveCellHealth(row: OverviewRow): { flag: CellHealthFlag; reasons: string[] } {
  if (!isCexSummary(row)) return { flag: "warning", reasons: [] };
  const s = row.summary;
  const reasons: string[] = [];
  if (
    s.healthFlag === "ok"
    || s.healthFlag === "no_discharge"
    || s.healthFlag === "dead"
    || s.healthFlag === "warning"
  ) {
    return {
      flag: s.healthFlag,
      reasons: Array.isArray(s.healthReasons) ? s.healthReasons.filter(Boolean) : [],
    };
  }

  const terminal = resolveTerminalStatus(row);
  const programType = resolveProgramType(row);
  const hasAnyDischarge = (s.firstQDischarge != null && s.firstQDischarge > 0)
    || (s.endQDischarge != null && s.endQDischarge > 0)
    || (s.firstSqDischarge != null && s.firstSqDischarge > 0)
    || (s.endSqDischarge != null && s.endSqDischarge > 0);
  if (terminal === "no_discharge" || s.totalCycles === 0 || (!hasAnyDischarge && !s.lastCycleMayBeRunning)) {
    return { flag: "no_discharge", reasons: ["未完成有效放电"] };
  }

  if (s.massMg != null && s.massMg > 0) {
    if (programType === "gitt") {
      const peak = Math.max(s.firstSqDischarge ?? 0, s.endSqDischarge ?? 0);
      if (peak > 0 && peak < 20) {
        return { flag: "dead", reasons: [`GITT 全程比容量极低（最高 ${peak.toFixed(1)} mAh/g）`] };
      }
      if (s.firstSqDischarge != null && s.firstSqDischarge < 20 && (s.endSqDischarge == null || s.endSqDischarge < 20)) {
        return { flag: "dead", reasons: ["GITT 放电比容量极低"] };
      }
    } else {
      if (s.firstSqDischarge != null && s.firstSqDischarge < 20) {
        return { flag: "dead", reasons: [`首圈放电比容量极低（${s.firstSqDischarge.toFixed(1)} mAh/g）`] };
      }
      if (programType === "cycling" && s.endSqDischarge != null && s.endSqDischarge < 1 && s.totalCycles >= 5) {
        return { flag: "dead", reasons: [`中途容量接近归零（末圈 ${s.endSqDischarge.toFixed(2)} mAh/g）`] };
      }
    }
  } else if (programType !== "gitt" && s.firstQDischarge != null && s.firstQDischarge < 0.01) {
    return { flag: "dead", reasons: ["首圈放电容量极低（< 0.01 mAh）"] };
  }

  if (s.massMg == null) reasons.push("缺少活性物质质量");
  if (s.ice != null && (s.ice < 20 || s.ice > 120)) reasons.push(`首效异常（${s.ice.toFixed(1)}%）`);
  if (s.gittQuality === "abnormal") reasons.push("GITT 脉冲质量异常");
  if (s.leadingAnomalyCycles && s.leadingAnomalyCycles.length > 0) {
    reasons.push(`含前置异常圈 C${s.leadingAnomalyCycles.join("/")}`);
  }
  if (terminal === "protected_or_abnormal") reasons.push("存在保护或异常终止事件");
  if (reasons.length > 0) return { flag: "warning", reasons };
  return { flag: "ok", reasons: [] };
}

export interface HubFilterContext {
  resolvedEcByFileId?: Record<number, { sampleId: number | null; ignored: boolean }>;
  samples?: readonly { id: number; schemeId: number }[];
  refs?: readonly { schemeId: number; sampleId: number }[];
}

export function filterOverviewRows(
  rows: OverviewRow[],
  filter: {
    kind: OverviewKind;
    folder: string;
    search: string;
    hideErrors?: boolean;
    minCycles?: number;
    changeFilter?: ChangeFilter;
    timeField?: TimeFilterField;
    timePreset?: TimeFilterPreset;
    timeFrom?: string;
    timeTo?: string;
    programTypeFilter?: ProgramTypeFilter;
    terminalStatusFilter?: TerminalStatusFilter;
    hideMissingMass?: boolean;
    warningsOnly?: boolean;
    hubSchemeFilter?: HubSchemeFilter;
    hubSampleFilter?: HubSampleFilter;
    hubContext?: HubFilterContext;
    hideNoDischarge?: boolean;
    hideDeadCells?: boolean;
    nowMs?: number;
  },
): OverviewRow[] {
  const query = filter.search.trim().toLocaleLowerCase();
  const timeBounds = filter.timePreset
    ? resolveTimeRangeBounds(filter.timePreset, filter.timeFrom ?? "", filter.timeTo ?? "", filter.nowMs)
    : null;
  const timeField = filter.timeField ?? "firstSeenAt";
  const changeFilter = filter.changeFilter ?? "all";
  const programTypeFilter = filter.programTypeFilter ?? "all";
  const terminalStatusFilter = filter.terminalStatusFilter ?? "all";
  const hubSchemeFilter = filter.hubSchemeFilter ?? "all";
  const hubSampleFilter = filter.hubSampleFilter ?? "all";
  const hubResolved = filter.hubContext?.resolvedEcByFileId;

  let allowedSchemeSampleIds: Set<number> | null = null;
  if (typeof hubSchemeFilter === "number" && filter.hubContext) {
    allowedSchemeSampleIds = new Set<number>();
    for (const s of filter.hubContext.samples ?? []) {
      if (s.schemeId === hubSchemeFilter) allowedSchemeSampleIds.add(s.id);
    }
    for (const r of filter.hubContext.refs ?? []) {
      if (r.schemeId === hubSchemeFilter) allowedSchemeSampleIds.add(r.sampleId);
    }
  }

  return rows.filter((row) => {
    if (row.kind !== filter.kind) return false;
    if (filter.hideErrors && row.state === "error") return false;
    if (changeFilter !== "all") {
      const ck = row.changeKind ?? "seen";
      if (changeFilter === "new" && ck !== "new") return false;
      if (changeFilter === "updated" && ck !== "updated") return false;
      if (changeFilter === "new_or_updated" && ck !== "new" && ck !== "updated") return false;
    }
    if (timeBounds) {
      const ts = getRowTimestampMs(row, timeField);
      if (ts == null) return false;
      if (timeBounds.start != null && ts < timeBounds.start) return false;
      if (timeBounds.end != null && ts > timeBounds.end) return false;
    }
    if (filter.kind === "cex") {
      if (isCexSummary(row) && row.summary.totalCycles < (filter.minCycles ?? 0)) return false;
      if (filter.hideMissingMass && isCexSummary(row) && row.summary.massMg == null) return false;
      if (programTypeFilter !== "all") {
        if (!isCexSummary(row) || resolveProgramType(row) !== programTypeFilter) return false;
      }
      if (terminalStatusFilter !== "all") {
        if (row.state !== "ok" || resolveTerminalStatus(row) !== terminalStatusFilter) return false;
      }
      if (isCexSummary(row)) {
        const health = resolveCellHealth(row);
        if (filter.hideNoDischarge && terminalStatusFilter !== "no_discharge" && health.flag === "no_discharge") {
          return false;
        }
        if (filter.hideDeadCells && health.flag === "dead") {
          return false;
        }
      }
      if (hubResolved && (hubSchemeFilter !== "all" || hubSampleFilter !== "all")) {
        const resolved = hubResolved[row.fileId];
        const sid = resolved?.sampleId ?? null;
        const ignored = resolved?.ignored === true;
        if (hubSchemeFilter === "unlinked") {
          if (sid != null || ignored) return false;
        } else if (allowedSchemeSampleIds != null) {
          if (sid == null || !allowedSchemeSampleIds.has(sid)) return false;
        }
        if (typeof hubSampleFilter === "number" && sid !== hubSampleFilter) {
          return false;
        }
      }
    }
    if (filter.warningsOnly) {
      if (row.state !== "ok" || !row.summary || row.summary.warnings.length === 0) return false;
    }
    if (filter.folder === "__ROOT__" && row.folderPath !== "") return false;
    if (filter.folder && filter.folder !== "__ROOT__" && row.folderPath !== filter.folder && !row.folderPath.startsWith(`${filter.folder}/`)) {
      return false;
    }
    if (!query) return true;
    const haystacks = [row.fileName, row.relativePath];
    if (isCexSummary(row)) {
      haystacks.push(row.summary.channel, row.summary.barcode, row.summary.batch);
    } else if (isCvSummary(row) || isEisSummary(row)) {
      haystacks.push(row.summary.instrument ?? "", row.summary.rawDate ?? "");
    }
    return haystacks.some((item) => item && item.toLocaleLowerCase().includes(query));
  });
}

interface FormalRate {
  unit: "C" | "mA/g" | "mA";
  value: number;
  multi: boolean;
}

function stageRate(stage: RateStage): Omit<FormalRate, "multi"> | null {
  if (stage.cRate != null && stage.cRate > 0) return { unit: "C", value: stage.cRate };
  if (stage.specificCurrentMaG != null && stage.specificCurrentMaG > 0) {
    return { unit: "mA/g", value: stage.specificCurrentMaG };
  }
  if (stage.currentMa > 0) return { unit: "mA", value: stage.currentMa };
  return null;
}

/** Use unrounded numeric rates. Visit suffixes (#1, #2) never enter this key. */
export function formalRate(summary: CexOverviewSummary): FormalRate | null {
  const { baseCycle, endCycle } = summary;
  if (baseCycle == null || endCycle == null) return null;
  const overlaps = summary.rateStages.flatMap((stage) => {
    const count = Math.min(stage.endCycle, endCycle) - Math.max(stage.startCycle, baseCycle) + 1;
    const rate = stageRate(stage);
    return count > 0 && rate ? [{ ...rate, count: Math.min(count, stage.cycleCount ?? count), end: stage.endCycle }] : [];
  });
  if (!overlaps.length) return null;
  const main = overlaps.reduce((a, b) => b.count > a.count || (b.count === a.count && b.end > a.end) ? b : a);
  const multi = overlaps.some((r) => r.unit !== main.unit || Math.abs(r.value - main.value) > main.value * 0.05);
  return { unit: main.unit, value: main.value, multi };
}

export function rateLabel(rate: FormalRate | null): string {
  if (!rate) return t.ecOverview.unknownRate;
  const { value, unit, multi } = rate;
  const nominal = Number(value.toPrecision(2));
  const number = Math.abs(value - nominal) <= value * 0.005 ? nominal : Number(value.toPrecision(3));
  return `${multi ? `${t.ecOverview.multiRate} · ` : ""}${number}${unit === "C" ? "" : " "}${unit}`;
}

/** Anchor each bucket at its first value to avoid chaining tolerance steps across distinct rates. */
export function buildRateIndex(rows: OverviewRow[], tolerancePct = 5): Map<number, string> {
  const index = new Map<number, string>();
  const tolFactor = 1 + Math.max(0, tolerancePct) / 100;
  const rates = rows.flatMap((row) => {
    if (!isCexSummary(row)) return [];
    const rate = formalRate(row.summary);
    if (!rate) index.set(row.fileId, rateLabel(null));
    return rate ? [{ ...rate, id: row.fileId }] : [];
  }).sort((a, b) => a.unit.localeCompare(b.unit) || Number(a.multi) - Number(b.multi) || a.value - b.value);
  let anchor: FormalRate | undefined;
  for (const rate of rates) {
    if (!anchor || rate.unit !== anchor.unit || rate.multi !== anchor.multi || rate.value > anchor.value * tolFactor) {
      anchor = rate;
    }
    index.set(rate.id, rateLabel(anchor));
  }
  return index;
}

function normalizePlannedRateLabel(summary: CexOverviewSummary): string {
  const raw = (summary.plannedRateLabel ?? "").trim();
  if (raw) return raw;
  if (typeof summary.plannedRateC === "number" && Number.isFinite(summary.plannedRateC) && summary.plannedRateC > 0) {
    const rounded = Number(summary.plannedRateC.toFixed(3));
    return `${rounded}C`;
  }
  return "";
}

/**
 * 按模式构建倍率分桶索引：
 * - planned_c（默认）：第一优先程序设定倍率 plannedRateLabel（当存在多个不同电压窗时拼装 voltageWindow）；
 *   无设定倍率时自动回退至实测电流 (mA/g) 锚点分桶，并记录在 fallbackIds。
 * - measured_ma_g：严格按实测比电流与容差锚点分桶。
 */
export function buildRateIndexByMode(
  rows: OverviewRow[],
  mode: RateBucketMode = "planned_c",
  tolerancePct = 5,
): {
  index: Map<number, string>;
  fallbackIds: Set<number>;
  multiWindow: boolean;
  windowsByFileId: Map<number, string>;
} {
  const fallbackIndex = buildRateIndex(rows, tolerancePct);
  const windowsByFileId = new Map<number, string>();
  const fallbackIds = new Set<number>();

  if (mode === "measured_ma_g") {
    for (const row of rows) {
      if (isCexSummary(row) && row.summary.voltageWindow) {
        windowsByFileId.set(row.fileId, row.summary.voltageWindow.trim());
      }
    }
    return { index: fallbackIndex, fallbackIds, multiWindow: false, windowsByFileId };
  }

  const distinctWindows = new Set<string>();
  const plannedById = new Map<number, { rateLabel: string; voltageWindow: string }>();
  for (const row of rows) {
    if (!isCexSummary(row)) continue;
    const vw = (row.summary.voltageWindow ?? "").trim();
    if (vw) {
      windowsByFileId.set(row.fileId, vw);
      distinctWindows.add(vw);
    }
    const rl = normalizePlannedRateLabel(row.summary);
    if (rl) plannedById.set(row.fileId, { rateLabel: rl, voltageWindow: vw });
  }

  const multiWindow = distinctWindows.size > 1;
  const index = new Map<number, string>();
  for (const row of rows) {
    if (!isCexSummary(row)) continue;
    const planned = plannedById.get(row.fileId);
    if (planned) {
      const label = multiWindow && planned.voltageWindow
        ? `${planned.rateLabel} · ${planned.voltageWindow}`
        : planned.rateLabel;
      index.set(row.fileId, label);
    } else {
      const fb = fallbackIndex.get(row.fileId) ?? rateLabel(null);
      index.set(row.fileId, fb);
      fallbackIds.add(row.fileId);
    }
  }
  return { index, fallbackIds, multiWindow, windowsByFileId };
}

export function rateCounts(rows: OverviewRow[], index: ReadonlyMap<number, string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = index.get(row.fileId);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function filterByRate(rows: OverviewRow[], index: ReadonlyMap<number, string>, key: string) {
  return key ? rows.filter((row) => index.get(row.fileId) === key) : rows;
}

export function overviewDetailPath(row: OverviewRow, target: Element): string | null {
  if (row.state !== "ok" || !row.summary || target.closest("button,input,select,textarea,a,[role=dialog],[contenteditable]")) return null;
  return row.path;
}

export function centerOverviewRow(container: HTMLElement, row: HTMLElement) {
  const header = container.querySelector("thead")?.getBoundingClientRect().height ?? 0;
  const rect = row.getBoundingClientRect();
  const before = container.querySelector<HTMLElement>("[data-pad=before]");
  const after = container.querySelector<HTMLElement>("[data-pad=after]");
  const previous = before?.offsetHeight ?? 0;
  const center = container.scrollTop + rect.top - container.getBoundingClientRect().top + rect.height / 2;
  const target = center - (container.clientHeight + header) / 2;
  // Supply just enough scroll range to center even the first/last row of a short list.
  const above = Math.max(0, previous - target);
  const bottom = row.closest("tbody")?.getBoundingClientRect().bottom ?? rect.bottom;
  const below = Math.max(0, (container.clientHeight - header - rect.height) / 2
    - (bottom - rect.bottom - (after?.offsetHeight ?? 0)));
  if (before) before.style.height = `${above}px`;
  if (after) after.style.height = `${below}px`;
  container.scrollTo({ top: Math.max(0, target + above - previous), behavior: "smooth" });
}

function isEmptySortValue(value: CellScalar | undefined): boolean {
  if (value == null || value === "") return true;
  if (typeof value === "number" && !Number.isFinite(value)) return true;
  return false;
}

/** 稳定排序比较器：空值永远置底，不受升序/降序影响。 */
export function compareNullable(
  a: CellScalar | undefined,
  b: CellScalar | undefined,
  direction: SortDirection,
): number {
  const aEmpty = isEmptySortValue(a);
  const bEmpty = isEmptySortValue(b);
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;
  const sign = direction === "asc" ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") return (a - b) * sign;
  if (typeof a === "boolean" && typeof b === "boolean") return (Number(a) - Number(b)) * sign;
  return String(a).localeCompare(String(b), "zh-CN", { numeric: true }) * sign;
}

export function sortOverviewRows(
  rows: OverviewRow[],
  sort: SortSpec | null,
  getValue: (row: OverviewRow, columnId: string) => CellScalar | undefined,
): OverviewRow[] {
  if (!sort) return rows;
  return rows
    .map((row, index) => ({ row, index, value: getValue(row, sort.columnId) }))
    .sort((left, right) => {
      const cmp = compareNullable(left.value, right.value, sort.direction);
      return cmp !== 0 ? cmp : left.index - right.index;
    })
    .map((item) => item.row);
}

export interface FolderGroup {
  key: string;
  label: string;
  rows: OverviewRow[];
}

export function groupOverviewRowsByFolder(rows: OverviewRow[]): FolderGroup[] {
  const groups = new Map<string, FolderGroup>();
  for (const row of rows) {
    const key = row.folderPath || "__ROOT__";
    let group = groups.get(key);
    if (!group) {
      group = { key, label: row.folderPath || "根目录", rows: [] };
      groups.set(key, group);
    }
    group.rows.push(row);
  }
  return [...groups.values()];
}

/** 图表数据集合：默认绘当前可见成功行；若可见行中有勾选，则仅绘已勾选的可见成功行。 */
export function chartRowsForPlot(visibleRows: OverviewRow[], selectedIds: ReadonlySet<number>, range: ChartRangeMode = "auto"): OverviewRow[] {
  const okRows = visibleRows.filter((row) => row.state === "ok" && row.summary != null);
  const picked = okRows.filter((row) => selectedIds.has(row.fileId));
  if (range === "selected") return picked;
  return range === "auto" && picked.length > 0 ? picked : okRows;
}

export function validateBatchSize(count: number, maxSessions: number): { ok: true } | { ok: false; message: string } {
  if (count <= 0) return { ok: false, message: "请先勾选至少一个文件" };
  if (count > maxSessions) {
    return {
      ok: false,
      message: `所选数量（${count}）超过同时打开的会话上限（${maxSessions} 个），请缩小勾选范围`,
    };
  }
  return { ok: true };
}

export function buildExportPayload(
  rows: OverviewRow[],
  columns: { id: string; header: string }[],
  getValue: (row: OverviewRow, columnId: string) => CellScalar | undefined,
): { columns: string[]; rows: CellScalar[][] } {
  const includeCutoff = rows.some((r) => isCexSummary(r) && r.summary.cutoffCycle != null);
  const headers = columns.map((col) => col.header);
  if (includeCutoff) headers.push(t.ecOverview.cutoffStatus);
  return {
    columns: headers,
    rows: rows.map((row) => {
      const values = columns.map((col) => {
        const val = getValue(row, col.id);
        if (val == null) return null;
        if (typeof val === "number" && !Number.isFinite(val)) return null;
        return val;
      });
      if (includeCutoff) {
        values.push(isCexSummary(row) && row.summary.cutoffCycle != null
          ? row.summary.cutoffNote ?? t.ecOverview.cutoffOk(row.summary.cutoffCycle) : null);
      }
      return values;
    }),
  };
}

export function rowCountByKind(rows: OverviewRow[]): Record<OverviewKind, number> {
  const counts: Record<OverviewKind, number> = { cex: 0, CV: 0, EIS: 0 };
  for (const row of rows) counts[row.kind] += 1;
  return counts;
}

const HTML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** 对 ECharts HTML tooltip 中的动态文本做转义，避免文件名含特殊字符触发 HTML 注入或破坏渲染。 */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

export const CHART_DATAZOOM_THRESHOLD = 12;
export const CHART_DEFAULT_WINDOW = 14;

export type ChartSortMode = "desc" | "asc" | "table";
export type ChartRangeMode = "auto" | "all" | "top15" | "selected";

export const COLLAPSED_CHART_HEIGHT = 32;

/** 收起时只留入口条，保留最近的展开比例；整个工作区隐藏时忽略零尺寸。 */
export function chartSplitState(previous: { collapsed: boolean; percentage: number }, size: { asPercentage: number; inPixels: number }) {
  if (size.inPixels <= 0 || !Number.isFinite(size.asPercentage)) return previous;
  if (size.inPixels <= COLLAPSED_CHART_HEIGHT + 1) return { ...previous, collapsed: true };
  return { collapsed: false, percentage: size.asPercentage };
}

/** 传入扣除坐标轴与图例后的净高度。极矮窗口也不能硬塞四行。 */
export function horizontalVisibleCount(plotHeight: number) {
  return Math.max(1, Math.floor(plotHeight / 28));
}

/** 从末级起逐级消歧，ECharts 的 series.name 保留完整路径用于交互和提示。 */
export function shortLegendNames(keys: string[]) {
  const paths = new Map([...new Set(keys)].map(key => [key, key.split(/[\\/]/).filter(Boolean)]));
  const counts = new Map<string, number>();
  for (const parts of paths.values()) {
    for (let i = 0; i < parts.length; i++) {
      const suffix = parts.slice(i).join("/");
      counts.set(suffix, (counts.get(suffix) ?? 0) + 1);
    }
  }
  const labels = new Map<string, string>();
  for (const [key, parts] of paths) {
    let i = parts.length - 1;
    while (i > 0 && counts.get(parts.slice(i).join("/")) !== 1) i--;
    labels.set(key, parts.slice(i).join("/") || key);
  }
  return labels;
}

/** 图表轴标签截断：横向图优先中间截断保留首尾辨识度，纵向图默认尾部截断。 */
export function truncateSampleLabel(name: string, maxLen = 18, mode: "middle" | "end" = "end"): string {
  if (name.length <= maxLen) return name;
  if (maxLen <= 1) return "…";
  if (mode === "middle" && maxLen >= 10) {
    const tailLen = Math.max(4, Math.floor((maxLen - 1) * 0.36));
    const headLen = Math.max(3, maxLen - 1 - tailLen);
    return `${name.slice(0, headLen)}…${name.slice(name.length - tailLen)}`;
  }
  return `${name.slice(0, maxLen - 1)}…`;
}

export function chartFolderKey(folderPath: string): string {
  return folderPath ? folderPath : "(根目录)";
}

/** 按子文件夹路径稳定映射调色板颜色（不受排序顺序影响）。 */
export function buildFolderColorMap(rows: OverviewRow[], palette: readonly string[]): Map<string, string> {
  const keys = [...new Set(rows.map((row) => chartFolderKey(row.folderPath)))].sort((a, b) => {
    if (a === "(根目录)" && b !== "(根目录)") return -1;
    if (b === "(根目录)" && a !== "(根目录)") return 1;
    return a.localeCompare(b, "zh-CN", { numeric: true });
  });
  const map = new Map<string, string>();
  keys.forEach((key, idx) => {
    map.set(key, palette[idx % palette.length] ?? "#2563eb");
  });
  return map;
}

export interface ChartPoint {
  row: OverviewRow;
  value: number;
  folderKey: string;
}

type ChartOrder = { sortMode: ChartSortMode; rangeMode: ChartRangeMode };

/** 先跨目录按原值取最高 15 个，再按展示顺序排列。稳定排序保证边界同分按表格顺序入榜。 */
function rankChartPoints<T extends ChartPoint>(valid: T[], { sortMode, rangeMode }: ChartOrder) {
  let points = valid;
  if (rangeMode === "top15") {
    const top = [...valid].sort((a, b) => b.value - a.value).slice(0, 15);
    if (sortMode === "table") {
      const picked = new Set(top);
      points = valid.filter(p => picked.has(p));
    } else points = top;
  }
  if (sortMode === "desc" && rangeMode !== "top15") points.sort((a, b) => b.value - a.value);
  if (sortMode === "asc") points.sort((a, b) => a.value - b.value);
  return { points, totalValid: valid.length };
}

type MetricReader = (row: OverviewRow) => CellScalar | undefined;

export function prepareChartPoints(rows: OverviewRow[], getValue: MetricReader, opts: ChartOrder) {
  const valid: ChartPoint[] = [];
  for (const row of rows) {
    const value = getValue(row);
    if (typeof value === "number" && Number.isFinite(value)) {
      valid.push({ row, value, folderKey: chartFolderKey(row.folderPath) });
    }
  }
  return rankChartPoints(valid, opts);
}

export type ScatterAxis = "x" | "y";

/** 自动模式跟随选中的主指标，即使它被移到另一根轴上。两轴都不匹配时按 X。 */
export function scatterRankAxis(x: string, y: string, preferredMetric: string | null): ScatterAxis {
  return preferredMetric === y && preferredMetric !== x ? "y" : "x";
}

/**
 * 更新散点图坐标轴状态：
 * - 未手动锁定排名轴时，切换 X 轴同步更新主指标，避免被此前柱图或旧操作留下的 Y 指标静默劫持。
 * - 切换 Y 轴保留当前主指标（通常是 X），方便对比同一批高 X 样品的不同 Y 表现。
 * - 手动锁定 X/Y 排名轴后，切换指标始终尊重用户的锁定选择。
 */
export function updateScatterAxisState(
  prev: { xMetric: string; yMetric: string; preferredMetric: string | null; pinnedAxis: ScatterAxis | null },
  changed: ScatterAxis,
  id: string,
) {
  if (changed === "x") {
    return { ...prev, xMetric: id, preferredMetric: prev.pinnedAxis ? prev.preferredMetric : id };
  }
  return { ...prev, yMetric: id };
}

export interface ScatterPoint extends ChartPoint {
  xy: [number, number];
}

export interface SkippedScatterSample {
  fileId: number;
  fileName: string;
  value: number;
}

/** 排名轴有效但另一轴缺失的样品单列计数；Top 15 模式下额外记录原在前 15 却因另一轴缺失被跳过的样品。 */
export function prepareScatterPoints(
  rows: OverviewRow[], getX: MetricReader, getY: MetricReader, axis: ScatterAxis, opts: ChartOrder,
) {
  const valid: ScatterPoint[] = [];
  const allWithRank: { fileId: number; fileName: string; value: number; hasOther: boolean }[] = [];
  let missingRank = 0;
  let missingOther = 0;
  for (const row of rows) {
    const x = getX(row);
    const y = getY(row);
    const xOk = typeof x === "number" && Number.isFinite(x);
    const yOk = typeof y === "number" && Number.isFinite(y);
    const rankOk = axis === "x" ? xOk : yOk;
    if (!xOk || !yOk) {
      if (rankOk) {
        missingOther++;
        allWithRank.push({ fileId: row.fileId, fileName: row.fileName, value: (axis === "x" ? x : y) as number, hasOther: false });
      } else {
        missingRank++;
      }
      continue;
    }
    const rankVal = axis === "x" ? x : y;
    allWithRank.push({ fileId: row.fileId, fileName: row.fileName, value: rankVal, hasOther: true });
    valid.push({ row, value: rankVal, xy: [x, y], folderKey: chartFolderKey(row.folderPath) });
  }
  const ranked = rankChartPoints(valid, opts);
  const skippedTop: SkippedScatterSample[] = opts.rangeMode === "top15"
    ? [...allWithRank].sort((a, b) => b.value - a.value).slice(0, 15)
        .filter((item) => !item.hasOther)
        .map(({ fileId, fileName, value }) => ({ fileId, fileName, value }))
    : [];
  const skippedTopCount = skippedTop.length;
  const skippedTopMax = skippedTop.length ? skippedTop[0].value : null;
  const locations = new Map<string, ScatterPoint[]>();
  for (const point of ranked.points) {
    const key = point.xy.join(",");
    const group = locations.get(key);
    if (group) group.push(point);
    else locations.set(key, [point]);
  }
  return { ...ranked, missingRank, missingOther, skippedTop, skippedTopCount, skippedTopMax, locations };
}

/** 图例和滚动位置只属于当前榜单。相同长度的两份榜单也可能完全不同。 */
export function chartViewKey(points: ChartPoint[], view: {
  kind: OverviewKind; mode: keyof typeof t.ecOverview.chartModes; metrics: string[];
  sortMode: ChartSortMode; rangeMode: ChartRangeMode; legendEnabled: boolean;
}) {
  return JSON.stringify([view, points.map(p => p.row.fileId)]);
}

/** 柱图类目与 series 使用相同顺序，横图第 0 项在顶部。缩放后标签按文件 ID 查找。 */
export function barCategories(points: ChartPoint[], horizontal: boolean) {
  const data = points.map(p => String(p.row.fileId));
  const labels = points.map(({ row }) => horizontal
    ? truncateSampleLabel(row.fileName, 22, "middle")
    : truncateSampleLabel(row.fileName, 14, "end"));
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const label of labels) {
    if (seen.has(label)) repeated.add(label);
    seen.add(label);
  }
  const byId = new Map(data.map((id, i) => [id, repeated.has(labels[i]) ? `#${id} ${labels[i]}` : labels[i]]));
  return { data, inverse: horizontal, formatter: (id: string) => byId.get(id) ?? id };
}

export function computeDataZoomWindow(
  count: number,
  threshold = CHART_DATAZOOM_THRESHOLD,
  windowSize = CHART_DEFAULT_WINDOW,
): { enabled: boolean; startValue: number; endValue: number } {
  if (count <= threshold) {
    return { enabled: false, startValue: 0, endValue: Math.max(0, count - 1) };
  }
  return { enabled: true, startValue: 0, endValue: Math.min(count - 1, Math.max(0, windowSize - 1)) };
}

export function chartCycleNote(row: OverviewRow): string {
  if (!isCexSummary(row)) return "";
  const { baseCycle, endCycle, cutoffNote } = row.summary;
  const range = baseCycle && endCycle ? `<br/>C${baseCycle} → C${endCycle}` : "";
  return range + (cutoffNote ? `<br/>⚠ ${escapeHtml(cutoffNote)}` : "");
}

export function formatBarTooltip(label: string, metricHeader: string, value: number, folder?: string): string {
  const lines = [escapeHtml(label)];
  if (folder) {
    lines.push(`目录：${escapeHtml(folder)}`);
  }
  lines.push(`${escapeHtml(metricHeader)}：<b>${escapeHtml(formatCompactNum(value, 5))}</b>`);
  return lines.join("<br/>");
}

export function formatScatterTooltip(
  label: string,
  xHeader: string,
  xValue: number,
  yHeader: string,
  yValue: number,
  folder?: string,
): string {
  const lines = [escapeHtml(label)];
  if (folder) {
    lines.push(`目录：${escapeHtml(folder)}`);
  }
  lines.push(`${escapeHtml(xHeader)}：<b>${escapeHtml(formatCompactNum(xValue, 5))}</b>`);
  lines.push(`${escapeHtml(yHeader)}：<b>${escapeHtml(formatCompactNum(yValue, 5))}</b>`);
  return lines.join("<br/>");
}

export const SCATTER_HOVER_OVERLAY_ID = "hover-overlay";

export interface BarHighlightLocation {
  seriesIndex: number;
  dataIndex: number;
}

/** 预构建 fileId → ECharts (seriesIndex, dataIndex) 映射，供 hover 时 O(1) dispatchAction 高亮。 */
export function buildBarHighlightIndex(
  points: readonly ChartPoint[],
  folderKeys: readonly string[],
): Map<number, BarHighlightLocation> {
  const seriesByFolder = new Map<string, number>();
  folderKeys.forEach((key, idx) => seriesByFolder.set(key, idx));
  const index = new Map<number, BarHighlightLocation>();
  points.forEach((point, dataIndex) => {
    const seriesIndex = seriesByFolder.get(point.folderKey);
    if (seriesIndex != null) {
      index.set(point.row.fileId, { seriesIndex, dataIndex });
    }
  });
  return index;
}

/** 构建散点图独立的顶层高亮叠加 series（零动画、仅 0 或 1 个点）。 */
export function buildScatterHoverOverlaySeries(point?: Pick<ScatterPoint, "xy">) {
  return {
    id: SCATTER_HOVER_OVERLAY_ID,
    type: "scatter" as const,
    silent: true,
    animation: false,
    animationDurationUpdate: 0,
    clip: false,
    z: 10,
    tooltip: { show: false },
    data: point ? [{
      value: point.xy,
      symbolSize: 14,
      itemStyle: { color: "#ea580c", borderColor: "#fff", borderWidth: 2, opacity: 1 },
    }] : [],
  };
}

/** 将高频 hover 更新合并到每帧最多执行一次（requestAnimationFrame）。 */
export function createRafCoalescer<T>(
  apply: (value: T) => void,
  scheduleFrame: (cb: () => void) => number = (cb) => requestAnimationFrame(cb),
  cancelFrame: (id: number) => void = (id) => cancelAnimationFrame(id),
) {
  let frameId: number | null = null;
  let hasPending = false;
  let pendingValue: T;

  return {
    schedule(value: T) {
      pendingValue = value;
      hasPending = true;
      if (frameId != null) return;
      frameId = scheduleFrame(() => {
        frameId = null;
        if (!hasPending) return;
        hasPending = false;
        apply(pendingValue);
      });
    },
    cancel() {
      if (frameId != null) {
        cancelFrame(frameId);
        frameId = null;
      }
      hasPending = false;
    },
  };
}
