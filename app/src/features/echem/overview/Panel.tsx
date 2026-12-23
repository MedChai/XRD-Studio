/** 电化学文件夹样品性能总览面板：上表下图同屏（可拖拽调高）、三类 Tab、活化圈明细、动态倍率对齐、导出与勾选进对比。 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
import {
  AlertTriangle, ArrowDown, ArrowUp, Ban, ChevronDown, ChevronRight, ChevronUp, Check,
  Download, EyeOff, FolderPlus, Layers, Loader2, RefreshCw, RotateCcw, Square, Star, Table2, Trash2, X,
} from "lucide-react";
import { CapsuleButton, CapsuleDivider, CapsuleIsland } from "../../../components/CapsuleIsland";
import { cn } from "../../../components/cn";
import { Button, Segmented } from "../../../components/controls";
import { FloatingCapsuleDock } from "../../../components/FloatingCapsuleDock";
import { clearGlobalToastSuppression, suppressGlobalToast } from "../../../components/Toast";
import { ecOverviewExport, ecReplicateExport } from "../../../services/engine";
import { useSelectionStore, useUiStore } from "../../../stores";
import { useHubStore } from "../../hub/store";
import { openCexFiles, useCexSession } from "../cex/session";
import { openChiFiles, useChiSession } from "../chi/session";
import { ecOverviewFolders, scanInProgress, useEcFolderWatch } from "../folderWatch";
import { t } from "../../../i18n";
import { jumpToHubInbox } from "../open";
import { CycleEditor, MenuSection, OverviewMenu, RateSelect } from "./Controls";
import { overviewItem17Copy as copy } from "./copy";
import { BULK_EXCLUDE_QUICK_REASONS, ExclusionBinDialog } from "./ExclusionBinDialog";
import { OverviewQuickAssignPopover, summarizeIgnoreResult } from "./QuickAssignPopover";
import { OverviewToolbar } from "./Toolbar";
import { OverviewChart } from "./Chart";
import { CellMetaPopover, ReplicateGroupManageMenu } from "./ReplicateControls";
import { ReplicateTable } from "./ReplicateTable";
import { ScopePickerPopover } from "./ScopePickerPopover";
import { clearSavedCustomScope, readSavedCustomScope, saveCustomScope } from "./scopeStorage";
import {
  buildCustomOverviewTarget,
  encodeScopeKey,
  formatScopeDetailList,
  formatScopeLabel,
  pruneDeletedScopes,
} from "./scopeTree";
import {
  buildReplicateExportPayload,
  computeReplicateStats,
  isRowExcluded,
  type ReplicateMemberInfo,
} from "./replicates";
import {
  columnHeader,
  detectActivePreset,
  formatActivationSummary,
  getColumnGroups,
  getColumnPresets,
  getColumnsForKind,
  getDefaultVisibleColumnIds,
  loadVisibleColumnIds,
  resolvePresetColumnIds,
  saveVisibleColumnIds,
  type OverviewColumnDef,
  type OverviewColumnPresetId,
} from "./columns";
import {
  buildExportPayload,
  buildRateIndexByMode,
  centerOverviewRow,
  chartSplitState,
  COLLAPSED_CHART_HEIGHT,
  filterByRate,
  overviewDetailPath,
  rateCounts,
  collectFolders,
  collectRateColumns,
  filterOverviewRows,
  findRateStage,
  formatNum,
  groupOverviewRowsByFolder,
  isCexSummary,
  resolveCellHealth,
  rowCountByKind,
  sortOverviewRows,
  validateBatchSize,
  type OverviewKind,
  type OverviewRow,
  type OverviewTarget,
} from "./model";
import {
  overviewScopePrefKey,
  shouldLoadOverviewTarget,
  useOverviewStore,
  type OverviewTableDensity,
} from "./store";

const text = t.ecOverview;
const isTauri = "__TAURI_INTERNALS__" in window;
const MAX_COMPARE_SESSIONS = 64;
export const OVERVIEW_COMPACT_FALLBACK_HEIGHT = 150;
const OVERVIEW_BULK_FEEDBACK_TTL_MS = 2600;
const OVERVIEW_BULK_TOAST_SOURCE = "overview-bulk-dock";

/** 当上方表格可视区被拉矮到 < 150px 时回退到标题行紧凑批量条，避免浮岛挡住表格。 */
export function shouldUseOverviewCompactFallback(heightPx: number | null | undefined): boolean {
  return heightPx != null && heightPx > 0 && heightPx < OVERVIEW_COMPACT_FALLBACK_HEIGHT;
}

/** 根据当前标签页决定浮空批量胶囊岛展示的动作集合（剔除站覆盖全类型；CV/EIS 隐藏不适用的 CEX 归入与忽略）。 */
export function resolveOverviewBulkActions(tab: OverviewKind): {
  assign: boolean;
  exclude: boolean;
  compare: boolean;
  exportSelected: boolean;
  ignore: boolean;
  clear: boolean;
} {
  const isCex = tab === "cex";
  return {
    assign: isCex,
    exclude: true,
    compare: true,
    exportSelected: true,
    ignore: isCex,
    clear: true,
  };
}

function ActivationDetailButton({ row, compact = false }: { row: OverviewRow; compact?: boolean }) {
  if (!isCexSummary(row)) return <span>-</span>;
  const {
    activationRange,
    activationCount,
    activationCycles,
    activationAvgCe,
    leadingAnomalyCycles,
    programType,
    programTypeLabel,
    gittQuality,
    gittFirstPulseCycle,
    gittFirstPulseStep,
    baseReason,
  } = row.summary;
  const label = compact ? formatActivationSummary(row.summary) : (
    activationRange && activationCount ? `${activationRange}（${activationCount}圈）` : formatActivationSummary(row.summary)
  );
  const titleHint = [
    programTypeLabel ? `[${programTypeLabel}]` : "",
    leadingAnomalyCycles?.length ? `已排除前置异常半圈 C${leadingAnomalyCycles.join("/")}` : "",
    gittFirstPulseCycle != null ? `首脉冲 C${gittFirstPulseCycle}${gittFirstPulseStep != null ? ` 步${gittFirstPulseStep}` : ""}` : "",
    gittQuality === "abnormal" ? "脉冲质量异常，不自动拟合" : "",
    baseReason || "",
  ].filter(Boolean).join(" · ");

  if (!activationRange || !activationCount) {
    return (
      <span
        className={gittQuality === "abnormal" ? "text-amber-700 dark:text-amber-300" : "text-[var(--text-secondary)]"}
        title={titleHint}
      >
        {label}
      </span>
    );
  }
  if (!activationCycles.length) {
    return <span className="tabular-nums text-[var(--text-primary)]" title={titleHint}>{label}</span>;
  }
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          onClick={(event) => event.stopPropagation()}
          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium tabular-nums hover:bg-[var(--selected)] ${
            gittQuality === "abnormal"
              ? "text-amber-700 dark:text-amber-300"
              : programType === "standalone_activation" || programType === "special_activation"
                ? "text-indigo-700 dark:text-indigo-300"
                : "text-[var(--accent)]"
          }`}
          title={titleHint || "点击查看逐圈活化明细"}
        >
          {label}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="z-50 max-h-[var(--radix-popover-content-available-height)] overflow-auto w-[520px] max-w-[92vw] rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-3 shadow-[var(--shadow-dialog)]"
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <span className="font-semibold text-[var(--text-primary)]">
              {row.fileName} · 活化圈明细（第 {activationRange} 圈）
              {programTypeLabel && (
                <span className="ml-1.5 rounded bg-[var(--selected)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--text-secondary)]">
                  {programTypeLabel}
                </span>
              )}
            </span>
            {activationAvgCe != null && (
              <span className="text-[11px] tabular-nums text-[var(--text-secondary)]">
                平均 CE {formatNum(activationAvgCe, 2)}%
              </span>
            )}
          </div>
          {((leadingAnomalyCycles?.length ?? 0) > 0 || gittQuality === "abnormal" || baseReason) && (
            <div className="mb-2 rounded bg-[var(--bg-sidebar)] px-2 py-1 text-[11px] text-[var(--text-secondary)]">
              {leadingAnomalyCycles && leadingAnomalyCycles.length > 0 && (
                <span className="mr-2 font-medium text-amber-700 dark:text-amber-300">
                  已排除前置异常半圈：C{leadingAnomalyCycles.join("、C")}
                </span>
              )}
              {baseReason}
            </div>
          )}
          <div className="max-h-[min(56vh,16rem)] overflow-auto rounded border border-[var(--divider)]">
            <table className="w-full border-collapse text-right text-[11px] tabular-nums">
              <thead className="sticky top-0 z-20 bg-[var(--bg-app)] text-[var(--text-secondary)] [&_th]:border-b [&_th]:border-[var(--divider)] [&_th]:bg-[var(--bg-app)]">
                <tr>
                  <th className="px-2 py-1 text-left">圈号</th>
                  <th className="px-2 py-1">充比 (mAh/g)</th>
                  <th className="px-2 py-1">放比 (mAh/g)</th>
                  <th className="px-2 py-1">充/放 (mAh)</th>
                  <th className="px-2 py-1">CE (%)</th>
                  <th className="px-2 py-1">比电流 (mA/g)</th>
                </tr>
              </thead>
              <tbody>
                {activationCycles.map((cyc) => (
                  <tr key={cyc.cycle} className="border-t border-[var(--divider)]">
                    <td className="px-2 py-1 text-left font-medium">第 {cyc.cycle} 圈</td>
                    <td className="px-2 py-1">{formatNum(cyc.sqCharge, 1)}</td>
                    <td className="px-2 py-1">{formatNum(cyc.sqDischarge, 1)}</td>
                    <td className="px-2 py-1">{formatNum(cyc.qCharge, 3)} / {formatNum(cyc.qDischarge, 3)}</td>
                    <td className="px-2 py-1">{formatNum(cyc.ce, 2)}</td>
                    <td className="px-2 py-1">
                      {cyc.specificCurrentMaG != null
                        ? formatNum(cyc.specificCurrentMaG, 1)
                        : cyc.currentMa != null ? `${formatNum(cyc.currentMa, 3)} mA` : "-"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function ElectrochemOverviewPanel({ target, onOpenDetail }: {
  target: OverviewTarget | null;
  onOpenDetail: (path: string) => void;
}) {
  const notify = useUiStore((s) => s.showToast);
  const activeWorkspace = useSelectionStore((s) => s.activeWorkspace);
  const ecDocKind = useSelectionStore((s) => s.ecDocKind);
  const overviewVisible = Boolean(target) && activeWorkspace === "ec" && ecDocKind === "overview";
  const { root: watchRoot, task: watchTask, refreshAndWait: watchRefreshAndWait, cancel: watchCancel } = useEcFolderWatch();

  const rows = useOverviewStore((s) => s.rows);
  const tab = useOverviewStore((s) => s.tab);
  const folderFilter = useOverviewStore((s) => s.folderFilter);
  const search = useOverviewStore((s) => s.search);
  const groupByFolder = useOverviewStore((s) => s.groupByFolder);
  const collapsedFolders = useOverviewStore((s) => s.collapsedFolders);
  const sort = useOverviewStore((s) => s.sort);
  const selectedIds = useOverviewStore((s) => s.selectedIds);
  const focus = useOverviewStore((s) => s.focus);
  const locate = useOverviewStore((s) => s.locate);
  const tableRate = useOverviewStore((s) => s.tableRate);
  const chartRate = useOverviewStore((s) => s.chartRate);
  const hideErrors = useOverviewStore((s) => s.hideErrors);
  const minCycles = useOverviewStore((s) => s.minCycles);
  const changeFilter = useOverviewStore((s) => s.changeFilter);
  const timeField = useOverviewStore((s) => s.timeField);
  const timePreset = useOverviewStore((s) => s.timePreset);
  const timeFrom = useOverviewStore((s) => s.timeFrom);
  const timeTo = useOverviewStore((s) => s.timeTo);
  const programTypeFilter = useOverviewStore((s) => s.programTypeFilter);
  const terminalStatusFilter = useOverviewStore((s) => s.terminalStatusFilter);
  const hideMissingMass = useOverviewStore((s) => s.hideMissingMass);
  const warningsOnly = useOverviewStore((s) => s.warningsOnly);
  const isolateProgramInReplicate = useOverviewStore((s) => s.isolateProgramInReplicate);
  const splitReplicateByRate = useOverviewStore((s) => s.splitReplicateByRate);
  const rateBucketMode = useOverviewStore((s) => s.rateBucketMode);
  const hubSchemeFilter = useOverviewStore((s) => s.hubSchemeFilter);
  const hubSampleFilter = useOverviewStore((s) => s.hubSampleFilter);
  const hideNoDischarge = useOverviewStore((s) => s.hideNoDischarge);
  const hideDeadCells = useOverviewStore((s) => s.hideDeadCells);
  const collapseSnapshotDups = useOverviewStore((s) => s.collapseSnapshotDups);
  const viewMode = useOverviewStore((s) => s.viewMode);
  const tableDensity = useOverviewStore((s) => s.tableDensity);
  const splitByScope = useOverviewStore((s) => s.splitByScope);
  const setTableDensity = useOverviewStore((s) => s.setTableDensity);
  const setSplitPref = useOverviewStore((s) => s.setSplitPref);
  const clearSelectedIds = useOverviewStore((s) => s.clearSelectedIds);
  const replicateMeta = useOverviewStore((s) => s.replicateMeta);
  const hubContext = useOverviewStore((s) => s.hubContext);
  const unlinkedCount = useOverviewStore((s) => s.unlinkedCount);
  const hubRevision = useSelectionStore((s) => s.hubRevision);
  const options = useOverviewStore((s) => s.options);
  const baseCycleOverrides = useOverviewStore((s) => s.options.baseCycleOverrides);
  const isGlobalBaseNull = useOverviewStore((s) => s.options.baseCycle == null);
  const loadingList = useOverviewStore((s) => s.loadingList);
  const loadingBatch = useOverviewStore((s) => s.loadingBatch);
  const batchPhase = useOverviewStore((s) => s.batchPhase);
  const batchDone = useOverviewStore((s) => s.batchDone);
  const batchTotal = useOverviewStore((s) => s.batchTotal);
  const batchCached = useOverviewStore((s) => s.batchCached);
  const batchParsed = useOverviewStore((s) => s.batchParsed);
  const batchFailed = useOverviewStore((s) => s.batchFailed);
  const batchCurrentFile = useOverviewStore((s) => s.batchCurrentFile);
  const batchEtaSeconds = useOverviewStore((s) => s.batchEtaSeconds);
  const stale = useOverviewStore((s) => s.stale);
  const error = useOverviewStore((s) => s.error);
  const cancelled = useOverviewStore((s) => s.cancelled);
  const snapshotVersion = useOverviewStore((s) => s.snapshotVersion);
  const loadedTarget = useOverviewStore((s) => s.target);
  const loadedTargetKey = useOverviewStore((s) => s.loadedTargetKey);
  const hasLoaded = useOverviewStore((s) => s.hasLoaded);

  const setTab = useOverviewStore((s) => s.setTab);
  const toggleFolderCollapsed = useOverviewStore((s) => s.toggleFolderCollapsed);
  const toggleSort = useOverviewStore((s) => s.toggleSort);
  const toggleSelected = useOverviewStore((s) => s.toggleSelected);
  const setSelectedForIds = useOverviewStore((s) => s.setSelectedForIds);
  const setHighlightedId = useOverviewStore((s) => s.setHighlightedId);
  const adjustBase = useOverviewStore((s) => s.adjustBase);
  const annotateCells = useOverviewStore((s) => s.annotateCells);
  const focusBucket = useOverviewStore((s) => s.focusBucket);
  const setViewMode = useOverviewStore((s) => s.setViewMode);
  const loadTarget = useOverviewStore((s) => s.loadTarget);
  const loadHubContext = useOverviewStore((s) => s.loadHubContext);
  const loadUnlinkedCount = useOverviewStore((s) => s.loadUnlinkedCount);
  const cancelLoading = useOverviewStore((s) => s.cancelLoading);
  const dismissCancelled = useOverviewStore((s) => s.dismissCancelled);

  const [visibleColPrefs, setVisibleColPrefs] = useState<Record<OverviewKind, string[]>>(() => ({
    cex: loadVisibleColumnIds("cex"),
    CV: loadVisibleColumnIds("CV"),
    EIS: loadVisibleColumnIds("EIS"),
  }));
  // 当用户选择「倍率对比」或「全部指标」预设时，随新批次加载自动纳入后续发现的动态倍率列
  const [stickyPreset, setStickyPreset] = useState<Record<OverviewKind, OverviewColumnPresetId | null>>({
    cex: null,
    CV: null,
    EIS: null,
  });
  const [exporting, setExporting] = useState(false);
  const [comparingBusy, setComparingBusy] = useState(false);
  const [ignoringBusy, setIgnoringBusy] = useState(false);
  const [excludingBusy, setExcludingBusy] = useState(false);
  const [bulkExcludeOpen, setBulkExcludeOpen] = useState(false);
  const [bulkExcludeReason, setBulkExcludeReason] = useState("");
  const [binOpen, setBinOpen] = useState(false);
  const [binInitialSearch, setBinInitialSearch] = useState("");
  const [binFilterDigests, setBinFilterDigests] = useState<string[] | undefined>(undefined);
  const [binFilterLabel, setBinFilterLabel] = useState("");
  const openRootReqIdRef = useRef(0);
  const [tablePaneHeight, setTablePaneHeight] = useState<number | null>(null);
  const [bulkDockHeight, setBulkDockHeight] = useState(0);
  const [replicateDockHeight, setReplicateDockHeight] = useState(0);
  const [dockHostEl, setDockHostEl] = useState<HTMLDivElement | null>(null);
  const [bulkFeedback, setBulkFeedback] = useState<{
    tone: "success" | "warn" | "error";
    text: string;
    undoItems?: { digest: string; relativePath?: string; fileName?: string; size?: number | null; mtimeNs?: number | null }[];
  } | null>(null);
  const bulkFeedbackTimerRef = useRef<number | null>(null);
  const tablePaneRef = useRef<HTMLDivElement>(null);

  const dismissBulkFeedback = useCallback(() => {
    if (bulkFeedbackTimerRef.current != null && typeof window !== "undefined") {
      window.clearTimeout(bulkFeedbackTimerRef.current);
      bulkFeedbackTimerRef.current = null;
    }
    setBulkFeedback(null);
  }, []);

  const showBulkFeedback = useCallback((
    message: string,
    tone: "success" | "warn" | "error" = "success",
    undoItems?: { digest: string; relativePath?: string; fileName?: string; size?: number | null; mtimeNs?: number | null }[],
  ) => {
    if (bulkFeedbackTimerRef.current != null && typeof window !== "undefined") {
      window.clearTimeout(bulkFeedbackTimerRef.current);
      bulkFeedbackTimerRef.current = null;
    }
    if (tone === "error") {
      notify("error", message);
      return;
    }
    setBulkFeedback({ tone, text: message, undoItems });
    if (typeof window !== "undefined") {
      const ttl = undoItems?.length ? 6500 : OVERVIEW_BULK_FEEDBACK_TTL_MS;
      bulkFeedbackTimerRef.current = window.setTimeout(() => {
        setBulkFeedback(null);
        bulkFeedbackTimerRef.current = null;
      }, ttl);
    }
  }, [notify]);

  const isReplicateMode = tab === "cex" && viewMode === "replicate";
  const compactBulkFallback = shouldUseOverviewCompactFallback(tablePaneHeight);

  useEffect(() => {
    if (!overviewVisible) {
      clearGlobalToastSuppression(OVERVIEW_BULK_TOAST_SOURCE);
      if (bulkFeedback) dismissBulkFeedback();
      return undefined;
    }
    if (bulkFeedback && !isReplicateMode && !compactBulkFallback) {
      const feedbackText = bulkFeedback.text;
      return suppressGlobalToast(OVERVIEW_BULK_TOAST_SOURCE, {
        kinds: ["success"],
        matchText: (msg) => msg === feedbackText,
      });
    }
    clearGlobalToastSuppression(OVERVIEW_BULK_TOAST_SOURCE);
    return undefined;
  }, [overviewVisible, bulkFeedback, isReplicateMode, compactBulkFallback, dismissBulkFeedback]);

  useEffect(() => {
    if (!overviewVisible) return;
    if (compactBulkFallback && bulkFeedback) {
      dismissBulkFeedback();
    }
  }, [overviewVisible, compactBulkFallback, bulkFeedback, dismissBulkFeedback]);

  useEffect(() => {
    return () => {
      if (bulkFeedbackTimerRef.current != null && typeof window !== "undefined") {
        window.clearTimeout(bulkFeedbackTimerRef.current);
      }
      clearGlobalToastSuppression(OVERVIEW_BULK_TOAST_SOURCE);
    };
  }, []);

  useEffect(() => {
    const el = tablePaneRef.current;
    if (!el) return;
    const read = (entry?: ResizeObserverEntry) => {
      const h =
        entry?.contentRect?.height ??
        el.getBoundingClientRect().height;
      setTablePaneHeight(Math.round(h));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => read(entries[0]));
    observer.observe(el);
    return () => observer.disconnect();
  }, [target?.rootId]);

  const scopePrefKey = overviewScopePrefKey(target);
  const savedSplit = splitByScope[scopePrefKey];
  const chartPanel = usePanelRef();
  const chartSize = useRef({
    collapsed: savedSplit?.collapsed ?? false,
    percentage: savedSplit?.percentage ?? 42,
  });
  const [collapsed, setCollapsed] = useState(savedSplit?.collapsed ?? false);
  const prevScopePrefRef = useRef(scopePrefKey);
  useEffect(() => {
    if (prevScopePrefRef.current === scopePrefKey) return;
    prevScopePrefRef.current = scopePrefKey;
    const pref = splitByScope[scopePrefKey];
    const nextCollapsed = pref?.collapsed ?? false;
    const nextPct = pref?.percentage ?? 42;
    chartSize.current = { collapsed: nextCollapsed, percentage: nextPct };
    setCollapsed(nextCollapsed);
    if (nextCollapsed) chartPanel.current?.collapse();
    else chartPanel.current?.resize(`${nextPct}%`);
  }, [scopePrefKey, splitByScope, chartPanel]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Map<number, HTMLTableRowElement>>(new Map());
  const rowByIdRef = useRef<Map<number, OverviewRow>>(new Map());
  const chartHoveredIdRef = useRef<number | null>(null);
  const tableHoveredIdRef = useRef<number | null>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);

  const registerRowRef = useCallback((fileId: number, el: HTMLTableRowElement | null) => {
    if (el) {
      rowRefs.current.set(fileId, el);
      if (chartHoveredIdRef.current === fileId) el.dataset.chartHovered = "true";
    } else {
      rowRefs.current.delete(fileId);
    }
  }, []);

  const applyChartHoverDom = useCallback((fileId: number | null) => {
    const prevId = chartHoveredIdRef.current;
    if (prevId === fileId) return;
    if (prevId != null) {
      const prevEl = rowRefs.current.get(prevId);
      if (prevEl) delete prevEl.dataset.chartHovered;
    }
    chartHoveredIdRef.current = fileId;
    if (fileId != null) {
      const nextEl = rowRefs.current.get(fileId);
      if (nextEl) nextEl.dataset.chartHovered = "true";
    }
  }, []);

  // 当目标目录、多选范围或版本真正变化时才加载；空文件夹与后端返回的最新 version 均不会触发无限循环或双发。
  const targetRootId = target?.rootId ?? null;
  const targetScopeKey = target?.scopeKey ?? "";
  const targetScopeKeys = target?.scopeKeys;
  const targetDirectKeys = target?.directKeys;
  const targetCustomScope = target?.customScope;
  const targetVersion = target?.version ?? null;
  const targetScopeName = target?.scopeName ?? "";
  const targetEncodedScope = encodeScopeKey(target);
  const loadedRootId = loadedTarget?.rootId ?? null;
  const loadedEncodedScope = encodeScopeKey(loadedTarget);
  useEffect(() => {
    if (targetRootId == null || targetVersion == null) return;
    const reqTarget: OverviewTarget = {
      rootId: targetRootId,
      scopeKey: targetScopeKey,
      scopeName: targetScopeName,
      version: targetVersion,
      ...(targetScopeKeys ? { scopeKeys: targetScopeKeys } : {}),
      ...(targetDirectKeys ? { directKeys: targetDirectKeys } : {}),
      ...(targetCustomScope !== undefined ? { customScope: targetCustomScope } : {}),
    };
    const current = useOverviewStore.getState();
    if (!shouldLoadOverviewTarget(reqTarget, current)) return;
    const sameScope = current.target?.rootId === targetRootId && encodeScopeKey(current.target) === targetEncodedScope;
    void loadTarget(reqTarget, { preserveSelection: sameScope });
  }, [
    targetRootId, targetScopeKey, targetScopeKeys, targetDirectKeys, targetCustomScope,
    targetEncodedScope, targetScopeName, targetVersion,
    loadedTargetKey, hasLoaded, snapshotVersion, loadedRootId, loadedEncodedScope, loadTarget,
  ]);

  // 监测总样品库变更（hubRevision）、目录变化与扫描版本变化，自动刷新分组上下文与未归类账本
  const watchRootVersion = watchRoot && watchRoot.id === targetRootId ? watchRoot.version : null;
  useEffect(() => {
    if (targetRootId == null) return;
    const reqTarget: OverviewTarget = {
      rootId: targetRootId,
      scopeKey: targetScopeKey,
      scopeName: targetScopeName,
      version: watchRootVersion ?? targetVersion ?? 1,
      ...(targetScopeKeys ? { scopeKeys: targetScopeKeys } : {}),
      ...(targetDirectKeys ? { directKeys: targetDirectKeys } : {}),
      ...(targetCustomScope !== undefined ? { customScope: targetCustomScope } : {}),
    };
    void loadHubContext(reqTarget);
    void loadUnlinkedCount(reqTarget);
  }, [
    hubRevision, targetRootId, targetScopeKey, targetScopeKeys, targetDirectKeys, targetCustomScope,
    targetScopeName, targetVersion, watchRootVersion, loadHubContext, loadUnlinkedCount,
  ]);

  // 监测侧栏根目录重新扫描完成后，提示已过期或同步更新
  const watchVersionMismatch = Boolean(
    target && watchRoot && watchRoot.id === target.rootId && snapshotVersion != null && watchRoot.version !== snapshotVersion,
  );
  const isStale = stale || watchVersionMismatch;

  // Item 22：全类型彻底拆分活跃行与已剔除行——主视图/排序/图表/全选/对比/默认导出全部只基于 activeRows
  const { activeRows, excludedRows } = useMemo(() => {
    const active: OverviewRow[] = [];
    const excluded: OverviewRow[] = [];
    for (const row of rows) {
      if (isRowExcluded(row, replicateMeta)) excluded.push(row);
      else active.push(row);
    }
    return { activeRows: active, excludedRows: excluded };
  }, [rows, replicateMeta]);
  const excludedTabCount = useMemo(
    () => excludedRows.filter((r) => r.kind === tab).length,
    [excludedRows, tab],
  );
  const counts = useMemo(() => rowCountByKind(activeRows), [activeRows]);
  const folders = useMemo(() => collectFolders(activeRows, tab), [activeRows, tab]);
  const matchingRows = useMemo(
    () => filterOverviewRows(activeRows, {
      kind: tab,
      folder: folderFilter,
      search,
      minCycles,
      changeFilter,
      timeField,
      timePreset,
      timeFrom,
      timeTo,
      programTypeFilter,
      terminalStatusFilter,
      hideMissingMass,
      warningsOnly,
      hubSchemeFilter,
      hubSampleFilter,
      hubContext,
      hideNoDischarge,
      hideDeadCells,
    }),
    [
      activeRows, tab, folderFilter, search, minCycles,
      changeFilter, timeField, timePreset, timeFrom, timeTo,
      programTypeFilter, terminalStatusFilter, hideMissingMass, warningsOnly,
      hubSchemeFilter, hubSampleFilter, hubContext, hideNoDischarge, hideDeadCells,
    ],
  );
  const filteredRows = useMemo(() => hideErrors ? matchingRows.filter((r) => r.state !== "error") : matchingRows,
    [matchingRows, hideErrors]);
  // 按样品统计需要保留已剔除行进入输入以便计算组头「剔 Y」胶囊与导出明细表，但统计分母与展开子行绝不包含它们
  const replicateInputRows = useMemo(() => {
    if (tab !== "cex") return [];
    const base = filterOverviewRows(rows, {
      kind: "cex",
      folder: folderFilter,
      search,
      minCycles,
      changeFilter,
      timeField,
      timePreset,
      timeFrom,
      timeTo,
      programTypeFilter,
      terminalStatusFilter,
      hideMissingMass,
      warningsOnly,
      hubSchemeFilter,
      hubSampleFilter,
      hubContext,
      hideNoDischarge,
      hideDeadCells,
    });
    return hideErrors ? base.filter((r) => r.state !== "error") : base;
  }, [
    tab, rows, folderFilter, search, minCycles, hideErrors,
    changeFilter, timeField, timePreset, timeFrom, timeTo,
    programTypeFilter, terminalStatusFilter, hideMissingMass, warningsOnly,
    hubSchemeFilter, hubSampleFilter, hubContext, hideNoDischarge, hideDeadCells,
  ]);
  const rateBuilt = useMemo(
    () => buildRateIndexByMode(activeRows, rateBucketMode, options.rateTolerancePct),
    [activeRows, rateBucketMode, options.rateTolerancePct],
  );
  const rateIndex = rateBuilt.index;
  const replicateStats = useMemo(
    () => (tab === "cex"
      ? computeReplicateStats(replicateInputRows, replicateMeta, {
          options,
          hubContext,
          hubSchemeFilter,
          hubSampleFilter,
          rateBucketMode,
          collapseSnapshotDups,
          rateIndex,
          rateFallbackIds: rateBuilt.fallbackIds,
          tableRate,
          programTypeFilter,
          isolateProgramInReplicate,
          splitByRate: splitReplicateByRate,
          includeExcluded: false,
        })
      : null),
    [
      tab, replicateInputRows, replicateMeta, options, hubContext, hubSchemeFilter, hubSampleFilter,
      rateBucketMode, collapseSnapshotDups, rateIndex, rateBuilt.fallbackIds, tableRate,
      programTypeFilter, isolateProgramInReplicate, splitReplicateByRate,
    ],
  );
  const sampleNameByFileId = useMemo(() => {
    const map = new Map<number, string>();
    const samples = new Map(hubContext.samples.map((sp) => [sp.id, sp.name]));
    for (const [fidStr, match] of Object.entries(hubContext.resolvedEcByFileId ?? {})) {
      if (match?.sampleId != null) {
        const name = samples.get(match.sampleId);
        if (name) map.set(Number(fidStr), name);
      }
    }
    return map;
  }, [hubContext]);
  const rates = useMemo(() => rateCounts(filteredRows, rateIndex), [filteredRows, rateIndex]);
  const rateColumns = useMemo(
    () => (tab === "cex" ? collectRateColumns(filteredRows) : []),
    [tab, filteredRows],
  );
  const allColumns = useMemo(
    () => getColumnsForKind(tab, rateColumns),
    [tab, rateColumns],
  );
  const colById = useMemo(
    () => new Map(allColumns.map((col) => [col.id, col])),
    [allColumns],
  );
  const effectiveVisibleIds = useMemo(() => {
    const sticky = stickyPreset[tab];
    if (sticky === "rate" || sticky === "all") {
      return resolvePresetColumnIds(tab, sticky, rateColumns);
    }
    return visibleColPrefs[tab];
  }, [stickyPreset, tab, rateColumns, visibleColPrefs]);
  const visibleColumns = useMemo(() => {
    const allowed = new Set(effectiveVisibleIds);
    return allColumns.filter((col) => allowed.has(col.id));
  }, [allColumns, effectiveVisibleIds]);
  const activePresetId = useMemo(
    () => stickyPreset[tab] ?? detectActivePreset(tab, effectiveVisibleIds, rateColumns),
    [stickyPreset, tab, effectiveVisibleIds, rateColumns],
  );
  const columnPresets = useMemo(() => getColumnPresets(tab), [tab]);
  const columnGroups = useMemo(() => getColumnGroups(tab), [tab]);
  const groupedColumns = useMemo(() => {
    const map = new Map<string, OverviewColumnDef[]>();
    for (const group of columnGroups) map.set(group, []);
    for (const col of allColumns) {
      const list = map.get(col.group);
      if (list) list.push(col);
      else map.set(col.group, [col]);
    }
    return columnGroups.map((group) => ({ group, cols: map.get(group) ?? [] }));
  }, [allColumns, columnGroups]);

  const sortedBase = useMemo(
    () => sortOverviewRows(filteredRows, sort, (row, colId) => colById.get(colId)?.getSortValue(row)),
    [filteredRows, sort, colById],
  );
  const sortedRows = useMemo(() => filterByRate(sortedBase, rateIndex, tab === "cex" ? tableRate : ""),
    [sortedBase, rateIndex, tab, tableRate]);
  const chartRows = useMemo(() => {
    const rows = filterByRate(sortedBase, rateIndex, tab === "cex" ? chartRate : "");
    // 「按表格顺序」也跟随目录分组，折叠只影响表格显示。
    return groupByFolder ? groupOverviewRowsByFolder(rows).flatMap(group => group.rows) : rows;
  }, [sortedBase, rateIndex, tab, chartRate, groupByFolder]);
  // A chart-only sample is temporarily shown outside the table selection/export set.
  const preview = focus && !sortedRows.some((row) => row.fileId === focus.fileId)
    ? chartRows.find((row) => row.fileId === focus.fileId) : undefined;
  const groups = useMemo(
    () => (groupByFolder ? groupOverviewRowsByFolder(sortedRows) : []),
    [groupByFolder, sortedRows],
  );

  const visibleIds = useMemo(() => sortedRows.map((row) => row.fileId), [sortedRows]);
  const selectedVisibleRows = useMemo(
    () => sortedRows.filter((row) => selectedIds.has(row.fileId)),
    [sortedRows, selectedIds],
  );
  const allVisibleSelected = visibleIds.length > 0 && selectedVisibleRows.length === visibleIds.length;
  const someVisibleSelected = selectedVisibleRows.length > 0 && !allVisibleSelected;
  const selectedFileIds = useMemo(() => selectedVisibleRows.map((r) => r.fileId), [selectedVisibleRows]);
  const selectedDigests = useMemo(() => selectedVisibleRows.map((r) => r.digest), [selectedVisibleRows]);
  const selectedUniqueCount = useMemo(() => {
    const seen = new Set<string>();
    let fallback = 0;
    for (const r of selectedVisibleRows) {
      if (r.digest) seen.add(r.digest);
      else fallback += 1;
    }
    return seen.size + fallback;
  }, [selectedVisibleRows]);
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someVisibleSelected;
  }, [someVisibleSelected]);

  // 零分组时自动收起底部空白统计图，给待归类列表与指引留出更多空间
  const replicateBucketCount = replicateStats?.buckets.length ?? 0;
  const autoCollapsedRef = useRef(false);
  useEffect(() => {
    if (tab !== "cex" || viewMode !== "replicate") {
      autoCollapsedRef.current = false;
      return;
    }
    if (replicateBucketCount === 0 && !chartSize.current.collapsed) {
      autoCollapsedRef.current = true;
      chartPanel.current?.collapse();
    } else if (replicateBucketCount > 0 && autoCollapsedRef.current) {
      autoCollapsedRef.current = false;
      chartPanel.current?.resize(`${chartSize.current.percentage || 42}%`);
    }
  }, [tab, viewMode, replicateBucketCount, chartPanel]);

  // Synchronously maintain O(1) row lookup for delegated tbody events.
  rowByIdRef.current = useMemo(() => {
    const map = new Map<number, OverviewRow>();
    for (const row of sortedRows) map.set(row.fileId, row);
    if (preview) map.set(preview.fileId, preview);
    return map;
  }, [sortedRows, preview]);

  const handleHoverFromChart = useCallback((fileId: number | null) => {
    applyChartHoverDom(fileId);
    if (tableHoveredIdRef.current != null && fileId !== tableHoveredIdRef.current) {
      tableHoveredIdRef.current = null;
    }
    setHighlightedId(fileId);
  }, [applyChartHoverDom, setHighlightedId]);

  const handleTableMouseOver = useCallback((event: React.MouseEvent<HTMLTableSectionElement>) => {
    const tr = (event.target as Element | null)?.closest?.("tr[data-file-id]") as HTMLTableRowElement | null;
    if (!tr) return;
    const fileId = Number(tr.dataset.fileId);
    if (!Number.isFinite(fileId) || tableHoveredIdRef.current === fileId) return;
    if (chartHoveredIdRef.current != null) applyChartHoverDom(null);
    tableHoveredIdRef.current = fileId;
    setHighlightedId(fileId);
  }, [applyChartHoverDom, setHighlightedId]);

  const handleTableMouseLeave = useCallback(() => {
    if (tableHoveredIdRef.current == null) return;
    tableHoveredIdRef.current = null;
    setHighlightedId(null);
  }, [setHighlightedId]);

  const handleTableClick = useCallback((event: React.MouseEvent<HTMLTableSectionElement>) => {
    const tr = (event.target as Element | null)?.closest?.("tr[data-file-id]") as HTMLTableRowElement | null;
    if (!tr) return;
    const fileId = Number(tr.dataset.fileId);
    if (Number.isFinite(fileId)) setHighlightedId(fileId);
  }, [setHighlightedId]);

  const handleTableDoubleClick = useCallback((event: React.MouseEvent<HTMLTableSectionElement>) => {
    const targetEl = event.target as Element | null;
    const tr = targetEl?.closest?.("tr[data-file-id]") as HTMLTableRowElement | null;
    if (!tr || !targetEl) return;
    const row = rowByIdRef.current.get(Number(tr.dataset.fileId));
    if (!row) return;
    const path = overviewDetailPath(row, targetEl);
    if (path) onOpenDetail(path);
  }, [onOpenDetail]);

  const handleCollapseChart = useCallback(() => {
    autoCollapsedRef.current = false;
    chartPanel.current?.collapse();
    if (target) {
      setSplitPref(scopePrefKey, { percentage: chartSize.current.percentage, collapsed: true });
    }
  }, [chartPanel, target, setSplitPref, scopePrefKey]);

  const applySplitPreset = useCallback((mode: "table" | "chart") => {
    autoCollapsedRef.current = false;
    const pct = mode === "table" ? 26 : 56;
    chartSize.current = { collapsed: false, percentage: pct };
    setCollapsed(false);
    chartPanel.current?.resize(`${pct}%`);
    if (target) setSplitPref(scopePrefKey, { percentage: pct, collapsed: false });
  }, [chartPanel, target, setSplitPref, scopePrefKey]);

  async function handleBulkIgnore() {
    if (!target || !selectedFileIds.length) return;
    setIgnoringBusy(true);
    try {
      const res = await useHubStore.getState().ignoreEcByFileIds({
        rootId: target.rootId,
        fileIds: selectedFileIds,
      });
      if (!res) return;
      const msg = summarizeIgnoreResult(res, selectedFileIds.length);
      if (shouldUseOverviewCompactFallback(tablePaneHeight)) notify("success", msg);
      else showBulkFeedback(msg, "success");
      clearSelectedIds(selectedFileIds);
    } finally {
      setIgnoringBusy(false);
    }
  }

  async function handleBulkExclude() {
    if (!target || !selectedVisibleRows.length) return;
    const picked = selectedVisibleRows.filter((r) => Boolean(r.digest));
    if (!picked.length) {
      notify("error", "所选文件尚未完成指纹识别，暂时无法移入剔除站");
      return;
    }
    const reason = bulkExcludeReason.trim();
    const byDigest = new Map<string, OverviewRow>();
    for (const r of picked) {
      if (!byDigest.has(r.digest)) byDigest.set(r.digest, r);
    }
    const items = [...byDigest.values()].map((r) => ({
      digest: r.digest,
      relativePath: r.relativePath,
      fileName: r.fileName,
      size: r.size,
      mtimeNs: r.mtimeNs,
      excluded: true,
      ...(reason ? { excludeReason: reason } : {}),
    }));
    setExcludingBusy(true);
    try {
      const res = await annotateCells(items);
      if (!res.ok) {
        notify("error", res.error || "移入剔除站失败");
        return;
      }
      setBulkExcludeOpen(false);
      setBulkExcludeReason("");
      clearSelectedIds(selectedFileIds);
      const msg = `已将 ${items.length} 份文件移入剔除站`;
      const undoItems = items.map((it) => ({
        digest: it.digest,
        relativePath: it.relativePath,
        fileName: it.fileName,
        size: it.size,
        mtimeNs: it.mtimeNs,
      }));
      if (shouldUseOverviewCompactFallback(tablePaneHeight)) notify("success", `${msg}（可在剔除站一键恢复）`);
      else showBulkFeedback(msg, "success", undoItems);
    } finally {
      setExcludingBusy(false);
    }
  }

  async function handleUndoBulkExclude() {
    const undoItems = bulkFeedback?.undoItems;
    if (!undoItems?.length) return;
    setExcludingBusy(true);
    try {
      const res = await annotateCells(undoItems.map((it) => ({ ...it, excluded: false })));
      if (!res.ok) {
        notify("error", res.error || "撤销失败");
        return;
      }
      dismissBulkFeedback();
      notify("success", `已撤销并恢复 ${undoItems.length} 份文件`);
    } finally {
      setExcludingBusy(false);
    }
  }

  const handleOpenExclusionBin = useCallback((opts?: string | { search?: string; digests?: string[]; label?: string }) => {
    if (typeof opts === "string") {
      setBinInitialSearch(opts);
      setBinFilterDigests(undefined);
      setBinFilterLabel("");
    } else {
      setBinInitialSearch(opts?.search ?? "");
      setBinFilterDigests(opts?.digests && opts.digests.length > 0 ? opts.digests : undefined);
      setBinFilterLabel(opts?.label ?? "");
    }
    setBinOpen(true);
  }, []);

  const handleApplyScope = useCallback((nextTarget: OverviewTarget) => {
    useSelectionStore.getState().selectOverview(nextTarget);
    useHubStore.getState().applyScope(nextTarget, { persist: true });
  }, []);

  const chartRateControl = useMemo(
    () => (tab === "cex" ? <RateSelect side="chart" counts={rates} total={filteredRows.length} /> : false),
    [tab, rates, filteredRows.length],
  );

  useLayoutEffect(() => {
    if (!focus) return;
    if (tab === "cex" && viewMode === "replicate") {
      const el = scrollRef.current?.querySelector<HTMLElement>(`tr[data-file-id="${focus.fileId}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    const row = rowRefs.current.get(focus.fileId);
    if (row && scrollRef.current) centerOverviewRow(scrollRef.current, row);
  }, [focus, tab, viewMode]);

  function applyPreset(presetId: OverviewColumnPresetId) {
    const nextIds = resolvePresetColumnIds(tab, presetId, rateColumns);
    saveVisibleColumnIds(tab, nextIds);
    setVisibleColPrefs((prev) => ({ ...prev, [tab]: nextIds }));
    setStickyPreset((prev) => ({
      ...prev,
      [tab]: presetId === "rate" || presetId === "all" ? presetId : null,
    }));
  }

  function toggleColumn(colId: string) {
    if (colId === "fileName") return;
    const base = new Set(effectiveVisibleIds);
    if (base.has(colId)) base.delete(colId);
    else base.add(colId);
    base.add("fileName");
    const nextIds = [...base];
    saveVisibleColumnIds(tab, nextIds);
    setStickyPreset((prev) => ({ ...prev, [tab]: null }));
    setVisibleColPrefs((prev) => ({ ...prev, [tab]: nextIds }));
  }

  function setGroupColumnsVisible(cols: OverviewColumnDef[], checked: boolean) {
    const base = new Set(effectiveVisibleIds);
    for (const col of cols) {
      if (col.id === "fileName") continue;
      if (checked) base.add(col.id);
      else base.delete(col.id);
    }
    base.add("fileName");
    const nextIds = [...base];
    saveVisibleColumnIds(tab, nextIds);
    setStickyPreset((prev) => ({ ...prev, [tab]: null }));
    setVisibleColPrefs((prev) => ({ ...prev, [tab]: nextIds }));
  }

  function resetColumns() {
    const defaults = getDefaultVisibleColumnIds(tab);
    saveVisibleColumnIds(tab, defaults);
    setStickyPreset((prev) => ({ ...prev, [tab]: null }));
    setVisibleColPrefs((prev) => ({ ...prev, [tab]: defaults }));
  }

  async function handleRefresh(rescanFirst = false) {
    if (!target) return;
    let nextVersion = watchRoot && watchRoot.id === target.rootId ? watchRoot.version : target.version;
    if (rescanFirst && watchRoot?.id === target.rootId) {
      // 等待本次根目录扫描真正完成后再取最新快照版本，避免立刻读到旧快照
      const latest = await watchRefreshAndWait(target.rootId);
      if (latest && latest.id === target.rootId) {
        nextVersion = latest.version;
      }
    }
    const nextTarget: OverviewTarget = { ...target, version: nextVersion };
    // 先启动 loadTarget（同步写入 loadedTargetKey），再更新 target，保证 useEffect 不会重复请求。
    const task = loadTarget(nextTarget, { preserveSelection: true });
    useSelectionStore.getState().selectOverview(nextTarget);
    await task;
  }

  async function handleCompare() {
    const picked = selectedVisibleRows.filter((row) => row.state !== "error");
    const check = validateBatchSize(picked.length, MAX_COMPARE_SESSIONS);
    if (!check.ok) {
      notify("error", check.message);
      return;
    }
    setComparingBusy(true);
    try {
      const paths = picked.map((row) => row.path);
      if (tab === "cex") {
        const openedIds = await openCexFiles(paths);
        if (!openedIds.length) return;
        useCexSession.getState().compare(openedIds);
      } else {
        const openedIds = await openChiFiles(paths);
        if (!openedIds.length) return;
        useChiSession.getState().compare(openedIds);
      }
    } finally {
      setComparingBusy(false);
    }
  }

  async function handleExport(fmt: "xlsx" | "csv", onlySelected: boolean) {
    const exportRows = onlySelected ? selectedVisibleRows : sortedRows;
    if (!exportRows.length) {
      notify("error", onlySelected ? "当前没有已勾选的可见行" : "当前没有可导出的行");
      return;
    }
    const defaultName = `电化学性能总览_${tab}_${target?.scopeName || "root"}.${fmt}`;
    let savePath: string | undefined;
    if (isTauri) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const chosen = await save({
        defaultPath: defaultName,
        filters: [{ name: fmt.toUpperCase(), extensions: [fmt] }],
      });
      if (!chosen) return;
      savePath = chosen;
    }
    setExporting(true);
    try {
      const payload = buildExportPayload(
        exportRows,
        visibleColumns.map((col) => ({ id: col.id, header: columnHeader(col) })),
        (row, colId) => colById.get(colId)?.getExportValue(row),
      );
      const res = await ecOverviewExport({
        format: fmt,
        path: savePath,
        overwrite: Boolean(savePath),
        columns: payload.columns,
        rows: payload.rows,
      });
      if (!res.ok) {
        notify("error", res.error || "导出失败");
        return;
      }
      const filename = res.data.path.split(/[\\/]/).pop() ?? res.data.path;
      notify("success", `已导出 ${res.data.rows} 行 · ${filename}`);
    } finally {
      setExporting(false);
    }
  }

  const handleSelectBucketFromChart = useCallback((bucketId: string) => {
    focusBucket(bucketId);
    const el = scrollRef.current?.querySelector<HTMLElement>(`tr[data-bucket-id="${CSS.escape(bucketId)}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [focusBucket]);

  const handleSelectCellFromChart = useCallback((fileId: number) => {
    if (tab === "cex" && viewMode === "replicate") {
      const ownerBucket = replicateStats?.buckets.find((b) =>
        b.members.some((m) => m.row.fileId === fileId),
      );
      if (ownerBucket) {
        focusBucket(ownerBucket.bucketId);
        locate(fileId);
        return;
      }
      setViewMode("cell");
      locate(fileId);
      return;
    }
    locate(fileId);
  }, [tab, viewMode, replicateStats, focusBucket, locate, setViewMode]);

  const handleToggleStar = useCallback(async (row: OverviewRow, member?: ReplicateMemberInfo) => {
    const digest = member?.digest || row.digest;
    if (!digest) return;
    const next = !(member?.annotation?.starred === true);
    const inheritFromDigest =
      member && member.matchSource !== "digest" && member.matchedDigest && member.matchedDigest !== digest
        ? member.matchedDigest
        : undefined;
    const res = await annotateCells([{
      digest,
      ...(inheritFromDigest ? { inheritFromDigest } : {}),
      relativePath: row.relativePath,
      fileName: row.fileName,
      size: row.size,
      mtimeNs: row.mtimeNs,
      starred: next,
    }]);
    if (!res.ok) notify("error", res.error || "更新星标失败");
  }, [annotateCells, notify]);

  async function handleReplicateExport(fmt: "xlsx" | "csv") {
    if (!replicateStats || !replicateStats.buckets.length) {
      notify("error", "当前没有可导出的平行电池统计组");
      return;
    }
    const defaultName = `平行电池统计_${target?.scopeName || "root"}.${fmt}`;
    let savePath: string | undefined;
    if (isTauri) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const chosen = await save({
        defaultPath: defaultName,
        filters: [{ name: fmt.toUpperCase(), extensions: [fmt] }],
      });
      if (!chosen) return;
      savePath = chosen;
    }
    setExporting(true);
    try {
      const schemeFilterLabel = hubSchemeFilter === "all"
        ? "全部方案"
        : hubSchemeFilter === "unlinked"
          ? "仅看未归类"
          : (hubContext.schemes.find((sc) => sc.id === hubSchemeFilter)?.name ?? `方案#${hubSchemeFilter}`);
      const scopeText = target ? formatScopeLabel(target, "root") : "root";
      const scopeDetails = formatScopeDetailList(target);
      const sheets = buildReplicateExportPayload(replicateStats, {
        scopeName: scopeDetails.length > 1 ? `${scopeText}（${scopeDetails.join("；")}）` : (scopeDetails[0] || "根目录"),
        tableRate,
        programTypeFilter,
        isolateProgramInReplicate,
        splitByRate: splitReplicateByRate,
        includeExcluded: false,
        rateBucketMode,
        collapseSnapshotDups,
        schemeFilterLabel,
        options,
      });
      const res = await ecReplicateExport({
        format: fmt,
        path: savePath,
        overwrite: Boolean(savePath),
        ...sheets,
      });
      if (!res.ok) {
        notify("error", res.error || "导出失败");
        return;
      }
      const filename = res.data.path.split(/[\\/]/).pop() ?? res.data.path;
      const extraHint = res.data.extraPaths.length ? `（另含 ${res.data.extraPaths.length} 份明细 CSV）` : "";
      notify("success", `已导出 ${res.data.summaryRows} 组 / ${res.data.detailRows} 条明细 · ${filename}${extraHint}`);
    } finally {
      setExporting(false);
    }
  }

  function renderDataRow(row: OverviewRow) {
    const isFocus = focus?.fileId === row.fileId;
    const member = replicateStats?.byFileId.get(row.fileId);
    return (
      <OverviewTableRow
        key={row.fileId}
        row={row}
        member={member}
        visibleColumns={visibleColumns}
        checked={selectedIds.has(row.fileId)}
        density={tableDensity}
        isFocus={isFocus}
        focusSeq={isFocus ? focus!.seq : 0}
        isPreview={preview?.fileId === row.fileId}
        rateText={rateIndex.get(row.fileId) ?? ""}
        hasBaseOverride={row.kind === "cex" && baseCycleOverrides[row.relativePath] != null}
        isGlobalBaseNull={isGlobalBaseNull}
        onToggleSelected={toggleSelected}
        onAdjustBase={adjustBase}
        onToggleStar={handleToggleStar}
        registerRowRef={registerRowRef}
      />
    );
  }

  const bulkActions = resolveOverviewBulkActions(tab);
  const showDetailBulkDock =
    Boolean(target)
    && !isReplicateMode
    && !compactBulkFallback
    && (selectedVisibleRows.length > 0 || Boolean(bulkFeedback));
  const showHeaderBulkFallback =
    Boolean(target)
    && !isReplicateMode
    && compactBulkFallback
    && selectedVisibleRows.length > 0;
  const reservedBottomPx = isReplicateMode
    ? (replicateDockHeight > 0 ? Math.max(64, replicateDockHeight + 24) : 0)
    : (showDetailBulkDock ? Math.max(64, bulkDockHeight + 24) : 0);

  useEffect(() => {
    if (selectedVisibleRows.length > 0 && bulkFeedback) {
      dismissBulkFeedback();
    }
  }, [selectedVisibleRows.length, bulkFeedback, dismissBulkFeedback]);

  useEffect(() => {
    if (isReplicateMode && bulkFeedback) {
      dismissBulkFeedback();
    }
    if (isReplicateMode && bulkDockHeight !== 0) {
      setBulkDockHeight(0);
    }
  }, [isReplicateMode, bulkFeedback, bulkDockHeight, dismissBulkFeedback]);

  if (!target) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-[var(--text-secondary)]">
        <Table2 size={28} />
        <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">电化学文件夹性能总览</h2>
        <p className="text-[12px]">
          {watchRoot
            ? "在左侧「电化学文件夹」右键根目录或任意子目录，选择「性能总览」，或点击下方按钮立即打开根目录总览。"
            : "请先在左侧选择电化学数据文件夹，再从右键菜单打开「性能总览」。"}
        </p>
        {watchRoot && (
          <Button
            kind="primary"
            onClick={() => {
              const rootName = watchRoot.path.split(/[\\/]/).pop() || watchRoot.path;
              const saved = readSavedCustomScope(watchRoot.id);
              if (!saved) {
                const wholeTarget: OverviewTarget = {
                  rootId: watchRoot.id,
                  scopeKey: "",
                  scopeName: rootName,
                  version: watchRoot.version,
                  customScope: false,
                };
                useSelectionStore.getState().selectOverview(wholeTarget);
                useHubStore.getState().applyScope(wholeTarget, { persist: false });
                return;
              }
              const reqId = ++openRootReqIdRef.current;
              void ecOverviewFolders(watchRoot.id).then((res) => {
                if (openRootReqIdRef.current !== reqId) return;
                if (useSelectionStore.getState().activeWorkspace !== "ec") return;
                if (!res.ok) {
                  const wholeTarget: OverviewTarget = {
                    rootId: watchRoot.id,
                    scopeKey: "",
                    scopeName: rootName,
                    version: watchRoot.version,
                    customScope: false,
                  };
                  useSelectionStore.getState().selectOverview(wholeTarget);
                  useHubStore.getState().applyScope(wholeTarget, { persist: false });
                  return;
                }
                const pruned = pruneDeletedScopes(res.data, saved);
                if (pruned.fellBackToRoot) clearSavedCustomScope(watchRoot.id);
                else if (pruned.prunedCount > 0) saveCustomScope(watchRoot.id, { scopeKeys: pruned.scopeKeys, directKeys: pruned.directKeys });
                const nextTarget = buildCustomOverviewTarget(
                  { rootId: watchRoot.id, version: res.data.version },
                  { scopeKeys: pruned.scopeKeys, directKeys: pruned.directKeys },
                  rootName,
                );
                useSelectionStore.getState().selectOverview(nextTarget);
                useHubStore.getState().applyScope(nextTarget, { persist: false });
              });
            }}
          >
            <Table2 size={14} /> 打开根目录总览
          </Button>
        )}
      </div>
    );
  }

  const watchScanning = Boolean(target && watchRoot?.id === target.rootId && scanInProgress(watchTask));
  const showProgressBanner = loadingList || loadingBatch || watchScanning;
  const progressPct = batchTotal > 0 ? Math.min(100, Math.round((batchDone / batchTotal) * 100)) : 0;
  const resolvedCount = rows.filter((r) => r.state === "ok" || r.state === "error").length;
  const effectiveVisibleSet = new Set(effectiveVisibleIds);
  const compareCount = selectedVisibleRows.filter(row => row.state !== "error").length;
  const activeName = columnPresets.find(preset => preset.id === activePresetId)?.label ?? text.custom;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-panel)]">
      {/* 顶部标题、范围选择器、Tab、剔除站按钮、精简账本芯片 / 矮屏降级紧凑批量条 */}
      <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto whitespace-nowrap border-b border-[var(--divider)] bg-[var(--bg-sidebar)] px-2.5 py-1.5 text-[12px]">
        <div className="flex shrink-0 items-center gap-1">
          <Table2 size={14} className="shrink-0 text-[var(--accent)]" />
          <span className="hidden font-semibold xl:inline">{text.title}</span>
          <ScopePickerPopover
            target={target}
            rootName={watchRoot?.id === target.rootId ? (watchRoot.path.split(/[\\/]/).pop() || watchRoot.path) : undefined}
            onApply={handleApplyScope}
          />
        </div>
        <Segmented<OverviewKind> value={tab} onChange={setTab}
          options={([ "cex", "CV", "EIS" ] as const).map(value => ({ value, label: `${text.tabs[value]} (${counts[value]})` }))} />
        <button
          type="button"
          data-exclusion-bin-trigger="true"
          onClick={() => handleOpenExclusionBin("")}
          title={excludedRows.length > 0 ? `当前范围内有 ${excludedRows.length} 份已移入剔除站的文件，点击管理或恢复` : "打开剔除站（可查看全部历史）"}
          className={cn(
            "inline-flex h-7 shrink-0 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors",
            excludedRows.length > 0
              ? "border-[color-mix(in_srgb,var(--danger)_34%,var(--divider))] bg-[color-mix(in_srgb,var(--danger)_9%,var(--bg-panel))] text-[var(--danger)] hover:bg-[color-mix(in_srgb,var(--danger)_15%,var(--bg-panel))]"
              : "border-[var(--divider)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]",
          )}
        >
          <Trash2 size={12} className="shrink-0" />
          <span>剔除站</span>
          <span className={cn(
            "rounded-full px-1.5 py-0 text-[10px] tabular-nums",
            excludedRows.length > 0
              ? "bg-[color-mix(in_srgb,var(--danger)_18%,transparent)] font-semibold text-[var(--danger)]"
              : "bg-[var(--bg-sidebar)] text-[var(--text-tertiary)]",
          )}>
            {excludedRows.length}
          </span>
        </button>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {showHeaderBulkFallback ? (
            <div
              data-overview-bulk-bar="true"
              data-overview-bulk-fallback="true"
              className="flex shrink-0 items-center gap-1.5 rounded-[var(--radius-button)] border border-[color-mix(in_srgb,var(--accent)_35%,var(--divider))] bg-[color-mix(in_srgb,var(--accent)_8%,var(--bg-panel))] px-2 py-0.5"
            >
              <span className="text-[11px] font-medium tabular-nums text-[var(--accent)]">
                {copy.bulkSelectedSummary(selectedVisibleRows.length, selectedUniqueCount)}
              </span>
              {bulkActions.assign && (
                <OverviewQuickAssignPopover
                  fileIds={selectedFileIds}
                  digests={selectedDigests}
                  rootId={target.rootId}
                  title="将所选文件归入总样品库"
                  onDone={(doneIds) => clearSelectedIds(doneIds)}
                  trigger={
                    <Button kind="primary" className="h-6 px-2 text-[11px]">
                      <FolderPlus size={12} /> {copy.bulkAssign}
                    </Button>
                  }
                />
              )}
              {bulkActions.exclude && (
                <Button
                  kind="secondary"
                  className="h-6 px-2 text-[11px] text-[var(--danger)]"
                  disabled={excludingBusy}
                  onClick={() => void handleBulkExclude()}
                >
                  <Ban size={12} /> {copy.bulkExclude}
                </Button>
              )}
              {bulkActions.ignore && (
                <Button
                  kind="secondary"
                  className="h-6 px-2 text-[11px]"
                  disabled={ignoringBusy}
                  onClick={() => void handleBulkIgnore()}
                >
                  <EyeOff size={12} /> {copy.bulkIgnore}
                </Button>
              )}
              <Button kind="secondary" className="h-6 px-2 text-[11px]" disabled={comparingBusy || !compareCount}
                onClick={() => void handleCompare()} title={text.compareHint}>
                <Layers size={12} /> {text.compare} ({compareCount})
              </Button>
              <button
                type="button"
                aria-label="取消勾选"
                title="取消当前勾选"
                onClick={() => clearSelectedIds(selectedFileIds)}
                className="rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
              >
                <X size={12} />
              </button>
            </div>
          ) : (
            <>
              {unlinkedCount.totalPendingEcCount > 0 && (
                <div
                  data-hub-unlinked-chip="true"
                  className="inline-flex shrink-0 items-center overflow-hidden rounded-full border border-[color-mix(in_srgb,var(--accent)_32%,var(--divider))] bg-[color-mix(in_srgb,var(--accent)_8%,var(--bg-panel))] text-[11px]"
                >
                  <Popover.Root>
                    <Popover.Trigger asChild>
                      <button
                        type="button"
                        className="px-2 py-0.5 font-medium tabular-nums text-[var(--text-primary)] hover:bg-[color-mix(in_srgb,var(--accent)_14%,transparent)]"
                        title="点击查看完整待归类账本明细"
                      >
                        {copy.unlinkedChip(
                          unlinkedCount.totalPendingEcCount,
                          unlinkedCount.strictValidPendingEcCount ?? unlinkedCount.validPendingEcCount ?? 0,
                        )}
                      </button>
                    </Popover.Trigger>
                    <Popover.Portal>
                      <Popover.Content
                        align="end"
                        sideOffset={6}
                        className="z-50 w-80 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-3 text-[12px] shadow-[var(--shadow-dialog)] backdrop-blur-2xl"
                      >
                        <div className="mb-1.5 font-semibold text-[var(--text-primary)]">{copy.unlinkedLedgerTitle}</div>
                        <div className="rounded-[var(--radius-input)] bg-[var(--bg-panel)] px-2.5 py-1.5 font-mono text-[11px] tabular-nums text-[var(--text-primary)]">
                          {copy.unlinkedLedgerFormula(unlinkedCount)}
                        </div>
                        <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                          {copy.formatUnlinkedBannerText(unlinkedCount)}
                          {unlinkedCount.ignoredEcCount > 0 && (
                            <span className="ml-1">{copy.unlinkedBannerIgnoredHint(unlinkedCount.ignoredEcCount)}</span>
                          )}
                        </p>
                        <div className="mt-2.5 flex justify-end">
                          <Button
                            kind="primary"
                            className="h-6 px-2.5 text-[11px]"
                            onClick={() => jumpToHubInbox("ec", {
                              rootId: target.rootId,
                              scopeKey: target.scopeKey,
                              scopeName: target.scopeName,
                              scopeKeys: target.scopeKeys,
                              directKeys: target.directKeys,
                            })}
                          >
                            {copy.unlinkedBannerButton}
                          </Button>
                        </div>
                      </Popover.Content>
                    </Popover.Portal>
                  </Popover.Root>
                  <button
                    type="button"
                    onClick={() => jumpToHubInbox("ec", {
                      rootId: target.rootId,
                      scopeKey: target.scopeKey,
                      scopeName: target.scopeName,
                      scopeKeys: target.scopeKeys,
                      directKeys: target.directKeys,
                    })}
                    className="border-l border-[color-mix(in_srgb,var(--accent)_28%,var(--divider))] bg-[var(--accent)] px-2 py-0.5 font-medium text-white hover:opacity-90"
                  >
                    {copy.unlinkedGoLink}
                  </button>
                </div>
              )}
              {!(showDetailBulkDock && selectedVisibleRows.length > 0) && (
                <Button kind="primary" className="px-2 text-[12px]" disabled={comparingBusy || !compareCount}
                  onClick={() => void handleCompare()} title={text.compareHint}>
                  <Layers size={13} /> {text.compare} ({compareCount})
                </Button>
              )}
            </>
          )}
          <OverviewMenu align="end" disabled={exporting || !sortedRows.length}
            label={<><Download size={13} /> {text.exportMenu}</>}>
            {[false, true].map(onlySelected => {
              const count = onlySelected ? selectedVisibleRows.length : sortedRows.length;
              return (
                <MenuSection key={String(onlySelected)} title={`${onlySelected ? text.exportSelected : text.exportVisible} (${count})`}>
                  {(["xlsx", "csv"] as const).map(fmt => (
                    <Popover.Close asChild key={fmt}>
                      <button type="button" disabled={!count} onClick={() => void handleExport(fmt, onlySelected)}
                        className="block w-full rounded px-2 py-1.5 text-left hover:bg-[var(--hover)] disabled:opacity-40">
                        {fmt === "xlsx" ? "Excel (.xlsx)" : "CSV (.csv)"}
                      </button>
                    </Popover.Close>
                  ))}
                </MenuSection>
              );
            })}
            {tab === "cex" && (
              <MenuSection title={text.exportReplicateSection}>
                <Popover.Close asChild>
                  <button
                    type="button"
                    disabled={!replicateStats?.buckets.length}
                    onClick={() => void handleReplicateExport("xlsx")}
                    className="block w-full rounded px-2 py-1.5 text-left hover:bg-[var(--hover)] disabled:opacity-40"
                  >
                    {text.exportReplicateXlsx}
                  </button>
                </Popover.Close>
                <Popover.Close asChild>
                  <button
                    type="button"
                    disabled={!replicateStats?.buckets.length}
                    onClick={() => void handleReplicateExport("csv")}
                    className="block w-full rounded px-2 py-1.5 text-left hover:bg-[var(--hover)] disabled:opacity-40"
                  >
                    {text.exportReplicateCsv}
                  </button>
                </Popover.Close>
              </MenuSection>
            )}
          </OverviewMenu>
          <Button className="px-2 text-[12px]" onClick={() => void handleRefresh(isStale)} disabled={loadingList || watchScanning}>
            <RefreshCw size={13} className={watchScanning ? "animate-spin" : undefined} /> {isStale ? text.rescan : text.refresh}
          </Button>
        </div>
      </div>

      {/* stale 与错误提示 */}
      {(isStale || error) && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--divider)] bg-[color-mix(in_srgb,var(--warning)_14%,transparent)] px-3 py-1.5 text-[11px] text-[var(--text-primary)]">
          <AlertTriangle size={13} className="shrink-0 text-[var(--warning)]" />
          {isStale && <span>检测到磁盘文件或目录快照已变化，当前汇总可能已过期，请点击「重扫并刷新」。</span>}
          {error && <span className="text-[var(--danger)]">{error}</span>}
        </div>
      )}

      <OverviewToolbar folders={folders} rates={rates} total={counts[tab]} visible={sortedRows.length}
        errors={matchingRows.filter(row => row.state === "error").length} filtered={filteredRows.length}>
        {tab === "cex" && viewMode === "replicate" ? (
          <ReplicateGroupManageMenu
            allBucketIds={(replicateStats?.buckets ?? []).map((b) => b.bucketId)}
          />
        ) : (
          <>
            <OverviewMenu wide label={`${text.views} · ${activeName} (${visibleColumns.length})`}>
          <MenuSection title={text.presets}>
            {columnPresets.map(preset => (
              <button key={preset.id} type="button" title={preset.description} aria-pressed={preset.id === activePresetId}
                onClick={() => applyPreset(preset.id)}
                className="flex w-full items-center justify-between rounded px-2 py-1.5 hover:bg-[var(--hover)] aria-pressed:bg-[var(--selected)] aria-pressed:font-semibold aria-pressed:text-[var(--accent)]">
                {preset.label}
                {preset.id === activePresetId && <Check size={14} />}
              </button>
            ))}
          </MenuSection>
          <div className="py-2">
            <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
              <span className="font-semibold">{text.columnGroups} ({visibleColumns.length}/{allColumns.length})</span>
              <button type="button" className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline" onClick={resetColumns}>
                <RotateCcw size={11} /> {text.defaults}
              </button>
            </div>
            {groupedColumns.map(({ group, cols }) => {
              const checkedCount = cols.filter(col => effectiveVisibleSet.has(col.id)).length;
              return (
                <details key={group} className="group">
                  <summary className="flex cursor-pointer list-none items-center gap-1 rounded px-1 py-1.5 hover:bg-[var(--hover)]">
                    <ChevronRight size={12} className="group-open:rotate-90" />
                    {group} ({checkedCount}/{cols.length})
                  </summary>
                  {cols.some(col => col.id !== "fileName") && (
                    <div className="flex justify-end gap-3 pr-2 text-[11px] text-[var(--accent)]">
                      <button type="button" onClick={() => setGroupColumnsVisible(cols, true)}>{text.selectAll}</button>
                      <button type="button" onClick={() => setGroupColumnsVisible(cols, false)}>{text.clear}</button>
                    </div>
                  )}
                  {!cols.length && <p className="pl-4 text-[11px] text-[var(--text-secondary)]">{text.noStages}</p>}
                  <div className="grid grid-cols-2 gap-1 py-1 text-[11px]">
                    {cols.map(col => (
                      <label key={col.id} className="flex items-center gap-1.5 rounded px-1 py-0.5 hover:bg-[var(--hover)]" title={columnHeader(col)}>
                        <input type="checkbox" checked={effectiveVisibleSet.has(col.id)} disabled={col.id === "fileName"} onChange={() => toggleColumn(col.id)} />
                        <span className="truncate">{columnHeader(col)}</span>
                      </label>
                    ))}
                  </div>
                </details>
              );
            })}
          </div>
        </OverviewMenu>
          </>
        )}
        <div className="ml-1 flex shrink-0 items-center gap-1 border-l border-[var(--divider)] pl-2">
          <button
            type="button"
            onClick={() => setTableDensity(tableDensity === "compact" ? "comfortable" : "compact")}
            className="rounded px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
            title="切换表格行高密度"
          >
            {tableDensity === "compact" ? copy.densityCompact : copy.densityComfortable}
          </button>
          <button
            type="button"
            onClick={() => applySplitPreset("table")}
            className="rounded px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
            title="压缩图表区域，多看表格行"
          >
            {copy.layoutTableFirst}
          </button>
          <button
            type="button"
            onClick={() => applySplitPreset("chart")}
            className="rounded px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
            title="放大图表区域"
          >
            {copy.layoutChartFirst}
          </button>
        </div>
      </OverviewToolbar>

      {/* 醒目进度横幅（扫描 / 汇总解析 / 口径重算 / 已取消） */}
      {showProgressBanner ? (
        <div
          role="status"
          aria-live="polite"
          data-overview-progress="true"
          className="shrink-0 border-b border-[color-mix(in_srgb,var(--accent)_34%,var(--divider))] bg-[color-mix(in_srgb,var(--accent)_8%,var(--bg-panel))] px-3.5 py-2.5"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <Loader2 size={16} className="shrink-0 animate-spin text-[var(--accent)]" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                  {watchScanning
                    ? watchTask?.checked
                      ? text.bannerScanningCount(watchTask.checked)
                      : text.bannerScanning
                    : loadingList
                      ? text.bannerScanning
                      : batchPhase === "recomputing"
                        ? text.bannerRecomputing
                        : text.bannerParsing}
                </span>
                {loadingBatch && batchTotal > 0 && (
                  <span className="text-[13px] tabular-nums text-[var(--text-primary)]">
                    {text.bannerProgress(batchDone, batchTotal, progressPct, batchCached, batchParsed, batchFailed)}
                    {batchEtaSeconds != null && batchEtaSeconds > 0 && ` · ${text.bannerEta(batchEtaSeconds)}`}
                  </span>
                )}
              </div>
              {loadingBatch && batchCurrentFile && (
                <div className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]" title={batchCurrentFile}>
                  {text.bannerCurrent(batchCurrentFile)}
                </div>
              )}
            </div>
            <Button
              kind="secondary"
              className="shrink-0 border-[color-mix(in_srgb,var(--danger)_35%,var(--divider))] text-[12px] text-[var(--danger)] hover:bg-[color-mix(in_srgb,var(--danger)_10%,transparent)]"
              onClick={() => {
                if (watchScanning) void watchCancel();
                cancelLoading();
              }}
            >
              <Square size={12} /> {text.bannerCancel}
            </Button>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--accent)_16%,transparent)]">
            {watchScanning || loadingList || batchTotal === 0 ? (
              <div className="overview-progress-indeterminate h-full w-1/3 rounded-full bg-[var(--accent)]" />
            ) : (
              <div
                className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-200 ease-out"
                style={{ width: `${progressPct}%` }}
              />
            )}
          </div>
          <style>{`
            @keyframes overview-indeterminate {
              0% { transform: translateX(-110%); }
              100% { transform: translateX(360%); }
            }
            .overview-progress-indeterminate {
              animation: overview-indeterminate 1.2s cubic-bezier(.4,0,.2,1) infinite;
            }
          `}</style>
        </div>
      ) : cancelled && rows.length > 0 ? (
        <div
          role="status"
          data-overview-cancelled="true"
          className="flex shrink-0 items-center gap-2 border-b border-[color-mix(in_srgb,var(--warning)_35%,var(--divider))] bg-[color-mix(in_srgb,var(--warning)_10%,var(--bg-panel))] px-3.5 py-2 text-[13px] text-[var(--text-primary)]"
        >
          <AlertTriangle size={15} className="shrink-0 text-[var(--warning)]" />
          <span className="tabular-nums">{text.bannerCancelled(resolvedCount, rows.length)}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={dismissCancelled}
            className="ml-auto rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
          >
            <X size={14} />
          </button>
        </div>
      ) : null}

      {/* 上表下图可拖拽分隔 */}
      <div className="min-h-0 flex-1">
        <Group orientation="vertical" id="ec-overview-split">
          <Panel defaultSize="58%" minSize="20%">
            <div ref={tablePaneRef} className="relative h-full min-h-0">
              <div ref={scrollRef} className="h-full overflow-auto [container-type:inline-size]">
                <div style={reservedBottomPx > 0 ? { paddingBottom: reservedBottomPx } : undefined}>
                  {isReplicateMode ? (
                    <ReplicateTable
                      buckets={replicateStats?.buckets ?? []}
                      nonCyclingSamples={replicateStats?.nonCyclingSamples ?? []}
                      unlinkedMembers={replicateStats?.unlinkedMembers ?? []}
                      cutoffCycle={options.cutoffCycle}
                      focus={focus}
                      totalCexRows={counts.cex}
                      hasActiveFilters={Boolean(
                        search.trim()
                        || folderFilter
                        || tableRate
                        || minCycles > 0
                        || changeFilter !== "all"
                        || timePreset !== "all"
                        || programTypeFilter !== "all"
                        || terminalStatusFilter !== "all"
                        || hideMissingMass
                        || warningsOnly
                        || hubSchemeFilter !== "all"
                        || hubSampleFilter !== "all"
                        || hideDeadCells,
                      )}
                      onClearFilters={() => useOverviewStore.getState().resetCondition("filters")}
                      onSwitchToCells={() => setViewMode("cell")}
                      onOpenDetail={onOpenDetail}
                      onLocateCell={handleSelectCellFromChart}
                      onOpenExclusionBin={handleOpenExclusionBin}
                      dockHost={dockHostEl}
                      dockActive={overviewVisible && isReplicateMode}
                      compactFallback={compactBulkFallback}
                      onReserveBottom={setReplicateDockHeight}
                    />
                  ) : (
                  <table className="w-max min-w-full border-separate border-spacing-0 text-[12px] [&_tbody_td]:border-b [&_tbody_td]:border-[var(--divider)]">
                    <thead className="sticky top-0 z-20 bg-[var(--bg-app)] text-[11px] text-[var(--text-secondary)] [&_th]:border-b [&_th]:border-[var(--divider)] [&_th]:bg-[var(--bg-app)]">
                      <tr className="border-b border-[var(--divider)]">
                        <th className="sticky left-0 z-30 w-8 bg-[var(--bg-app)] px-2 py-1.5 text-center">
                          <input
                            ref={selectAllRef}
                            type="checkbox"
                            aria-label="全选当前可见行"
                            checked={allVisibleSelected}
                            onChange={(event) => setSelectedForIds(visibleIds, event.target.checked)}
                          />
                        </th>
                        {visibleColumns.map((col) => {
                          const activeSort = sort?.columnId === col.id ? sort.direction : null;
                          return (
                            <th
                              key={col.id}
                              style={{ minWidth: col.minWidth }}
                              className={cn(
                                "select-none whitespace-nowrap px-2 py-1.5 font-medium",
                                col.align === "right" ? "text-right" : "text-left",
                              )}
                            >
                              <button
                                type="button"
                                title={col.id === "retention" ? text.retentionTip : columnHeader(col)}
                                onClick={() => toggleSort(col.id)}
                                className={cn(
                                  "inline-flex items-center gap-1 hover:text-[var(--text-primary)]",
                                  col.align === "right" && "ml-auto flex-row-reverse",
                                )}
                              >
                                <span>{col.shortLabel ?? col.label}{col.unit ? ` (${col.unit})` : ""}</span>
                                {activeSort === "asc" && <ArrowUp size={11} />}
                                {activeSort === "desc" && <ArrowDown size={11} />}
                              </button>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody
                      onMouseOver={handleTableMouseOver}
                      onMouseLeave={handleTableMouseLeave}
                      onClick={handleTableClick}
                      onDoubleClick={handleTableDoubleClick}
                    >
                      {focus && <tr data-pad="before" aria-hidden="true" />}
                      {preview && renderDataRow(preview)}
                      {sortedRows.length === 0 ? (
                        <tr>
                          <td colSpan={visibleColumns.length + 1} className="py-10 text-center text-[12px] text-[var(--text-secondary)]">
                            {loadingList ? (
                              "正在扫描目录快照…"
                            ) : excludedTabCount > 0 && counts[tab] === 0 ? (
                              <div className="inline-flex flex-col items-center gap-2">
                                <span>当前范围内 {text.tabs[tab]} 文件都已移入剔除站（共 {excludedTabCount} 份）</span>
                                <Button kind="secondary" className="h-7 px-3 text-[11px]" onClick={() => handleOpenExclusionBin("")}>
                                  <Trash2 size={12} /> 打开剔除站
                                </Button>
                              </div>
                            ) : (
                              "当前筛选条件下没有文件"
                            )}
                          </td>
                        </tr>
                      ) : groupByFolder ? (
                        groups.map((group) => {
                          const collapsed = collapsedFolders.has(group.key);
                          const Chevron = collapsed ? ChevronRight : ChevronDown;
                          return (
                            <GroupRows
                              key={group.key}
                              groupKey={group.key}
                              label={group.label}
                              count={group.rows.length}
                              colSpan={visibleColumns.length + 1}
                              collapsed={collapsed}
                              onToggle={toggleFolderCollapsed}
                              Chevron={Chevron}
                            >
                              {!collapsed && group.rows.map(renderDataRow)}
                            </GroupRows>
                          );
                        })
                      ) : (
                        sortedRows.map(renderDataRow)
                      )}
                      {focus && <tr data-pad="after" aria-hidden="true" />}
                    </tbody>
                  </table>
                  )}
                </div>
              </div>

              {/* 按样品统计 · 未归类浮空胶囊岛挂载宿主 */}
              <div ref={setDockHostEl} className="pointer-events-none absolute inset-0 z-30" />

              {/* 单颗明细表 · 底部中央深色灵动批量操作胶囊岛 */}
              <FloatingCapsuleDock
                position="bottom"
                align="center"
                offsetPx={14}
                zIndex={30}
                open={showDetailBulkDock}
                onMeasureHeight={setBulkDockHeight}
              >
                {selectedVisibleRows.length > 0 ? (
                  <CapsuleIsland
                    tone="dark"
                    size="md"
                    data-overview-bulk-bar="true"
                    data-overview-bulk-dock="true"
                    role="region"
                    aria-label="性能总览批量操作"
                    className="gap-1 px-2.5 py-1"
                  >
                    <span className="shrink-0 pl-1 pr-1 text-[12px] font-medium tabular-nums text-white/95">
                      {copy.bulkSelectedCompact(selectedVisibleRows.length, selectedUniqueCount)}
                    </span>
                    <CapsuleDivider tone="dark" />
                    {bulkActions.assign && (
                      <OverviewQuickAssignPopover
                        fileIds={selectedFileIds}
                        digests={selectedDigests}
                        rootId={target.rootId}
                        align="start"
                        side="top"
                        title="将所选文件归入总样品库"
                        onFeedback={showBulkFeedback}
                        onDone={(doneIds) => clearSelectedIds(doneIds)}
                        trigger={
                          <CapsuleButton tone="dark" size="sm" primary>
                            <FolderPlus size={12} /> {copy.bulkAssign}
                          </CapsuleButton>
                        }
                      />
                    )}
                    {bulkActions.compare && (
                      <CapsuleButton
                        tone="dark"
                        size="sm"
                        disabled={comparingBusy || !compareCount}
                        onClick={() => void handleCompare()}
                        title={text.compareHint}
                      >
                        <Layers size={12} /> {copy.bulkCompare(compareCount)}
                      </CapsuleButton>
                    )}
                    {bulkActions.exportSelected && (
                      <Popover.Root>
                        <Popover.Trigger asChild>
                          <CapsuleButton
                            tone="dark"
                            size="sm"
                            disabled={exporting || !selectedVisibleRows.length}
                            title="导出当前勾选的可见行"
                          >
                            <Download size={12} /> {copy.bulkExportSelected}
                            <ChevronDown size={11} className="opacity-75" />
                          </CapsuleButton>
                        </Popover.Trigger>
                        <Popover.Portal>
                          <Popover.Content
                            side="top"
                            align="center"
                            sideOffset={8}
                            avoidCollisions
                            collisionPadding={10}
                            className="capsule-popover z-50 w-40 p-1 text-[12px] text-[var(--text-primary)]"
                          >
                            {(["xlsx", "csv"] as const).map((fmt) => (
                              <Popover.Close asChild key={fmt}>
                                <button
                                  type="button"
                                  disabled={!selectedVisibleRows.length}
                                  onClick={() => void handleExport(fmt, true)}
                                  className="block w-full rounded-[var(--radius-control)] px-2.5 py-1.5 text-left hover:bg-[var(--hover)] disabled:opacity-40"
                                >
                                  {fmt === "xlsx" ? "Excel (.xlsx)" : "CSV (.csv)"}
                                </button>
                              </Popover.Close>
                            ))}
                          </Popover.Content>
                        </Popover.Portal>
                      </Popover.Root>
                    )}
                    {bulkActions.exclude && (
                      <Popover.Root
                        open={bulkExcludeOpen}
                        onOpenChange={(nextOpen) => {
                          setBulkExcludeOpen(nextOpen);
                          if (!nextOpen) setBulkExcludeReason("");
                        }}
                      >
                        <Popover.Trigger asChild>
                          <CapsuleButton
                            tone="dark"
                            size="sm"
                            disabled={excludingBusy}
                            title="移入剔除站（蓝电 / CV / EIS 均支持，随时一键恢复）"
                          >
                            <Ban size={12} /> {copy.bulkExclude}
                          </CapsuleButton>
                        </Popover.Trigger>
                        <Popover.Portal>
                          <Popover.Content
                            side="top"
                            align="center"
                            sideOffset={8}
                            avoidCollisions
                            collisionPadding={10}
                            className="capsule-popover z-50 w-[300px] p-3 text-[12px] text-[var(--text-primary)]"
                          >
                            <div className="mb-1.5 font-semibold">将 {selectedVisibleRows.length} 份文件移入剔除站</div>
                            <p className="mb-2 text-[11px] text-[var(--text-secondary)]">
                              移入后将不再出现在表格、排序和图表中，随时可在剔除站一键恢复。
                            </p>
                            <div className="mb-2 flex flex-wrap gap-1">
                              {BULK_EXCLUDE_QUICK_REASONS.map((tag) => (
                                <button
                                  key={tag}
                                  type="button"
                                  onClick={() => setBulkExcludeReason((prev) => (prev === tag ? "" : tag))}
                                  className={cn(
                                    "rounded-full border px-2 py-0.5 text-[11px] transition-colors",
                                    bulkExcludeReason === tag
                                      ? "border-[var(--accent)] bg-[var(--selected)] text-[var(--accent)]"
                                      : "border-[var(--divider)] text-[var(--text-secondary)] hover:bg-[var(--hover)]",
                                  )}
                                >
                                  {tag}
                                </button>
                              ))}
                            </div>
                            <input
                              type="text"
                              value={bulkExcludeReason}
                              maxLength={1000}
                              onChange={(e) => setBulkExcludeReason(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") void handleBulkExclude();
                              }}
                              placeholder="理由（可留空）…"
                              className="cex-input mb-2.5 h-7 w-full text-[11px]"
                            />
                            <div className="flex justify-end gap-1.5">
                              <Button kind="ghost" className="h-6 px-2 text-[11px]" onClick={() => setBulkExcludeOpen(false)}>
                                取消
                              </Button>
                              <Button
                                kind="danger"
                                className="h-6 px-2.5 text-[11px]"
                                disabled={excludingBusy}
                                onClick={() => void handleBulkExclude()}
                              >
                                确认移入
                              </Button>
                            </div>
                          </Popover.Content>
                        </Popover.Portal>
                      </Popover.Root>
                    )}
                    {bulkActions.ignore && (
                      <CapsuleButton
                        tone="dark"
                        size="sm"
                        disabled={ignoringBusy}
                        onClick={() => void handleBulkIgnore()}
                        title="仅用于未归类蓝电文件：标记收件箱忽略，不移入剔除站"
                      >
                        <EyeOff size={12} /> {copy.bulkIgnore}
                      </CapsuleButton>
                    )}
                    <CapsuleDivider tone="dark" />
                    {bulkActions.clear && (
                      <CapsuleButton
                        tone="dark"
                        size="sm"
                        aria-label="清空勾选"
                        title="清空当前勾选"
                        onClick={() => clearSelectedIds(selectedFileIds)}
                      >
                        <X size={12} /> {copy.bulkClear}
                      </CapsuleButton>
                    )}
                  </CapsuleIsland>
                ) : bulkFeedback ? (
                  <CapsuleIsland
                    tone={bulkFeedback.tone === "success" ? "success" : "dark"}
                    size="sm"
                    data-overview-bulk-feedback="true"
                    role="status"
                    aria-live="polite"
                    className="px-3 py-1"
                  >
                    {bulkFeedback.tone === "success" ? (
                      <Check size={13} className="shrink-0 text-[#a7f3d0]" />
                    ) : (
                      <AlertTriangle size={13} className="shrink-0 text-amber-300" />
                    )}
                    <span className="max-w-[min(70vw,420px)] truncate text-[12px]">
                      {bulkFeedback.text}
                    </span>
                    {bulkFeedback.undoItems && bulkFeedback.undoItems.length > 0 && (
                      <CapsuleButton
                        tone={bulkFeedback.tone === "success" ? "success" : "dark"}
                        size="sm"
                        disabled={excludingBusy}
                        onClick={() => void handleUndoBulkExclude()}
                        className="font-semibold underline-offset-2 hover:underline"
                      >
                        <RotateCcw size={11} /> 撤销
                      </CapsuleButton>
                    )}
                    <CapsuleButton
                      tone={bulkFeedback.tone === "success" ? "success" : "dark"}
                      size="sm"
                      circle
                      aria-label="关闭反馈"
                      onClick={dismissBulkFeedback}
                      className="h-5 w-5"
                    >
                      <X size={11} />
                    </CapsuleButton>
                  </CapsuleIsland>
                ) : null}
              </FloatingCapsuleDock>
            </div>
          </Panel>
          <Separator disabled={collapsed} className={collapsed ? "hidden" : "h-1.5 cursor-row-resize border-y border-[var(--divider)] bg-[var(--bg-sidebar)] hover:bg-[var(--accent)]/30"} />
          <Panel panelRef={chartPanel} defaultSize={`${savedSplit?.percentage ?? 42}%`} minSize={160} collapsible collapsedSize={COLLAPSED_CHART_HEIGHT}
            onResize={size => {
              const prev = chartSize.current;
              const next = chartSplitState(prev, size);
              chartSize.current = next;
              setCollapsed(next.collapsed);
              if (target && !autoCollapsedRef.current && (prev.collapsed !== next.collapsed || Math.abs(prev.percentage - next.percentage) >= 1)) {
                setSplitPref(scopePrefKey, next);
              }
            }}>
            {collapsed && (
              <button type="button" className="flex h-full w-full items-center justify-center gap-1 border-t border-[var(--divider)] text-[12px] text-[var(--accent)] hover:bg-[var(--hover)]"
                onClick={() => {
                  autoCollapsedRef.current = false;
                  const pct = chartSize.current.percentage || 42;
                  chartPanel.current?.resize(`${pct}%`);
                  if (target) setSplitPref(scopePrefKey, { percentage: pct, collapsed: false });
                }}>
                <ChevronUp size={14} /> {text.expandChart}
              </button>
            )}
            <OverviewChart
              collapsed={collapsed}
              onCollapse={handleCollapseChart}
              kind={tab}
              visibleRows={chartRows}
              colorRows={activeRows}
              rateControl={chartRateControl}
              selectedIds={selectedIds}
              columns={allColumns}
              onHover={handleHoverFromChart}
              onSelect={handleSelectCellFromChart}
              replicateBuckets={replicateStats?.buckets}
              includeExcluded={false}
              cutoffCycle={options.cutoffCycle}
              viewMode={tab === "cex" ? viewMode : "cell"}
              onSelectGroup={handleSelectBucketFromChart}
            />
          </Panel>
        </Group>
      </div>
      <ExclusionBinDialog
        open={binOpen}
        onOpenChange={setBinOpen}
        initialSearch={binInitialSearch}
        filterDigests={binFilterDigests}
        filterLabel={binFilterLabel}
        rows={rows}
        meta={replicateMeta}
        sampleNameByFileId={sampleNameByFileId}
        onViewCurve={(row) => {
          if (row.path) onOpenDetail(row.path);
        }}
      />
    </div>
  );
}

function renderOverviewCell(
  row: OverviewRow,
  col: OverviewColumnDef,
  isPreview: boolean,
  rateText: string,
  member?: ReplicateMemberInfo,
  onToggleStar?: (row: OverviewRow, member?: ReplicateMemberInfo) => void,
) {
  if (col.id === "fileName") {
    const isStarred = member?.annotation?.starred === true;
    const isAutoRep = Boolean(member?.isRep && !isStarred);
    const isExcluded = member?.annotation?.excluded === true;
    const isDuplicate = member?.status === "duplicate";
    const isSnapshotDup = member?.status === "snapshot_dup";
    const isIgnored = member?.status === "ignored";
    const isUnlinked = row.kind === "cex" && member?.status === "unlinked";
    const health = row.kind === "cex" && isCexSummary(row) ? resolveCellHealth(row) : null;
    // 副行仅显示所属样品名或相对目录，避免与行内「未归类 / 已忽略」徽标上下重复
    const subGroupText = row.kind === "cex"
      ? (member?.groupSource === "hub" ? member.groupName : (row.folderPath || "根目录"))
      : (row.folderPath || "根目录");
    return (
      <div className="min-w-0 max-w-[300px] leading-tight" title={`${row.relativePath || row.path}${row.state === "ok" ? ` · ${text.open}` : ""}`}>
        <div className="flex min-w-0 items-center gap-1">
          {row.kind === "cex" && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleStar?.(row, member);
              }}
              title={isStarred
                ? copy.starPriorityActiveTip
                : isAutoRep
                  ? `自动推荐代表样${member?.distanceToMedian != null ? ` · 偏差=${member.distanceToMedian.toFixed(3)}` : ""}（点击标为优先候选）`
                  : copy.starPriorityTip}
              aria-label={`优先候选 ${row.fileName}`}
              className={cn(
                "shrink-0 rounded p-0.5 hover:bg-[var(--hover)]",
                isStarred ? "text-amber-500" : isAutoRep ? "text-amber-500/70" : "text-[var(--text-tertiary)] opacity-45 hover:opacity-100",
              )}
            >
              <Star size={11} fill={isStarred ? "currentColor" : "none"} />
            </button>
          )}
          <span className={cn("truncate font-medium text-[var(--text-primary)]", isExcluded && "line-through text-[var(--text-secondary)]")}>
            {row.fileName}
          </span>
          {isIgnored && (
            <span className="shrink-0 rounded bg-zinc-500/15 px-1 py-0 text-[10px] text-zinc-600 dark:text-zinc-300" title={copy.tipIgnored}>
              {copy.badgeIgnored}
            </span>
          )}
          {isUnlinked && (
            <span className="shrink-0 rounded bg-amber-500/12 px-1 py-0 text-[10px] text-amber-700 dark:text-amber-300" title={copy.tipUnlinked}>
              {copy.badgeUnlinked}
            </span>
          )}
          {health?.flag === "no_discharge" && (
            <span className="shrink-0 rounded bg-zinc-500/15 px-1 py-0 text-[10px] font-medium text-zinc-600 dark:text-zinc-300" title={health.reasons.join("；") || copy.tipNoDischarge}>
              {copy.badgeNoDischarge}
            </span>
          )}
          {health?.flag === "dead" && (
            <span
              className="shrink-0 rounded px-1 py-0 text-[10px] font-semibold"
              style={{ backgroundColor: "color-mix(in srgb, var(--danger) 14%, transparent)", color: "var(--danger)" }}
              title={health.reasons.join("；") || copy.tipDead}
            >
              {copy.badgeDead}
            </span>
          )}
          {isSnapshotDup && (
            <span className="shrink-0 rounded bg-slate-500/15 px-1 py-0 text-[10px] text-slate-600 dark:text-slate-300" title={member?.excludedFromDenomReason}>
              {copy.badgeSnapshotDup}
            </span>
          )}
          {isExcluded && (
            <span
              className="shrink-0 rounded px-1 py-0 text-[10px] font-semibold"
              style={{
                backgroundColor: "color-mix(in srgb, var(--danger) 14%, transparent)",
                color: "var(--danger)",
              }}
              title={[
                member?.annotation?.excludeReason ? `剔除理由：${member.annotation.excludeReason}` : "已人工剔除",
                member?.annotation?.note ? `备注：${member.annotation.note}` : "",
              ].filter(Boolean).join("\n")}
            >
              已剔除
            </span>
          )}
          {isDuplicate && (
            <span
              className="shrink-0 rounded bg-[var(--bg-sidebar)] px-1 py-0 text-[10px] text-[var(--text-secondary)]"
              title={`同组重复文件，已保留：${member?.canonicalRelPath ?? ""}`}
            >
              重复
            </span>
          )}
          {member && member.matchSource !== "digest" && (
            <span
              className="shrink-0 text-[var(--warning)]"
              title="文件内容已变更，沿用原备注/剔除状态"
            >
              <AlertTriangle size={11} />
            </span>
          )}
          {row.changeKind === "new" && (
            <span
              className="shrink-0 rounded px-1.5 py-0 text-[10px] font-bold tracking-wide"
              style={{
                backgroundColor: "color-mix(in srgb, var(--accent) 18%, transparent)",
                color: "var(--accent)",
              }}
              title={text.newBadgeTip}
            >
              {text.newBadge}
            </span>
          )}
          {row.changeKind === "updated" && (
            <span
              className="shrink-0 rounded px-1.5 py-0 text-[10px] font-semibold"
              style={{
                backgroundColor: "color-mix(in srgb, var(--warning) 20%, transparent)",
                color: "var(--warning)",
              }}
              title={text.updatedBadgeTip}
            >
              {text.updatedBadge}
            </span>
          )}
          {isCexSummary(row) && row.summary.cutoffNote && (
            <span className="shrink-0 font-semibold text-[var(--warning)]" title={row.summary.cutoffNote}>
              {row.summary.cutoffNote}
            </span>
          )}
          {row.stale && (
            <span className="shrink-0 rounded px-1 text-[10px] font-semibold"
              style={{ backgroundColor: "color-mix(in srgb, var(--warning) 18%, transparent)", color: "var(--warning)" }}
              title="磁盘文件相对目录快照已变化，建议重新扫描">
              已变更
            </span>
          )}
          {isCexSummary(row) && row.summary.massMg == null && (
            <span className="shrink-0 text-[10px] text-[var(--warning)]" title="活性物质质量缺失，已保留绝对容量 (mAh)">
              缺质量
            </span>
          )}
          {row.state === "ok" && row.summary && row.summary.warnings.length > 0 && (
            <span title={row.summary.warnings.join("\n")} className="shrink-0 text-[var(--warning)]">
              <AlertTriangle size={12} />
            </span>
          )}
          <CellMetaPopover row={row} member={member} align="start" />
        </div>
        {isPreview && <div className="text-[var(--accent)]">{text.outsideRate}</div>}
        <div className="truncate text-[10px] text-[var(--text-tertiary)]">
          {subGroupText}{rateText && ` · ${rateText}`}
        </div>
      </div>
    );
  }
  if ((col.id === "activationSummary" || col.id === "activationRange") && row.state === "ok") {
    return <ActivationDetailButton row={row} compact={col.id === "activationSummary"} />;
  }
  if (col.id === "baseSqDischarge" && isCexSummary(row)) {
    return (
      <span className="inline-flex items-center justify-end gap-1 tabular-nums">
        <span>{col.format(row)}</span>
        {row.summary.totalCycles > 0 && <CycleEditor row={row} summary={row.summary} />}
      </span>
    );
  }
  if (col.id === "endSqDischarge" && isCexSummary(row)) {
    return (
      <span className="inline-flex items-center justify-end gap-1 tabular-nums">
        <span>{col.format(row)}</span>
        {row.summary.endCycle != null && (
          <span className="rounded bg-[var(--selected)] px-1 py-0 text-[10px] font-medium text-[var(--text-secondary)]"
            title={row.summary.cutoffNote ?? text.endTip(row.summary.endCycle)}>
            C{row.summary.endCycle}
          </span>
        )}
        {row.summary.lastCycleMayBeRunning && (
          <span className="shrink-0 rounded bg-[var(--selected)] px-1 text-[10px] text-[var(--warning)]"
            title="未排除末圈且末圈等于总圈数，可能仍在测试中">
            在测
          </span>
        )}
      </span>
    );
  }
  if (col.id === "fitSummary" && row.state === "ok" && row.kind === "EIS" && row.summary && "fitModel" in row.summary) {
    const s = row.summary;
    const tip = s.fitAmbiguous
      ? "存在多条归档拟合记录，未自动关联"
      : s.fitModel
        ? [
            `模型：${s.fitModel}（${s.fitSource === "session" ? "会话" : "归档"}）`,
            s.fitRsOhm != null ? `Rs: ${formatNum(s.fitRsOhm, 3)} Ω` : "",
            s.fitR1Ohm != null ? `R1: ${formatNum(s.fitR1Ohm, 3)} Ω` : "",
            s.fitR2Ohm != null ? `R2: ${formatNum(s.fitR2Ohm, 3)} Ω` : "",
            s.fitRelRmse != null ? `相对 RMSE: ${formatNum(s.fitRelRmse, 2)}%` : "",
          ].filter(Boolean).join("\n")
        : "无已保存拟合结果";
    return <span title={tip} className="truncate text-[11px]">{col.format(row)}</span>;
  }
  if (col.isRate && col.rateKey && isCexSummary(row)) {
    const stage = findRateStage(row.summary, col.rateKey);
    if (!stage) return <span className="text-[var(--text-secondary)]">-</span>;
    const tip = [
      `${stage.label} · 第 ${stage.startCycle}–${stage.endCycle} 圈（${stage.cycleCount} 圈）`,
      `放电电流：${formatNum(stage.currentMa, 3)} mA`,
      stage.specificCurrentMaG != null ? `比电流：${formatNum(stage.specificCurrentMaG, 1)} mA/g` : "缺活性物质质量，比容量列留空",
      stage.meanDischargeSq == null && stage.meanDischargeQ != null ? `放电容量均值：${formatNum(stage.meanDischargeQ, 4)} mAh` : "",
      stage.cRate != null ? `倍率：${formatNum(stage.cRate, 2)}C` : "",
      stage.stdDischargeSq != null ? `标准差：±${formatNum(stage.stdDischargeSq, 2)} mAh/g` : "",
    ].filter(Boolean).join("\n");
    return (
      <span title={tip} className="tabular-nums">
        {col.format(row)}
      </span>
    );
  }
  return <span className={cn(col.numeric && "tabular-nums")}>{col.format(row)}</span>;
}

const OverviewTableRow = memo(function OverviewTableRow({
  row,
  member,
  visibleColumns,
  checked,
  density = "compact",
  isFocus,
  focusSeq,
  isPreview,
  rateText,
  hasBaseOverride,
  isGlobalBaseNull,
  onToggleSelected,
  onAdjustBase,
  onToggleStar,
  registerRowRef,
}: {
  row: OverviewRow;
  member?: ReplicateMemberInfo;
  visibleColumns: OverviewColumnDef[];
  checked: boolean;
  density?: OverviewTableDensity;
  isFocus: boolean;
  focusSeq: number;
  isPreview: boolean;
  rateText: string;
  hasBaseOverride: boolean;
  isGlobalBaseNull: boolean;
  onToggleSelected: (fileId: number) => void;
  onAdjustBase: (row: OverviewRow, cycle: number | null) => Promise<void>;
  onToggleStar: (row: OverviewRow, member?: ReplicateMemberInfo) => void;
  registerRowRef: (fileId: number, el: HTMLTableRowElement | null) => void;
}) {
  const rowRef = useCallback((el: HTMLTableRowElement | null) => {
    registerRowRef(row.fileId, el);
  }, [registerRowRef, row.fileId]);

  const handleToggle = useCallback(() => {
    onToggleSelected(row.fileId);
  }, [onToggleSelected, row.fileId]);

  const handleResetBase = useCallback(() => {
    void onAdjustBase(row, null);
  }, [onAdjustBase, row]);

  const isExcludedRow = member?.annotation?.excluded === true;
  const cellPadY = density === "compact" ? "py-0.5" : "py-1.5";

  return (
    <tr
      ref={rowRef}
      data-file-id={row.fileId}
      className={cn(
        "border-b border-[var(--divider)] text-[12px]",
        density === "compact" ? "h-[33px]" : "h-[40px]",
        isExcludedRow && "opacity-55",
        row.state === "error"
          ? "bg-[color-mix(in_srgb,var(--danger)_8%,var(--bg-panel))]"
          : checked
            ? "bg-[color-mix(in_srgb,var(--selected)_65%,var(--bg-panel))] hover:bg-[color-mix(in_srgb,var(--accent)_14%,var(--bg-panel))] data-[chart-hovered=true]:bg-[color-mix(in_srgb,var(--accent)_14%,var(--bg-panel))]"
            : "bg-[var(--bg-panel)] hover:bg-[color-mix(in_srgb,var(--accent)_14%,var(--bg-panel))] data-[chart-hovered=true]:bg-[color-mix(in_srgb,var(--accent)_14%,var(--bg-panel))]",
      )}
    >
      <td className={cn("sticky left-0 z-10 w-8 bg-inherit px-2 text-center", cellPadY)}>
        {isFocus && <span key={focusSeq} aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 w-[100cqw] rounded border-2 border-[var(--accent)] motion-safe:animate-[pulse_0.6s_ease-in-out_2]" />}
        <input
          type="checkbox"
          aria-label={`选择 ${row.fileName}`}
          checked={checked}
          onChange={handleToggle}
          onClick={(event) => event.stopPropagation()}
        />
      </td>
      {row.state === "error" ? (
        <>
          <td className={cn("px-2", cellPadY)} style={{ minWidth: visibleColumns[0]?.minWidth ?? 150 }}>
            {renderOverviewCell(row, visibleColumns[0], isPreview, rateText, member, onToggleStar)}
          </td>
          <td colSpan={Math.max(1, visibleColumns.length - 1)} className={cn("px-2 text-[11px] text-[var(--danger)]", cellPadY)}>
            <span className="inline-flex items-center gap-1">
              <AlertTriangle size={12} className="shrink-0" />
              {row.error || "解析失败"}
              {hasBaseOverride && (
                <button type="button" className="text-[var(--accent)] underline" onClick={handleResetBase}>
                  {isGlobalBaseNull ? text.reset : text.followGlobal}
                </button>
              )}
            </span>
          </td>
        </>
      ) : row.state === "pending" || row.state === "loading" ? (
        <>
          <td className={cn("px-2", cellPadY)} style={{ minWidth: visibleColumns[0]?.minWidth ?? 150 }}>
            {renderOverviewCell(row, visibleColumns[0], isPreview, rateText, member, onToggleStar)}
          </td>
          <td colSpan={Math.max(1, visibleColumns.length - 1)} className={cn("px-2 text-[11px] text-[var(--text-secondary)]", cellPadY)}>
            {row.state === "loading" ? "正在汇总…" : "等待加载"}
          </td>
        </>
      ) : (
        visibleColumns.map((col) => (
          <td
            key={col.id}
            className={cn(
              "px-2 whitespace-nowrap",
              cellPadY,
              col.align === "right" ? "text-right" : "text-left",
            )}
            style={{ minWidth: col.minWidth }}
          >
            {renderOverviewCell(row, col, isPreview, rateText, member, onToggleStar)}
          </td>
        ))
      )}
    </tr>
  );
});

const GroupRows = memo(function GroupRows({
  groupKey,
  label,
  count,
  colSpan,
  collapsed,
  onToggle,
  Chevron,
  children,
}: {
  groupKey: string;
  label: string;
  count: number;
  colSpan: number;
  collapsed: boolean;
  onToggle: (groupKey: string) => void;
  Chevron: typeof ChevronDown;
  children: React.ReactNode;
}) {
  return (
    <>
      <tr key={`group:${groupKey}`} className="border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/70">
        <td colSpan={colSpan} className="px-2 py-1 text-[11px] font-semibold text-[var(--text-primary)]">
          <button type="button" aria-expanded={!collapsed} onClick={() => onToggle(groupKey)} className="inline-flex items-center gap-1">
            <Chevron size={12} />
            <span>{label}</span>
            <span className="font-normal text-[var(--text-secondary)]">（{count}）</span>
          </button>
        </td>
      </tr>
      {children}
    </>
  );
});
