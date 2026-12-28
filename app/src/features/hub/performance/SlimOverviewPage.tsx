import * as Popover from "@radix-ui/react-popover";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Check,
  Download,
  GitCompare,
  MoreHorizontal,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { CapsuleButton, CapsuleIsland } from "../../../components/CapsuleIsland";
import { Button } from "../../../components/controls";
import { FloatingCapsuleDock } from "../../../components/FloatingCapsuleDock";
import { t } from "../../../i18n";
import { ecOverviewExport, ecOverviewList, isTauri, revealPath } from "../../../services/engine";
import { ReassignFiles } from "../ReassignFiles";
import { useSelectionStore, useUiStore } from "../../../stores";
import { useEcFolderWatchStore } from "../../echem/folderWatch";
import { openEcFiles, openComparedFiles } from "../../echem/open";
import { BULK_EXCLUDE_QUICK_REASONS, ExclusionBinDialog } from "../../echem/overview/ExclusionBinDialog";
import { DEFAULT_OVERVIEW_OPTIONS, validateBatchSize, type HubSchemeFilter, type OverviewRow } from "../../echem/overview/model";
import { isRowExcluded, type ReplicateMetricKey } from "../../echem/overview/replicates";
import {
  buildCustomOverviewTarget,
  hasExplicitMultiScope,
  resolveTargetRequestScope,
} from "../../echem/overview/scopeTree";
import { useOverviewStore } from "../../echem/overview/store";
import { useHubStore } from "../store";
import { NewDataPreviewBar } from "./NewDataPreviewBar";
import { SlimChart } from "./SlimChart";
import { SlimFilters } from "./SlimFilters";
import {
  buildNewDataPartitions,
  buildSlimCyclingBuckets,
  buildSlimExportPayload,
  collectRateStageOptions,
  computeSlimTestCounts,
  filterSlimRows,
  listCyclingConditions,
  resolveDefaultSlimViewMode,
  resolveSampleInfoByFileId,
  sortSlimBuckets,
  sortSlimCellRows,
  type SlimEntryKind,
  type SlimNewDataTab,
  type SlimSortDir,
  type SlimTestFilter,
  type SlimViewMode,
} from "./slimOverviewModel";
import { SlimTable } from "./SlimTable";

export function SlimOverviewPage({ navigation }: { navigation: ReactNode }) {
  const schemes = useHubStore((s) => s.schemes);
  const samples = useHubStore((s) => s.samples);
  const refs = useHubStore((s) => s.refs);
  const ignores = useHubStore((s) => s.ignores);
  const resolvedEcByFileId = useHubStore((s) => s.resolvedEcByFileId);
  const rootId = useHubStore((s) => s.rootId);
  const inboxScopeKey = useHubStore((s) => s.inboxScopeKey);
  const inboxScopeKeys = useHubStore((s) => s.inboxScopeKeys);
  const inboxDirectKeys = useHubStore((s) => s.inboxDirectKeys);
  const unreadSummary = useHubStore((s) => s.unreadSummary);
  const overviewIntent = useHubStore((s) => s.overviewIntent);
  const clearOverviewIntent = useHubStore((s) => s.clearOverviewIntent);
  const setNewDataSnapshot = useHubStore((s) => s.setNewDataSnapshot);
  const consumeNewDataSnapshot = useHubStore((s) => s.consumeNewDataSnapshot);
  const applyScope = useHubStore((s) => s.applyScope);
  const clearInboxScope = useHubStore((s) => s.clearInboxScope);
  const refreshUnreadSummary = useHubStore((s) => s.refreshUnreadSummary);
  const markFilesSeen = useHubStore((s) => s.markFilesSeen);
  const recomputing = useOverviewStore(s => s.batchPhase === "recomputing");
  const openSample = useHubStore((s) => s.openSample);
  const setViewTab = useHubStore((s) => s.setViewTab);

  const watchRoot = useEcFolderWatchStore((s) => s.root);
  const showToast = useUiStore((s) => s.showToast);

  const overviewRows = useOverviewStore((s) => s.rows);
  const overviewTarget = useOverviewStore((s) => s.target);
  const overviewError = useOverviewStore((s) => s.error);
  const loadingList = useOverviewStore((s) => s.loadingList);
  const loadingBatch = useOverviewStore((s) => s.loadingBatch);
  const batchDone = useOverviewStore((s) => s.batchDone);
  const batchTotal = useOverviewStore((s) => s.batchTotal);
  const replicateMeta = useOverviewStore((s) => s.replicateMeta);
  const options = useOverviewStore((s) => s.options);
  const loadTarget = useOverviewStore((s) => s.loadTarget);
  const loadReplicateMeta = useOverviewStore((s) => s.loadReplicateMeta);
  const ensureSampleRowsLoaded = useOverviewStore((s) => s.ensureSampleRowsLoaded);
  const setOptions = useOverviewStore((s) => s.setOptions);
  const annotateCells = useOverviewStore((s) => s.annotateCells);
  const setGroupRep = useOverviewStore((s) => s.setGroupRep);
  const cancelLoading = useOverviewStore((s) => s.cancelLoading);

  const effectiveRootId = rootId ?? watchRoot?.id ?? null;
  const effectiveRootName = watchRoot?.path ? (watchRoot.path.split(/[\\/]/).pop() || watchRoot.path) : "整个总文件夹";
  const effectiveVersion = watchRoot && watchRoot.id === effectiveRootId ? watchRoot.version : (unreadSummary?.version ?? 1);
  const hasScopedFilter = Boolean(inboxScopeKey) || hasExplicitMultiScope({ scopeKeys: inboxScopeKeys, directKeys: inboxDirectKeys });

  const scopeTarget = useMemo(() => {
    if (effectiveRootId == null) return null;
    const sel =
      (inboxScopeKeys?.length ?? 0) > 0 || (inboxDirectKeys?.length ?? 0) > 0
        ? { scopeKeys: inboxScopeKeys ?? [], directKeys: inboxDirectKeys ?? [] }
        : inboxScopeKey
          ? { scopeKeys: [inboxScopeKey], directKeys: [] }
          : { scopeKeys: [""], directKeys: [] };
    return buildCustomOverviewTarget({ rootId: effectiveRootId, version: effectiveVersion }, sel, effectiveRootName);
  }, [effectiveRootId, effectiveVersion, effectiveRootName, inboxScopeKey, inboxScopeKeys, inboxDirectKeys]);

  // 本地精简总览状态（仅 4 个筛选 + 视图模式 + 排序 + 勾选 + 曲线聚焦）
  const [entryKind, setEntryKind] = useState<SlimEntryKind>("hub");
  const [testFilter, setTestFilter] = useState<SlimTestFilter>("cycling");
  const [schemeFilter, setSchemeFilter] = useState<HubSchemeFilter>("all");
  const [sampleFilter, setSampleFilter] = useState<number | "all">("all");
  const [conditionKey, setConditionKey] = useState("");
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<SlimViewMode>("sample");
  const [modeManuallyPicked, setModeManuallyPicked] = useState(false);
  const [sortKey, setSortKey] = useState("name");
  const [sortDir, setSortDir] = useState<SlimSortDir>("asc");
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [showChart, setShowChart] = useState(false);
  const [chartMetric, setChartMetric] = useState<ReplicateMetricKey>("firstSqDischarge");
  const [rateStageKey, setRateStageKey] = useState("");
  const [focusFileId, setFocusFileId] = useState<number | null>(null);
  const [focusedBucketId, setFocusedBucketId] = useState<string | null>(null);

  // 新数据一键预览临时状态（快照上移到 useHubStore，跳曲线再返回绝不丢失）
  const [newDataActive, setNewDataActive] = useState(false);
  const [newDataTab, setNewDataTab] = useState<SlimNewDataTab>("all");
  const [newDataRows, setNewDataRows] = useState<OverviewRow[]>([]);
  const [newDataLoading, setNewDataLoading] = useState(false);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);

  // 剔除站与撤销提示
  const [binOpen, setBinOpen] = useState(false);
  const [binFilterDigests, setBinFilterDigests] = useState<string[] | undefined>(undefined);
  const [binFileIds, setBinFileIds] = useState<number[]>();
  const [binFilterLabel, setBinFilterLabel] = useState("");
  const [excludePopoverOpen, setExcludePopoverOpen] = useState(false);
  const [excludeCustomReason, setExcludeCustomReason] = useState("");
  const [undoExclude, setUndoExclude] = useState<{ items: { digest: string; relativePath?: string; fileName?: string }[]; count: number } | null>(null);
  useEffect(() => { setSelectedIds(new Set()); setUndoExclude(null); }, [effectiveRootId]);
  const [assignOpen, setAssignOpen] = useState(false);
  const [exportPath, setExportPath] = useState("");

  // 自动加载当前共享文件夹范围数据（仅在范围变化时触发，不丢弃筛选或切走用户）
  const lastScopeKeyRef = useRef("");
  useEffect(() => {
    if (!scopeTarget) return;
    const key = JSON.stringify([scopeTarget.rootId, scopeTarget.version, scopeTarget.scopeKey, scopeTarget.scopeKeys ?? [], scopeTarget.directKeys ?? []]);
    if (lastScopeKeyRef.current === key && overviewTarget?.rootId === scopeTarget.rootId) return;
    lastScopeKeyRef.current = key;
    void loadTarget(scopeTarget, { preserveSelection: false });
    void refreshUnreadSummary();
  }, [scopeTarget, overviewTarget?.rootId, loadTarget, refreshUnreadSummary]);

  const enterNewDataPreview = useCallback((initialTab: SlimNewDataTab = "all", returnTab: "archive" | "overview" | "inbox" = "overview") => {
    if (!newDataActive && !useHubStore.getState().newDataSnapshot) {
      setNewDataSnapshot({
        testFilter,
        schemeFilter,
        sampleFilter,
        conditionKey,
        search,
        viewMode,
        sortKey,
        sortDir,
        selectedIds: [...selectedIds],
        scrollTop: tableScrollRef.current?.scrollTop ?? 0,
        cutoffCycle: options.cutoffCycle ?? null,
        returnTab,
        focusFileId,
      });
    }
    setNewDataTab(initialTab);
    setNewDataActive(true);
    setSelectedIds(new Set());
  }, [newDataActive, setNewDataSnapshot, testFilter, schemeFilter, sampleFilter, conditionKey, search, viewMode, sortKey, sortDir, selectedIds, options.cutoffCycle, focusFileId]);

  const exitNewDataPreview = useCallback(() => {
    const snap = consumeNewDataSnapshot();
    setNewDataActive(false);
    if (snap) {
      setTestFilter(snap.testFilter);
      setSchemeFilter(snap.schemeFilter);
      setSampleFilter(snap.sampleFilter);
      setConditionKey(snap.conditionKey);
      setSearch(snap.search);
      setViewMode(snap.viewMode);
      setSortKey(snap.sortKey);
      setSortDir(snap.sortDir);
      setSelectedIds(new Set(snap.selectedIds));
      if (snap.cutoffCycle !== useOverviewStore.getState().options.cutoffCycle) {
        setOptions({ cutoffCycle: snap.cutoffCycle });
        void useOverviewStore.getState().recompute();
      }
      setFocusFileId(snap.focusFileId);
      if (snap.returnTab && snap.returnTab !== "overview") {
        setViewTab(snap.returnTab);
      } else {
        requestAnimationFrame(() => {
          if (tableScrollRef.current) {
            tableScrollRef.current.scrollTop = snap.scrollTop;
          }
        });
      }
    }
  }, [consumeNewDataSnapshot, setOptions, setViewTab]);

  // 响应入口意图（档案速览卡、看这份样品、看同方案、文件夹右键、新数据胶囊）
  const handledIntentSeqRef = useRef(0);
  useEffect(() => {
    if (!overviewIntent || overviewIntent.seq === handledIntentSeqRef.current) return;
    handledIntentSeqRef.current = overviewIntent.seq;
    setEntryKind(overviewIntent.entry);
    setModeManuallyPicked(false);

    if (overviewIntent.newDataPreview) {
      enterNewDataPreview(overviewIntent.newDataTab ?? "all", overviewIntent.newDataReturnTab ?? "overview");
      clearOverviewIntent();
      return;
    }

    setNewDataActive(false);
    if (overviewIntent.entry === "folder_menu") {
      setSchemeFilter("all");
      setSampleFilter("all");
      setConditionKey("");
      setViewMode("cell");
      setTestFilter(overviewIntent.testFilter ?? "all");
    } else {
      if (overviewIntent.sampleId != null) {
        setSampleFilter(overviewIntent.sampleId);
        setSchemeFilter("all");
      } else if (overviewIntent.schemeId != null) {
        setSchemeFilter(overviewIntent.schemeId);
        setSampleFilter("all");
      }
      if (overviewIntent.testFilter) {
        setTestFilter(overviewIntent.testFilter);
      }
    }
    if (overviewIntent.focusFileId != null) setFocusFileId(overviewIntent.focusFileId);
    if (overviewIntent.bucketId != null) setFocusedBucketId(overviewIntent.bucketId);
    clearOverviewIntent();
  }, [overviewIntent, enterNewDataPreview, clearOverviewIntent]);

  // 加载新数据预览列表（仅按共享范围拉取 new_or_updated，并按需补读摘要）
  const loadNewDataList = useCallback(async () => {
    if (!scopeTarget) {
      setNewDataRows([]);
      return;
    }
    setNewDataLoading(true);
    try {
      const scopeReq = resolveTargetRequestScope(scopeTarget);
      const collected: OverviewRow[] = [];
      let cursor: number | null = 0;
      let ver = scopeTarget.version;
      while (cursor != null) {
        const res = await ecOverviewList({
          rootId: scopeTarget.rootId,
          version: cursor === 0 ? undefined : ver,
          key: scopeReq.scopeKey,
          scopeKeys: scopeReq.scopeKeys,
          directKeys: scopeReq.directKeys,
          changeFilter: "new_or_updated",
          cursor,
          limit: 200,
        });
        if (!res.ok) break;
        ver = res.data.version;
        for (const item of res.data.items) {
          collected.push({
            fileId: item.fileId,
            path: item.path,
            relativePath: item.relativePath,
            folderPath: item.folderPath,
            fileName: item.fileName,
            kind: item.kind,
            digest: item.digest,
            size: item.size,
            mtimeNs: item.mtimeNs,
            prevCycleCount: item.prevCycleCount,
            prevLastDischargeSpecific: item.prevLastDischargeSpecific,
            changeKind: item.changeKind,
            seenRevision: item.seenRevision ?? res.data.seenRevision,
            firstSeenAt: item.firstSeenAt,
            cacheHint: item.cacheHint,
            state: "pending",
            stale: false,
          });
        }
        cursor = res.data.next;
      }
      setNewDataRows(collected);
      if (collected.length > 0) {
        const ids = collected.map((r) => r.fileId);
        const expected = new Map(collected.map((r) => [r.fileId, r.digest]));
        const loaded = await ensureSampleRowsLoaded(
          scopeTarget.rootId,
          ver,
          ids,
          expected,
          unreadSummary?.seenRevision ?? 0, undefined, DEFAULT_OVERVIEW_OPTIONS,
        );
        const byId = new Map(loaded.map((r) => [r.fileId, r]));
        setNewDataRows((prev) => prev.map((r) => {
          const hit = byId.get(r.fileId);
          return hit ? { ...r, ...hit, changeKind: r.changeKind } : r;
        }));
      }
    } finally {
      setNewDataLoading(false);
    }
  }, [scopeTarget, ensureSampleRowsLoaded, unreadSummary?.seenRevision]);

  useEffect(() => {
    if (newDataActive) {
      void loadNewDataList();
      if (scopeTarget) void loadReplicateMeta(scopeTarget);
    }
  }, [newDataActive, loadNewDataList, loadReplicateMeta, scopeTarget]);

  const hubContext = useMemo(
    () => ({ schemes, samples, refs, resolvedEcByFileId }),
    [schemes, samples, refs, resolvedEcByFileId],
  );
  const sampleMap = useMemo(() => resolveSampleInfoByFileId(hubContext), [hubContext]);

  const nonExcludedRows = useMemo(
    () => overviewRows.filter((r) => !isRowExcluded(r, replicateMeta)),
    [overviewRows, replicateMeta],
  );
  const excludedTotal = useMemo(
    () => overviewRows.filter((r) => isRowExcluded(r, replicateMeta)).length,
    [overviewRows, replicateMeta],
  );

  const testCounts = useMemo(() => computeSlimTestCounts(nonExcludedRows), [nonExcludedRows]);
  const cyclingConditions = useMemo(() => listCyclingConditions(nonExcludedRows), [nonExcludedRows]);

  const filtered = useMemo(
    () => filterSlimRows({
      rows: overviewRows,
      meta: replicateMeta,
      sampleMap,
      testFilter,
      schemeFilter,
      sampleFilter,
      conditionKey,
      search,
    }),
    [overviewRows, replicateMeta, sampleMap, testFilter, schemeFilter, sampleFilter, conditionKey, search],
  );

  const bucketRes = useMemo(
    () => buildSlimCyclingBuckets({
      rows: filtered.activeRows,
      meta: replicateMeta,
      hub: hubContext,
      options,
      excludedBySampleId: filtered.excludedBySampleId,
    }),
    [filtered.activeRows, filtered.excludedBySampleId, replicateMeta, hubContext, options],
  );

  // 未手动切换视角时，按入口规则自动贴合默认视角
  const defaultModeInfo = useMemo(
    () => resolveDefaultSlimViewMode(entryKind, testFilter, bucketRes.buckets.length),
    [entryKind, testFilter, bucketRes.buckets.length],
  );

  useEffect(() => {
    if (!modeManuallyPicked) {
      setViewMode(defaultModeInfo.mode);
    }
  }, [defaultModeInfo.mode, modeManuallyPicked]);

  const rateStageOptions = useMemo(() => collectRateStageOptions(filtered.activeRows), [filtered.activeRows]);
  useEffect(() => {
    if (testFilter === "rate_test" && rateStageOptions.length > 0 && !rateStageOptions.some((s) => s.key === rateStageKey)) {
      setRateStageKey(rateStageOptions[0].key);
    }
  }, [testFilter, rateStageOptions, rateStageKey]);

  const sortedBuckets = useMemo(
    () => sortSlimBuckets(bucketRes.buckets, sortKey, sortDir),
    [bucketRes.buckets, sortKey, sortDir],
  );
  const sortedRows = useMemo(
    () => sortSlimCellRows(filtered.activeRows, sortKey, sortDir, rateStageKey, sampleMap, options.cutoffCycle),
    [filtered.activeRows, sortKey, sortDir, rateStageKey, sampleMap, options.cutoffCycle],
  );

  const newDataParts = useMemo(
    () => buildNewDataPartitions({ rows: newDataRows, meta: replicateMeta, ignores, tab: newDataTab }),
    [newDataRows, replicateMeta, ignores, newDataTab],
  );

  const sampleNameByFileId = useMemo(() => {
    const map = new Map<number, string>();
    for (const [id, info] of sampleMap) map.set(id, info.sampleName);
    return map;
  }, [sampleMap]);

  const handleSort = (key: string) => {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  const handleToggleSelectId = (fileId: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return next;
    });
  };

  const handleToggleSelectAll = (fileIds: number[], checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of fileIds) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const handleClearFilters = () => {
    setSchemeFilter("all");
    setSampleFilter("all");
    setConditionKey("");
    setSearch("");
  };

  const handleOpenCurve = useCallback((row: OverviewRow) => {
    if (!row.path) {
      showToast("error", "原文件路径不可用，请刷新目录后重试");
      return;
    }
    setFocusFileId(row.fileId);
    useSelectionStore.getState().setWorkspaceReturnContext({
      fromWorkspace: "hub",
      hubTab: "overview",
      newDataPreview: newDataActive,
      focusFileId: row.fileId,
      label: newDataActive ? "返回新数据预览" : "返回性能总览",
    });
    void openEcFiles([row.path]);
  }, [newDataActive, showToast]);

  const selectedRows = useMemo(() => {
    const members = viewMode === "sample" && testFilter === "cycling"
      ? new Set(sortedBuckets.flatMap(b => b.bucket.members.filter(m => m.status === "valid").map(m => m.row.fileId))) : null;
    return sortedRows.filter(r => selectedIds.has(r.fileId) && (!members || members.has(r.fileId)) && !r.stale && !!r.digest);
  }, [sortedRows, sortedBuckets, selectedIds, viewMode, testFilter]);
  const visibleIds = useMemo(() => new Set(selectedRows.map(r => r.fileId)), [selectedRows]);
  useEffect(() => {
    if (loadingList || loadingBatch || newDataActive || visibleIds.size === selectedIds.size) return;
    showToast("success", t.hubActions.removed(selectedIds.size - visibleIds.size));
    setSelectedIds(visibleIds);
  }, [loadingList, loadingBatch, newDataActive, visibleIds, selectedIds, showToast]);
  const selectedBuckets = useMemo(() => !selectedRows.length ? [] : sortSlimBuckets(buildSlimCyclingBuckets({
    rows: selectedRows, meta: replicateMeta, hub: hubContext, options,
  }).buckets, sortKey, sortDir), [selectedRows, replicateMeta, hubContext, options, sortKey, sortDir]);
  const exportDisabled = loadingList || loadingBatch || overviewRows.some(r => r.stale || r.state === "pending" || r.state === "loading");

  const handleCompareSelected = useCallback(() => {
    const valid = selectedRows.filter((r) => r.state === "ok" && Boolean(r.path) && !isRowExcluded(r, replicateMeta));
    if (valid.length !== selectedRows.length) showToast("error", t.hubActions.partial(selectedRows.length - valid.length));
    const kinds = new Set(valid.map((r) => r.kind));
    if (kinds.size > 1) {
      showToast("error", "选同一种测试再对比（请勿混选蓝电、CV 与 EIS）");
      return;
    }
    const check = validateBatchSize(valid.length, 64);
    if (!check.ok) {
      showToast("error", check.message);
      return;
    }
    useSelectionStore.getState().setWorkspaceReturnContext({
      fromWorkspace: "hub",
      hubTab: "overview",
      focusFileId: valid[0]?.fileId ?? null,
      label: "返回性能总览",
    });
    void openComparedFiles(valid);
  }, [selectedRows, replicateMeta, showToast]);

  const handleExport = useCallback(async (onlySelected: boolean) => {
    const rowsToExport = onlySelected ? selectedRows : sortedRows;
    if (exportDisabled) return;
    const bucketsToExport = onlySelected ? selectedBuckets : sortedBuckets;
    const payload = buildSlimExportPayload({
      mode: viewMode,
      testFilter,
      buckets: bucketsToExport,
      rows: rowsToExport,
      meta: replicateMeta,
      sampleMap,
      rateStageKey,
      cutoffCycle: options.cutoffCycle ?? null,
    });
    if (!payload.rows.length) return showToast("error", t.hubActions.noRows);
    try {
      let path: string | undefined;
      if (isTauri) {
        const { save } = await import("@tauri-apps/plugin-dialog");
        const chosen = await save({ defaultPath: t.hubActions.exportName, filters: [{ name: "XLSX", extensions: ["xlsx"] }] });
        if (!chosen) return;
        path = chosen;
      }
      const res = await ecOverviewExport({ format: "xlsx", path, overwrite: Boolean(path), ...payload });
      if (!res.ok) return showToast("error", res.error || t.hubActions.failure);
      setExportPath(res.data.path);
    } catch { showToast("error", t.hubActions.failure); }
  }, [exportDisabled, selectedRows, sortedRows, sortedBuckets, selectedBuckets, viewMode, testFilter, replicateMeta, sampleMap, rateStageKey, options.cutoffCycle, showToast]);

  const handleBulkExclude = useCallback(async (reason: string) => {
    if (effectiveRootId == null || selectedRows.length === 0) return;
    const items = selectedRows.map((r) => ({
      digest: r.digest,
      relativePath: r.relativePath || undefined,
      fileName: r.fileName,
      excluded: true,
      excludeReason: reason,
    }));
    const res = await annotateCells(items, effectiveRootId);
    setExcludePopoverOpen(false);
    setExcludeCustomReason("");
    if (!res.ok) {
      showToast("error", res.error || "移入剔除站失败");
      return;
    }
    setUndoExclude({ items, count: items.length });
    setSelectedIds(new Set());
    showToast("success", `已将 ${items.length} 份文件移入剔除站`);
  }, [effectiveRootId, selectedRows, annotateCells, showToast]);

  const handleUndoExclude = useCallback(async () => {
    if (!undoExclude || effectiveRootId == null) return;
    const payload = undoExclude;
    setUndoExclude(null);
    const res = await annotateCells(
      payload.items.map((it) => ({ ...it, excluded: false })),
      effectiveRootId,
    );
    if (res.ok) showToast("success", `已恢复 ${payload.count} 份文件`);
    else showToast("error", res.error || "撤销失败");
  }, [undoExclude, effectiveRootId, annotateCells, showToast]);

  const handleMarkSeenRows = useCallback(async (rows: readonly OverviewRow[]) => {
    const items = rows.map((r) => ({ fileId: r.fileId, digest: r.digest }));
    if (items.length === 0) return;
    const updated = await markFilesSeen(items, scopeTarget?.version);
    showToast("success", updated > 0 ? `已将 ${updated} 份标为已读` : "所选文件已为已读");
    if (newDataActive) {
      const seenSet = new Set(rows.map((r) => r.fileId));
      setNewDataRows((prev) => prev.filter((r) => !seenSet.has(r.fileId)));
    }
  }, [markFilesSeen, scopeTarget?.version, showToast, newDataActive]);

  const handleSetRep = useCallback(async (groupKey: string, repDigest: string | null, fileName?: string) => {
    const res = await setGroupRep({ groupKey, repDigest });
    if (!res.ok) showToast("error", res.error || "设置代表失败");
    else showToast("success", repDigest ? `已将「${fileName ?? ""}」设为代表` : "已取消代表标记");
  }, [setGroupRep, showToast]);

  const handleRefresh = useCallback(() => {
    if (scopeTarget) void loadTarget(scopeTarget, { preserveSelection: true });
    void refreshUnreadSummary();
    if (newDataActive) void loadNewDataList();
  }, [scopeTarget, loadTarget, refreshUnreadSummary, newDataActive, loadNewDataList]);

  const st = t.slimOverview;
  const folderMissing =
    effectiveRootId == null
    || !scopeTarget
    || (!watchRoot && overviewRows.length === 0 && !loadingList && !loadingBatch && Boolean(overviewError));

  if (folderMissing) {
    return (
      <div className="relative flex min-h-0 flex-1 flex-col">
        <FloatingCapsuleDock position="top" align="left" offsetPx={10}>{navigation}</FloatingCapsuleDock>
        <div className="hub-muted flex flex-1 flex-col items-center justify-center gap-3 p-6">
          <p className="text-[13px]">{st.noFolderHint}</p>
          <Button kind="secondary" onClick={() => useSelectionStore.getState().selectCex()}>
            {st.chooseFolder}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="hub-slim-canvas relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-app)]" data-slim-overview-page="true">
      {!newDataActive && (
        <SlimFilters
          navigation={navigation}
          scopeTarget={scopeTarget}
          rootName={effectiveRootName}
          hasScopedFilter={hasScopedFilter}
          onApplyScope={(next) => applyScope(next, { persist: true })}
          onClearScope={clearInboxScope}
          schemes={schemes}
          samples={samples}
          refs={refs}
          schemeFilter={schemeFilter}
          sampleFilter={sampleFilter}
          onSelectScheme={setSchemeFilter}
          onSelectSample={setSampleFilter}
          testFilter={testFilter}
          testCounts={testCounts}
          conditions={cyclingConditions}
          conditionKey={conditionKey}
          onSelectTest={(next) => {
            setTestFilter(next);
            if (next !== "cycling") setConditionKey("");
            setModeManuallyPicked(false);
          }}
          onSelectCondition={setConditionKey}
          search={search}
          onSearchChange={setSearch}
          onClearFilters={handleClearFilters}
          unreadSummary={unreadSummary}
          onOpenNewData={() => enterNewDataPreview("all", "overview")}
          excludedTotal={excludedTotal}
          onOpenBin={() => {
            setBinFilterDigests(undefined);
            setBinFileIds(undefined);
            setBinFilterLabel("");
            setBinOpen(true);
          }}
          loading={loadingList || loadingBatch}
          batchDone={batchDone}
          batchTotal={batchTotal}
          onCancelLoading={cancelLoading}
          exportDisabled={exportDisabled}
          onExportCurrent={() => void handleExport(false)}
          onRefresh={handleRefresh}
        />
      )}

      {newDataActive ? (
        <NewDataPreviewBar
          navigation={navigation}
          tab={newDataTab}
          onTabChange={setNewDataTab}
          totalCount={newDataParts.totalCount}
          newCount={newDataParts.newCount}
          updatedCount={newDataParts.updatedCount}
          activeRows={newDataParts.active}
          excludedOrIgnoredRows={newDataParts.excludedOrIgnored}
          sampleMap={sampleMap}
          rootId={effectiveRootId!}
          loading={newDataLoading}
          pendingNewCount={unreadSummary?.pendingNewCount ?? 0}
          onBack={exitNewDataPreview}
          onGoInbox={() => {
            useHubStore.getState().openInbox("ec", "pending", { onlyNew: true });
          }}
          onViewCurve={handleOpenCurve}
          onMarkSeenRows={(rows) => void handleMarkSeenRows(rows)}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col pt-14">
          {undoExclude && (
            <div className="mx-3 mt-1 flex items-center gap-2 rounded-lg border border-[var(--divider)] bg-[var(--bg-panel)] px-3 py-1.5 text-[11.5px]" role="status">
              <span>{st.excludedToast(undoExclude.count)}</span>
              <button type="button" className="hub-action ml-auto text-[var(--accent)]" onClick={() => void handleUndoExclude()}>
                <RotateCcw size={12} />
                {st.undo}
              </button>
              <button type="button" className="hub-action" onClick={() => setUndoExclude(null)}><X size={12} /></button>
            </div>
          )}

          {recomputing && <span role="status" className="hub-muted px-3">{t.hubActions.recomputing}</span>}
          <SlimTable
            rootId={effectiveRootId!}
            mode={viewMode}
            onModeChange={(next) => { setModeManuallyPicked(true); setViewMode(next); }}
            modeReason={!modeManuallyPicked ? defaultModeInfo.reason : undefined}
            testFilter={testFilter}
            showChart={showChart}
            onToggleChart={() => setShowChart((v) => !v)}
            buckets={sortedBuckets}
            rows={sortedRows}
            sampleMap={sampleMap}
            excludedCount={filtered.excludedCount}
            sortKey={sortKey}
            sortDir={sortDir}
            onSort={handleSort}
            selectedIds={visibleIds}
            onToggleSelectId={handleToggleSelectId}
            onToggleSelectAll={handleToggleSelectAll}
            cutoffCycle={options.cutoffCycle ?? null}
            onCutoffChange={c => {
              setOptions({ cutoffCycle: c });
              void useOverviewStore.getState().recompute();
            }}
            rateStageOptions={rateStageOptions}
            rateStageKey={rateStageKey}
            onRateStageChange={setRateStageKey}
            focusFileId={focusFileId}
            focusedBucketId={focusedBucketId}
            scrollContainerRef={tableScrollRef}
            onOpenCurve={handleOpenCurve}
            onSetRep={(groupKey, repDigest, fileName) => void handleSetRep(groupKey, repDigest, fileName)}
            onOpenSampleBin={(sampleName, digests, ids) => {
              setBinFileIds(ids);
              setBinFilterLabel(sampleName);
              setBinFilterDigests(digests);
              setBinOpen(true);
            }}
            onJumpSampleArchive={(sampleId) => openSample(sampleId)}
          />

          {showChart && (
            <SlimChart
              mode={viewMode}
              testFilter={testFilter}
              metric={chartMetric}
              onMetricChange={setChartMetric}
              buckets={visibleIds.size ? selectedBuckets : sortedBuckets}
              rows={sortedRows}
              sampleMap={sampleMap}
              selectedIds={visibleIds}
              rateStageKey={rateStageKey}
              cutoffCycle={options.cutoffCycle ?? null}
              bottomInset={visibleIds.size > 0}
              onLocateFile={(fileId) => setFocusFileId(fileId)}
              onLocateSample={(bucketId) => setFocusedBucketId(bucketId)}
            />
          )}
        </div>
      )}

      {/* 底部浮空操作岛：仅在有勾选时弹出（与收件箱一致走 dark tone） */}
      {!newDataActive && visibleIds.size > 0 && (
        <FloatingCapsuleDock position="bottom" align="center" offsetPx={12}>
          <CapsuleIsland size="md" tone="dark" className="hub-island" data-slim-selection-dock="true">
            <span className="px-2 text-[12px] font-medium tabular-nums">{st.selectedCount(visibleIds.size)}</span>
            <CapsuleButton tone="dark" onClick={handleCompareSelected}>
              <GitCompare size={13} />
              {st.compareCurves}
            </CapsuleButton>
            <CapsuleButton tone="dark" disabled={exportDisabled} onClick={() => void handleExport(true)}>
              <Download size={13} />
              {st.exportSelected}
            </CapsuleButton>

            <Popover.Root open={excludePopoverOpen} onOpenChange={setExcludePopoverOpen}>
              <Popover.Trigger asChild>
                <CapsuleButton tone="dark" className="text-[var(--danger)]">
                  <Trash2 size={13} />
                  {st.moveToTrash}
                </CapsuleButton>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content side="top" sideOffset={8} className="hub-popup flex w-64 flex-col gap-2 p-2.5 text-[11.5px]">
                  <div className="font-medium">{st.chooseExcludeReason}</div>
                  <div className="flex flex-wrap gap-1">
                    {BULK_EXCLUDE_QUICK_REASONS.map((r) => (
                      <button key={r} type="button" className="hub-chip h-[22px] text-[11px]" onClick={() => void handleBulkExclude(r)}>
                        {r}
                      </button>
                    ))}
                  </div>
                  <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); void handleBulkExclude(excludeCustomReason.trim()); }}>
                    <input
                      value={excludeCustomReason}
                      onChange={(e) => setExcludeCustomReason(e.target.value)}
                      placeholder={st.otherReasonPlaceholder}
                      className="hub-input flex-1 text-[11.5px]"
                    />
                    <button type="submit" className="hub-action text-[var(--danger)]">{st.confirm}</button>
                  </form>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>

            <Popover.Root open={assignOpen} onOpenChange={setAssignOpen}>
              <Popover.Trigger asChild>
                <CapsuleButton tone="dark" title={st.moreBatchTitle}>
                  <MoreHorizontal size={13} />
                  {st.more}
                </CapsuleButton>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content side="top" sideOffset={8} className="hub-popup flex w-56 flex-col gap-1.5 p-2 text-[11.5px]">
                  <button
                    type="button"
                    className="hub-action w-full justify-start"
                    onClick={() => {
                      setAssignOpen(false);
                      void handleMarkSeenRows(selectedRows);
                    }}
                  >
                    <Check size={12} />
                    {t.slimOverview.newData.markRead}
                  </button>
                  <ReassignFiles files={selectedRows} rootId={effectiveRootId} onDone={() => { setAssignOpen(false); setSelectedIds(new Set()); }}/>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>

            <CapsuleButton tone="dark" onClick={() => setSelectedIds(new Set())}>{t.hubCopy.sample.cancel}</CapsuleButton>
          </CapsuleIsland>
        </FloatingCapsuleDock>
      )}

      {exportPath && <div role="status" className="hub-popup hub-line absolute bottom-20 left-1/2 max-w-lg -translate-x-1/2">
        <span className="select-text break-all">{isTauri ? t.hubActions.saved : t.hubActions.preview} {exportPath}</span>
        {isTauri && <button className="hub-action shrink-0" onClick={async () => {
          const result = await revealPath(exportPath);
          if (!result.ok) showToast("error", result.error);
        }}>{t.hubActions.showFile}</button>}
        <button className="hub-action" aria-label={t.locations.close} onClick={() => setExportPath("")}><X size={12}/></button>
      </div>}
      <ExclusionBinDialog
        open={binOpen}
        onOpenChange={setBinOpen}
        filterFileIds={binFileIds}
        filterDigests={binFilterDigests}
        filterLabel={binFilterLabel}
        rows={overviewRows}
        meta={replicateMeta}
        sampleNameByFileId={sampleNameByFileId}
        onViewCurve={handleOpenCurve}
      />
    </div>
  );
}
