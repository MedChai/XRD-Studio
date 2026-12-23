/** 平行电池统计：按「总样品库」方案/样品分组、原生计划 C 倍率分桶、同通道快照防双计、健康度分流与 3 Sheet 导出。 */

import type {
  HubLoadPayload,
  HubSample,
  HubScheme,
  HubSchemeSampleRef,
} from "../../../types/hub";
import {
  buildRateIndexByMode,
  isCexSummary,
  isClockSuspicious,
  resolveCellHealth,
  resolveProgramType,
  type CellHealthFlag,
  type CexOverviewSummary,
  type CellScalar,
  type HubSampleFilter,
  type HubSchemeFilter,
  type OverviewOptions,
  type OverviewRow,
  type ProgramTypeFilter,
  type RateBucketMode,
} from "./model";

// ============================================================
// §1 共享契约类型
// ============================================================

export type AnnotationMatchSource = "digest" | "history" | "rel_path";

export type ReplicateViewMode = "cell" | "replicate";

export interface ExcludeHistoryEntry {
  action: "exclude" | "restore";
  reason: string;
  at: string; // ISO-8601 UTC
}

export interface CellAnnotation {
  digest: string;
  starred: boolean;
  starredAt: string | null;
  excluded: boolean;
  excludeReason: string;
  excludedAt: string | null;
  restoredAt: string | null;
  excludeHistory: ExcludeHistoryEntry[];
  note: string;
  canonicalRelPath: string | null;
  lastRootKey?: string;
  lastRelPath: string;
  lastFileName: string;
  lastKind?: "cex" | "CV" | "EIS";
  updatedAt: string;
}

/** 结合三级匹配链与指纹映射判断任意类型行（cex / CV / EIS）是否已移入剔除站。 */
export function resolveRowAnnotation(
  row: Pick<OverviewRow, "fileId" | "digest">,
  meta: Pick<ReplicateMetaPayload, "resolvedByFileId" | "annotationsByDigest"> | null | undefined,
): CellAnnotation | null {
  if (!meta) return null;
  const resolved = meta.resolvedByFileId?.[row.fileId];
  if (resolved) {
    if (resolved.annotation) return resolved.annotation;
    if (resolved.matchedDigest && meta.annotationsByDigest?.[resolved.matchedDigest]) {
      return meta.annotationsByDigest[resolved.matchedDigest];
    }
  }
  if (row.digest && meta.annotationsByDigest?.[row.digest]) {
    return meta.annotationsByDigest[row.digest];
  }
  return null;
}

export function isRowExcluded(
  row: Pick<OverviewRow, "fileId" | "digest">,
  meta: Pick<ReplicateMetaPayload, "resolvedByFileId" | "annotationsByDigest"> | null | undefined,
): boolean {
  return resolveRowAnnotation(row, meta)?.excluded === true;
}

/** 推断剔除记录的文件类型（优先 `lastKind`，其次匹配当前行，再按文件名/路径后缀兜底）。 */
export function inferAnnotationKind(
  ann: Pick<CellAnnotation, "lastKind" | "lastFileName" | "lastRelPath" | "digest">,
  rowByDigest?: ReadonlyMap<string, Pick<OverviewRow, "kind">>,
): "cex" | "CV" | "EIS" {
  if (ann.lastKind === "cex" || ann.lastKind === "CV" || ann.lastKind === "EIS") {
    return ann.lastKind;
  }
  const matched = rowByDigest?.get(ann.digest);
  if (matched) return matched.kind;
  const text = `${ann.lastFileName ?? ""} ${ann.lastRelPath ?? ""}`.toLowerCase();
  if (text.includes(".cex")) return "cex";
  if (/\beis\b|\bimp\b|阻抗/.test(text)) return "EIS";
  if (/\bcv\b|伏安/.test(text)) return "CV";
  return "cex";
}

/** 经后端三级匹配链解析后，直接按 fileId 索引的命中结果 */
export interface ResolvedCellMeta {
  historyDigests?: string[];
  fileId: number;
  digest: string;
  matchedDigest: string;
  matchSource: AnnotationMatchSource;
  annotation: CellAnnotation | null;
  customGroupId: number | null;
}

export interface CustomReplicateGroup {
  id: number;
  uuid: string;
  originRootKey: string;
  name: string;
  color: string | null;
  note: string;
  sortOrder: number;
  memberDigests: string[];
  createdAt: string;
  updatedAt: string;
}

export interface GroupPref {
  groupKey: string; // "hub:<sampleId>" | "folder:<norm>" | "custom:<id>"
  repDigest: string | null;
  note: string;
  updatedAt: string;
}

export interface ReplicateMetaPayload {
  rootId: number | null;
  rootKey: string;
  annotationsByDigest: Record<string, CellAnnotation>;
  resolvedByFileId: Record<number, ResolvedCellMeta>;
  groups: CustomReplicateGroup[];
  groupPrefs: Record<string, GroupPref>;
}

/** 从总样品库传入性能总览的轻量分组上下文 */
export interface ReplicateHubContext {
  schemes: readonly HubScheme[];
  samples: readonly HubSample[];
  refs: readonly HubSchemeSampleRef[];
  resolvedEcByFileId: HubLoadPayload["resolvedEcByFileId"];
}

export interface ReplicateExportSheet {
  columns: string[];
  rows: CellScalar[][];
}

export interface ReplicateExportResult {
  path: string;
  extraPaths: string[];
  summaryRows: number;
  detailRows: number;
}

export interface ReplicateAnnotateItemInput {
  digest: string;
  inheritFromDigest?: string;
  relativePath?: string;
  fileName?: string;
  size?: number | null;
  mtimeNs?: number | null;
  starred?: boolean;
  excluded?: boolean;
  excludeReason?: string;
  note?: string;
  canonicalRelPath?: string | null;
}

export const EXCLUDE_QUICK_REASONS = [
  "漏液/干涸",
  "短路/过充",
  "接触不良",
  "活性物质异常",
  "活化失败",
  "误装/污染",
] as const;

export const CORE_REP_METRICS = [
  "firstSqDischarge",
  "endSqDischarge",
  "retention",
] as const;

export type ReplicateMetricKey =
  | "firstSqDischarge"
  | "ice"
  | "baseSqDischarge"
  | "endSqDischarge"
  | "retention"
  | "meanEfficiency"
  | "voltageDecayMv"
  | "lastV50"
  | "endQDischarge"
  | "lastMeanDischargeVoltage";

export const REPLICATE_TABLE_METRICS: {
  key: ReplicateMetricKey;
  label: string;
  shortLabel: string;
  unit: string;
  digits: number;
  sdDigits: number;
  isEndpoint: boolean;
}[] = [
  { key: "firstSqDischarge", label: "首放比容量", shortLabel: "首放比容量", unit: "mAh/g", digits: 1, sdDigits: 1, isEndpoint: false },
  { key: "ice", label: "首效 ICE", shortLabel: "首效 ICE", unit: "%", digits: 2, sdDigits: 2, isEndpoint: false },
  { key: "endSqDischarge", label: "末圈比容量", shortLabel: "末圈比容量", unit: "mAh/g", digits: 1, sdDigits: 1, isEndpoint: true },
  { key: "retention", label: "保持率", shortLabel: "保持率", unit: "%", digits: 2, sdDigits: 2, isEndpoint: true },
  { key: "meanEfficiency", label: "平均 CE", shortLabel: "平均 CE", unit: "%", digits: 2, sdDigits: 2, isEndpoint: true },
  { key: "voltageDecayMv", label: "电压衰减", shortLabel: "电压衰减", unit: "mV", digits: 1, sdDigits: 1, isEndpoint: true },
  { key: "lastV50", label: "末圈 V50", shortLabel: "V50", unit: "V", digits: 3, sdDigits: 3, isEndpoint: true },
];

export const ENDPOINT_METRIC_KEYS: ReadonlySet<string> = new Set([
  "endSqDischarge",
  "endQDischarge",
  "retention",
  "meanEfficiency",
  "lastV50",
  "voltageDecayMv",
  "lastMeanDischargeVoltage",
]);

export function emptyReplicateMeta(): ReplicateMetaPayload {
  return {
    rootId: null,
    rootKey: "",
    annotationsByDigest: {},
    resolvedByFileId: {},
    groups: [],
    groupPrefs: {},
  };
}

// ============================================================
// §2 路径规范化与键构造
// ============================================================

export function normalizeRelKey(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
}

export function folderGroupKey(folderPath: string): string {
  const norm = normalizeRelKey(folderPath);
  return norm ? `folder:${norm}` : "folder:__ROOT__";
}

export function customGroupKey(id: number): string {
  return `custom:${id}`;
}

export function hubGroupKey(sampleId: number): string {
  return `hub:${sampleId}`;
}

export type ReplicateGroupSource = "hub" | "unlinked";

export type ReplicateMemberStatus =
  | "valid"
  | "valid_excluded"
  | "excluded"
  | "duplicate"
  | "snapshot_dup"
  | "no_discharge"
  | "ignored"
  | "unlinked"
  | "isolated_program"
  | "filtered_rate"
  | "parse_error"
  | "loading";

export type ReplicateRepSource = "manual_group" | "manual_star" | "auto" | "none";

export interface MetricStats {
  n: number;
  mean: number | null;
  sd: number | null; // strictly null when n < 2 (sample SD, ddof = 1)
  median: number | null;
  min: number | null;
  max: number | null;
  cvPct: number | null;
}

export interface ReplicateMemberInfo {
  row: OverviewRow;
  digest: string;
  matchedDigest: string;
  matchSource: AnnotationMatchSource;
  annotation: CellAnnotation | null;
  hubSampleId: number | null;
  hubSchemeId: number | null;
  hubSchemeName: string;
  isRefSample: boolean;
  refLabel: string;
  ignored: boolean;
  groupKey: string;
  groupName: string;
  groupSource: ReplicateGroupSource;
  rateBucket: string;
  rateFallback: boolean;
  voltageWindow: string;
  measuredVoltageWindow: string;
  programType: Exclude<ProgramTypeFilter, "all">;
  healthFlag: CellHealthFlag;
  healthReasons: string[];
  clockSuspicious: boolean;
  status: ReplicateMemberStatus;
  isCanonical: boolean;
  canonicalFileId: number;
  canonicalRelPath: string;
  duplicateElsewhere: boolean;
  snapshotGroupKey: string | null;
  snapshotRole: "keeper" | "duplicate" | null;
  snapshotKeeperFileId: number | null;
  snapshotKeeperName: string;
  snapshotReasons: string[];
  unreachedCutoff: boolean;
  includedInDenominator: boolean;
  excludedFromDenomReason: string;
  distanceToMedian: number | null;
  isRep: boolean;
  repSource: ReplicateRepSource;
}

export interface ReplicateBucket {
  bucketId: string; // groupKey + "::" + rateBucket
  groupKey: string;
  groupName: string;
  groupSource: ReplicateGroupSource;
  hubSampleId: number | null;
  hubSchemeId: number | null;
  hubSchemeName: string;
  formula: string;
  processNote: string;
  isRefSample: boolean;
  refLabel: string;
  color: string;
  groupNote: string;
  rateBucket: string;
  voltageWindow: string;
  rateFallbackCount: number;
  members: ReplicateMemberInfo[];
  /** 主样本数（valid + valid_excluded；未开对照时仅 valid，且必 > 0） */
  n: number;
  /** 未剔除有效数 */
  validCount: number;
  /** 已剔除数 */
  excludedCount: number;
  /** 本样品组内已剔除的 fileId 与指纹列表（便于点击「剔 Y」跳转到剔除站定位） */
  excludedFileIds: number[];
  excludedDigests: string[];
  /** 同 SHA-256 重复副本数 */
  duplicateCount: number;
  /** 同通道同启动时间旧快照副本数 */
  snapshotDupCount: number;
  /** 未放电隔离数 */
  noDischargeCount: number;
  /** 疑似废电池数（未剔除+已剔除） */
  deadCount: number;
  /** 启用截止圈时，未达截止圈的活跃电池数 */
  unreachedCutoffCount: number;
  /** 非循环隔离数及分项 */
  isolatedCount: number;
  isolatedCounts: Record<string, number>;
  /** 解析报错数 */
  parseErrorCount: number;
  /** 加载中/待解析数 */
  loadingCount: number;
  /** 跨组重复出现的指纹数量 */
  crossGroupDupCount: number;
  stats: Record<ReplicateMetricKey, MetricStats>;
  rep: ReplicateMemberInfo | null;
  repSource: ReplicateRepSource;
  repReason: string;
  repDistance: number | null;
  repSkippedMetrics: string[];
  repFallbackWarning: string | null;
  manualRepDigest: string | null;
}

export interface NonCyclingSampleSummary {
  sampleId: number;
  groupKey: string;
  sampleName: string;
  schemeName: string;
  formula: string;
  processNote: string;
  isRefSample: boolean;
  refLabel: string;
  color: string;
  programCounts: Record<string, number>;
  members: ReplicateMemberInfo[];
}

export interface ReplicateStatsResult {
  buckets: ReplicateBucket[];
  /** 仅含全剔除倍率桶的成员记录（不进主列表/不塞回活跃桶，仅用于 3-Sheet 明细导出保持可追溯） */
  excludedOnlyMembers: { bucket: ReplicateBucket; member: ReplicateMemberInfo }[];
  byFileId: Map<number, ReplicateMemberInfo>;
  byBucketId: Map<string, ReplicateBucket>;
  rateIndex: Map<number, string>;
  rateFallbackIds: Set<number>;
  rateBucketMode: RateBucketMode;
  nonCyclingSamples: NonCyclingSampleSummary[];
  unlinkedMembers: ReplicateMemberInfo[];
  unlinkedCount: number;
  ignoredCount: number;
  totalExcluded: number;
  totalDuplicates: number;
  totalSnapshotDups: number;
  totalNoDischarge: number;
  totalDead: number;
  totalIsolated: number;
  totalUnreachedCutoff: number;
}

export interface ReplicateComputeContext {
  options: Pick<OverviewOptions, "cutoffCycle" | "excludeLastCycle" | "baseCycle" | "rateTolerancePct" | "ref1cMaG">;
  hubContext?: ReplicateHubContext | null;
  hubSchemeFilter?: HubSchemeFilter;
  hubSampleFilter?: HubSampleFilter;
  rateBucketMode?: RateBucketMode;
  collapseSnapshotDups?: boolean;
  rateIndex?: ReadonlyMap<number, string>;
  rateFallbackIds?: ReadonlySet<number>;
  tableRate?: string;
  programTypeFilter?: ProgramTypeFilter;
  isolateProgramInReplicate?: boolean;
  splitByRate?: boolean;
  includeExcluded?: boolean;
  palette?: readonly string[];
}

const DEFAULT_PALETTE = [
  "#e8833a", "#3aa76d", "#a855c7", "#c74b6a", "#4a90d9", "#8a8f3a",
];

const METRIC_EXTRACTORS: Record<ReplicateMetricKey, (s: CexOverviewSummary) => number | null | undefined> = {
  firstSqDischarge: (s) => s.firstSqDischarge,
  ice: (s) => s.ice,
  baseSqDischarge: (s) => s.baseSqDischarge,
  endSqDischarge: (s) => s.endSqDischarge,
  retention: (s) => s.retention,
  meanEfficiency: (s) => s.meanEfficiency,
  voltageDecayMv: (s) => s.voltageDecayMv,
  lastV50: (s) => s.lastV50,
  endQDischarge: (s) => s.endQDischarge,
  lastMeanDischargeVoltage: (s) => s.lastMeanDischargeVoltage,
};

const HEALTH_RANK: Record<CellHealthFlag, number> = {
  ok: 4,
  warning: 3,
  dead: 2,
  no_discharge: 1,
};

export function readCexMetric(row: OverviewRow, key: string): number | null {
  if (!isCexSummary(row)) return null;
  const getter = (METRIC_EXTRACTORS as Record<string, ((s: CexOverviewSummary) => number | null | undefined) | undefined>)[key];
  const raw = getter
    ? getter(row.summary)
    : (row.summary as unknown as Record<string, unknown>)[key];
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

/** 严格样本统计：sd 使用 ddof = 1，n < 2 时 sd 必为 null。 */
export function computeMetricStats(rawValues: readonly (number | null | undefined)[]): MetricStats {
  const vals = rawValues.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const n = vals.length;
  if (n === 0) {
    return { n: 0, mean: null, sd: null, median: null, min: null, max: null, cvPct: null };
  }
  const sum = vals.reduce((acc, v) => acc + v, 0);
  const mean = sum / n;
  const sorted = [...vals].sort((a, b) => a - b);
  const min = sorted[0];
  const max = sorted[n - 1];
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  if (n < 2) {
    return { n, mean, sd: null, median, min, max, cvPct: null };
  }
  let sqSum = 0;
  for (const v of vals) {
    const d = v - mean;
    sqSum += d * d;
  }
  const sd = Math.sqrt(sqSum / (n - 1));
  const cvPct = Math.abs(mean) > 1e-12 ? (sd / Math.abs(mean)) * 100 : null;
  return { n, mean, sd, median, min, max, cvPct };
}

/** 格式化均值 ± SD；n < 2 或 sd == null 时绝不输出 ±0 / ±0.0。 */
export function formatMeanSd(stats: MetricStats | undefined, digits = 1, sdDigits = digits): string {
  if (!stats || stats.mean == null || !Number.isFinite(stats.mean)) return "—";
  const meanStr = stats.mean.toFixed(digits);
  if (stats.n < 2 || stats.sd == null || !Number.isFinite(stats.sd)) return meanStr;
  return `${meanStr} ± ${stats.sd.toFixed(sdDigits)}`;
}

export function isCutoffReachedForOptions(
  row: OverviewRow,
  cutoffCycle: number | null | undefined,
): boolean {
  if (cutoffCycle == null) return true;
  if (!isCexSummary(row)) return false;
  return row.summary.cutoffReached === true && row.summary.endCycle === cutoffCycle;
}

function selectCanonicalRow(
  copies: OverviewRow[],
  getAnnotation: (row: OverviewRow) => CellAnnotation | null,
): OverviewRow {
  if (copies.length === 1) return copies[0];
  for (const copy of copies) {
    const ann = getAnnotation(copy);
    if (ann?.canonicalRelPath) {
      const target = normalizeRelKey(ann.canonicalRelPath);
      const matched = copies.find((c) => normalizeRelKey(c.relativePath) === target);
      if (matched) return matched;
    }
  }
  const sorted = [...copies].sort((a, b) => {
    const lenDiff = a.fileName.length - b.fileName.length;
    if (lenDiff !== 0) return lenDiff;
    return a.relativePath.localeCompare(b.relativePath, "zh-CN");
  });
  return sorted[0];
}

function resolveMemberMeta(
  row: OverviewRow,
  meta: ReplicateMetaPayload | null | undefined,
): {
  digest: string;
  matchedDigest: string;
  matchSource: AnnotationMatchSource;
  annotation: CellAnnotation | null;
} {
  const digest = row.digest || "";
  const resolved = meta?.resolvedByFileId?.[row.fileId];
  if (resolved) {
    const ann = resolved.annotation ?? (resolved.matchedDigest ? meta?.annotationsByDigest?.[resolved.matchedDigest] ?? null : null);
    return {
      digest,
      matchedDigest: resolved.matchedDigest || digest,
      matchSource: resolved.matchSource || "digest",
      annotation: ann,
    };
  }
  const ann = digest ? meta?.annotationsByDigest?.[digest] ?? null : null;
  return {
    digest,
    matchedDigest: digest,
    matchSource: "digest",
    annotation: ann,
  };
}

function normalizeChannel(raw: string | null | undefined): string {
  return (raw ?? "").trim().replace(/\s+/g, "").toLowerCase();
}

function normalizeStartTime(raw: string | null | undefined): string {
  const s = (raw ?? "").trim().replace("T", " ").replace(/\//g, "-");
  // 至少精确到分钟（YYYY-MM-DD HH:MM）
  return s.length >= 16 ? s : "";
}

function isSnapshotCompatible(a: ReplicateMemberInfo, b: ReplicateMemberInfo): boolean {
  if (a.programType !== b.programType) return false;
  const pa = isCexSummary(a.row) ? (a.row.summary.plannedSummary ?? "").trim() : "";
  const pb = isCexSummary(b.row) ? (b.row.summary.plannedSummary ?? "").trim() : "";
  if (!pa || !pb) return true;
  return pa === pb || pa.startsWith(pb) || pb.startsWith(pa);
}

/**
 * 同通道 + 同启动时间（非 SHA-256）重复快照检测：
 * 即使设备时钟停在 2012 年，同一次物理测试的快照也会写出完全相同的 (channel, startTime)。
 */
function markSnapshotDuplicates(candidates: ReplicateMemberInfo[]): void {
  const rawGroups = new Map<string, ReplicateMemberInfo[]>();
  for (const m of candidates) {
    if (!isCexSummary(m.row)) continue;
    const ch = normalizeChannel(m.row.summary.channel);
    const st = normalizeStartTime(m.row.summary.startTime);
    if (!ch || !st) continue;
    const key = `${ch}@${st}`;
    const list = rawGroups.get(key);
    if (list) list.push(m);
    else rawGroups.set(key, [m]);
  }

  for (const [key, group] of rawGroups.entries()) {
    if (group.length < 2) continue;
    // 在同 (channel, startTime) 内按程序兼容性再分簇，避免时钟归零撞车
    const subClusters: ReplicateMemberInfo[][] = [];
    for (const m of group) {
      const target = subClusters.find((cluster) => isSnapshotCompatible(cluster[0], m));
      if (target) target.push(m);
      else subClusters.push([m]);
    }
    for (const cluster of subClusters) {
      const distinctDigests = new Set(cluster.map((m) => m.digest || `file:${m.row.fileId}`));
      if (distinctDigests.size < 2) continue;
      const sorted = [...cluster].sort((a, b) => {
        const ha = HEALTH_RANK[a.healthFlag] ?? 0;
        const hb = HEALTH_RANK[b.healthFlag] ?? 0;
        if (ha !== hb) return hb - ha;
        const ca = isCexSummary(a.row) ? a.row.summary.totalCycles : 0;
        const cb = isCexSummary(b.row) ? b.row.summary.totalCycles : 0;
        if (ca !== cb) return cb - ca;
        if (a.row.mtimeNs !== b.row.mtimeNs) return b.row.mtimeNs - a.row.mtimeNs;
        const ea = /\.cex\.cex$|_edit/i.test(a.row.fileName) ? 1 : 0;
        const eb = /\.cex\.cex$|_edit/i.test(b.row.fileName) ? 1 : 0;
        if (ea !== eb) return ea - eb;
        const lenDiff = a.row.fileName.length - b.row.fileName.length;
        if (lenDiff !== 0) return lenDiff;
        return a.row.fileName.localeCompare(b.row.fileName, "zh-CN");
      });
      const keeper = sorted[0];
      const keeperMass = isCexSummary(keeper.row) ? keeper.row.summary.massMg : null;
      for (const m of sorted) {
        m.snapshotGroupKey = key;
        m.snapshotKeeperFileId = keeper.row.fileId;
        m.snapshotKeeperName = keeper.row.fileName;
        if (m === keeper) {
          m.snapshotRole = "keeper";
          m.snapshotReasons = ["同通道同启动时间，建议保留此主版本"];
        } else {
          m.snapshotRole = "duplicate";
          const reasons: string[] = [];
          const myMass = isCexSummary(m.row) ? m.row.summary.massMg : null;
          if (/\.cex\.cex$/i.test(m.row.fileName)) {
            reasons.push("同通道同启动时间 · 早期快照 (.cex.cex)");
          } else if (/_edit/i.test(m.row.fileName)) {
            reasons.push("同通道同启动时间 · 重编辑副本 (_Edit)");
          } else if (myMass != null && keeperMass != null && Math.abs(myMass - keeperMass) > 1e-4) {
            reasons.push(`同通道同启动时间 · 质量修正前副本 (${myMass.toFixed(2)}→${keeperMass.toFixed(2)} mg)`);
          } else {
            reasons.push("同通道同启动时间 · 旧快照副本");
          }
          m.snapshotReasons = reasons;
        }
      }
    }
  }
}

function selectRepresentative(
  candidates: ReplicateMemberInfo[],
  allBucketMembers: ReplicateMemberInfo[],
  manualRepDigest: string | null,
  allPreparedByDigest?: ReadonlyMap<string, { fileName: string; groupKey: string; groupName: string }>,
  currentGroupKey?: string,
): {
  rep: ReplicateMemberInfo | null;
  repSource: ReplicateRepSource;
  repReason: string;
  repDistance: number | null;
  repSkippedMetrics: string[];
  repFallbackWarning: string | null;
} {
  const skippedMetrics: string[] = [];
  const dimParams: { key: ReplicateMetricKey; median: number; sd: number }[] = [];

  for (const key of CORE_REP_METRICS) {
    const vals = candidates
      .map((m) => readCexMetric(m.row, key))
      .filter((v): v is number => v != null && Number.isFinite(v));
    const st = computeMetricStats(vals);
    if (st.n >= 2 && st.sd != null && st.sd > 1e-12 && st.median != null) {
      dimParams.push({ key, median: st.median, sd: st.sd });
    } else {
      skippedMetrics.push(key);
    }
  }

  for (const m of candidates) {
    let sqSum = 0;
    let used = 0;
    for (const dim of dimParams) {
      const val = readCexMetric(m.row, dim.key);
      if (val != null && Number.isFinite(val)) {
        const z = (val - dim.median) / dim.sd;
        sqSum += z * z;
        used += 1;
      }
    }
    m.distanceToMedian = used > 0 ? Math.sqrt(sqSum / used) : (dimParams.length === 0 ? 0 : null);
  }

  const ranked = [...candidates].sort((a, b) => {
    const missingA = dimParams.reduce((acc, d) => acc + (readCexMetric(a.row, d.key) == null ? 1 : 0), 0);
    const missingB = dimParams.reduce((acc, d) => acc + (readCexMetric(b.row, d.key) == null ? 1 : 0), 0);
    if (missingA !== missingB) return missingA - missingB;
    const distA = a.distanceToMedian ?? Number.POSITIVE_INFINITY;
    const distB = b.distanceToMedian ?? Number.POSITIVE_INFINITY;
    if (Math.abs(distA - distB) > 1e-12) return distA - distB;
    const cycA = isCexSummary(a.row) ? a.row.summary.totalCycles : 0;
    const cycB = isCexSummary(b.row) ? b.row.summary.totalCycles : 0;
    if (cycA !== cycB) return cycB - cycA;
    return a.row.fileName.localeCompare(b.row.fileName, "zh-CN");
  });

  const autoBest = ranked[0] ?? null;
  let autoReason = "无满足条件的有效候选电池";
  if (candidates.length === 1) {
    autoReason = "组内唯一有效电池";
  } else if (candidates.length === 2) {
    autoReason = "仅 2 颗有效电池，距中位数等距（按循环完整度/名称选取）";
  } else if (candidates.length > 2 && dimParams.length === 0) {
    autoReason = "各核心指标无离散差异（按循环完整度/名称选取）";
  } else if (autoBest && autoBest.distanceToMedian != null) {
    autoReason = `综合核心指标距组中位数最近（偏差=${autoBest.distanceToMedian.toFixed(3)}）`;
  }

  const manualGroupHit = manualRepDigest
    ? candidates.find((m) => m.digest === manualRepDigest || m.matchedDigest === manualRepDigest) ?? null
    : null;

  const starredCandidates = candidates
    .filter((m) => m.annotation?.starred === true)
    .sort((a, b) => {
      const tA = a.annotation?.starredAt ?? "";
      const tB = b.annotation?.starredAt ?? "";
      if (tA !== tB) return tB.localeCompare(tA);
      return a.row.fileName.localeCompare(b.row.fileName, "zh-CN");
    });
  const manualStarHit = starredCandidates[0] ?? null;

  let rep: ReplicateMemberInfo | null = null;
  let repSource: ReplicateRepSource = "none";
  let repReason = autoReason;
  let repFallbackWarning: string | null = null;

  if (manualGroupHit) {
    rep = manualGroupHit;
    repSource = "manual_group";
    repReason = "组内手动指定代表电池";
  } else if (manualStarHit) {
    rep = manualStarHit;
    repSource = "manual_star";
    repReason = "手动星标代表电池";
  } else if (autoBest) {
    rep = autoBest;
    repSource = "auto";
    repReason = autoReason;
  }

  if (manualRepDigest && !manualGroupHit) {
    const staleManual = allBucketMembers.find(
      (m) => m.isCanonical && (m.digest === manualRepDigest || m.matchedDigest === manualRepDigest),
    );
    if (staleManual) {
      const reasonTag = staleManual.annotation?.excluded
        ? "已剔除"
        : staleManual.status === "no_discharge"
          ? "未放电"
          : staleManual.status === "snapshot_dup"
            ? "旧快照副本"
            : staleManual.unreachedCutoff
              ? "未达截止圈"
              : staleManual.status === "parse_error"
                ? "解析报错"
                : staleManual.status === "isolated_program"
                  ? "已隔离程序"
                  : staleManual.status === "filtered_rate"
                    ? "非当前筛选倍率"
                    : "不在候选池";
      repFallbackWarning = `原手动代表样 ${staleManual.row.fileName}（${reasonTag}），${rep ? `已暂荐 ${rep.row.fileName}` : "暂无替代代表样"}`;
    } else {
      const moved = allPreparedByDigest?.get(manualRepDigest);
      if (moved && moved.groupKey !== currentGroupKey) {
        repFallbackWarning = `原手动代表样 ${moved.fileName}（已移至「${moved.groupName}」），${rep ? `已暂荐 ${rep.row.fileName}` : "暂无替代代表样"}`;
      } else {
        repFallbackWarning = `原手动代表样（${manualRepDigest.slice(0, 8)}…）已移出当前样品或不在当前筛选结果中，${rep ? `已暂荐 ${rep.row.fileName}` : "暂无替代代表样"}`;
      }
    }
  } else if (!manualGroupHit && !manualStarHit) {
    const staleStar = allBucketMembers.find(
      (m) => m.isCanonical && m.annotation?.starred === true,
    );
    if (staleStar) {
      const reasonTag = staleStar.annotation?.excluded
        ? "已剔除"
        : staleStar.status === "no_discharge"
          ? "未放电"
          : staleStar.status === "snapshot_dup"
            ? "旧快照副本"
            : staleStar.unreachedCutoff
              ? "未达截止圈"
              : staleStar.status === "parse_error"
                ? "解析报错"
                : staleStar.status === "filtered_rate"
                  ? "非当前筛选倍率"
                  : "不在候选池";
      repFallbackWarning = `原星标样 ${staleStar.row.fileName}（${reasonTag}），${rep ? `已暂荐 ${rep.row.fileName}` : "暂无替代代表样"}`;
    }
  }

  if (rep) {
    rep.isRep = true;
    rep.repSource = repSource;
  }

  return {
    rep,
    repSource,
    repReason,
    repDistance: rep?.distanceToMedian ?? null,
    repSkippedMetrics: skippedMetrics,
    repFallbackWarning,
  };
}

/** 平行电池统计纯函数引擎（Item 17：按总样品库分组 + 原生计划 C 倍率 + 快照防双计 + 无放电隔离 + 隐藏空桶）。 */
export function computeReplicateStats(
  rows: OverviewRow[],
  meta: ReplicateMetaPayload | null | undefined,
  ctx: ReplicateComputeContext,
): ReplicateStatsResult {
  const isolateProgram = ctx.isolateProgramInReplicate !== false;
  const splitByRate = ctx.splitByRate !== false;
  const collapseSnapshotDups = ctx.collapseSnapshotDups !== false;
  const programTypeFilter = ctx.programTypeFilter ?? "all";
  const tableRate = ctx.tableRate ?? "";
  const cutoffCycle = ctx.options.cutoffCycle ?? null;
  const rateBucketMode: RateBucketMode = ctx.rateBucketMode ?? "planned_c";
  const hubSchemeFilter: HubSchemeFilter = ctx.hubSchemeFilter ?? "all";
  const hubSampleFilter: HubSampleFilter = ctx.hubSampleFilter ?? "all";
  const palette = ctx.palette ?? DEFAULT_PALETTE;
  const hub = ctx.hubContext;

  const schemeById = new Map<number, HubScheme>();
  const sampleById = new Map<number, HubSample>();
  for (const sc of hub?.schemes ?? []) schemeById.set(sc.id, sc);
  for (const sp of hub?.samples ?? []) sampleById.set(sp.id, sp);

  // 当前方案筛选下允许出现的自有样品 & 跨方案对照引用
  const refBySampleId = new Map<number, HubSchemeSampleRef>();
  const schemeAllowedSampleIds = new Set<number>();
  if (typeof hubSchemeFilter === "number") {
    for (const sp of hub?.samples ?? []) {
      if (sp.schemeId === hubSchemeFilter) schemeAllowedSampleIds.add(sp.id);
    }
    for (const r of hub?.refs ?? []) {
      if (r.schemeId === hubSchemeFilter && sampleById.has(r.sampleId)) {
        const sp = sampleById.get(r.sampleId)!;
        if (sp.schemeId !== hubSchemeFilter) {
          schemeAllowedSampleIds.add(r.sampleId);
          refBySampleId.set(r.sampleId, r);
        }
      }
    }
  }

  let rateIndex: Map<number, string>;
  let rateFallbackIds: Set<number>;
  if (ctx.rateIndex) {
    rateIndex = new Map(ctx.rateIndex);
    rateFallbackIds = new Set(ctx.rateFallbackIds ?? []);
  } else {
    const built = buildRateIndexByMode(rows, rateBucketMode, ctx.options.rateTolerancePct ?? 5);
    rateIndex = built.index;
    rateFallbackIds = built.fallbackIds;
  }

  const cexRows = rows.filter((r) => r.kind === "cex");

  type Prepared = {
    row: OverviewRow;
    digest: string;
    matchedDigest: string;
    matchSource: AnnotationMatchSource;
    annotation: CellAnnotation | null;
    hubSampleId: number | null;
    hubSchemeId: number | null;
    hubSchemeName: string;
    isRefSample: boolean;
    refLabel: string;
    ignored: boolean;
    groupKey: string;
    groupName: string;
    groupSource: ReplicateGroupSource;
    programType: Exclude<ProgramTypeFilter, "all">;
    healthFlag: CellHealthFlag;
    healthReasons: string[];
    clockSuspicious: boolean;
    voltageWindow: string;
    measuredVoltageWindow: string;
    rateBucket: string;
    rateFallback: boolean;
  };

  const prepared: Prepared[] = cexRows.map((row) => {
    const resolved = resolveMemberMeta(row, meta);
    const hubMatch = hub?.resolvedEcByFileId?.[row.fileId];
    const ignored = hubMatch?.ignored === true;
    const rawSampleId = !ignored ? (hubMatch?.sampleId ?? null) : null;
    const sample = rawSampleId != null ? sampleById.get(rawSampleId) ?? null : null;
    const scheme = sample ? schemeById.get(sample.schemeId) ?? null : null;
    const refEntry = sample ? refBySampleId.get(sample.id) : undefined;
    const isHub = sample != null;
    const health = resolveCellHealth(row);
    const summary = isCexSummary(row) ? row.summary : null;

    return {
      row,
      digest: resolved.digest,
      matchedDigest: resolved.matchedDigest,
      matchSource: resolved.matchSource,
      annotation: resolved.annotation,
      hubSampleId: isHub ? sample.id : null,
      hubSchemeId: scheme?.id ?? null,
      hubSchemeName: scheme?.name ?? "",
      isRefSample: Boolean(refEntry),
      refLabel: refEntry?.refLabel || "对照",
      ignored,
      groupKey: isHub ? hubGroupKey(sample.id) : "unlinked",
      groupName: isHub ? sample.name : "未归类",
      groupSource: isHub ? "hub" : "unlinked",
      programType: resolveProgramType(row),
      healthFlag: health.flag,
      healthReasons: health.reasons,
      clockSuspicious: summary ? isClockSuspicious(summary.startTime, summary.clockSuspicious) : false,
      voltageWindow: (summary?.voltageWindow ?? "").trim(),
      measuredVoltageWindow: (summary?.measuredVoltageWindow ?? "").trim(),
      rateBucket: rateIndex.get(row.fileId) ?? "",
      rateFallback: rateFallbackIds.has(row.fileId),
    };
  });

  // 统计每个 digest 所在的总样品组（用于跨组重复提醒与手动代表样移组回退提示）
  const digestGroups = new Map<string, Set<string>>();
  const allPreparedByDigest = new Map<string, { fileName: string; groupKey: string; groupName: string }>();
  for (const item of prepared) {
    if (!item.digest || item.ignored) continue;
    if (item.groupSource === "hub") {
      let set = digestGroups.get(item.digest);
      if (!set) {
        set = new Set();
        digestGroups.set(item.digest, set);
      }
      set.add(item.groupKey);
    }
    if (!allPreparedByDigest.has(item.digest)) {
      allPreparedByDigest.set(item.digest, {
        fileName: item.row.fileName,
        groupKey: item.groupKey,
        groupName: item.groupName,
      });
    }
  }

  const byFileId = new Map<number, ReplicateMemberInfo>();
  const unlinkedMembers: ReplicateMemberInfo[] = [];
  const byHubGroup = new Map<string, Prepared[]>();

  let ignoredCount = 0;

  for (const item of prepared) {
    if (item.ignored) {
      ignoredCount += 1;
      const info: ReplicateMemberInfo = {
        row: item.row,
        digest: item.digest,
        matchedDigest: item.matchedDigest,
        matchSource: item.matchSource,
        annotation: item.annotation,
        hubSampleId: null,
        hubSchemeId: null,
        hubSchemeName: "",
        isRefSample: false,
        refLabel: "",
        ignored: true,
        groupKey: "ignored",
        groupName: "已忽略",
        groupSource: "unlinked",
        rateBucket: item.rateBucket || "未识别",
        rateFallback: item.rateFallback,
        voltageWindow: item.voltageWindow,
        measuredVoltageWindow: item.measuredVoltageWindow,
        programType: item.programType,
        healthFlag: item.healthFlag,
        healthReasons: item.healthReasons,
        clockSuspicious: item.clockSuspicious,
        status: "ignored",
        isCanonical: true,
        canonicalFileId: item.row.fileId,
        canonicalRelPath: item.row.relativePath,
        duplicateElsewhere: false,
        snapshotGroupKey: null,
        snapshotRole: null,
        snapshotKeeperFileId: null,
        snapshotKeeperName: "",
        snapshotReasons: [],
        unreachedCutoff: false,
        includedInDenominator: false,
        excludedFromDenomReason: "已在总样品库收件箱忽略",
        distanceToMedian: null,
        isRep: false,
        repSource: "none",
      };
      byFileId.set(item.row.fileId, info);
      continue;
    }

    if (item.groupSource === "unlinked" || item.hubSampleId == null) {
      const info: ReplicateMemberInfo = {
        row: item.row,
        digest: item.digest,
        matchedDigest: item.matchedDigest,
        matchSource: item.matchSource,
        annotation: item.annotation,
        hubSampleId: null,
        hubSchemeId: null,
        hubSchemeName: "",
        isRefSample: false,
        refLabel: "",
        ignored: false,
        groupKey: "unlinked",
        groupName: "未归类",
        groupSource: "unlinked",
        rateBucket: item.rateBucket || "未识别",
        rateFallback: item.rateFallback,
        voltageWindow: item.voltageWindow,
        measuredVoltageWindow: item.measuredVoltageWindow,
        programType: item.programType,
        healthFlag: item.healthFlag,
        healthReasons: item.healthReasons,
        clockSuspicious: item.clockSuspicious,
        status: "unlinked",
        isCanonical: true,
        canonicalFileId: item.row.fileId,
        canonicalRelPath: item.row.relativePath,
        duplicateElsewhere: false,
        snapshotGroupKey: null,
        snapshotRole: null,
        snapshotKeeperFileId: null,
        snapshotKeeperName: "",
        snapshotReasons: [],
        unreachedCutoff: false,
        includedInDenominator: false,
        excludedFromDenomReason: "尚未归入总样品库中的任何样品",
        distanceToMedian: null,
        isRep: false,
        repSource: "none",
      };
      byFileId.set(item.row.fileId, info);
      unlinkedMembers.push(info);
      continue;
    }

    // 方案筛选 & 样品筛选（若传入筛选条件）
    if (hubSchemeFilter === "unlinked") continue;
    if (typeof hubSchemeFilter === "number" && !schemeAllowedSampleIds.has(item.hubSampleId)) continue;
    if (typeof hubSampleFilter === "number" && item.hubSampleId !== hubSampleFilter) continue;

    const list = byHubGroup.get(item.groupKey);
    if (list) list.push(item);
    else byHubGroup.set(item.groupKey, [item]);
  }

  // 排序：自有方案样品优先（按方案顺序 → 样品 sortOrder），跨方案对照样品排在同方案末尾
  const orderedGroupKeys = [...byHubGroup.keys()].sort((a, b) => {
    const hA = byHubGroup.get(a)![0];
    const hB = byHubGroup.get(b)![0];
    if (hA.isRefSample !== hB.isRefSample) return hA.isRefSample ? 1 : -1;
    const scA = hA.hubSchemeId != null ? schemeById.get(hA.hubSchemeId)?.sortOrder ?? 0 : 0;
    const scB = hB.hubSchemeId != null ? schemeById.get(hB.hubSchemeId)?.sortOrder ?? 0 : 0;
    if (scA !== scB) return scA - scB;
    const spA = hA.hubSampleId != null ? sampleById.get(hA.hubSampleId)?.sortOrder ?? 0 : 0;
    const spB = hB.hubSampleId != null ? sampleById.get(hB.hubSampleId)?.sortOrder ?? 0 : 0;
    if (spA !== spB) return spA - spB;
    return hA.groupName.localeCompare(hB.groupName, "zh-CN", { numeric: true });
  });

  const groupColorMap = new Map<string, string>();
  orderedGroupKeys.forEach((gKey, idx) => {
    const head = byHubGroup.get(gKey)![0];
    const sampleColor = head.hubSampleId != null ? sampleById.get(head.hubSampleId)?.color : null;
    groupColorMap.set(gKey, sampleColor || palette[idx % palette.length] || "#2563eb");
  });

  const buckets: ReplicateBucket[] = [];
  const excludedOnlyMembers: { bucket: ReplicateBucket; member: ReplicateMemberInfo }[] = [];
  const byBucketId = new Map<string, ReplicateBucket>();
  const nonCyclingSamples: NonCyclingSampleSummary[] = [];

  let totalExcluded = 0;
  let totalDuplicates = 0;
  let totalSnapshotDups = 0;
  let totalNoDischarge = 0;
  let totalDead = 0;
  let totalIsolated = 0;
  let totalUnreachedCutoff = 0;
  let totalRateFallback = 0;

  for (const gKey of orderedGroupKeys) {
    const groupItems = byHubGroup.get(gKey)!;
    const head = groupItems[0];
    const sample = head.hubSampleId != null ? sampleById.get(head.hubSampleId) : undefined;
    const pref = meta?.groupPrefs?.[gKey];
    const color = groupColorMap.get(gKey) ?? "#2563eb";

    // Step 1: 同 SHA-256 指纹去重并选主副本
    const dupBuckets = new Map<string, Prepared[]>();
    for (const item of groupItems) {
      const dKey = item.digest || `file:${item.row.fileId}`;
      const list = dupBuckets.get(dKey);
      if (list) list.push(item);
      else dupBuckets.set(dKey, [item]);
    }

    const canonicalInfos: ReplicateMemberInfo[] = [];
    const nonRateMembers: ReplicateMemberInfo[] = [];

    for (const copies of dupBuckets.values()) {
      const canonicalRow = selectCanonicalRow(
        copies.map((c) => c.row),
        (r) => copies.find((c) => c.row.fileId === r.fileId)?.annotation ?? null,
      );
      for (const item of copies) {
        const isCanonical = item.row.fileId === canonicalRow.fileId;
        const dupElsewhere = Boolean(item.digest && (digestGroups.get(item.digest)?.size ?? 0) > 1);
        const info: ReplicateMemberInfo = {
          row: item.row,
          digest: item.digest,
          matchedDigest: item.matchedDigest,
          matchSource: item.matchSource,
          annotation: item.annotation,
          hubSampleId: item.hubSampleId,
          hubSchemeId: item.hubSchemeId,
          hubSchemeName: item.hubSchemeName,
          isRefSample: item.isRefSample,
          refLabel: item.refLabel,
          ignored: false,
          groupKey: item.groupKey,
          groupName: item.groupName,
          groupSource: "hub",
          rateBucket: item.rateBucket || "未识别",
          rateFallback: item.rateFallback,
          voltageWindow: item.voltageWindow,
          measuredVoltageWindow: item.measuredVoltageWindow,
          programType: item.programType,
          healthFlag: item.healthFlag,
          healthReasons: item.healthReasons,
          clockSuspicious: item.clockSuspicious,
          status: "valid",
          isCanonical,
          canonicalFileId: canonicalRow.fileId,
          canonicalRelPath: canonicalRow.relativePath,
          duplicateElsewhere: dupElsewhere,
          snapshotGroupKey: null,
          snapshotRole: null,
          snapshotKeeperFileId: null,
          snapshotKeeperName: "",
          snapshotReasons: [],
          unreachedCutoff: false,
          includedInDenominator: false,
          excludedFromDenomReason: "",
          distanceToMedian: null,
          isRep: false,
          repSource: "none",
        };
        byFileId.set(item.row.fileId, info);
        if (!isCanonical) {
          info.status = "duplicate";
          info.excludedFromDenomReason = `完全相同的重复文件（已保留：${canonicalRow.fileName}）`;
          nonRateMembers.push(info);
        } else {
          canonicalInfos.push(info);
        }
      }
    }

    // Step 2: 在已解析的唯一 SHA-256 成员之上检测同 (channel, startTime) 快照副本
    const snapshotCandidates = canonicalInfos.filter((m) => m.row.state === "ok");
    markSnapshotDuplicates(snapshotCandidates);

    const canonicalByRate = new Map<string, ReplicateMemberInfo[]>();

    for (const info of canonicalInfos) {
      if (info.row.state === "pending" || info.row.state === "loading") {
        info.status = "loading";
        info.excludedFromDenomReason = "尚未完成解析";
        nonRateMembers.push(info);
        continue;
      }
      if (info.row.state === "error") {
        info.status = "parse_error";
        info.excludedFromDenomReason = info.row.error || "解析报错";
        nonRateMembers.push(info);
        continue;
      }

      // 关键防线 1：no_discharge 绝不进 valid 分母！
      if (info.healthFlag === "no_discharge") {
        info.status = "no_discharge";
        info.includedInDenominator = false;
        info.excludedFromDenomReason = "未完成放电，不计入有效统计";
        nonRateMembers.push(info);
        continue;
      }

      // 程序类型隔离
      if (programTypeFilter !== "all") {
        if (info.programType !== programTypeFilter) {
          info.status = "isolated_program";
          info.excludedFromDenomReason = `测试类型不匹配（${info.programType}）`;
          nonRateMembers.push(info);
          continue;
        }
      } else if (isolateProgram && info.programType !== "cycling") {
        info.status = "isolated_program";
        const label = isCexSummary(info.row) ? (info.row.summary.programTypeLabel || info.programType) : info.programType;
        info.excludedFromDenomReason = `非循环程序已单独归类（${label}）`;
        nonRateMembers.push(info);
        continue;
      }

      // 倍率筛选
      if (tableRate && info.rateBucket !== tableRate) {
        info.status = "filtered_rate";
        info.excludedFromDenomReason = `倍率不匹配（当前筛选 ${tableRate}）`;
        nonRateMembers.push(info);
        continue;
      }

      // 关键防线 2：同 (channel, startTime) 旧快照副本防双计
      if (collapseSnapshotDups && info.snapshotRole === "duplicate") {
        info.status = "snapshot_dup";
        info.includedInDenominator = false;
        info.excludedFromDenomReason = info.snapshotReasons[0]
          || `同通道同启动时间旧快照（已保留：${info.snapshotKeeperName}）`;
        nonRateMembers.push(info);
        continue;
      }

      // 人工剔除：Item 22 彻底从统计分母、主列表与误差棒图中移除（不再支持对照计入分母）
      const isExcluded = info.annotation?.excluded === true;
      if (isExcluded) {
        info.status = "excluded";
        info.includedInDenominator = false;
        info.excludedFromDenomReason = info.annotation?.excludeReason
          ? `已移入剔除站：${info.annotation.excludeReason}`
          : "已移入剔除站";
      } else {
        info.status = "valid";
        info.includedInDenominator = true;
      }

      // 截止圈终点指标隔离
      if (cutoffCycle != null && !isCutoffReachedForOptions(info.row, cutoffCycle)) {
        info.unreachedCutoff = true;
        if (info.includedInDenominator) {
          info.excludedFromDenomReason = `未达 C${cutoffCycle}（仅首圈指标参与统计）`;
        }
      }

      const bucketRateKey = splitByRate && !tableRate ? (info.rateBucket || "未识别") : (tableRate || "全部倍率");
      const list = canonicalByRate.get(bucketRateKey);
      if (list) list.push(info);
      else canonicalByRate.set(bucketRateKey, [info]);
    }

    // 统计组级非倍率成员
    const groupIsolatedCounts: Record<string, number> = {};
    let groupDupCount = 0;
    let groupSnapshotDupCount = 0;
    let groupNoDischargeCount = 0;
    let groupParseErrorCount = 0;
    let groupLoadingCount = 0;
    for (const m of nonRateMembers) {
      if (m.status === "duplicate") groupDupCount += 1;
      else if (m.status === "snapshot_dup") groupSnapshotDupCount += 1;
      else if (m.status === "no_discharge") groupNoDischargeCount += 1;
      else if (m.status === "isolated_program") {
        groupIsolatedCounts[m.programType] = (groupIsolatedCounts[m.programType] ?? 0) + 1;
      } else if (m.status === "parse_error") groupParseErrorCount += 1;
      else if (m.status === "loading") groupLoadingCount += 1;
    }

    const groupDeadTotal = canonicalInfos.filter((m) => m.healthFlag === "dead").length;
    totalDead += groupDeadTotal;
    totalNoDischarge += groupNoDischargeCount;
    totalSnapshotDups += groupSnapshotDupCount;
    totalDuplicates += groupDupCount;
    totalIsolated += Object.values(groupIsolatedCounts).reduce((a, b) => a + b, 0);

    // 关键防线 3：彻底隐藏 n=0 占位空桶！
    const nonEmptyRateKeys = [...canonicalByRate.entries()]
      .filter(([, members]) => members.some((m) => m.status === "valid"))
      .map(([rateKey]) => rateKey)
      .sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));

    // 收集全剔除倍率桶里的已剔除记录，仅用于导出可追溯与组头「剔 Y」计数，不再强行塞回首个活跃桶
    const emptyRateMembers: ReplicateMemberInfo[] = [];
    for (const [rk, members] of canonicalByRate.entries()) {
      if (!nonEmptyRateKeys.includes(rk)) emptyRateMembers.push(...members);
    }

    if (nonEmptyRateKeys.length === 0) {
      // 若该样品不含有效循环数据但含倍率/GITT/纯活化等非循环表征，收纳入下方折叠条
      if (Object.keys(groupIsolatedCounts).length > 0 && head.hubSampleId != null) {
        nonCyclingSamples.push({
          sampleId: head.hubSampleId,
          groupKey: gKey,
          sampleName: head.groupName,
          schemeName: head.hubSchemeName,
          formula: sample?.formula ?? "",
          processNote: sample?.processNote ?? "",
          isRefSample: head.isRefSample,
          refLabel: head.refLabel,
          color,
          programCounts: groupIsolatedCounts,
          members: nonRateMembers.filter((m) => m.status === "isolated_program"),
        });
      }
      // 依然计入组内被剔除的电池数
      for (const members of canonicalByRate.values()) {
        totalExcluded += members.filter((m) => m.status === "excluded").length;
      }
      continue;
    }

    nonEmptyRateKeys.forEach((rateKey, rateIdx) => {
      const rateMembers = canonicalByRate.get(rateKey) ?? [];
      const attachExtras = rateIdx === 0;
      const bucketMembers = attachExtras
        ? [...rateMembers, ...nonRateMembers]
        : [...rateMembers];

      const activeMembers = rateMembers.filter((m) => m.status === "valid");
      const validMembers = activeMembers;
      const excludedHere = rateMembers.filter((m) => m.status === "excluded");
      const excludedFromEmptyBuckets = attachExtras ? emptyRateMembers.filter((m) => m.status === "excluded") : [];
      const allExcludedForBucket = [...excludedHere, ...excludedFromEmptyBuckets];
      const excludedCount = allExcludedForBucket.length;
      const excludedFileIds = allExcludedForBucket.map((m) => m.row.fileId);
      const excludedDigests = [...new Set(allExcludedForBucket.map((m) => m.digest).filter(Boolean))];
      const unreachedCutoffCount = activeMembers.filter((m) => m.unreachedCutoff).length;
      const duplicateCount = attachExtras ? groupDupCount : 0;
      const snapshotDupCount = attachExtras ? groupSnapshotDupCount : 0;
      const noDischargeCount = attachExtras ? groupNoDischargeCount : 0;
      const deadCount = rateMembers.filter((m) => m.healthFlag === "dead").length;
      const isolatedCounts = attachExtras ? { ...groupIsolatedCounts } : {};
      const isolatedCount = Object.values(isolatedCounts).reduce((a, b) => a + b, 0);
      const parseErrorCount = attachExtras ? groupParseErrorCount : 0;
      const loadingCount = attachExtras ? groupLoadingCount : 0;
      const crossGroupDupCount = bucketMembers.filter((m) => m.isCanonical && m.duplicateElsewhere).length;
      const rateFallbackCount = rateMembers.filter((m) => m.rateFallback).length;

      totalRateFallback += rateFallbackCount;

      const windows = [...new Set(activeMembers.map((m) => m.voltageWindow).filter(Boolean))];
      const voltageWindow = windows.length === 1 ? windows[0] : windows.join(" / ");

      const stats = {} as Record<ReplicateMetricKey, MetricStats>;
      (Object.keys(METRIC_EXTRACTORS) as ReplicateMetricKey[]).forEach((metricKey) => {
        const isEndpoint = ENDPOINT_METRIC_KEYS.has(metricKey);
        const eligible = isEndpoint && cutoffCycle != null
          ? activeMembers.filter((m) => !m.unreachedCutoff)
          : activeMembers;
        stats[metricKey] = computeMetricStats(eligible.map((m) => readCexMetric(m.row, metricKey)));
      });

      const repCandidates = validMembers.filter((m) => cutoffCycle == null || !m.unreachedCutoff);
      // Prefer an exact live match; never guess between multiple descendants.
      const preferred = pref?.repDigest;
      let effectiveRep = preferred;
      if (preferred && !allPreparedByDigest.has(preferred)) {
        const liveSuccessors = repCandidates.filter(
          (m) => meta?.resolvedByFileId[m.row.fileId]?.historyDigests?.includes(preferred),
        );
        if (liveSuccessors.length === 1) {
          effectiveRep = liveSuccessors[0].digest;
        } else if (liveSuccessors.length === 0) {
          // If the unique overwritten descendant is now excluded/unreached, pass it so selectRepresentative explains why.
          const memberSuccessors = bucketMembers.filter(
            (m) => m.isCanonical && meta?.resolvedByFileId[m.row.fileId]?.historyDigests?.includes(preferred),
          );
          if (memberSuccessors.length === 1) {
            effectiveRep = memberSuccessors[0].digest;
          }
        }
      }
      const repResult = selectRepresentative(repCandidates, bucketMembers, effectiveRep ?? null, allPreparedByDigest, gKey);

      const noteParts = [sample?.formula, sample?.processNote, pref?.note].filter((x) => Boolean(x && x.trim()));
      const bucketId = `${gKey}::${rateKey}`;
      const bucket: ReplicateBucket = {
        bucketId,
        groupKey: gKey,
        groupName: head.groupName,
        groupSource: "hub",
        hubSampleId: head.hubSampleId,
        hubSchemeId: head.hubSchemeId,
        hubSchemeName: head.hubSchemeName,
        formula: sample?.formula ?? "",
        processNote: sample?.processNote ?? "",
        isRefSample: head.isRefSample,
        refLabel: head.refLabel,
        color,
        groupNote: noteParts.join(" · "),
        rateBucket: rateKey,
        voltageWindow,
        rateFallbackCount,
        members: bucketMembers,
        n: activeMembers.length,
        validCount: validMembers.length,
        excludedCount,
        excludedFileIds,
        excludedDigests,
        duplicateCount,
        snapshotDupCount,
        noDischargeCount,
        deadCount,
        unreachedCutoffCount,
        isolatedCount,
        isolatedCounts,
        parseErrorCount,
        loadingCount,
        crossGroupDupCount,
        stats,
        rep: repResult.rep,
        repSource: repResult.repSource,
        repReason: repResult.repReason,
        repDistance: repResult.repDistance,
        repSkippedMetrics: repResult.repSkippedMetrics,
        repFallbackWarning: repResult.repFallbackWarning,
        manualRepDigest: pref?.repDigest ?? null,
      };
      buckets.push(bucket);
      byBucketId.set(bucketId, bucket);
      if (excludedFromEmptyBuckets.length > 0) {
        for (const em of excludedFromEmptyBuckets) {
          excludedOnlyMembers.push({ bucket, member: em });
        }
      }

      totalExcluded += excludedCount;
      totalUnreachedCutoff += unreachedCutoffCount;
    });
  }

  return {
    buckets,
    excludedOnlyMembers,
    byFileId,
    byBucketId,
    rateIndex,
    rateFallbackIds,
    rateBucketMode,
    nonCyclingSamples,
    unlinkedMembers,
    unlinkedCount: unlinkedMembers.length,
    ignoredCount,
    totalExcluded,
    totalDuplicates,
    totalSnapshotDups,
    totalNoDischarge,
    totalDead,
    totalIsolated,
    totalUnreachedCutoff,
  };
}

// ============================================================
// §3 导出 3 Sheet 构建器
// ============================================================

function safeScalar(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return value;
}

function repSourceLabel(src: ReplicateRepSource): string {
  switch (src) {
    case "manual_group": return "手动覆写";
    case "manual_star": return "手动星标";
    case "auto": return "自动推荐";
    default: return "无";
  }
}

function matchSourceLabel(src: AnnotationMatchSource): string {
  switch (src) {
    case "history": return "历史";
    case "rel_path": return "路径回退";
    default: return "指纹";
  }
}

function statusLabel(status: ReplicateMemberStatus): string {
  switch (status) {
    case "valid": return "有效主样本";
    case "valid_excluded": return "已剔除(对照计入)";
    case "excluded": return "已剔除";
    case "duplicate": return "完全重复副本";
    case "snapshot_dup": return "同电池旧快照";
    case "no_discharge": return "未放电(不计入)";
    case "ignored": return "已忽略";
    case "unlinked": return "未归类";
    case "isolated_program": return "非循环隔离";
    case "filtered_rate": return "倍率筛选排除";
    case "parse_error": return "解析报错";
    case "loading": return "待解析";
  }
}

function groupSourceLabel(b: Pick<ReplicateBucket, "groupSource" | "isRefSample" | "refLabel">): string {
  if (b.groupSource === "unlinked") return "未归类";
  return b.isRefSample ? `总样品库(${b.refLabel || "对照"})` : "总样品库";
}

export const EXPORT_SUMMARY_COLUMNS = [
  "样品名称",
  "分组来源",
  "倍率档",
  "测试类型口径",
  "截止圈口径",
  "含已剔除对照",
  "有效样本数 n",
  "已剔除数",
  "已去重副本数",
  "未达截止圈数",
  "非循环隔离数",
  "解析报错数",
  "首放比容量均值 (mAh/g)",
  "首放比容量 SD",
  "首放比容量中位数",
  "首放比容量 Min",
  "首放比容量 Max",
  "首效 ICE 均值 (%)",
  "首效 ICE SD",
  "末圈比容量均值 (mAh/g)",
  "末圈比容量 SD",
  "保持率均值 (%)",
  "保持率 SD",
  "保持率中位数",
  "保持率 Min",
  "保持率 Max",
  "平均 CE 均值 (%)",
  "平均 CE SD",
  "电压衰减均值 (mV)",
  "电压衰减 SD",
  "代表电池",
  "代表样来源(手动覆写/手动星标/自动推荐/无)",
  "代表样推荐依据",
  "配方/工艺备注",
] as const;

export const EXPORT_DETAIL_COLUMNS = [
  "样品名称",
  "分组来源",
  "文件名",
  "相对路径",
  "SHA-256 指纹",
  "匹配方式(指纹/历史/路径回退)",
  "主计入副本/重复副本",
  "主副本路径",
  "测试类型",
  "倍率档",
  "总圈数",
  "起始圈",
  "末圈",
  "是否达到截止圈",
  "星标",
  "是否剔除",
  "剔除理由(含历史保留)",
  "备注",
  "当前状态",
  "是否参与当前分母(是/否)",
  "未参与分母原因",
  "首放比容量 (mAh/g)",
  "首效 ICE (%)",
  "末圈比容量 (mAh/g)",
  "保持率 (%)",
  "平均 CE (%)",
  "电压衰减 (mV)",
] as const;

export function buildReplicateExportPayload(
  result: ReplicateStatsResult,
  meta: {
    scopeName: string;
    tableRate: string;
    programTypeFilter: ProgramTypeFilter;
    isolateProgramInReplicate: boolean;
    splitByRate: boolean;
    includeExcluded: boolean;
    rateBucketMode?: RateBucketMode;
    collapseSnapshotDups?: boolean;
    schemeFilterLabel?: string;
    options: OverviewOptions;
    exportedAt?: string;
  },
): {
  summarySheet: ReplicateExportSheet;
  detailSheet: ReplicateExportSheet;
  metaSheet: ReplicateExportSheet;
} {
  const programScopeLabel = meta.programTypeFilter !== "all"
    ? meta.programTypeFilter
    : meta.isolateProgramInReplicate
      ? "仅常规循环(cycling)"
      : "不隔离程序类型";
  const cutoffLabel = meta.options.cutoffCycle != null ? `C${meta.options.cutoffCycle}` : "不限(各取末圈)";
  const includeExcludedLabel = "否（已全部移入剔除站）";
  const bucketModeLabel = (meta.rateBucketMode ?? result.rateBucketMode) === "measured_ma_g"
    ? "实测电流 (mA/g)"
    : "原生计划 C 倍率（缺省回退实测电流）";
  const snapshotDedupLabel = meta.collapseSnapshotDups !== false
    ? "开启（同通道同启动时间仅保留主版本）"
    : "关闭";

  const summaryRows: CellScalar[][] = result.buckets.map((b) => {
    const fsq = b.stats.firstSqDischarge;
    const ice = b.stats.ice;
    const esq = b.stats.endSqDischarge;
    const ret = b.stats.retention;
    const ce = b.stats.meanEfficiency;
    const vd = b.stats.voltageDecayMv;
    return [
      b.groupName,
      groupSourceLabel(b),
      b.rateBucket,
      programScopeLabel,
      cutoffLabel,
      includeExcludedLabel,
      b.n,
      b.excludedCount,
      b.duplicateCount + b.snapshotDupCount,
      b.unreachedCutoffCount,
      b.isolatedCount,
      b.parseErrorCount,
      safeScalar(fsq.mean),
      fsq.n >= 2 ? safeScalar(fsq.sd) : null,
      safeScalar(fsq.median),
      safeScalar(fsq.min),
      safeScalar(fsq.max),
      safeScalar(ice.mean),
      ice.n >= 2 ? safeScalar(ice.sd) : null,
      safeScalar(esq.mean),
      esq.n >= 2 ? safeScalar(esq.sd) : null,
      safeScalar(ret.mean),
      ret.n >= 2 ? safeScalar(ret.sd) : null,
      safeScalar(ret.median),
      safeScalar(ret.min),
      safeScalar(ret.max),
      safeScalar(ce.mean),
      ce.n >= 2 ? safeScalar(ce.sd) : null,
      safeScalar(vd.mean),
      vd.n >= 2 ? safeScalar(vd.sd) : null,
      b.rep?.row.fileName ?? "",
      repSourceLabel(b.repSource),
      b.repFallbackWarning ? `${b.repReason}（${b.repFallbackWarning}）` : b.repReason,
      b.groupNote,
    ];
  });

  const detailRows: CellScalar[][] = [];
  const pushDetailRow = (b: ReplicateBucket, m: ReplicateMemberInfo) => {
    const s = isCexSummary(m.row) ? m.row.summary : null;
    const reachedLabel = meta.options.cutoffCycle == null
      ? "-"
      : s == null
        ? "-"
        : m.unreachedCutoff
          ? "否"
          : "是";
    detailRows.push([
      b.groupName,
      groupSourceLabel(b),
      m.row.fileName,
      m.row.relativePath,
      m.digest,
      matchSourceLabel(m.matchSource),
      m.status === "snapshot_dup" ? "同电池旧快照" : (m.isCanonical ? "主计入副本" : "重复副本"),
      m.status === "snapshot_dup" ? m.snapshotKeeperName : m.canonicalRelPath,
      s?.programTypeLabel || m.programType,
      m.rateBucket,
      s ? s.totalCycles : null,
      s ? s.baseCycle : null,
      s ? s.endCycle : null,
      reachedLabel,
      m.annotation?.starred ? "是" : "否",
      m.annotation?.excluded ? "是" : "否",
      m.annotation?.excludeReason ?? "",
      m.annotation?.note ?? "",
      statusLabel(m.status),
      m.includedInDenominator ? "是" : "否",
      m.excludedFromDenomReason,
      safeScalar(readCexMetric(m.row, "firstSqDischarge")),
      safeScalar(readCexMetric(m.row, "ice")),
      safeScalar(readCexMetric(m.row, "endSqDischarge")),
      safeScalar(readCexMetric(m.row, "retention")),
      safeScalar(readCexMetric(m.row, "meanEfficiency")),
      safeScalar(readCexMetric(m.row, "voltageDecayMv")),
    ]);
  };
  for (const b of result.buckets) {
    for (const m of b.members) {
      pushDetailRow(b, m);
    }
  }
  for (const extra of result.excludedOnlyMembers ?? []) {
    pushDetailRow(extra.bucket, extra.member);
  }

  const metaSheet: ReplicateExportSheet = {
    columns: ["指标", "值"],
    rows: [
      ["导出时间", meta.exportedAt ?? new Date().toISOString()],
      ["目录作用域", meta.scopeName || "根目录"],
      ["分组来源", "总样品库"],
      ["方案筛选", meta.schemeFilterLabel || "全部方案"],
      ["倍率分桶模式", bucketModeLabel],
      ["同通道快照去重", snapshotDedupLabel],
      ["无放电隔离规则", "未完成放电的文件不计入有效样本分母"],
      ["筛选倍率", meta.tableRate || "全部倍率"],
      ["按倍率拆分桶", meta.splitByRate ? "是" : "否"],
      ["程序类型口径", programScopeLabel],
      ["统一截止圈", cutoffLabel],
      ["排除在测末圈", meta.options.excludeLastCycle ? "是" : "否"],
      ["循环起始圈规则", meta.options.baseCycle != null ? `手动第 ${meta.options.baseCycle} 圈` : "自动跳过活化"],
      ["SD 计算方式", "样本标准差；少于 2 颗电池时不计算"],
      ["代表样推荐核心指标", "首放比容量 / 末圈比容量 / 保持率（标准化到组中位数偏差最小）"],
      ["含已剔除电池对照", "否（汇总与图表均不包含已剔除文件，明细表保留记录以便追溯）"],
      ["汇总组数", result.buckets.length],
      ["明细文件总数", detailRows.length],
      ["已剔除总数", result.totalExcluded],
      ["已去重完全副本总数", result.totalDuplicates],
      ["已折叠同通道旧快照总数", result.totalSnapshotDups],
      ["未放电隔离总数", result.totalNoDischarge],
      ["疑似废电池总数", result.totalDead],
      ["未归类文件总数", result.unlinkedCount],
      ["已忽略文件总数", result.ignoredCount],
      ["未达截止圈总数", result.totalUnreachedCutoff],
      ["非循环隔离总数", result.totalIsolated],
    ],
  };

  return {
    summarySheet: { columns: [...EXPORT_SUMMARY_COLUMNS], rows: summaryRows },
    detailSheet: { columns: [...EXPORT_DETAIL_COLUMNS], rows: detailRows },
    metaSheet,
  };
}
