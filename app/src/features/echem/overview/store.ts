/** 电化学文件夹性能总览 Zustand 状态与智能分批加载调度（缓存先行 + 小文件优先、精准 cacheSource 统计与取消）。 */

import { create } from "zustand";
import {
  ecOverviewBatch,
  ecOverviewList,
  ecOverviewPrewarm,
  ecReplicateAnnotate,
  ecReplicateGroupAssign,
  ecReplicateGroupDelete,
  ecReplicateGroupRep,
  ecReplicateGroupSave,
  ecReplicateMetaLoad,
  engineCommand,
} from "../../../services/engine";
import type { HubLoadPayload, HubUnlinkedCountPayload } from "../../../types/hub";
import type {
  CustomReplicateGroup,
  ReplicateAnnotateItemInput,
  ReplicateMetaPayload,
  ReplicateViewMode,
} from "./replicates";

function initialHubContext(): HubLoadPayload {
  return {
    rootId: null,
    rootKey: "",
    schemes: [],
    samples: [],
    refs: [],
    xrdLinks: [],
    ecLinks: [],
    ignores: [],
    xrdTagsByDatasetId: {},
    resolvedEcByFileId: {},
    migratedLegacyGroupCount: 0,
  };
}

function initialUnlinkedCount(): HubUnlinkedCountPayload {
  return {
    rootId: null,
    rootPath: "",
    physicalPendingEcCount: 0,
    shaDupSkippedCount: 0,
    totalPendingEcCount: 0,
    noDischargePendingCount: 0,
    deadPendingCount: 0,
    snapshotDupPendingCount: 0,
    snapshotDupAllPendingCount: 0,
    strictValidPendingEcCount: 0,
    validPendingEcCount: 0,
    pendingXrdCount: 0,
    ignoredEcCount: 0,
  };
}

function initialReplicateMeta(): ReplicateMetaPayload {
  return {
    rootId: null,
    rootKey: "",
    annotationsByDigest: {},
    resolvedByFileId: {},
    groups: [],
    groupPrefs: {},
  };
}
import {
  DEFAULT_OVERVIEW_OPTIONS,
  DEFAULT_OVERVIEW_FILTERS,
  resetOverviewCondition,
  type ChangeFilter,
  type ConditionKey,
  type HubSampleFilter,
  type HubSchemeFilter,
  type OverviewBatchItem,
  type OverviewCacheSource,
  type OverviewKind,
  type OverviewListItem,
  type OverviewOptions,
  type OverviewRow,
  type OverviewTarget,
  type ProgramTypeFilter,
  type RateBucketMode,
  type SortSpec,
  type TerminalStatusFilter,
  type TimeFilterField,
  type TimeFilterPreset,
} from "./model";

const CACHE_BATCH_SIZE = 32;
const CEX_FIRST_BATCH_SIZE = 4;
const CEX_BATCH_SIZE = 12;
const CHI_BATCH_SIZE = 12;
const LIST_PAGE_LIMIT = 200;

export type OverviewBatchPhase = "idle" | "scanning" | "parsing" | "recomputing";
export type OverviewTableDensity = "compact" | "comfortable";
export type OverviewChartMode = "hbar" | "bar" | "scatter" | "replicate";
export interface OverviewSplitPref {
  percentage: number;
  collapsed: boolean;
}
export interface OverviewChartPref {
  mode: OverviewChartMode;
  repMetric: string;
  barMetric: string;
  xMetric: string;
  yMetric: string;
}

const SPLIT_PREFS_KEY = "xrd-ec-overview-split:v1";
const DENSITY_PREF_KEY = "xrd-ec-overview-density:v1";

function safeReadStorage(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeWriteStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    /* ignore storage failures */
  }
}

function loadSplitPrefs(): Record<string, OverviewSplitPref> {
  try {
    const raw = safeReadStorage(SPLIT_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, OverviewSplitPref>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function loadDensityPref(): OverviewTableDensity {
  return safeReadStorage(DENSITY_PREF_KEY) === "comfortable" ? "comfortable" : "compact";
}

import {
  encodeScopeKey,
  resolveTargetRequestScope,
} from "./scopeTree";

export function overviewScopePrefKey(
  target: Pick<OverviewTarget, "rootId" | "scopeKey" | "scopeKeys" | "directKeys"> | null,
): string {
  if (!target) return "default";
  const resolved = resolveTargetRequestScope(target);
  if (!resolved.scopeKeys && !resolved.directKeys) {
    return `${target.rootId}:${resolved.scopeKey || "__ROOT__"}`;
  }
  if ((resolved.scopeKeys?.length ?? 0) === 1 && (resolved.directKeys?.length ?? 0) === 0) {
    return `${target.rootId}:${resolved.scopeKeys![0] || "__ROOT__"}`;
  }
  return `${target.rootId}:${encodeScopeKey(target)}`;
}

export function overviewTargetKey(target: OverviewTarget): string {
  return `${target.rootId}:${encodeScopeKey(target)}:${target.version}`;
}

export interface OverviewStoreState {
  target: OverviewTarget | null;
  loadedTargetKey: string | null;
  hasLoaded: boolean;
  snapshotVersion: number | null;
  annotationRevision: number;
  ensureSampleRowsLoaded: (rootId: number, version: number, fileIds: number[],
    expected?: ReadonlyMap<number, string>, seenRevision?: number, signal?: AbortSignal, override?: OverviewOptions) => Promise<OverviewRow[]>;
  refreshSeenRows: (rootId: number, version: number, revision: number) => Promise<void>;
  rows: OverviewRow[];
  tab: OverviewKind;
  folderFilter: string;
  search: string;
  groupByFolder: boolean;
  collapsedFolders: Set<string>;
  sort: SortSpec | null;
  selectedIds: Set<number>;
  highlightedId: number | null;
  focus: { fileId: number; seq: number } | null;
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
  showUnlinkedInReplicate: boolean;
  viewMode: ReplicateViewMode;
  tableDensity: OverviewTableDensity;
  splitByScope: Record<string, OverviewSplitPref>;
  chartMode: OverviewChartMode;
  repMetric: string;
  chartBarMetric: string | null;
  chartXMetric: string | null;
  chartYMetric: string | null;
  replicateMeta: ReplicateMetaPayload;
  replicateLoading: boolean;
  replicateMetaStatus: "idle" | "loading" | "ready" | "error";
  replicateMetaRootId: number | null;
  replicateMetaError: string | null;
  hubContext: HubLoadPayload;
  hubLoading: boolean;
  unlinkedCount: HubUnlinkedCountPayload;
  expandedBucketIds: Set<string>;
  focusedBucketId: string | null;
  locate: (fileId: number | null) => void;
  setRate: (side: "table" | "chart", rate: string) => void;
  toggleSync: () => void;
  resetCondition: (key: ConditionKey | "filters" | "all") => void;
  setHideErrors: (hide: boolean) => void;
  setMinCycles: (min: number) => void;
  setChangeFilter: (value: ChangeFilter) => void;
  setTimeField: (field: TimeFilterField) => void;
  setTimePreset: (preset: TimeFilterPreset) => void;
  setTimeRange: (from: string, to: string) => void;
  setProgramTypeFilter: (value: ProgramTypeFilter) => void;
  setTerminalStatusFilter: (value: TerminalStatusFilter) => void;
  setHideMissingMass: (hide: boolean) => void;
  setWarningsOnly: (only: boolean) => void;
  setIncludeExcluded: (include: boolean) => void;
  setIsolateProgramInReplicate: (isolate: boolean) => void;
  setSplitReplicateByRate: (split: boolean) => void;
  setRateBucketMode: (mode: RateBucketMode) => void;
  setHubSchemeFilter: (scheme: HubSchemeFilter) => void;
  setHubSampleFilter: (sample: HubSampleFilter) => void;
  setHideNoDischarge: (hide: boolean) => void;
  setHideDeadCells: (hide: boolean) => void;
  setCollapseSnapshotDups: (collapse: boolean) => void;
  setShowUnlinkedInReplicate: (show: boolean) => void;
  setViewMode: (mode: ReplicateViewMode) => void;
  setTableDensity: (density: OverviewTableDensity) => void;
  setSplitPref: (scopeKey: string, pref: OverviewSplitPref) => void;
  setChartMode: (mode: OverviewChartMode) => void;
  setRepMetric: (metric: string) => void;
  setChartMetrics: (patch: { barMetric?: string | null; xMetric?: string | null; yMetric?: string | null }) => void;
  clearSelectedIds: (fileIds: number[]) => void;
  toggleBucketExpanded: (bucketId: string) => void;
  setAllBucketsExpanded: (bucketIds: string[], expanded: boolean) => void;
  focusBucket: (bucketId: string | null) => void;
  loadReplicateMeta: (target?: OverviewTarget | null) => Promise<void>;
  loadHubContext: (target?: OverviewTarget | null) => Promise<void>;
  loadUnlinkedCount: (target?: OverviewTarget | null) => Promise<void>;
  annotateCells: (items: ReplicateAnnotateItemInput[], rootId?: number) => Promise<{ ok: boolean; error?: string }>;
  saveCustomGroup: (params: {
    id?: number | null;
    name?: string;
    color?: string | null;
    note?: string;
    members?: { digest: string; relativePath?: string }[];
  }) => Promise<{ ok: boolean; group?: CustomReplicateGroup; error?: string }>;
  deleteCustomGroup: (params: {
    id: number;
    mode: "revert" | "merge";
    targetGroupId?: number | null;
  }) => Promise<{ ok: boolean; error?: string }>;
  assignGroupMembers: (params: {
    groupId: number | null;
    members?: { digest: string; relativePath?: string }[];
    resetAll?: boolean;
    pruneEmptyGroups?: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  setGroupRep: (params: {
    groupKey: string;
    repDigest: string | null;
    note?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  adjustBase: (row: OverviewRow, cycle: number | null) => Promise<void>;
  options: OverviewOptions;
  loadingList: boolean;
  loadingBatch: boolean;
  batchPhase: OverviewBatchPhase;
  batchDone: number;
  batchTotal: number;
  batchCached: number;
  batchParsed: number;
  batchFailed: number;
  batchCurrentFile: string;
  batchStartedAt: number | null;
  batchEtaSeconds: number | null;
  stale: boolean;
  error: string;
  cancelled: boolean;

  setTab: (tab: OverviewKind) => void;
  setFolderFilter: (folder: string) => void;
  setSearch: (search: string) => void;
  setGroupByFolder: (enabled: boolean) => void;
  toggleFolderCollapsed: (key: string) => void;
  toggleSort: (columnId: string) => void;
  toggleSelected: (fileId: number) => void;
  setSelectedForIds: (fileIds: number[], checked: boolean) => void;
  clearSelection: () => void;
  setHighlightedId: (fileId: number | null) => void;
  setOptions: (patch: Partial<OverviewOptions>) => void;

  /** 加载指定目录快照清单并按缓存先行、小文件优先分批汇总当前 Tab 行。 */
  loadTarget: (target: OverviewTarget, opts?: { preserveSelection?: boolean }) => Promise<void>;
  /** 仅按当前选项重新汇总已加载清单（用于修改基准圈 / 排除末圈 / 1C / 容差后）。 */
  recompute: (fileId?: number) => Promise<void>;
  /** 为尚未汇总或处于 pending 状态的当前 Tab 行继续分批汇总（切换 Tab 时触发优先加载）。 */
  prioritizeTab: (tab: OverviewKind) => void;
  cancelLoading: () => void;
  dismissCancelled: () => void;
}

let activeRequestId = 0;
let replicateMetaReqId = 0;
let hubLoadReqId = 0;
let unlinkedCountReqId = 0;

function toPendingRow(item: OverviewListItem): OverviewRow {
  return {
    fileId: item.fileId,
    path: item.path,
    relativePath: item.relativePath,
    folderPath: item.folderPath,
    fileName: item.fileName,
    kind: item.kind,
    digest: item.digest,
    size: item.size,
    mtimeNs: item.mtimeNs,
    changeKind: item.changeKind,
    seenRevision: item.seenRevision,
    firstSeenAt: item.firstSeenAt,
    cacheHint: item.cacheHint,
    state: "pending",
    stale: false,
  };
}

function resolveCacheSource(item: OverviewBatchItem): OverviewCacheSource {
  if (item.cacheSource === "memory" || item.cacheSource === "disk" || item.cacheSource === "none") {
    return item.cacheSource;
  }
  return item.cached ? "disk" : "none";
}

function mergeBatchItems(rows: OverviewRow[], items: OverviewBatchItem[]): OverviewRow[] {
  if (!items.length) return rows;
  const byId = new Map(items.map((item) => [item.fileId, item]));
  return rows.map((row) => {
    const updated = byId.get(row.fileId);
    if (!updated) return row;
    const cacheSource = resolveCacheSource(updated);
    if (updated.status === "error") {
      return {
        ...row,
        path: updated.path ?? row.path,
        relativePath: updated.relativePath ?? row.relativePath,
        folderPath: updated.folderPath ?? row.folderPath,
        fileName: updated.fileName ?? row.fileName,
        prevCycleCount: updated.prevCycleCount !== undefined ? updated.prevCycleCount : row.prevCycleCount,
        prevLastDischargeSpecific: updated.prevLastDischargeSpecific !== undefined ? updated.prevLastDischargeSpecific : row.prevLastDischargeSpecific,
        changeKind: updated.changeKind ?? row.changeKind,
        firstSeenAt: updated.firstSeenAt !== undefined ? updated.firstSeenAt : row.firstSeenAt,
        terminalStatus: updated.terminalStatus ?? row.terminalStatus,
        hasNoDischarge: updated.hasNoDischarge ?? row.hasNoDischarge,
        cacheSource,
        cached: cacheSource !== "none",
        state: "error",
        stale: updated.stale,
        error: updated.error || "解析失败",
        summary: undefined,
      };
    }
    return {
      ...row,
      path: updated.path ?? row.path,
      relativePath: updated.relativePath ?? row.relativePath,
      folderPath: updated.folderPath ?? row.folderPath,
      fileName: updated.fileName ?? row.fileName,
      digest: updated.digest ?? row.digest,
      size: updated.size ?? row.size,
      mtimeNs: updated.mtimeNs ?? row.mtimeNs,
      prevCycleCount: updated.prevCycleCount !== undefined ? updated.prevCycleCount : row.prevCycleCount,
      prevLastDischargeSpecific: updated.prevLastDischargeSpecific !== undefined ? updated.prevLastDischargeSpecific : row.prevLastDischargeSpecific,
      changeKind: updated.changeKind ?? row.changeKind,
      firstSeenAt: updated.firstSeenAt !== undefined ? updated.firstSeenAt : row.firstSeenAt,
      terminalStatus: updated.terminalStatus ?? row.terminalStatus,
      hasNoDischarge: updated.hasNoDischarge ?? row.hasNoDischarge,
      cacheSource,
      cached: cacheSource !== "none",
      state: "ok",
      stale: updated.stale,
      summary: updated.summary,
      error: undefined,
    };
  });
}

function isCacheHitHint(row: Pick<OverviewRow, "cacheHint">): boolean {
  return row.cacheHint === "memory" || row.cacheHint === "disk";
}

function normalizedSize(row: Pick<OverviewRow, "size">): number {
  return typeof row.size === "number" && Number.isFinite(row.size) && row.size >= 0
    ? row.size
    : Number.POSITIVE_INFINITY;
}

/**
 * 智能分批调度：
 * 1. 当前活跃 Tab 优先；
 * 2. 同类型内，已命中缓存（cacheHint === 'memory' | 'disk'）放最前大批量瞬间吐出；
 * 3. 未缓存文件按 size 从小到大排序；CEX 首批使用较小批大小（4）加速首屏出数，后续按 12 批并行喂给多进程池。
 */
function buildOrderedChunks(
  rows: Pick<OverviewRow, "fileId" | "kind" | "size" | "cacheHint">[],
  preferredTab: OverviewKind,
  idsFilter?: Set<number>,
): number[][] {
  const candidates = rows.filter((row) => !idsFilter || idsFilter.has(row.fileId));
  const groups: OverviewKind[] = [
    preferredTab,
    ...(["cex", "CV", "EIS"] as OverviewKind[]).filter((k) => k !== preferredTab),
  ];
  const chunks: number[][] = [];
  for (const kind of groups) {
    const kindRows = candidates.filter((row) => row.kind === kind);
    if (!kindRows.length) continue;
    const cached = kindRows.filter(isCacheHitHint);
    const uncached = kindRows
      .filter((row) => !isCacheHitHint(row))
      .map((row, idx) => ({ row, idx, size: normalizedSize(row) }))
      .sort((a, b) => (a.size === b.size ? a.idx - b.idx : a.size - b.size))
      .map((item) => item.row);

    // 缓存先行：大批量瞬间返回
    for (let i = 0; i < cached.length; i += CACHE_BATCH_SIZE) {
      chunks.push(cached.slice(i, i + CACHE_BATCH_SIZE).map((r) => r.fileId));
    }

    // 未缓存：小文件优先，CEX 首批更小以便 1~2s 出首行
    const steadySize = kind === "cex" ? CEX_BATCH_SIZE : CHI_BATCH_SIZE;
    let offset = 0;
    if (kind === "cex" && uncached.length > 0 && cached.length === 0) {
      const firstCount = Math.min(CEX_FIRST_BATCH_SIZE, uncached.length);
      chunks.push(uncached.slice(0, firstCount).map((r) => r.fileId));
      offset = firstCount;
    }
    for (let i = offset; i < uncached.length; i += steadySize) {
      chunks.push(uncached.slice(i, i + steadySize).map((r) => r.fileId));
    }
  }
  return chunks;
}

export function tallyBatchProgress(items: readonly OverviewBatchItem[]) {
  let cached = 0;
  let parsed = 0;
  let failed = 0;
  for (const item of items) {
    if (item.status === "error") {
      failed += 1;
      continue;
    }
    const source = resolveCacheSource(item);
    if (source === "memory" || source === "disk") cached += 1;
    else parsed += 1;
  }
  return { cached, parsed, failed };
}

export function shouldLoadOverviewTarget(
  target: OverviewTarget | null,
  state: Pick<OverviewStoreState, "loadedTargetKey" | "target" | "snapshotVersion" | "hasLoaded">,
): boolean {
  if (!target) return false;
  if (state.loadedTargetKey === overviewTargetKey(target)) return false;
  if (
    state.hasLoaded
    && state.target?.rootId === target.rootId
    && encodeScopeKey(state.target) === encodeScopeKey(target)
    && state.snapshotVersion === target.version
  ) {
    return false;
  }
  return true;
}

export const useOverviewStore = create<OverviewStoreState>((set, get) => {
  let sampleRequest = 0;
  let cacheKey = "";
  const sampleCache = new Map<number, OverviewRow>();
  const revisions = new Map<number, number>();
  const observe = (rootId: number, revision = 0) => {
    const floor = Math.max(revision, revisions.get(rootId) ?? 0);
    revisions.set(rootId, floor);
    return floor;
  };
  async function runBatches(
    reqId: number,
    rootId: number,
    version: number,
    chunks: number[][],
    options: OverviewOptions,
    phase: Exclude<OverviewBatchPhase, "idle" | "scanning"> = "parsing",
  ) {
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    if (total === 0) {
      if (reqId === activeRequestId) {
        set({
          loadingBatch: false,
          batchPhase: "idle",
          batchDone: 0,
          batchTotal: 0,
          batchCached: 0,
          batchParsed: 0,
          batchFailed: 0,
          batchCurrentFile: "",
          batchStartedAt: null,
          batchEtaSeconds: null,
        });
      }
      return;
    }
    const startedAt = Date.now();
    set({
      loadingBatch: true,
      batchPhase: phase,
      batchDone: 0,
      batchTotal: total,
      batchCached: 0,
      batchParsed: 0,
      batchFailed: 0,
      batchCurrentFile: "",
      batchStartedAt: startedAt,
      batchEtaSeconds: null,
      cancelled: false,
    });
    let done = 0;
    let cachedCount = 0;
    let parsedCount = 0;
    let failedCount = 0;
    for (const ids of chunks) {
      if (reqId !== activeRequestId) return;
      const idSet = new Set(ids);
      const currentRows = get().rows;
      const firstInChunk = currentRows.find((r) => idSet.has(r.fileId));
      const currentLabel = firstInChunk
        ? ids.length > 1
          ? `${firstInChunk.fileName} 等 ${ids.length} 个文件`
          : firstInChunk.fileName
        : "";
      set((state) => ({
        batchCurrentFile: currentLabel,
        rows: state.rows.map((row) => idSet.has(row.fileId) && row.state === "pending"
          ? { ...row, state: "loading" }
          : row),
      }));
      const res = await ecOverviewBatch({
        rootId,
        version,
        ids,
        options,
      });
      if (reqId !== activeRequestId) return;
      if (!res.ok) {
        failedCount += ids.length;
        set((state) => ({
          error: res.error || "汇总批次失败",
          rows: state.rows.map((row) => idSet.has(row.fileId)
            ? { ...row, state: "error", error: res.error || "汇总失败" }
            : row),
        }));
      } else {
        if (res.data.version !== version || (res.data.rootId != null && Number(res.data.rootId) !== rootId)) {
          set({ stale: true, loadingList: false, loadingBatch: false, batchPhase: "idle" });
          return;
        }
        const revision = observe(rootId, res.data.seenRevision);
        const late = (res.data.seenRevision ?? 0) < revision;
        const items = late
          ? res.data.items.map((item) => ({
            ...item,
            changeKind: undefined,
            prevCycleCount: undefined,
            prevLastDischargeSpecific: undefined,
          }))
          : res.data.items;
        const delta = tallyBatchProgress(res.data.items);
        cachedCount += delta.cached;
        parsedCount += delta.parsed;
        failedCount += delta.failed;
        set((state) => ({
          rows: mergeBatchItems(state.rows, items).map(row => idSet.has(row.fileId) ? { ...row, seenRevision: revision } : row),
          stale: state.stale || res.data.stale,
          snapshotVersion: res.data.version,
        }));
      }
      done += ids.length;
      const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
      const remaining = Math.max(0, total - done);
      const etaSeconds = remaining > 0 && done > 0
        ? Math.max(1, Math.round((elapsedSec / done) * remaining))
        : 0;
      set({
        batchDone: done,
        batchCached: cachedCount,
        batchParsed: parsedCount,
        batchFailed: failedCount,
        batchEtaSeconds: remaining > 0 ? etaSeconds : null,
      });
    }
    if (reqId === activeRequestId) {
      set({
        loadingBatch: false,
        batchPhase: "idle",
        batchCurrentFile: "",
        batchEtaSeconds: null,
      });
    }
  }

  return {
    target: null,
    loadedTargetKey: null,
    hasLoaded: false,
    snapshotVersion: null,
    annotationRevision: 0,
    refreshSeenRows: async (rootId, version, revision) => {
      if (observe(rootId, revision) > revision) return;
      const { target, snapshotVersion } = get();
      if (!target || target.rootId !== rootId || snapshotVersion !== version) return;
      const scope = resolveTargetRequestScope(target);
      let cursor: number | null = 0;
      const changes = new Map<number, OverviewListItem>();
      do {
        const page: Awaited<ReturnType<typeof ecOverviewList>> = await ecOverviewList({ rootId, version,
          key: scope.scopeKey, scopeKeys: scope.scopeKeys, directKeys: scope.directKeys,
          changeFilter: "new_or_updated", cursor, limit: LIST_PAGE_LIMIT });
        if (!page.ok || page.data.version !== version || get().target !== target ||
            (page.data.seenRevision ?? revision) < observe(rootId)) return;
        for (const item of page.data.items) changes.set(item.fileId, item);
        cursor = page.data.next;
      } while (cursor != null);
      set(state => ({ rows: state.rows.map(row => ({ ...row,
        changeKind: changes.get(row.fileId)?.changeKind ?? "seen", seenRevision: revision })) }));
    },
    ensureSampleRowsLoaded: async (rootId, version, fileIds, expected, seenRevision = 0, signal, override) => {
      const id = ++sampleRequest;
      const state = get();
      const options = override ?? state.options;
      const revision = observe(rootId, seenRevision);
      const key = JSON.stringify([rootId, version, revision, options]);
      if (cacheKey !== key) { sampleCache.clear(); cacheKey = key; }
      const expired = () => signal?.aborted || id !== sampleRequest || revision < observe(rootId) || (!override && get().options !== options);
      const requested = new Set(fileIds);
      const matches = (row: OverviewRow) => !row.stale && row.state === "ok" &&
        (!expected?.has(row.fileId) || expected.get(row.fileId) === row.digest);
      if (state.target?.rootId === rootId && state.snapshotVersion === version && JSON.stringify(state.options) === JSON.stringify(options)) {
        for (const row of state.rows) if (requested.has(row.fileId) && matches(row) &&
          (row.seenRevision ?? 0) >= revision) sampleCache.set(row.fileId, row);
      }
      const missing = [...requested].filter(fileId => {
        const row = sampleCache.get(fileId);
        return !row || !matches(row);
      });
      // 首批 4 份快速出数，后续按 12 份分批补齐（与性能总览策略一致，避免阻塞大文件）。
      for (let i = 0; i < missing.length; i += i === 0 ? 4 : 12) {
        if (expired()) return [];
        const batchSize = i === 0 ? 4 : 12;
        const res = await ecOverviewBatch({ rootId, version, ids: missing.slice(i, i + batchSize), options });
        if (expired() || !res.ok || (res.data.rootId != null && Number(res.data.rootId) !== rootId) || res.data.version !== version ||
          (res.data.seenRevision ?? revision) < revision) return [];
        observe(rootId, res.data.seenRevision);
        for (const item of res.data.items) {
          if (!requested.has(item.fileId) || !item.digest || !item.kind || item.stale) continue;
          const relPath = item.relativePath ?? "";
          const derivedName = item.fileName ?? (relPath ? relPath.split(/[\\/]/).pop() ?? relPath : "");
          const derivedFolder = item.folderPath ?? (relPath.includes("/") ? relPath.slice(0, relPath.lastIndexOf("/")) : "");
          const row = toPendingRow({ path: "", relativePath: relPath, folderPath: derivedFolder, fileName: derivedName, size: 0,
            mtimeNs: 0, ...item, digest: item.digest, kind: item.kind, seenRevision: res.data.seenRevision ?? revision });
          const [loaded] = mergeBatchItems([row], [item]);
          if (matches(loaded)) sampleCache.set(item.fileId, loaded);
        }
      }
      return expired() ? [] : [...requested].flatMap(fileId => {
        const row = sampleCache.get(fileId);
        return row && matches(row) ? [row] : [];
      });
    },
    rows: [],
    tab: "cex",
    ...DEFAULT_OVERVIEW_FILTERS,
    collapsedFolders: new Set(),
    sort: null,
    selectedIds: new Set(),
    highlightedId: null,
    focus: null,
    viewMode: "cell",
    tableDensity: loadDensityPref(),
    splitByScope: loadSplitPrefs(),
    chartMode: "hbar",
    repMetric: "endSqDischarge",
    chartBarMetric: null,
    chartXMetric: null,
    chartYMetric: null,
    showUnlinkedInReplicate: false,
    replicateMeta: initialReplicateMeta(),
    replicateLoading: false,
    replicateMetaStatus: "idle",
    replicateMetaRootId: null,
    replicateMetaError: null,
    hubContext: initialHubContext(),
    hubLoading: false,
    unlinkedCount: initialUnlinkedCount(),
    expandedBucketIds: new Set(),
    focusedBucketId: null,
    options: { ...DEFAULT_OVERVIEW_OPTIONS },
    loadingList: false,
    loadingBatch: false,
    batchPhase: "idle",
    batchDone: 0,
    batchTotal: 0,
    batchCached: 0,
    batchParsed: 0,
    batchFailed: 0,
    batchCurrentFile: "",
    batchStartedAt: null,
    batchEtaSeconds: null,
    stale: false,
    error: "",
    cancelled: false,

    setTab: (tab) => {
      set({ tab, folderFilter: "", focus: null, highlightedId: null });
      const state = get();
      if (state.rows.some((r) => r.kind === tab && r.state === "pending") && !state.loadingList) {
        state.prioritizeTab(tab);
      }
    },
    setFolderFilter: (folderFilter) => set({ folderFilter, focus: null }),
    setSearch: (search) => set({ search, focus: null }),
    setGroupByFolder: (groupByFolder) => set({ groupByFolder }),
    toggleFolderCollapsed: (key) => set((state) => {
      const next = new Set(state.collapsedFolders);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return { collapsedFolders: next };
    }),
    toggleSort: (columnId) => set((state) => {
      if (!state.sort || state.sort.columnId !== columnId) {
        return { sort: { columnId, direction: "desc" } };
      }
      if (state.sort.direction === "desc") {
        return { sort: { columnId, direction: "asc" } };
      }
      return { sort: null };
    }),
    toggleSelected: (fileId) => set((state) => {
      const next = new Set(state.selectedIds);
      if (next.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return { selectedIds: next };
    }),
    setSelectedForIds: (fileIds, checked) => set((state) => {
      const next = new Set(state.selectedIds);
      for (const id of fileIds) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return { selectedIds: next };
    }),
    clearSelection: () => set({ selectedIds: new Set() }),
    clearSelectedIds: (fileIds) => set((state) => {
      if (!fileIds.length) return state;
      const next = new Set(state.selectedIds);
      for (const id of fileIds) next.delete(id);
      return { selectedIds: next };
    }),
    setTableDensity: (tableDensity) => {
      safeWriteStorage(DENSITY_PREF_KEY, tableDensity);
      set({ tableDensity });
    },
    setSplitPref: (scopeKey, pref) => set((state) => {
      const next = { ...state.splitByScope, [scopeKey]: pref };
      safeWriteStorage(SPLIT_PREFS_KEY, JSON.stringify(next));
      return { splitByScope: next };
    }),
    setChartMode: (chartMode) => set({ chartMode }),
    setRepMetric: (repMetric) => set({ repMetric }),
    setChartMetrics: (patch) => set((state) => ({
      chartBarMetric: patch.barMetric !== undefined ? patch.barMetric : state.chartBarMetric,
      chartXMetric: patch.xMetric !== undefined ? patch.xMetric : state.chartXMetric,
      chartYMetric: patch.yMetric !== undefined ? patch.yMetric : state.chartYMetric,
    })),
    setHighlightedId: (highlightedId) => {
      if (get().highlightedId === highlightedId) return;
      set({ highlightedId });
    },
    locate: (fileId) => set((state) => {
      const row = state.rows.find((item) => item.fileId === fileId);
      if (!row || fileId == null) return { focus: null };
      const collapsedFolders = new Set(state.collapsedFolders);
      collapsedFolders.delete(row.folderPath || "__ROOT__");
      return { collapsedFolders, focus: { fileId, seq: (state.focus?.seq ?? 0) + 1 } };
    }),
    setRate: (side, rate) => set((state) => ({
      tableRate: state.syncRates || side === "table" ? rate : state.tableRate,
      chartRate: state.syncRates || side === "chart" ? rate : state.chartRate,
      focus: null,
    })),
    toggleSync: () => set((state) => ({
      syncRates: !state.syncRates, chartRate: state.tableRate, focus: null,
    })),
    setHideErrors: (hideErrors) => set({ hideErrors, focus: null }),
    setMinCycles: (minCycles) => set({ minCycles, focus: null }),
    setChangeFilter: (changeFilter) => set({ changeFilter, focus: null }),
    setTimeField: (timeField) => set({ timeField, focus: null }),
    setTimePreset: (timePreset) => set({ timePreset, focus: null }),
    setTimeRange: (timeFrom, timeTo) => set({ timeFrom, timeTo, timePreset: "custom", focus: null }),
    setProgramTypeFilter: (programTypeFilter) => set({ programTypeFilter, focus: null }),
    setTerminalStatusFilter: (terminalStatusFilter) => set({ terminalStatusFilter, focus: null }),
    setHideMissingMass: (hideMissingMass) => set({ hideMissingMass, focus: null }),
    setWarningsOnly: (warningsOnly) => set({ warningsOnly, focus: null }),
    setIncludeExcluded: (includeExcluded) => set({ includeExcluded, focus: null }),
    setIsolateProgramInReplicate: (isolateProgramInReplicate) => set({ isolateProgramInReplicate, focus: null }),
    setSplitReplicateByRate: (splitReplicateByRate) => set({ splitReplicateByRate, focus: null }),
    setRateBucketMode: (rateBucketMode) => set((state) => (
      state.rateBucketMode === rateBucketMode
        ? state
        : { rateBucketMode, tableRate: "", chartRate: "", focus: null }
    )),
    setHubSchemeFilter: (hubSchemeFilter) => set({ hubSchemeFilter, hubSampleFilter: "all", focus: null }),
    setHubSampleFilter: (hubSampleFilter) => set({ hubSampleFilter, focus: null }),
    setHideNoDischarge: (hideNoDischarge) => set({ hideNoDischarge, focus: null }),
    setHideDeadCells: (hideDeadCells) => set({ hideDeadCells, focus: null }),
    setCollapseSnapshotDups: (collapseSnapshotDups) => set({ collapseSnapshotDups, focus: null }),
    setShowUnlinkedInReplicate: (showUnlinkedInReplicate) => set({ showUnlinkedInReplicate }),
    setViewMode: (viewMode) => set({ viewMode, focus: null }),
    toggleBucketExpanded: (bucketId) => set((state) => {
      const next = new Set(state.expandedBucketIds);
      if (next.has(bucketId)) next.delete(bucketId);
      else next.add(bucketId);
      return { expandedBucketIds: next };
    }),
    setAllBucketsExpanded: (bucketIds, expanded) => set({
      expandedBucketIds: expanded ? new Set(bucketIds) : new Set(),
    }),
    focusBucket: (focusedBucketId) => set((state) => {
      if (!focusedBucketId) return { focusedBucketId: null };
      const next = new Set(state.expandedBucketIds);
      next.add(focusedBucketId);
      return { focusedBucketId, expandedBucketIds: next };
    }),
    loadReplicateMeta: async (explicitTarget) => {
      if (typeof ecReplicateMetaLoad !== "function") {
        const fallbackRoot = (explicitTarget ?? get().target)?.rootId ?? null;
        set({ replicateLoading: false, replicateMetaStatus: "error", replicateMetaRootId: fallbackRoot, replicateMetaError: "核对接口不可用" });
        return;
      }
      const reqId = ++replicateMetaReqId;
      const t = explicitTarget ?? get().target;
      const targetRootId = t?.rootId ?? null;
      const scopeReq = resolveTargetRequestScope(t);
      set({ replicateLoading: true, replicateMetaStatus: "loading", replicateMetaRootId: targetRootId, replicateMetaError: null });
      try {
        const res = await ecReplicateMetaLoad({
          rootId: targetRootId,
          scopeKey: scopeReq.scopeKey,
          ...(scopeReq.scopeKeys ? { scopeKeys: scopeReq.scopeKeys } : {}),
          ...(scopeReq.directKeys ? { directKeys: scopeReq.directKeys } : {}),
        });
        if (reqId !== replicateMetaReqId) return;
        if (res.ok) {
          set({ replicateMeta: res.data, replicateMetaStatus: "ready", replicateMetaRootId: targetRootId, replicateMetaError: null });
        } else {
          set({ replicateMetaStatus: "error", replicateMetaRootId: targetRootId, replicateMetaError: res.error || "核对失败" });
        }
      } catch (err) {
        if (reqId === replicateMetaReqId) {
          set({
            replicateMetaStatus: "error",
            replicateMetaRootId: targetRootId,
            replicateMetaError: err instanceof Error ? err.message : "核对失败",
          });
        }
      } finally {
        if (reqId === replicateMetaReqId) {
          set({ replicateLoading: false });
        }
      }
    },
    loadHubContext: async (explicitTarget) => {
      if (typeof engineCommand !== "function") return;
      const reqId = ++hubLoadReqId;
      const t = explicitTarget ?? get().target;
      set({ hubLoading: true });
      try {
        const res = await engineCommand<HubLoadPayload>("hub.load", {
          rootId: t?.rootId ?? null,
        });
        if (reqId !== hubLoadReqId) return;
        if (res.ok && res.data) {
          set({ hubContext: res.data });
        }
      } catch {
        /* 保持已有总样品库数据不因单次网络波动清空 */
      } finally {
        if (reqId === hubLoadReqId) {
          set({ hubLoading: false });
        }
      }
    },
    loadUnlinkedCount: async (explicitTarget) => {
      if (typeof engineCommand !== "function") return;
      const reqId = ++unlinkedCountReqId;
      const t = explicitTarget ?? get().target;
      if (!t || t.rootId == null) {
        set({ unlinkedCount: initialUnlinkedCount() });
        return;
      }
      const scopeReq = resolveTargetRequestScope(t);
      try {
        const res = await engineCommand<HubUnlinkedCountPayload>("hub.unlinked_count", {
          rootId: t.rootId,
          scopeKey: scopeReq.scopeKey,
          ...(scopeReq.scopeKeys ? { scopeKeys: scopeReq.scopeKeys } : {}),
          ...(scopeReq.directKeys ? { directKeys: scopeReq.directKeys } : {}),
        });
        if (reqId !== unlinkedCountReqId) return;
        if (res.ok && res.data) {
          set({ unlinkedCount: res.data });
        }
      } catch {
        /* 忽略计数刷新失败 */
      }
    },
    annotateCells: async (items, explicitRootId) => {
      if (typeof ecReplicateAnnotate !== "function") return { ok: false, error: "标注接口不可用" };
      const reqTarget = get().target;
      const rootId = explicitRootId ?? reqTarget?.rootId ?? null;
      const res = await ecReplicateAnnotate({ rootId, items });
      if (!res.ok) return { ok: false, error: res.error || "保存标注失败" };
      // await 返回后始终基于最新 currentTarget 刷新，避免拿过期目标覆盖新视图的 replicateMeta
      set(state => ({ annotationRevision: state.annotationRevision + 1 }));
      const latestTarget = get().target;
      if (latestTarget && latestTarget.rootId === rootId) {
        await get().loadReplicateMeta(latestTarget);
      }
      const touchesExclude = items.some((it) => typeof it.excluded === "boolean");
      if (touchesExclude) {
        const afterTarget = get().target;
        if (afterTarget && afterTarget.rootId === rootId) {
          void get().loadUnlinkedCount(afterTarget);
        }
        const updates = items.flatMap((it) => typeof it.excluded === "boolean"
          ? [{ digest: it.digest, excluded: it.excluded }]
          : []);
        // 性能总览与总样品库共享同一份生效文件夹范围：先就地更新 Hub 关联剔除态（含撤销），
        // 再按 Hub 已加载状态静默重拉全根 excluded，避免左侧「新/更」徽标滞后到整页刷新。
        await import("../../hub/store").then(({ useHubStore }) => {
          const hs = useHubStore.getState();
          hs.patchEcLinksExcluded?.(updates);
          const hubMulti = { scopeKeys: hs.inboxScopeKeys, directKeys: hs.inboxDirectKeys };
          const reloadInbox = hs.viewTab === "inbox" || hs.inbox != null;
          if (hs.loaded && typeof hs.loadHub === "function") {
            void hs.loadHub(hs.rootId, { skipUnlinkedCount: reloadInbox, silent: true });
          }
          void hs.refreshUnreadSummary?.();
          if (reloadInbox) {
            void hs.loadInbox(hs.rootId, hs.inboxScopeKey, hubMulti, { silent: true });
          } else if (!hs.loaded) {
            void hs.refreshUnlinkedCount(hs.rootId, hs.inboxScopeKey, hubMulti);
          }
        }).catch(() => { /* ignore optional hub refresh failure in isolated tests */ });
      }
      return { ok: true };
    },
    saveCustomGroup: async (params) => {
      if (typeof ecReplicateGroupSave !== "function") return { ok: false, error: "配方组接口不可用" };
      const rootId = get().target?.rootId ?? null;
      const res = await ecReplicateGroupSave({ ...params, rootId });
      if (!res.ok) return { ok: false, error: res.error || "保存配方组失败" };
      await get().loadReplicateMeta();
      return { ok: true, group: res.data.group };
    },
    deleteCustomGroup: async (params) => {
      if (typeof ecReplicateGroupDelete !== "function") return { ok: false, error: "配方组接口不可用" };
      const res = await ecReplicateGroupDelete(params);
      if (!res.ok) return { ok: false, error: res.error || "删除配方组失败" };
      await get().loadReplicateMeta();
      return { ok: true };
    },
    assignGroupMembers: async (params) => {
      if (typeof ecReplicateGroupAssign !== "function") return { ok: false, error: "分组接口不可用" };
      const rootId = get().target?.rootId ?? null;
      const res = await ecReplicateGroupAssign({ ...params, rootId });
      if (!res.ok) return { ok: false, error: res.error || "归组失败" };
      await get().loadReplicateMeta();
      return { ok: true };
    },
    setGroupRep: async (params) => {
      if (typeof ecReplicateGroupRep !== "function") return { ok: false, error: "代表样接口不可用" };
      const res = await ecReplicateGroupRep(params);
      if (!res.ok) return { ok: false, error: res.error || "设置代表样失败" };
      set(state => ({ annotationRevision: state.annotationRevision + 1 }));
      await get().loadReplicateMeta();
      return { ok: true };
    },
    setOptions: (patch) => set((state) => ({
      options: { ...state.options, ...patch }, focus: null,
      ...(patch.ref1cMaG !== undefined && patch.ref1cMaG !== state.options.ref1cMaG
        ? { tableRate: "", chartRate: "" } : {}),
    })),
    resetCondition: (key) => {
      const { options, ...filters } = resetOverviewCondition(get(), key);
      set({ ...filters, focus: null });
      if (options) {
        get().setOptions(options);
        void get().recompute();
      }
    },
    adjustBase: async (row, cycle) => {
      const overrides = { ...get().options.baseCycleOverrides };
      if (cycle == null) delete overrides[row.relativePath];
      else overrides[row.relativePath] = cycle;
      get().setOptions({ baseCycleOverrides: overrides });
      await get().recompute(row.fileId);
    },

    loadTarget: async (target, opts) => {
      const reqId = ++activeRequestId;
      const reqKey = overviewTargetKey(target);
      const preserve = opts?.preserveSelection === true;
      const prevSelected = preserve ? get().selectedIds : new Set<number>();
      // 主动进入性能总览时让后台预热任务让路
      void ecOverviewPrewarm({ cancel: true });
      const rootChanged = get().target?.rootId !== target.rootId;
      set({
        ...(rootChanged
          ? {
              options: { ...get().options, baseCycleOverrides: {} },
              tableRate: "",
              chartRate: "",
              focusedBucketId: null,
              replicateMeta: { ...get().replicateMeta, resolvedByFileId: {} },
              hubContext: { ...get().hubContext, resolvedEcByFileId: {} },
              unlinkedCount: initialUnlinkedCount(),
            }
          : {}),
        target,
        focus: null,
        loadedTargetKey: reqKey,
        hasLoaded: false,
        snapshotVersion: target.version,
        loadingList: true,
        loadingBatch: false,
        batchPhase: "scanning",
        batchDone: 0,
        batchTotal: 0,
        batchCached: 0,
        batchParsed: 0,
        batchFailed: 0,
        batchCurrentFile: "",
        batchStartedAt: null,
        batchEtaSeconds: null,
        stale: false,
        error: "",
        cancelled: false,
        rows: [],
        folderFilter: preserve ? get().folderFilter : "",
        highlightedId: null,
      });
      void get().loadReplicateMeta(target);
      void get().loadHubContext(target);
      void get().loadUnlinkedCount(target);

      const collected: OverviewListItem[] = [];
      const scopeReq = resolveTargetRequestScope(target);
      let cursor = 0;
      let latestVersion = target.version;
      while (true) {
        const res = await ecOverviewList({
          rootId: target.rootId,
          key: scopeReq.scopeKey,
          ...(scopeReq.scopeKeys ? { scopeKeys: scopeReq.scopeKeys } : {}),
          ...(scopeReq.directKeys ? { directKeys: scopeReq.directKeys } : {}),
          version: cursor === 0 ? undefined : latestVersion,
          cursor,
          limit: LIST_PAGE_LIMIT,
        });
        if (reqId !== activeRequestId) return;
        if (!res.ok) {
          set({ loadingList: false, batchPhase: "idle", error: res.error || "获取文件清单失败" });
          return;
        }
        latestVersion = res.data.version;
        const revision = observe(target.rootId, res.data.seenRevision);
        if (revision > (res.data.seenRevision ?? 0) && res.data.seenRevision != null) {
          set({ stale: true, loadingList: false, loadingBatch: false, batchPhase: "idle" });
          return;
        }
        collected.push(...res.data.items);
        if (res.data.next == null) break;
        cursor = res.data.next;
      }

      const rows = collected.map(toPendingRow);
      const validIds = new Set(rows.map((r) => r.fileId));
      const keptSelected = new Set([...prevSelected].filter((id) => validIds.has(id)));
      let nextTab = get().tab;
      if (!rows.some((r) => r.kind === nextTab)) {
        const fallback = (["cex", "CV", "EIS"] as OverviewKind[]).find((k) => rows.some((r) => r.kind === k));
        if (fallback) nextTab = fallback;
      }

      set({
        rows,
        tab: nextTab,
        hasLoaded: true,
        snapshotVersion: latestVersion,
        target: { ...target, version: latestVersion },
        selectedIds: keptSelected,
        loadingList: false,
      });

      const chunks = buildOrderedChunks(rows, nextTab);
      await runBatches(reqId, target.rootId, latestVersion, chunks, get().options, "parsing");
    },

    recompute: async (fileId) => {
      const state = get();
      if (!state.target || !state.rows.length) return;
      const ids = new Set(state.rows.filter((r) => r.kind === "cex" && (fileId == null || r.fileId === fileId))
        .map((r) => r.fileId));
      if (!ids.size) return;
      const reqId = ++activeRequestId;
      const version = state.snapshotVersion ?? state.target.version;
      set({
        error: "",
        cancelled: false,
        rows: state.rows.map((row) => ids.has(row.fileId)
          ? { ...row, state: "pending", summary: undefined, error: undefined } : row),
      });
      const pending = get().rows.filter((r) => !ids.has(r.fileId) && (r.state === "pending" || r.state === "loading"));
      const chunks = [...buildOrderedChunks(get().rows, state.tab, ids), ...buildOrderedChunks(pending, state.tab)];
      await runBatches(reqId, state.target.rootId, version, chunks, get().options, "recomputing");
    },

    prioritizeTab: (tab) => {
      const state = get();
      if (!state.target || state.loadingList) return;
      const pendingIds = new Set(
        state.rows.filter((r) => r.state === "pending" || r.state === "loading").map((r) => r.fileId),
      );
      if (!pendingIds.size) return;
      const reqId = ++activeRequestId;
      const version = state.snapshotVersion ?? state.target.version;
      const chunks = buildOrderedChunks(state.rows, tab, pendingIds);
      void runBatches(reqId, state.target.rootId, version, chunks, state.options, "parsing");
    },

    cancelLoading: () => {
      activeRequestId++;
      set((state) => ({
        loadingList: false,
        loadingBatch: false,
        batchPhase: "idle",
        batchCurrentFile: "",
        batchEtaSeconds: null,
        cancelled: true,
        rows: state.rows.map((row) => row.state === "loading" ? { ...row, state: "pending" } : row),
      }));
    },

    dismissCancelled: () => set({ cancelled: false }),
  };
});

/** 仅用于测试：暴露内部 batch merge、分片排序与进度统计逻辑。 */
export const __overviewStoreTest = { mergeBatchItems, buildOrderedChunks, toPendingRow, tallyBatchProgress };
