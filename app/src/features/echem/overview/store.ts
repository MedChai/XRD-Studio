/** 电化学文件夹性能总览 Zustand 状态与智能分批加载调度（缓存先行 + 小文件优先、精准 cacheSource 统计与取消）。 */

import { create } from "zustand";
import { ecOverviewBatch, ecOverviewList, ecOverviewPrewarm } from "../../../services/engine";
import {
  DEFAULT_OVERVIEW_OPTIONS,
  DEFAULT_OVERVIEW_FILTERS,
  resetOverviewCondition,
  type ChangeFilter,
  type ConditionKey,
  type OverviewBatchItem,
  type OverviewCacheSource,
  type OverviewKind,
  type OverviewListItem,
  type OverviewOptions,
  type OverviewRow,
  type OverviewTarget,
  type ProgramTypeFilter,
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

export function overviewTargetKey(target: OverviewTarget): string {
  return `${target.rootId}:${target.scopeKey}:${target.version}`;
}

export interface OverviewStoreState {
  target: OverviewTarget | null;
  loadedTargetKey: string | null;
  hasLoaded: boolean;
  snapshotVersion: number | null;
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
    && state.target?.scopeKey === target.scopeKey
    && state.snapshotVersion === target.version
  ) {
    return false;
  }
  return true;
}

export const useOverviewStore = create<OverviewStoreState>((set, get) => {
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
        const delta = tallyBatchProgress(res.data.items);
        cachedCount += delta.cached;
        parsedCount += delta.parsed;
        failedCount += delta.failed;
        set((state) => ({
          rows: mergeBatchItems(state.rows, res.data.items),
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
    rows: [],
    tab: "cex",
    ...DEFAULT_OVERVIEW_FILTERS,
    collapsedFolders: new Set(),
    sort: null,
    selectedIds: new Set(),
    highlightedId: null,
    focus: null,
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
      set({
        ...(get().target?.rootId !== target.rootId
          ? { options: { ...get().options, baseCycleOverrides: {} }, tableRate: "", chartRate: "" } : {}),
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

      const collected: OverviewListItem[] = [];
      let cursor = 0;
      let latestVersion = target.version;
      while (true) {
        const res = await ecOverviewList({
          rootId: target.rootId,
          key: target.scopeKey,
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
