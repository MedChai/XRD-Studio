import { t } from "../../../i18n";
import type { HubInboxIgnore } from "../../../types/hub";
import type { CellScalar, HubSchemeFilter } from "../../echem/overview/model";
import {
  DEFAULT_OVERVIEW_OPTIONS,
  formalRate,
  isCexSummary,
  isCvSummary,
  isEisSummary,
  type CexOverviewSummary,
  type OverviewOptions,
  type OverviewRow,
} from "../../echem/overview/model";
import {
  computeReplicateStats,
  formatMeanSd,
  isRowExcluded,
  isCutoffReachedForOptions,
  resolveRowAnnotation,
  type ReplicateBucket,
  type ReplicateHubContext,
  type ReplicateMetaPayload,
  type ReplicateMetricKey,
} from "../../echem/overview/replicates";

export type SlimTestFilter =
  | "cycling"
  | "rate_test"
  | "gitt"
  | "activation"
  | "cv"
  | "eis"
  | "other"
  | "all";

export type SlimViewMode = "sample" | "cell";
export type SlimEntryKind = "hub" | "archive" | "scheme" | "folder_menu";
export type SlimNewDataTab = "all" | "new" | "updated";
export type SlimSortDir = "asc" | "desc";

export interface SlimConditionOption {
  key: string;
  label: string;
  count: number;
}

export interface SlimRateStageOption {
  key: string;
  label: string;
  count: number;
  unit: string;
  value: number;
}

export interface SlimSampleInfo {
  sampleId: number;
  sampleName: string;
  schemeId: number;
  schemeName: string;
  isRefOfSchemeIds: Set<number>;
}

export interface SlimNewDataSnapshot {
  testFilter: SlimTestFilter;
  schemeFilter: HubSchemeFilter;
  sampleFilter: number | "all";
  conditionKey: string;
  search: string;
  viewMode: SlimViewMode;
  sortKey: string;
  sortDir: SlimSortDir;
  selectedIds: number[];
  scrollTop: number;
  cutoffCycle: number | null;
  returnTab: "archive" | "overview" | "inbox";
  focusFileId: number | null;
}

export const SLIM_TEST_LABELS: Record<SlimTestFilter, string> = {
  cycling: "常规循环",
  rate_test: "倍率测试",
  gitt: "GITT",
  activation: "活化",
  cv: "CV",
  eis: "EIS",
  other: "其他",
  all: "全部文件",
};

const numCompact = (v: number) => Number(v.toFixed(4));

function normalizeRateLabel(s: CexOverviewSummary): string {
  if (s.plannedRateC != null && s.plannedRateC > 0) {
    return `${numCompact(s.plannedRateC)}C`;
  }
  const plannedMatch = /^(\d+(?:\.\d+)?)\s*C$/i.exec((s.plannedRateLabel || "").trim());
  if (plannedMatch) {
    return `${numCompact(Number(plannedMatch[1]))}C`;
  }
  const measured = s.rateStages?.length ? formalRate(s) : null;
  if (measured && !measured.multi) {
    return `${numCompact(measured.value)} ${measured.unit}`;
  }
  return "";
}

function normalizeVoltageWindow(raw: string | null | undefined): string {
  return (raw ?? "").trim().replace(/\s+/g, "").replace(/[–—~～-]/g, "–");
}

export function matchSlimTest(row: OverviewRow, filter: SlimTestFilter): boolean {
  if (filter === "all") return true;
  if (filter === "cv") return row.kind === "CV";
  if (filter === "eis") return row.kind === "EIS";
  if (row.kind !== "cex") return false;
  const pt = isCexSummary(row) ? row.summary.programType : "unknown";
  switch (filter) {
    case "cycling": return pt === "cycling";
    case "rate_test": return pt === "rate_test";
    case "gitt": return pt === "gitt";
    case "activation": return pt === "standalone_activation" || pt === "special_activation";
    case "other":
      return pt !== "cycling" && pt !== "rate_test" && pt !== "gitt"
        && pt !== "standalone_activation" && pt !== "special_activation";
  }
}

export function computeSlimTestCounts(rows: readonly OverviewRow[]): Record<SlimTestFilter, number> {
  const counts: Record<SlimTestFilter, number> = {
    cycling: 0, rate_test: 0, gitt: 0, activation: 0, cv: 0, eis: 0, other: 0, all: rows.length,
  };
  for (const row of rows) {
    if (row.kind === "CV") counts.cv += 1;
    else if (row.kind === "EIS") counts.eis += 1;
    else if (isCexSummary(row)) {
      const pt = row.summary.programType;
      if (pt === "cycling") counts.cycling += 1;
      else if (pt === "rate_test") counts.rate_test += 1;
      else if (pt === "gitt") counts.gitt += 1;
      else if (pt === "standalone_activation" || pt === "special_activation") counts.activation += 1;
      else counts.other += 1;
    } else {
      counts.other += 1;
    }
  }
  return counts;
}

export function extractRowConditionKey(row: OverviewRow): { key: string; label: string } | null {
  if (!isCexSummary(row)) return null;
  const s = row.summary;
  const rate = normalizeRateLabel(s);
  const rawWin = (s.voltageWindow || s.measuredVoltageWindow || "").trim();
  const winKey = normalizeVoltageWindow(rawWin);
  if (!rate && !winKey) return null;
  const label = [rate || "条件待核对", rawWin || "电压待核对"].join(" · ");
  const key = rate && winKey ? `${rate}||${winKey}` : `partial:${row.fileId}`;
  return { key, label };
}

export function listCyclingConditions(rows: readonly OverviewRow[]): SlimConditionOption[] {
  const map = new Map<string, { label: string; count: number }>();
  for (const row of rows) {
    if (!matchSlimTest(row, "cycling")) continue;
    const cond = extractRowConditionKey(row);
    if (!cond || cond.key.startsWith("partial:")) continue;
    const prev = map.get(cond.key);
    if (prev) prev.count += 1;
    else map.set(cond.key, { label: cond.label, count: 1 });
  }
  return [...map.entries()]
    .map(([key, v]) => ({ key, label: v.label, count: v.count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "zh-CN"));
}

export function resolveSampleInfoByFileId(hub: ReplicateHubContext): Map<number, SlimSampleInfo> {
  const schemeNameById = new Map(hub.schemes.map((sc) => [sc.id, sc.name]));
  const sampleById = new Map(hub.samples.map((s) => [s.id, s]));
  const refsBySampleId = new Map<number, Set<number>>();
  for (const ref of hub.refs) {
    let set = refsBySampleId.get(ref.sampleId);
    if (!set) {
      set = new Set<number>();
      refsBySampleId.set(ref.sampleId, set);
    }
    set.add(ref.schemeId);
  }
  const map = new Map<number, SlimSampleInfo>();
  for (const [idStr, resolved] of Object.entries(hub.resolvedEcByFileId ?? {})) {
    if (resolved.sampleId == null) continue;
    const sample = sampleById.get(resolved.sampleId);
    if (!sample) continue;
    map.set(Number(idStr), {
      sampleId: sample.id,
      sampleName: sample.name,
      schemeId: sample.schemeId,
      schemeName: schemeNameById.get(sample.schemeId) ?? "",
      isRefOfSchemeIds: refsBySampleId.get(sample.id) ?? new Set<number>(),
    });
  }
  return map;
}

export function rowMatchesSchemeOrSample(
  info: SlimSampleInfo | undefined,
  schemeFilter: HubSchemeFilter,
  sampleFilter: number | "all",
): boolean {
  if (sampleFilter !== "all") {
    return info?.sampleId === sampleFilter;
  }
  if (schemeFilter === "all") return true;
  if (schemeFilter === "unlinked") return !info;
  if (!info) return false;
  return info.schemeId === schemeFilter || info.isRefOfSchemeIds.has(schemeFilter);
}

export function rowMatchesSlimSearch(
  row: OverviewRow,
  info: SlimSampleInfo | undefined,
  rawQuery: string,
): boolean {
  const q = rawQuery.trim().toLocaleLowerCase();
  if (!q) return true;
  const channel = isCexSummary(row) ? row.summary.channel ?? "" : "";
  const haystack = [
    row.fileName,
    row.relativePath,
    row.folderPath,
    info?.sampleName ?? "",
    info?.schemeName ?? "",
    channel,
  ].join(" ").toLocaleLowerCase();
  return haystack.includes(q);
}

export function cycleAtTarget(row: OverviewRow, target: number | null) {
  if (!isCexSummary(row)) return null;
  const s = row.summary;
  if (target == null || isCutoffReachedForOptions(row, target)) return s;
  const cutoffNote = s.baseCycle != null && target < s.baseCycle ? t.hubActions.beforeBase(target)
    : t.hubActions.unreached(target, s.endCycle);
  return { ...s, endCycle: null, endSqDischarge: null, endQDischarge: null, retention: null, cutoffNote };
}

export function slimSummary(row: OverviewRow, target: number | null) {
  const tt = t.slimOverview.table;
  if (row.error) return row.error;
  if (isCvSummary(row)) return tt.segmentsCount(row.summary.measuredSegments);
  if (isEisSummary(row)) return `${row.summary.freqMinHz}–${row.summary.freqMaxHz} Hz`;
  const sCex = cycleAtTarget(row, target);
  if (sCex?.programType === "gitt") return sCex.gittFirstPulseCycle != null ? tt.gittFirstPulse(sCex.gittFirstPulseCycle) : tt.pendingCheck;
  if (sCex?.programType === "standalone_activation" || sCex?.programType === "special_activation") return tt.activationCycles(sCex.activationCount);
  return sCex?.endCycle != null ? tt.cycleAt(sCex.endCycle) : sCex?.cutoffNote || "—";
}

export interface SampleExclusion { fileId: number; digest: string; matchedDigest: string }
export function filterSlimRows(params: {
  rows: readonly OverviewRow[];
  meta: ReplicateMetaPayload | null;
  sampleMap: ReadonlyMap<number, SlimSampleInfo>;
  testFilter: SlimTestFilter;
  schemeFilter: HubSchemeFilter;
  sampleFilter: number | "all";
  conditionKey?: string;
  search: string;
}): {
  activeRows: OverviewRow[];
  excludedCount: number;
  excludedBySampleId: Map<number, Map<string, SampleExclusion>>;
} {
  const { rows, meta, sampleMap, testFilter, schemeFilter, sampleFilter, conditionKey = "", search } = params;
  const activeRows: OverviewRow[] = [];
  let excludedCount = 0;
  const excludedBySampleId = new Map<number, Map<string, SampleExclusion>>();

  for (const row of rows) {
    const info = sampleMap.get(row.fileId);
    if (!matchSlimTest(row, testFilter)) continue;
    if (!rowMatchesSchemeOrSample(info, schemeFilter, sampleFilter)) continue;
    if (conditionKey && testFilter === "cycling") {
      const cond = extractRowConditionKey(row);
      if (cond?.key !== conditionKey) continue;
    }
    if (!rowMatchesSlimSearch(row, info, search)) continue;
    if (isRowExcluded(row, meta)) {
      excludedCount += 1;
      if (info) {
        const entries = excludedBySampleId.get(info.sampleId) ?? new Map<string, SampleExclusion>();
        const matchedDigest = meta?.resolvedByFileId[row.fileId]?.matchedDigest || resolveRowAnnotation(row, meta)?.digest || row.digest;
        if (!entries.has(row.digest || matchedDigest)) entries.set(row.digest || matchedDigest, { fileId: row.fileId, digest: row.digest, matchedDigest });
        excludedBySampleId.set(info.sampleId, entries);
      }
      continue;
    }
    activeRows.push(row);
  }
  return { activeRows, excludedCount, excludedBySampleId };
}

export interface SlimBucketRow {
  bucket: ReplicateBucket;
  conditionLabel: string;
  conditionKey: string;
  excludedCount: number;
  retentionAligned: boolean;
  retentionLabel: string;
  endCycleLabel: string;
  retentionStats: ReplicateBucket["stats"]["retention"] | null;
}

export function buildSlimCyclingBuckets(params: {
  rows: readonly OverviewRow[];
  meta: ReplicateMetaPayload | null;
  hub: ReplicateHubContext;
  options?: OverviewOptions;
  excludedBySampleId?: ReadonlyMap<number, Map<string, SampleExclusion>>;
}): {
  buckets: SlimBucketRow[];
  unlinkedCount: number;
} {
  const { rows, meta, hub, options = DEFAULT_OVERVIEW_OPTIONS, excludedBySampleId } = params;
  // 严格只把非剔除、正常常规循环送入统计计算，避免任何废电池污染均值或默认导出
  const cleanCycling = rows
    .filter((r) => matchSlimTest(r, "cycling") && !isRowExcluded(r, meta))
    .map((row) => {
      if (!isCexSummary(row)) return row;
      const s = row.summary;
      const hasMass = s.massMg != null && s.massMg > 0;
      return {
        ...row,
        summary: {
          ...s,
          firstSqDischarge: hasMass ? s.firstSqDischarge : null,
          baseSqDischarge: hasMass ? s.baseSqDischarge : null,
          endSqDischarge: hasMass ? s.endSqDischarge : null,
        },
      };
    });

  const rateIndex = new Map<number, string>();
  const conditionMeta = new Map<string, { label: string }>();
  for (const r of cleanCycling) {
    const cond = extractRowConditionKey(r);
    if (cond) {
      rateIndex.set(r.fileId, cond.key);
      if (!conditionMeta.has(cond.key)) conditionMeta.set(cond.key, { label: cond.label });
    } else {
      rateIndex.set(r.fileId, `unknown:${r.fileId}`);
    }
  }

  const statsRes = computeReplicateStats(cleanCycling, meta ?? undefined, {
    options,
    hubContext: hub,
    rateIndex,
    programTypeFilter: "cycling",
  });

  const cutoff = options.cutoffCycle ?? null;
  const buckets: SlimBucketRow[] = statsRes.buckets
    .filter((b) => b.n > 0)
    .map((bucket) => {
      const validMembers = bucket.members.filter((m) => m.status === "valid" && !m.unreachedCutoff);
      const retPairs = validMembers
        .map((m) => (isCexSummary(m.row) ? m.row.summary : null))
        .filter((s): s is CexOverviewSummary =>
          Boolean(s && s.retention != null && Number.isFinite(s.retention) && s.baseCycle != null && s.endCycle != null));
      const ends = retPairs.map((s) => s.endCycle!);
      const uniquePairs = new Set(retPairs.map((s) => `${s.baseCycle}:${s.endCycle}`));
      const retentionAligned =
        cutoff != null
          ? retPairs.length > 0 && retPairs.every((s) => s.endCycle === cutoff) && new Set(retPairs.map((s) => s.baseCycle)).size <= 1
          : uniquePairs.size === 1;

      const minEnd = ends.length ? Math.min(...ends) : null;
      const maxEnd = ends.length ? Math.max(...ends) : null;
      const endCycleLabel =
        cutoff != null
          ? `第 ${cutoff} 圈`
          : minEnd == null
            ? "—"
            : minEnd === maxEnd
              ? `第 ${minEnd} 圈`
              : `${minEnd}–${maxEnd} 圈`;

      let retentionLabel = "—";
      if (retPairs.length === 0) {
        retentionLabel = cutoff != null ? `无满 ${cutoff} 圈` : "—";
      } else if (retentionAligned) {
        retentionLabel = `${formatMeanSd(bucket.stats.retention, 1)}% (${bucket.stats.retention.n} 颗)`;
      } else if (minEnd === maxEnd) {
        retentionLabel = `起始圈不同 (${minEnd} 圈)`;
      } else {
        retentionLabel = `${minEnd}–${maxEnd} 圈，分开看`;
      }

      const condLabel = conditionMeta.get(bucket.rateBucket)?.label ?? bucket.rateBucket;
      const excluded = bucket.hubSampleId == null ? [] : [...(excludedBySampleId?.get(bucket.hubSampleId)?.values() ?? [])];
      const excludedCount = excluded.length;
      bucket.excludedCount = excludedCount;
      bucket.excludedFileIds = excluded.map(r => r.fileId);
      bucket.excludedDigests = [...new Set(excluded.flatMap(r => [r.digest, r.matchedDigest]).filter(Boolean))];

      return {
        bucket,
        conditionLabel: condLabel,
        conditionKey: bucket.rateBucket,
        excludedCount,
        retentionAligned,
        retentionLabel,
        endCycleLabel,
        retentionStats: retentionAligned ? bucket.stats.retention : null,
      };
    });

  return {
    buckets,
    unlinkedCount: cleanCycling.filter((r) => hub.resolvedEcByFileId?.[r.fileId]?.sampleId == null).length,
  };
}

export function resolveDefaultSlimViewMode(
  entry: SlimEntryKind,
  testFilter: SlimTestFilter,
  bucketCount: number,
): { mode: SlimViewMode; reason: string } {
  if (entry === "folder_menu") {
    return { mode: "cell", reason: "" };
  }
  if (testFilter === "cycling" && bucketCount > 0) {
    return { mode: "sample", reason: "" };
  }
  if (testFilter === "cycling" && bucketCount === 0) {
    return { mode: "cell", reason: "当前范围内暂无可按样品统计的常规循环，已自动切换为看单颗。" };
  }
  return { mode: "cell", reason: "当前测试类型按单份记录展示。" };
}

export function collectRateStageOptions(rows: readonly OverviewRow[]): SlimRateStageOption[] {
  const map = new Map<string, SlimRateStageOption>();
  for (const row of rows) {
    if (!isCexSummary(row) || row.summary.programType !== "rate_test") continue;
    const seenInFile = new Map<string, number>();
    for (const st of row.summary.rateStages ?? []) {
      const [value, unit] = st.cRate != null && st.cRate > 0 ? [st.cRate, "C"]
        : st.specificCurrentMaG != null && st.specificCurrentMaG > 0 ? [st.specificCurrentMaG, " mA/g"]
          : [st.currentMa, " mA"];
      if (!(value > 0)) continue;
      const base = `${numCompact(value)}${unit}`;
      const visit = (seenInFile.get(base) ?? 0) + 1;
      seenInFile.set(base, visit);
      const key = `${base}#${visit}`;
      const label = visit > 1 ? `回到 ${base}` : base;
      const prev = map.get(key);
      if (prev) prev.count += 1;
      else map.set(key, { key, label, count: 1, unit, value });
    }
  }
  return [...map.values()].sort((a, b) => {
    if (a.unit !== b.unit) return a.unit.localeCompare(b.unit);
    if (a.value !== b.value) return a.value - b.value;
    return a.key.localeCompare(b.key);
  });
}

export function readRateStageSq(row: OverviewRow, stageKey: string): number | null {
  if (!isCexSummary(row) || !stageKey) return null;
  if (!(row.summary.massMg && row.summary.massMg > 0)) return null;
  const seenInFile = new Map<string, number>();
  for (const st of row.summary.rateStages ?? []) {
    const [value, unit] = st.cRate != null && st.cRate > 0 ? [st.cRate, "C"]
      : st.specificCurrentMaG != null && st.specificCurrentMaG > 0 ? [st.specificCurrentMaG, " mA/g"]
        : [st.currentMa, " mA"];
    if (!(value > 0)) continue;
    const base = `${numCompact(value)}${unit}`;
    const visit = (seenInFile.get(base) ?? 0) + 1;
    seenInFile.set(base, visit);
    if (`${base}#${visit}` === stageKey) {
      return st.meanDischargeSq != null && Number.isFinite(st.meanDischargeSq) ? st.meanDischargeSq : null;
    }
  }
  return null;
}

function compareNullable(a: number | string | null | undefined, b: number | string | null | undefined, dir: SlimSortDir): number {
  const aMissing = a == null || (typeof a === "number" && !Number.isFinite(a)) || a === "";
  const bMissing = b == null || (typeof b === "number" && !Number.isFinite(b)) || b === "";
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1; // 空值永远排最后
  if (bMissing) return -1;
  const mult = dir === "asc" ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") return (a - b) * mult;
  return String(a).localeCompare(String(b), "zh-CN") * mult;
}

export function sortSlimCellRows(
  rows: readonly OverviewRow[],
  sortKey: string,
  sortDir: SlimSortDir,
  rateStageKey: string,
  sampleMap: ReadonlyMap<number, SlimSampleInfo>,
  cutoffCycle: number | null = null,
): OverviewRow[] {
  const getVal = (row: OverviewRow): number | string | null => {
    if (sortKey === "name") return `${sampleMap.get(row.fileId)?.sampleName ?? ""} ${row.fileName}`;
    if (sortKey === "rateStage") return readRateStageSq(row, rateStageKey);
    if (isCexSummary(row)) {
      const s = cycleAtTarget(row, cutoffCycle)!;
      const hasMass = s.massMg != null && s.massMg > 0;
      if (sortKey === "endCycle") return s.endCycle;
      if (sortKey === "firstSqDischarge") return hasMass ? s.firstSqDischarge : null;
      if (sortKey === "ice") return s.ice;
      if (sortKey === "endSqDischarge") return hasMass ? s.endSqDischarge : null;
      if (sortKey === "retention") return s.retention;
      if (sortKey === "stages") return s.rateStages?.length ?? 0;
    }
    if (isCvSummary(row)) {
      if (sortKey === "scanRate") return row.summary.scanRateVs;
      if (sortKey === "segments") return row.summary.measuredSegments;
      if (sortKey === "maxCurrent") return row.summary.maxCurrentMa;
      if (sortKey === "minCurrent") return row.summary.minCurrentMa;
    }
    if (isEisSummary(row)) {
      if (sortKey === "highFreqZReal") return row.summary.highFreqZRealOhm;
      if (sortKey === "lowFreqZMag") return row.summary.lowFreqZMagOhm;
      if (sortKey === "maxNegZImag") return row.summary.maxNegZImagOhm;
    }
    return row.fileName;
  };
  return [...rows].sort((a, b) => compareNullable(getVal(a), getVal(b), sortDir) || a.fileName.localeCompare(b.fileName, "zh-CN"));
}

export function sortSlimBuckets(
  buckets: readonly SlimBucketRow[],
  sortKey: string,
  sortDir: SlimSortDir,
): SlimBucketRow[] {
  const getVal = (b: SlimBucketRow): number | string | null => {
    switch (sortKey) {
      case "name": return b.bucket.groupName;
      case "n": return b.bucket.n;
      case "firstSqDischarge": return b.bucket.stats.firstSqDischarge.mean;
      case "ice": return b.bucket.stats.ice.mean;
      case "endSqDischarge": return b.bucket.stats.endSqDischarge.mean;
      case "retention": return b.retentionAligned ? (b.retentionStats?.mean ?? null) : null;
      default: return b.bucket.groupName;
    }
  };
  return [...buckets].sort((a, b) => compareNullable(getVal(a), getVal(b), sortDir) || a.bucket.groupName.localeCompare(b.bucket.groupName, "zh-CN"));
}

export function buildNewDataPartitions(params: {
  rows: readonly OverviewRow[];
  meta: ReplicateMetaPayload | null;
  ignores: readonly HubInboxIgnore[];
  tab: SlimNewDataTab;
}): {
  active: OverviewRow[];
  excludedOrIgnored: OverviewRow[];
  newCount: number;
  updatedCount: number;
  totalCount: number;
} {
  const { rows, meta, ignores, tab } = params;
  const ignoredKeys = new Set(ignores.map((it) => it.itemKey));
  const unread = rows.filter((r) => r.changeKind === "new" || r.changeKind === "updated");
  const newCount = unread.filter((r) => r.changeKind === "new").length;
  const updatedCount = unread.filter((r) => r.changeKind === "updated").length;
  const matchTab = (r: OverviewRow) => tab === "all" || r.changeKind === tab;
  const active: OverviewRow[] = [];
  const excludedOrIgnored: OverviewRow[] = [];
  for (const row of unread) {
    if (!matchTab(row)) continue;
    const isExcluded = isRowExcluded(row, meta);
    const isIgnored = Boolean(row.digest && ignoredKeys.has(`ec:${row.digest}`));
    if (isExcluded || isIgnored) excludedOrIgnored.push(row);
    else active.push(row);
  }
  return {
    active,
    excludedOrIgnored,
    newCount,
    updatedCount,
    totalCount: unread.length,
  };
}

/** 精简总览默认导出：生成明细前严格剔除所有已剔除记录，组头保留说明计数。 */
export function buildSlimExportPayload(params: {
  mode: SlimViewMode;
  testFilter: SlimTestFilter;
  buckets: readonly SlimBucketRow[];
  rows: readonly OverviewRow[];
  meta: ReplicateMetaPayload | null;
  sampleMap: ReadonlyMap<number, SlimSampleInfo>;
  rateStageKey: string;
  cutoffCycle: number | null;
}): { columns: string[]; rows: CellScalar[][] } {
  const { mode, testFilter, buckets, rows, meta, sampleMap, rateStageKey, cutoffCycle } = params;
  const safe = (v: number | null | undefined, digits = 2): CellScalar =>
    v != null && Number.isFinite(v) ? Number(v.toFixed(digits)) : null;

  if (mode === "sample" && testFilter === "cycling") {
    const columns = [
      "样品", "方案", "工况", "有效颗数", "已剔除(未计入)", "圈数",
      "首放均值(mAh/g)", "首放SD", "首放n",
      "首效均值(%)", "首效SD", "首效n",
      "末放均值(mAh/g)", "末放SD", "末放n",
      "保持率(%)", "保持率说明", "代表电池",
    ];
    const exportRows: CellScalar[][] = buckets.map((item) => {
      const b = item.bucket;
      const s = b.stats;
      const retMean = item.retentionAligned && item.retentionStats ? safe(item.retentionStats.mean, 2) : null;
      return [
        b.groupName,
        b.hubSchemeName,
        item.conditionLabel,
        b.n,
        item.excludedCount,
        item.endCycleLabel,
        safe(s.firstSqDischarge.mean),
        s.firstSqDischarge.n >= 2 ? safe(s.firstSqDischarge.sd) : null,
        s.firstSqDischarge.n,
        safe(s.ice.mean),
        s.ice.n >= 2 ? safe(s.ice.sd) : null,
        s.ice.n,
        safe(s.endSqDischarge.mean),
        s.endSqDischarge.n >= 2 ? safe(s.endSqDischarge.sd) : null,
        s.endSqDischarge.n,
        retMean,
        item.retentionLabel,
        b.rep?.row.fileName ?? "",
      ];
    });
    return { columns, rows: exportRows };
  }

  // 单颗模式导出：明确过滤已剔除项
  const cleanRows = rows.filter((r) => !isRowExcluded(r, meta));
  if (testFilter === "cycling") {
    return {
      columns: ["样品", "文件", "倍率/电压", cutoffCycle != null ? `统一第 ${cutoffCycle} 圈` : "有效至第几圈", "首放(mAh/g)", "首效(%)", "末放(mAh/g)", "保持率(%)", "备注"],
      rows: cleanRows.map((row) => {
        const info = sampleMap.get(row.fileId);
        const s = cycleAtTarget(row, cutoffCycle);
        const hasMass = Boolean(s && s.massMg && s.massMg > 0);
        const ann = resolveRowAnnotation(row, meta);
        const cond = extractRowConditionKey(row)?.label ?? "";
        return [
          info?.sampleName ?? "未归类",
          row.fileName,
          cond,
          s?.endCycle ?? null,
          hasMass ? safe(s?.firstSqDischarge) : null,
          safe(s?.ice),
          hasMass ? safe(s?.endSqDischarge) : null,
          safe(s?.retention),
          [s?.cutoffNote, ann?.note].filter(Boolean).join(" · "),
        ];
      }),
    };
  }
  if (testFilter === "rate_test") {
    return {
      columns: ["样品", "文件", "电压窗口", "档位数", `选中档(${rateStageKey || "未选"})`, "放电比容量(mAh/g)"],
      rows: cleanRows.map((row) => {
        const info = sampleMap.get(row.fileId);
        const s = isCexSummary(row) ? row.summary : null;
        return [
          info?.sampleName ?? "未归类",
          row.fileName,
          s?.voltageWindow || s?.measuredVoltageWindow || "",
          s?.rateStages?.length ?? 0,
          rateStageKey || "",
          safe(readRateStageSq(row, rateStageKey)),
        ];
      }),
    };
  }
  if (testFilter === "cv") {
    return {
      columns: ["样品", "文件", "电位范围(V)", "扫速(mV/s)", "段数", "最大电流(mA)", "最小电流(mA)"],
      rows: cleanRows.map((row) => {
        const info = sampleMap.get(row.fileId);
        const s = isCvSummary(row) ? row.summary : null;
        return [
          info?.sampleName ?? "未归类",
          row.fileName,
          s ? `${s.potentialMinV.toFixed(2)}–${s.potentialMaxV.toFixed(2)}` : "",
          s?.scanRateVs != null ? safe(s.scanRateVs * 1000, 2) : null,
          s?.measuredSegments ?? null,
          safe(s?.maxCurrentMa, 3),
          safe(s?.minCurrentMa, 3),
        ];
      }),
    };
  }
  if (testFilter === "eis") {
    return {
      columns: ["样品", "文件", "频率范围(Hz)", "高频Z′(Ω)", "低频阻抗(Ω)", "最大负虚部(Ω)", "拟合Rs(Ω)"],
      rows: cleanRows.map((row) => {
        const info = sampleMap.get(row.fileId);
        const s = isEisSummary(row) ? row.summary : null;
        return [
          info?.sampleName ?? "未归类",
          row.fileName,
          s ? `${s.freqMinHz}–${s.freqMaxHz}` : "",
          safe(s?.highFreqZRealOhm, 2),
          safe(s?.lowFreqZMagOhm, 2),
          safe(s?.maxNegZImagOhm, 2),
          s && !s.fitAmbiguous ? safe(s.fitRsOhm, 2) : null,
        ];
      }),
    };
  }
  return {
    columns: ["样品", "文件", "测试类型", "工况", "摘要"],
    rows: cleanRows.map((row) => {
      const info = sampleMap.get(row.fileId);
      const typeLabel = row.kind === "CV" ? "CV" : row.kind === "EIS" ? "EIS" : (isCexSummary(row) ? row.summary.programTypeLabel || row.summary.programType || "未知" : "未知");
      const cond = extractRowConditionKey(row)?.label ?? "";
      return [info?.sampleName ?? "未归类", row.fileName, typeLabel, cond, slimSummary(row, cutoffCycle)];
    }),
  };
}

export function formatSlimMetricLabel(metric: ReplicateMetricKey): string {
  switch (metric) {
    case "firstSqDischarge": return "首放比容量 (mAh/g)";
    case "ice": return "首效 (%)";
    case "endSqDischarge": return "末放比容量 (mAh/g)";
    case "retention": return "保持率 (%)";
    default: return metric;
  }
}
