/** 按样品统计汇总表：默认精简 6 列一屏可见、表头联动图表指标、四类零分组指引、就地归类未归类文件。 */

import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as Popover from "@radix-ui/react-popover";
import {
  AlertTriangle, Ban, Check, ChevronDown, ChevronRight, Columns3, Diamond, ExternalLink,
  EyeOff, FolderPlus, MoreHorizontal, Pencil, RotateCcw, Star, X, XCircle,
} from "lucide-react";
import { CapsuleButton, CapsuleDivider, CapsuleIsland } from "../../../components/CapsuleIsland";
import { cn } from "../../../components/cn";
import { Button } from "../../../components/controls";
import { FloatingCapsuleDock } from "../../../components/FloatingCapsuleDock";
import { clearGlobalToastSuppression, suppressGlobalToast } from "../../../components/Toast";
import { useUiStore } from "../../../stores";
import { useHubStore } from "../../hub/store";
import { jumpToHubInbox, jumpToHubSample } from "../open";
import { overviewItem17Copy as copy } from "./copy";
import { formatNum, isCexSummary } from "./model";
import { OverviewQuickAssignPopover, summarizeIgnoreResult } from "./QuickAssignPopover";
import {
  formatMeanSd,
  readCexMetric,
  REPLICATE_TABLE_METRICS,
  type MetricStats,
  type NonCyclingSampleSummary,
  type ReplicateBucket,
  type ReplicateMemberInfo,
  type ReplicateMetricKey,
} from "./replicates";
import { CellMetaPopover } from "./ReplicateControls";
import { useOverviewStore } from "./store";

/** 默认核心指标 4 列 + 样品与分组 + 颗数 n = 默认 6 列，保证 1280×800 / 1440×900 无需横滚。 */
export const DEFAULT_REPLICATE_CORE_METRICS: readonly ReplicateMetricKey[] = [
  "firstSqDischarge",
  "ice",
  "endSqDischarge",
  "retention",
];

export type EmptyReplicateReason = "unlinked" | "non_cycling" | "filtered" | "no_valid";

/** 纯函数：判断是否在统计表底中央弹出未归类批量操作胶囊岛。 */
export function shouldShowReplicateUnlinkedDock(params: {
  showUnlinked: boolean;
  selectedCount: number;
  hasFeedback: boolean;
  compactFallback?: boolean;
}): boolean {
  if (params.compactFallback) return false;
  if (params.hasFeedback) return true;
  return params.showUnlinked && params.selectedCount > 0;
}

const UNLINKED_FEEDBACK_TTL_MS = 2600;
const UNLINKED_TOAST_SOURCE = "replicate-unlinked-dock";

/** 纯函数：根据当前数据分布判断零统计分组的原因，以便给出精准指引与下一步操作。 */
export function classifyEmptyReplicates(params: {
  totalCexRows: number;
  unlinkedCount: number;
  nonCyclingCount: number;
  hasActiveFilters: boolean;
}): EmptyReplicateReason {
  if (params.hasActiveFilters) return "filtered";
  if (params.unlinkedCount > 0 && params.nonCyclingCount === 0) return "unlinked";
  if (params.nonCyclingCount > 0) return "non_cycling";
  if (params.totalCexRows > 0 && params.unlinkedCount > 0) return "unlinked";
  return "no_valid";
}

function formatStatTooltip(
  label: string,
  unit: string,
  stats: MetricStats,
  digits: number,
  cutoffCycle: number | null,
  isEndpoint: boolean,
): string {
  const unitSuffix = unit ? ` ${unit}` : "";
  if (stats.n === 0 || stats.mean == null) return `${label}：无有效数据`;
  const lines = [
    `${label}（${copy.sampleSdNote}）`,
    `均值：${stats.mean.toFixed(digits)}${unitSuffix}`,
    stats.n >= 2 && stats.sd != null ? `标准差：±${stats.sd.toFixed(digits)}${unitSuffix}` : "标准差：—（少于 2 颗电池不计算）",
    stats.median != null ? `中位数：${stats.median.toFixed(digits)}${unitSuffix}` : "",
    stats.min != null && stats.max != null ? `范围：${stats.min.toFixed(digits)} – ${stats.max.toFixed(digits)}${unitSuffix}` : "",
    stats.cvPct != null ? `离散度 CV：${stats.cvPct.toFixed(2)}%` : "",
    `该指标有效样本数：n = ${stats.n}${isEndpoint && cutoffCycle != null ? `（已排除未达 C${cutoffCycle} 电池）` : ""}`,
    "点击表头可将此指标设为底部统计图指标",
  ].filter(Boolean);
  return lines.join("\n");
}

function repSourceLabel(bucket: ReplicateBucket): string {
  if (bucket.repSource === "manual_group") return copy.repSourceManual;
  if (bucket.repSource === "manual_star") return copy.repSourcePriority;
  return copy.repSourceAuto;
}

function GroupActionMenu({ bucket }: { bucket: ReplicateBucket }) {
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState(bucket.groupNote);
  const setGroupRep = useOverviewStore((s) => s.setGroupRep);
  const notify = useUiStore((s) => s.showToast);

  async function clearRepOverride() {
    const res = await setGroupRep({ groupKey: bucket.groupKey, repDigest: null });
    if (!res.ok) notify("error", res.error || "取消代表失败");
    else notify("success", "已取消代表标记");
  }

  async function saveGroupNote() {
    const res = await setGroupRep({
      groupKey: bucket.groupKey,
      repDigest: bucket.manualRepDigest,
      note: noteDraft.trim(),
    });
    if (!res.ok) notify("error", res.error || "保存备注失败");
    else {
      notify("success", "已保存统计备注");
      setNoteOpen(false);
    }
  }

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          onClick={(e) => e.stopPropagation()}
          title="样品操作"
          aria-label={`样品操作 ${bucket.groupName}`}
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
        >
          <MoreHorizontal size={13} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={10}
          onClick={(e) => e.stopPropagation()}
          className="z-50 w-[250px] rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2 text-[12px] text-[var(--text-primary)] shadow-[var(--shadow-dialog)]"
        >
          <div className="mb-1.5 truncate border-b border-[var(--divider)] px-1 pb-1 text-[11px] font-semibold">
            {bucket.groupName}
          </div>
          {bucket.hubSampleId != null && (
            <Popover.Close asChild>
              <button
                type="button"
                onClick={() => jumpToHubSample(bucket.hubSampleId!)}
                className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-[var(--accent)] hover:bg-[var(--hover)]"
              >
                <ExternalLink size={12} /> {copy.goToHubToEdit}
              </button>
            </Popover.Close>
          )}
          <Popover.Root open={noteOpen} onOpenChange={(o) => { setNoteOpen(o); if (o) setNoteDraft(bucket.groupNote); }}>
            <Popover.Trigger asChild>
              <button type="button" className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left hover:bg-[var(--hover)]">
                <Pencil size={12} /> 编辑统计备注
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                side="right"
                align="start"
                sideOffset={6}
                className="z-[60] w-[260px] rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5 text-[12px] shadow-[var(--shadow-dialog)]"
              >
                <textarea
                  rows={2}
                  maxLength={1000}
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  placeholder="补充本次统计备注…"
                  className="cex-input mb-2 w-full text-[11px]"
                />
                <div className="flex justify-end gap-1">
                  <Button kind="ghost" className="h-6 px-2 text-[11px]" onClick={() => setNoteOpen(false)}>取消</Button>
                  <Button kind="primary" className="h-6 px-2 text-[11px]" onClick={() => void saveGroupNote()}>保存</Button>
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          {bucket.manualRepDigest && (
            <Popover.Close asChild>
              <button
                type="button"
                onClick={() => void clearRepOverride()}
                className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left hover:bg-[var(--hover)]"
              >
                <RotateCcw size={12} /> {copy.repRestoreAuto}
              </button>
            </Popover.Close>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function statusAndHealthBadges(m: ReplicateMemberInfo, cutoffCycle: number | null) {
  const badges: React.ReactNode[] = [];
  if (m.status === "duplicate") {
    badges.push(
      <span key="dup" className="shrink-0 rounded bg-[var(--bg-sidebar)] px-1 py-0 text-[10px] text-[var(--text-secondary)]" title={m.excludedFromDenomReason}>
        重复文件
      </span>,
    );
  }
  if (m.status === "snapshot_dup") {
    badges.push(
      <span
        key="snap"
        className="shrink-0 rounded bg-slate-500/15 px-1 py-0 text-[10px] font-medium text-slate-600 dark:text-slate-300"
        title={m.snapshotReasons.join("；") || copy.tipSnapshotDup(m.snapshotKeeperName)}
      >
        {copy.badgeSnapshotDup}
      </span>,
    );
  }
  if (m.status === "no_discharge" || m.healthFlag === "no_discharge") {
    badges.push(
      <span
        key="nodis"
        className="shrink-0 rounded bg-zinc-500/15 px-1 py-0 text-[10px] font-medium text-zinc-600 dark:text-zinc-300"
        title={m.healthReasons.join("；") || copy.tipNoDischarge}
      >
        {copy.badgeNoDischarge}
      </span>,
    );
  } else if (m.healthFlag === "dead") {
    badges.push(
      <span
        key="dead"
        className="shrink-0 rounded px-1 py-0 text-[10px] font-semibold"
        style={{ backgroundColor: "color-mix(in srgb, var(--danger) 15%, transparent)", color: "var(--danger)" }}
        title={m.healthReasons.join("；") || copy.tipDead}
      >
        {copy.badgeDead}
      </span>,
    );
  }
  if (m.status === "excluded" || m.status === "valid_excluded") {
    badges.push(
      <span
        key="exc"
        className="shrink-0 rounded px-1 py-0 text-[10px] font-medium"
        style={{ backgroundColor: "color-mix(in srgb, var(--danger) 14%, transparent)", color: "var(--danger)" }}
        title={m.annotation?.excludeReason ? `从统计剔除 · 理由：${m.annotation.excludeReason}` : copy.excludeStatsOnlyTip}
      >
        {m.status === "valid_excluded" ? "已剔除·对照" : "已剔除"}
      </span>,
    );
  }
  if (m.status === "isolated_program") {
    badges.push(
      <span key="iso" className="shrink-0 rounded bg-indigo-500/12 px-1 py-0 text-[10px] text-indigo-700 dark:text-indigo-300" title={m.excludedFromDenomReason}>
        非循环
      </span>,
    );
  }
  if (m.status === "filtered_rate") {
    badges.push(
      <span key="fr" className="shrink-0 rounded bg-[var(--bg-sidebar)] px-1 py-0 text-[10px] text-[var(--text-tertiary)]" title={m.excludedFromDenomReason}>
        其他倍率
      </span>,
    );
  }
  if (m.status === "parse_error") {
    badges.push(
      <span key="err" className="shrink-0 rounded px-1 py-0 text-[10px] text-[var(--danger)]" title={m.excludedFromDenomReason}>
        报错
      </span>,
    );
  }
  if (m.rateFallback) {
    badges.push(
      <span
        key="rfb"
        className="shrink-0 rounded bg-amber-500/12 px-1 py-0 text-[10px] text-amber-700 dark:text-amber-300"
        title={copy.rateFallbackTip}
      >
        {copy.badgeRateFallback}
      </span>,
    );
  }
  if (m.unreachedCutoff && cutoffCycle != null) {
    badges.push(
      <span key="cut" className="shrink-0 rounded px-1 py-0 text-[10px] text-[var(--warning)]" title={`未达到统一截止圈 C${cutoffCycle}，仅首圈指标参与统计`}>
        未达C{cutoffCycle}
      </span>,
    );
  }
  return badges;
}

export const ReplicateTable = memo(function ReplicateTable({
  buckets,
  nonCyclingSamples = [],
  unlinkedMembers = [],
  cutoffCycle,
  focus,
  totalCexRows = 0,
  hasActiveFilters = false,
  onClearFilters,
  onSwitchToCells,
  onOpenDetail,
  onLocateCell,
  onOpenExclusionBin,
  dockHost = null,
  dockActive = true,
  compactFallback = false,
  onReserveBottom,
}: {
  buckets: ReplicateBucket[];
  nonCyclingSamples?: NonCyclingSampleSummary[];
  unlinkedMembers?: ReplicateMemberInfo[];
  cutoffCycle: number | null;
  focus?: { fileId: number; seq: number } | null;
  totalCexRows?: number;
  hasActiveFilters?: boolean;
  onClearFilters?: () => void;
  onSwitchToCells?: () => void;
  onOpenDetail: (path: string) => void;
  onLocateCell: (fileId: number) => void;
  onOpenExclusionBin?: (opts?: { search?: string; digests?: string[]; label?: string }) => void;
  dockHost?: HTMLElement | null;
  dockActive?: boolean;
  compactFallback?: boolean;
  onReserveBottom?: (heightPx: number) => void;
}) {
  const expandedBucketIds = useOverviewStore((s) => s.expandedBucketIds);
  const focusedBucketId = useOverviewStore((s) => s.focusedBucketId);
  const showUnlinkedInReplicate = useOverviewStore((s) => s.showUnlinkedInReplicate);
  const setShowUnlinkedInReplicate = useOverviewStore((s) => s.setShowUnlinkedInReplicate);
  const toggleBucketExpanded = useOverviewStore((s) => s.toggleBucketExpanded);
  const annotateCells = useOverviewStore((s) => s.annotateCells);
  const setGroupRep = useOverviewStore((s) => s.setGroupRep);
  const storedRepMetric = useOverviewStore((s) => s.repMetric);
  const setStoredRepMetric = useOverviewStore((s) => s.setRepMetric);
  const target = useOverviewStore((s) => s.target);
  const notify = useUiStore((s) => s.showToast);

  const [confirmDeadBatch, setConfirmDeadBatch] = useState(false);
  const [deadBatchBusy, setDeadBatchBusy] = useState(false);
  const [extraMetricKeys, setExtraMetricKeys] = useState<Set<ReplicateMetricKey>>(() => new Set());
  const [unlinkedSelectedIds, setUnlinkedSelectedIds] = useState<Set<number>>(() => new Set());
  const [unlinkedIgnoring, setUnlinkedIgnoring] = useState(false);
  const [unlinkedFeedback, setUnlinkedFeedback] = useState<{
    tone: "success" | "warn" | "error";
    text: string;
  } | null>(null);
  const unlinkedFeedbackTimerRef = useRef<number | null>(null);

  const showUnlinkedFeedback = useCallback((text: string, tone: "success" | "warn" | "error" = "success") => {
    if (unlinkedFeedbackTimerRef.current != null && typeof window !== "undefined") {
      window.clearTimeout(unlinkedFeedbackTimerRef.current);
      unlinkedFeedbackTimerRef.current = null;
    }
    if (tone === "error") {
      notify("error", text);
      return;
    }
    setUnlinkedFeedback({ tone, text });
    if (typeof window !== "undefined") {
      unlinkedFeedbackTimerRef.current = window.setTimeout(() => {
        setUnlinkedFeedback(null);
        unlinkedFeedbackTimerRef.current = null;
      }, UNLINKED_FEEDBACK_TTL_MS);
    }
  }, [notify]);

  const dismissUnlinkedFeedback = useCallback(() => {
    if (unlinkedFeedbackTimerRef.current != null && typeof window !== "undefined") {
      window.clearTimeout(unlinkedFeedbackTimerRef.current);
      unlinkedFeedbackTimerRef.current = null;
    }
    setUnlinkedFeedback(null);
  }, []);

  useEffect(() => {
    if (!dockActive || compactFallback) {
      clearGlobalToastSuppression(UNLINKED_TOAST_SOURCE);
      if (unlinkedFeedback) dismissUnlinkedFeedback();
      return undefined;
    }
    if (unlinkedFeedback) {
      const feedbackText = unlinkedFeedback.text;
      return suppressGlobalToast(UNLINKED_TOAST_SOURCE, {
        kinds: ["success"],
        matchText: (msg) => msg === feedbackText,
      });
    }
    clearGlobalToastSuppression(UNLINKED_TOAST_SOURCE);
    return undefined;
  }, [dockActive, compactFallback, unlinkedFeedback, dismissUnlinkedFeedback]);

  useEffect(() => {
    return () => {
      if (unlinkedFeedbackTimerRef.current != null && typeof window !== "undefined") {
        window.clearTimeout(unlinkedFeedbackTimerRef.current);
      }
      clearGlobalToastSuppression(UNLINKED_TOAST_SOURCE);
      onReserveBottom?.(0);
    };
  }, [onReserveBottom]);

  const activeChartMetric = (REPLICATE_TABLE_METRICS.some((m) => m.key === storedRepMetric)
    ? storedRepMetric
    : "endSqDischarge") as ReplicateMetricKey;

  // 默认精简 6 列（样品与分组 + 颗数 n + 4 个核心指标），图表切换到扩展指标时自动露出该列
  const visibleMetricCols = useMemo(() => {
    const allowed = new Set<ReplicateMetricKey>(DEFAULT_REPLICATE_CORE_METRICS);
    for (const k of extraMetricKeys) allowed.add(k);
    allowed.add(activeChartMetric);
    return REPLICATE_TABLE_METRICS.filter((m) => allowed.has(m.key));
  }, [extraMetricKeys, activeChartMetric]);

  const extendedMetrics = useMemo(
    () => REPLICATE_TABLE_METRICS.filter((m) => !DEFAULT_REPLICATE_CORE_METRICS.includes(m.key)),
    [],
  );

  // 收集当前主表所有桶内尚未剔除的疑似废电池（按 digest 去重）
  const unexcludedDeadCells = useMemo(() => {
    const byDigest = new Map<string, ReplicateMemberInfo>();
    for (const b of buckets) {
      for (const m of b.members) {
        if (!m.isCanonical || m.healthFlag !== "dead") continue;
        if (m.status === "duplicate" || m.status === "snapshot_dup" || m.status === "no_discharge" || m.status === "ignored") continue;
        if (m.annotation?.excluded === true) continue;
        const key = m.digest || `file:${m.row.fileId}`;
        if (!byDigest.has(key)) byDigest.set(key, m);
      }
    }
    return [...byDigest.values()];
  }, [buckets]);

  const activeUnlinkedSelectedIds = useMemo(() => {
    const valid = new Set(unlinkedMembers.map((m) => m.row.fileId));
    return [...unlinkedSelectedIds].filter((id) => valid.has(id));
  }, [unlinkedSelectedIds, unlinkedMembers]);

  const activeUnlinkedDigests = useMemo(() => {
    const picked = new Set(activeUnlinkedSelectedIds);
    return unlinkedMembers.filter((m) => picked.has(m.row.fileId)).map((m) => m.digest);
  }, [activeUnlinkedSelectedIds, unlinkedMembers]);

  const emptyReason = useMemo(
    () => classifyEmptyReplicates({
      totalCexRows,
      unlinkedCount: unlinkedMembers.length,
      nonCyclingCount: nonCyclingSamples.length,
      hasActiveFilters,
    }),
    [totalCexRows, unlinkedMembers.length, nonCyclingSamples.length, hasActiveFilters],
  );

  async function handleBatchExcludeDead() {
    if (!unexcludedDeadCells.length) return;
    setDeadBatchBusy(true);
    try {
      const items = unexcludedDeadCells.map((m) => ({
        digest: m.digest,
        relativePath: m.row.relativePath,
        fileName: m.row.fileName,
        size: m.row.size,
        mtimeNs: m.row.mtimeNs,
        excluded: true,
        excludeReason: m.healthReasons[0] || copy.deadBatchDefaultReason,
      }));
      const res = await annotateCells(items);
      if (!res.ok) notify("error", res.error || "批量剔除失败");
      else {
        notify("success", copy.deadBatchSuccess(items.length));
        setConfirmDeadBatch(false);
      }
    } finally {
      setDeadBatchBusy(false);
    }
  }

  async function quickToggleStar(m: ReplicateMemberInfo) {
    const next = !(m.annotation?.starred === true);
    const inheritFromDigest =
      m.matchSource !== "digest" && m.matchedDigest && m.matchedDigest !== m.digest
        ? m.matchedDigest
        : undefined;
    const res = await annotateCells([{
      digest: m.digest,
      ...(inheritFromDigest ? { inheritFromDigest } : {}),
      relativePath: m.row.relativePath,
      fileName: m.row.fileName,
      size: m.row.size,
      mtimeNs: m.row.mtimeNs,
      starred: next,
    }]);
    if (!res.ok) notify("error", res.error || "更新优先候选失败");
  }

  async function quickToggleExclude(m: ReplicateMemberInfo) {
    const willExclude = !(m.annotation?.excluded === true);
    const inheritFromDigest =
      m.matchSource !== "digest" && m.matchedDigest && m.matchedDigest !== m.digest
        ? m.matchedDigest
        : undefined;
    const res = await annotateCells([{
      digest: m.digest,
      ...(inheritFromDigest ? { inheritFromDigest } : {}),
      relativePath: m.row.relativePath,
      fileName: m.row.fileName,
      size: m.row.size,
      mtimeNs: m.row.mtimeNs,
      excluded: willExclude,
      ...(willExclude && m.healthReasons[0] ? { excludeReason: m.healthReasons[0] } : {}),
    }]);
    if (!res.ok) notify("error", res.error || "操作失败");
    else notify("success", willExclude ? "已移入剔除站（可在剔除站一键恢复）" : "已从剔除站恢复");
  }

  async function quickSetGroupRep(bucket: ReplicateBucket, m: ReplicateMemberInfo) {
    const isCurrent = bucket.manualRepDigest === m.digest;
    const res = await setGroupRep({
      groupKey: bucket.groupKey,
      repDigest: isCurrent ? null : m.digest,
    });
    if (!res.ok) notify("error", res.error || "设置代表电池失败");
    else notify("success", isCurrent ? "已取消代表标记" : `已指定「${m.row.fileName}」为代表电池`);
  }

  async function handleIgnoreUnlinked() {
    if (!target || !activeUnlinkedSelectedIds.length) return;
    setUnlinkedIgnoring(true);
    try {
      const res = await useHubStore.getState().ignoreEcByFileIds({
        rootId: target.rootId,
        fileIds: activeUnlinkedSelectedIds,
      });
      if (!res) return;
      const msg = summarizeIgnoreResult(res, activeUnlinkedSelectedIds.length);
      if (compactFallback) notify("success", msg);
      else showUnlinkedFeedback(msg, "success");
      setUnlinkedSelectedIds(new Set());
    } finally {
      setUnlinkedIgnoring(false);
    }
  }

  function toggleExtraMetric(key: ReplicateMetricKey) {
    setExtraMetricKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const allUnlinkedChecked = unlinkedMembers.length > 0 && activeUnlinkedSelectedIds.length === unlinkedMembers.length;
  const unlinkedDockOpen = shouldShowReplicateUnlinkedDock({
    showUnlinked: showUnlinkedInReplicate,
    selectedCount: activeUnlinkedSelectedIds.length,
    hasFeedback: Boolean(unlinkedFeedback),
    compactFallback: compactFallback || !dockActive,
  });

  useEffect(() => {
    if (activeUnlinkedSelectedIds.length > 0 && unlinkedFeedback) {
      dismissUnlinkedFeedback();
    }
  }, [activeUnlinkedSelectedIds.length, unlinkedFeedback, dismissUnlinkedFeedback]);

  const unlinkedDockNode = unlinkedDockOpen ? (
    <FloatingCapsuleDock
      position="bottom"
      align="center"
      offsetPx={14}
      zIndex={30}
      open={unlinkedDockOpen}
      onMeasureHeight={(h) => onReserveBottom?.(h)}
    >
      {activeUnlinkedSelectedIds.length > 0 && showUnlinkedInReplicate ? (
        <CapsuleIsland
          tone="dark"
          size="sm"
          data-replicate-unlinked-dock="true"
          role="region"
          aria-label="未归类文件批量操作"
          className="px-2 py-1"
        >
          <span className="shrink-0 pl-1 text-[12px] font-medium tabular-nums text-white/95">
            {copy.unlinkedDockSelected(activeUnlinkedSelectedIds.length)}
          </span>
          <CapsuleDivider tone="dark" />
          <OverviewQuickAssignPopover
            fileIds={activeUnlinkedSelectedIds}
            digests={activeUnlinkedDigests}
            rootId={target?.rootId ?? null}
            align="start"
            side="top"
            title="将所选未归类文件归入总样品库"
            onFeedback={showUnlinkedFeedback}
            onDone={() => setUnlinkedSelectedIds(new Set())}
            trigger={
              <CapsuleButton tone="dark" size="sm" primary>
                <FolderPlus size={12} /> {copy.bulkAssign}
              </CapsuleButton>
            }
          />
          <CapsuleButton
            tone="dark"
            size="sm"
            disabled={unlinkedIgnoring}
            onClick={() => void handleIgnoreUnlinked()}
            title="在总样品库收件箱中标记忽略（自动跳过已归属文件）"
          >
            <EyeOff size={12} /> {copy.bulkIgnore}
          </CapsuleButton>
          <CapsuleDivider tone="dark" />
          <CapsuleButton
            tone="dark"
            size="sm"
            aria-label="清空未归类勾选"
            title="清空当前未归类勾选"
            onClick={() => setUnlinkedSelectedIds(new Set())}
          >
            <X size={12} /> {copy.bulkClear}
          </CapsuleButton>
        </CapsuleIsland>
      ) : unlinkedFeedback ? (
        <CapsuleIsland
          tone={unlinkedFeedback.tone === "success" ? "success" : "dark"}
          size="sm"
          data-replicate-unlinked-feedback="true"
          role="status"
          aria-live="polite"
          className="px-3 py-1"
        >
          {unlinkedFeedback.tone === "success" ? (
            <Check size={13} className="shrink-0 text-[#a7f3d0]" />
          ) : (
            <AlertTriangle size={13} className="shrink-0 text-amber-300" />
          )}
          <span className="max-w-[min(70vw,360px)] truncate text-[12px]">
            {unlinkedFeedback.text}
          </span>
          <CapsuleButton
            tone={unlinkedFeedback.tone === "success" ? "success" : "dark"}
            size="sm"
            circle
            aria-label="关闭反馈"
            onClick={dismissUnlinkedFeedback}
            className="h-5 w-5"
          >
            <X size={11} />
          </CapsuleButton>
        </CapsuleIsland>
      ) : null}
    </FloatingCapsuleDock>
  ) : null;

  return (
    <div className="flex flex-col">
      {/* 疑似废电池批量剔除确认条 */}
      {unexcludedDeadCells.length > 0 && (
        <div
          data-dead-batch-banner="true"
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[color-mix(in_srgb,var(--danger)_30%,var(--divider))] bg-[color-mix(in_srgb,var(--danger)_8%,var(--bg-panel))] px-3 py-1.5 text-[12px]"
        >
          <AlertTriangle size={14} className="shrink-0 text-[var(--danger)]" />
          <span className="font-medium text-[var(--text-primary)]">
            {confirmDeadBatch
              ? `${copy.deadBatchConfirmTitle}（共 ${unexcludedDeadCells.length} 颗）`
              : copy.deadBatchBanner(unexcludedDeadCells.length)}
          </span>
          <div className="ml-auto flex items-center gap-1.5">
            {confirmDeadBatch ? (
              <>
                <Button
                  kind="ghost"
                  className="h-6 px-2 text-[11px]"
                  disabled={deadBatchBusy}
                  onClick={() => setConfirmDeadBatch(false)}
                >
                  {copy.deadBatchCancelButton}
                </Button>
                <Button
                  kind="primary"
                  className="h-6 bg-[var(--danger)] px-2.5 text-[11px] hover:opacity-90"
                  disabled={deadBatchBusy}
                  onClick={() => void handleBatchExcludeDead()}
                >
                  {copy.deadBatchConfirmButton}
                </Button>
              </>
            ) : (
              <Button
                kind="secondary"
                className="h-6 px-2.5 text-[11px] text-[var(--danger)]"
                onClick={() => setConfirmDeadBatch(true)}
              >
                <Ban size={11} /> {copy.deadBatchAction}
              </Button>
            )}
          </div>
        </div>
      )}

      <table className="w-full min-w-[780px] border-separate border-spacing-0 text-[12px] [&_tbody_td]:border-b [&_tbody_td]:border-[var(--divider)]">
        <thead className="sticky top-0 z-20 bg-[var(--bg-app)] text-[11px] text-[var(--text-secondary)] [&_th]:border-b [&_th]:border-[var(--divider)] [&_th]:bg-[var(--bg-app)]">
          <tr>
            <th className="sticky left-0 z-30 min-w-[260px] bg-[var(--bg-app)] px-2 py-1.5 text-left font-medium">
              <div className="flex items-center justify-between gap-2">
                <span>样品与分组（含代表电池）</span>
                <Popover.Root>
                  <Popover.Trigger asChild>
                    <button
                      type="button"
                      title={copy.replicateColumnsHint}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-normal text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
                    >
                      <Columns3 size={11} /> {copy.replicateColumnsButton}
                    </button>
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Content
                      align="start"
                      sideOffset={4}
                      className="z-50 w-56 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-2.5 text-[11px] shadow-[var(--shadow-dialog)] backdrop-blur-2xl"
                    >
                      <div className="mb-1.5 font-semibold text-[var(--text-primary)]">扩展指标列</div>
                      <p className="mb-2 text-[10px] leading-relaxed text-[var(--text-tertiary)]">
                        {copy.replicateColumnsHint}
                      </p>
                      <div className="space-y-1">
                        {extendedMetrics.map((m) => {
                          const forced = activeChartMetric === m.key;
                          const checked = forced || extraMetricKeys.has(m.key);
                          return (
                            <label key={m.key} className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 hover:bg-[var(--hover)]">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={forced}
                                onChange={() => toggleExtraMetric(m.key)}
                              />
                              <span className="flex-1 text-[var(--text-primary)]">{m.label}</span>
                              {forced && <span className="text-[10px] text-[var(--accent)]">图表中</span>}
                            </label>
                          );
                        })}
                      </div>
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>
              </div>
            </th>
            <th className="w-[92px] whitespace-nowrap px-2 py-1.5 text-center font-medium">颗数 n</th>
            {visibleMetricCols.map((col) => {
              const isChartActive = activeChartMetric === col.key;
              return (
                <th
                  key={col.key}
                  className={cn(
                    "min-w-[108px] whitespace-nowrap px-2 py-1.5 text-right font-medium",
                    isChartActive && "!bg-[color-mix(in_srgb,var(--accent)_10%,var(--bg-app))] text-[var(--accent)]",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setStoredRepMetric(col.key)}
                    title={`点击将「${col.label}」设为底部统计图指标`}
                    className={cn(
                      "ml-auto inline-flex items-center gap-1 hover:text-[var(--accent)]",
                      isChartActive && "font-semibold text-[var(--accent)]",
                    )}
                  >
                    <span>{col.shortLabel}{col.unit ? ` (${col.unit})` : ""}</span>
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {buckets.length === 0 ? (
            <tr>
              <td colSpan={2 + visibleMetricCols.length} className="px-4 py-8 text-center text-[12px]">
                <div className="mx-auto max-w-md space-y-2">
                  <div className="font-semibold text-[var(--text-primary)]">
                    {emptyReason === "unlinked" && copy.emptyReplicateUnlinkedTitle}
                    {emptyReason === "non_cycling" && copy.emptyReplicateNonCyclingTitle}
                    {emptyReason === "filtered" && copy.emptyReplicateFilteredTitle}
                    {emptyReason === "no_valid" && copy.emptyReplicateNoValidTitle}
                  </div>
                  <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {emptyReason === "unlinked" && copy.emptyReplicateUnlinkedDesc}
                    {emptyReason === "non_cycling" && copy.emptyReplicateNonCyclingDesc}
                    {emptyReason === "filtered" && copy.emptyReplicateFilteredDesc}
                    {emptyReason === "no_valid" && copy.emptyReplicateNoValidDesc}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    {emptyReason === "filtered" && onClearFilters && (
                      <Button kind="primary" className="h-7 px-3 text-[11px]" onClick={onClearFilters}>
                        {copy.clearFiltersButton}
                      </Button>
                    )}
                    {emptyReason === "unlinked" && (
                      <Button
                        kind="primary"
                        className="h-7 px-3 text-[11px]"
                        onClick={() => {
                          if (!showUnlinkedInReplicate && unlinkedMembers.length > 0) {
                            setShowUnlinkedInReplicate(true);
                          } else {
                            jumpToHubInbox("ec", target ? {
                              rootId: target.rootId,
                              scopeKey: target.scopeKey,
                              scopeName: target.scopeName,
                              scopeKeys: target.scopeKeys,
                              directKeys: target.directKeys,
                            } : undefined);
                          }
                        }}
                      >
                        <FolderPlus size={12} />
                        {unlinkedMembers.length > 0 && !showUnlinkedInReplicate
                          ? `展开并归类 ${unlinkedMembers.length} 份文件`
                          : copy.unlinkedBannerButton}
                      </Button>
                    )}
                    {onSwitchToCells && (
                      <Button kind="secondary" className="h-7 px-3 text-[11px]" onClick={onSwitchToCells}>
                        {copy.viewSingleCellsButton}
                      </Button>
                    )}
                  </div>
                </div>
              </td>
            </tr>
          ) : (
            buckets.map((bucket) => {
              const expanded = expandedBucketIds.has(bucket.bucketId);
              const focused = focusedBucketId === bucket.bucketId;
              const Chevron = expanded ? ChevronDown : ChevronRight;
              const subTags = [
                bucket.deadCount > 0 ? `废 ${bucket.deadCount}` : "",
                bucket.duplicateCount > 0 ? `重复 ${bucket.duplicateCount}` : "",
                bucket.snapshotDupCount > 0 ? `快照 ${bucket.snapshotDupCount}` : "",
                bucket.noDischargeCount > 0 ? `未放电 ${bucket.noDischargeCount}` : "",
                bucket.unreachedCutoffCount > 0 && cutoffCycle != null ? `未达C${cutoffCycle}: ${bucket.unreachedCutoffCount}` : "",
                bucket.isolatedCount > 0 ? `非循环 ${bucket.isolatedCount}` : "",
                bucket.parseErrorCount > 0 ? `报错 ${bucket.parseErrorCount}` : "",
              ].filter(Boolean);
              const showWindowSub = Boolean(bucket.voltageWindow && !bucket.rateBucket.includes(bucket.voltageWindow));
              const isManualRep = bucket.repSource === "manual_group" || bucket.repSource === "manual_star";

              return (
                <Fragment key={bucket.bucketId}>
                  <tr
                    data-bucket-id={bucket.bucketId}
                    onClick={() => toggleBucketExpanded(bucket.bucketId)}
                    className={cn(
                      "cursor-pointer bg-[var(--bg-panel)] transition-colors hover:bg-[color-mix(in_srgb,var(--accent)_9%,var(--bg-panel))]",
                      focused && "bg-[color-mix(in_srgb,var(--accent)_13%,var(--bg-panel))]",
                    )}
                  >
                    <td className="sticky left-0 z-10 max-w-[340px] bg-inherit px-2 py-1.5">
                      <div className="flex items-center gap-1.5">
                        <Chevron size={13} className="shrink-0 text-[var(--text-secondary)]" />
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: bucket.color }} />
                        <span
                          className="truncate font-semibold text-[var(--text-primary)]"
                          title={`${bucket.groupName}${bucket.hubSchemeName ? `（${bucket.hubSchemeName}）` : ""}${bucket.groupNote ? `\n${bucket.groupNote}` : ""}`}
                        >
                          {bucket.groupName}
                        </span>
                        {bucket.isRefSample && (
                          <span
                            className="shrink-0 rounded bg-emerald-500/15 px-1 py-0 text-[10px] font-medium text-emerald-700 dark:text-emerald-300"
                            title={copy.tipRefSample(bucket.refLabel || copy.badgeRef)}
                          >
                            {bucket.refLabel || copy.badgeRef}
                          </span>
                        )}
                        <span className="shrink-0 rounded bg-[var(--bg-sidebar)] px-1 py-0 text-[10px] text-[var(--text-secondary)]">
                          {bucket.rateBucket}{showWindowSub ? ` · ${bucket.voltageWindow}` : ""}
                        </span>
                        {bucket.rateFallbackCount > 0 && (
                          <span
                            className="shrink-0 rounded bg-amber-500/15 px-1 py-0 text-[9px] text-amber-700 dark:text-amber-300"
                            title={copy.rateFallbackTip}
                          >
                            回退
                          </span>
                        )}
                        {bucket.crossGroupDupCount > 0 && (
                          <span
                            className="shrink-0 text-[var(--warning)]"
                            title={`组内有 ${bucket.crossGroupDupCount} 颗电池的相同文件也出现在其他样品中`}
                          >
                            <AlertTriangle size={12} />
                          </span>
                        )}
                        <GroupActionMenu bucket={bucket} />
                      </div>
                      {bucket.rep && (
                        <div className="mt-0.5 flex min-w-0 items-center gap-1 pl-5 text-[10px] text-[var(--text-tertiary)]">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onLocateCell(bucket.rep!.row.fileId);
                              onOpenDetail(bucket.rep!.row.path);
                            }}
                            title={`${bucket.rep.row.relativePath}\n${bucket.repReason}${bucket.repFallbackWarning ? `\n${bucket.repFallbackWarning}` : ""}\n点击打开明细`}
                            className="inline-flex min-w-0 items-center gap-1 rounded px-0.5 hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
                          >
                            {isManualRep ? (
                              <Star size={10} className="shrink-0 text-amber-500" fill="currentColor" />
                            ) : (
                              <Diamond size={9} className="shrink-0 text-amber-500/80" />
                            )}
                            <span className="truncate">{bucket.rep.row.fileName}</span>
                          </button>
                          <span
                            className={cn(
                              "shrink-0 rounded px-1 py-0 text-[9px]",
                              isManualRep
                                ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                : "bg-[var(--bg-sidebar)] text-[var(--text-tertiary)]",
                            )}
                          >
                            {repSourceLabel(bucket)}
                          </span>
                        </div>
                      )}
                      {bucket.groupNote && (
                        <div className="truncate pl-5 text-[10px] text-[var(--text-tertiary)]" title={bucket.groupNote}>
                          {bucket.groupNote}
                        </div>
                      )}
                      {bucket.repFallbackWarning && (
                        <div className="truncate pl-5 text-[10px] text-[var(--warning)]" title={bucket.repFallbackWarning}>
                          ⚠ {bucket.repFallbackWarning}
                        </div>
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-center leading-tight">
                      <div className="font-semibold tabular-nums text-[var(--text-primary)]">n={bucket.n}</div>
                      {(bucket.excludedCount > 0 || subTags.length > 0) && (
                        <div className="mt-0.5 flex flex-wrap items-center justify-center gap-1 whitespace-nowrap text-[10px] tabular-nums text-[var(--text-tertiary)]">
                          {bucket.excludedCount > 0 && (
                            <button
                              type="button"
                              data-bucket-excluded-pill={bucket.bucketId}
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenExclusionBin?.({
                                  digests: bucket.excludedDigests,
                                  label: bucket.groupName,
                                });
                              }}
                              title={`点击打开剔除站，定位「${bucket.groupName}」被剔除的 ${bucket.excludedCount} 颗电池`}
                              className="inline-flex items-center rounded-full border border-[color-mix(in_srgb,var(--danger)_32%,var(--divider))] bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] px-1.5 py-0 text-[10px] font-medium text-[var(--danger)] hover:bg-[color-mix(in_srgb,var(--danger)_18%,transparent)]"
                            >
                              剔 {bucket.excludedCount}
                            </button>
                          )}
                          {subTags.length > 0 && <span>{subTags.join(" · ")}</span>}
                        </div>
                      )}
                    </td>
                    {visibleMetricCols.map((col) => {
                      const st = bucket.stats[col.key];
                      const isChartActive = activeChartMetric === col.key;
                      return (
                        <td
                          key={col.key}
                          className={cn(
                            "whitespace-nowrap px-2 py-1.5 text-right tabular-nums text-[var(--text-primary)]",
                            isChartActive && "bg-[color-mix(in_srgb,var(--accent)_6%,transparent)]",
                          )}
                          title={formatStatTooltip(col.label, col.unit, st, col.digits, cutoffCycle, col.isEndpoint)}
                        >
                          {formatMeanSd(st, col.digits, col.sdDigits)}
                          {col.isEndpoint && cutoffCycle != null && bucket.unreachedCutoffCount > 0 && st.n < bucket.n && (
                            <span className="ml-0.5 text-[10px] text-[var(--warning)]" title={`仅统计达到 C${cutoffCycle} 的 ${st.n} 颗电池`}>
                              *
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>

                  {/* 展开子行：彻底过滤已剔除文件（仅在剔除站查看和恢复），常显紧凑「设代表」「剔除」 */}
                  {expanded && bucket.members.filter((m) => m.status !== "excluded" && m.status !== "valid_excluded").map((m) => {
                    const isExcluded = false;
                    const isDimmed = isExcluded
                      || m.status === "duplicate"
                      || m.status === "snapshot_dup"
                      || m.status === "no_discharge"
                      || m.status === "isolated_program"
                      || m.status === "filtered_rate";
                    const isStarred = m.annotation?.starred === true;
                    const isFocus = focus?.fileId === m.row.fileId;
                    const s = isCexSummary(m.row) ? m.row.summary : null;
                    const isManualThis = bucket.manualRepDigest === m.digest;
                    const tipLines = [
                      m.row.relativePath,
                      m.excludedFromDenomReason,
                      m.healthReasons.join("；"),
                      m.measuredVoltageWindow ? `实测电压范围：${m.measuredVoltageWindow}` : "",
                      m.annotation?.note ? `备注：${m.annotation.note}` : "",
                    ].filter(Boolean).join("\n");
                    return (
                      <tr
                        key={`${bucket.bucketId}::${m.row.fileId}`}
                        data-file-id={m.row.fileId}
                        data-focused={isFocus ? "true" : undefined}
                        onDoubleClick={() => {
                          if (m.row.state === "ok" && m.row.summary) onOpenDetail(m.row.path);
                        }}
                        className={cn(
                          "bg-[color-mix(in_srgb,var(--bg-sidebar)_42%,var(--bg-panel))] text-[11px] hover:bg-[color-mix(in_srgb,var(--accent)_9%,var(--bg-panel))]",
                          isDimmed && "opacity-70",
                          isFocus && "bg-[color-mix(in_srgb,var(--accent)_16%,var(--bg-panel))] opacity-100",
                        )}
                      >
                        <td className="sticky left-0 z-10 max-w-[340px] bg-inherit py-1 pl-7 pr-2">
                          {isFocus && (
                            <span
                              key={focus!.seq}
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-y-0 left-0 w-[100cqw] rounded border-2 border-[var(--accent)] motion-safe:animate-[pulse_0.6s_ease-in-out_2]"
                            />
                          )}
                          <div className="flex min-w-0 flex-wrap items-center gap-1">
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); void quickToggleStar(m); }}
                              title={isStarred ? copy.starPriorityActiveTip : copy.starPriorityTip}
                              aria-label={`优先候选 ${m.row.fileName}`}
                              className={cn(
                                "shrink-0 rounded p-0.5 hover:bg-[var(--hover)]",
                                isStarred ? "text-amber-500" : m.isRep ? "text-amber-500/75" : "text-[var(--text-tertiary)]",
                              )}
                            >
                              <Star size={11} fill={isStarred ? "currentColor" : "none"} />
                            </button>
                            <span
                              className={cn("truncate max-w-[190px]", isExcluded && "line-through text-[var(--text-secondary)]")}
                              title={tipLines}
                            >
                              {m.row.fileName}
                            </span>
                            {m.isRep && (
                              <span
                                className="shrink-0 rounded bg-amber-500/15 px-1 py-0 text-[9px] font-medium text-amber-700 dark:text-amber-300"
                                title={bucket.repReason}
                              >
                                {repSourceLabel(bucket)}代表
                              </span>
                            )}
                            {statusAndHealthBadges(m, cutoffCycle)}
                            <CellMetaPopover row={m.row} member={m} align="start" />
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 pl-4 text-[10px] text-[var(--text-tertiary)]">
                            {m.isCanonical && m.status === "valid" && !m.unreachedCutoff && m.healthFlag !== "dead" && (
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); void quickSetGroupRep(bucket, m); }}
                                title={isManualThis ? `当前为手动指定（${bucket.repReason}），点击取消代表标记` : "将此电池指定为本组代表电池"}
                                className="font-medium text-[var(--accent)] hover:underline"
                              >
                                {isManualThis ? copy.repRestoreAuto : copy.repSet}
                              </button>
                            )}
                            {m.isCanonical && m.status !== "duplicate" && m.status !== "snapshot_dup" && m.status !== "no_discharge" && m.status !== "parse_error" && (
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); void quickToggleExclude(m); }}
                                title={isExcluded ? copy.restoreStatsOnlyTip : copy.excludeStatsOnlyTip}
                                className={isExcluded ? "font-medium text-emerald-600 hover:underline dark:text-emerald-300" : "font-medium text-[var(--danger)] hover:underline"}
                              >
                                {isExcluded ? "恢复" : "剔除"}
                              </button>
                            )}
                            {s && s.endCycle != null && (
                              <span className="tabular-nums">C{s.endCycle}</span>
                            )}
                            {(m.annotation?.excludeReason || m.annotation?.note) && (
                              <span className="truncate">
                                {m.annotation?.excludeReason ? `理由：${m.annotation.excludeReason}` : ""}
                                {m.annotation?.excludeReason && m.annotation?.note ? " · " : ""}
                                {m.annotation?.note ?? ""}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-2 py-1 text-center text-[10px] text-[var(--text-secondary)]">
                          {m.includedInDenominator ? (
                            m.unreachedCutoff ? "仅首圈" : "计入"
                          ) : (
                            <span className="inline-flex items-center gap-0.5 text-[var(--text-tertiary)]" title={m.excludedFromDenomReason}>
                              <XCircle size={10} /> 不计入
                            </span>
                          )}
                        </td>
                        {visibleMetricCols.map((col) => {
                          const val = readCexMetric(m.row, col.key);
                          const unreachedCol = col.isEndpoint && m.unreachedCutoff;
                          const isChartActive = activeChartMetric === col.key;
                          return (
                            <td
                              key={col.key}
                              className={cn(
                                "whitespace-nowrap px-2 py-1 text-right tabular-nums",
                                unreachedCol ? "text-[var(--text-tertiary)] line-through" : "text-[var(--text-secondary)]",
                                isChartActive && "bg-[color-mix(in_srgb,var(--accent)_6%,transparent)]",
                              )}
                            >
                              {val != null ? formatNum(val, col.digits) : "-"}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </Fragment>
              );
            })
          )}
        </tbody>
      </table>

      {/* 仅含非循环表征的样品（紧凑折叠条，绝不占主表 n=0 空行） */}
      {nonCyclingSamples.length > 0 && (
        <details open={buckets.length === 0} className="border-t border-[var(--divider)] bg-[var(--bg-sidebar)]/40 px-3 py-1.5 text-[11px]">
          <summary className="cursor-pointer select-none font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
            {copy.nonCyclingSectionTitle(nonCyclingSamples.length)}
          </summary>
          <p className="mt-1 text-[10px] text-[var(--text-tertiary)]">{copy.nonCyclingSectionEmpty}</p>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {nonCyclingSamples.map((ns) => (
              <div
                key={ns.groupKey}
                className="inline-flex items-center gap-1.5 rounded border border-[var(--divider)] bg-[var(--bg-panel)] px-2 py-1"
              >
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: ns.color }} />
                <button
                  type="button"
                  onClick={() => jumpToHubSample(ns.sampleId)}
                  className="font-medium text-[var(--text-primary)] hover:text-[var(--accent)] hover:underline"
                >
                  {ns.sampleName}
                </button>
                {ns.isRefSample && (
                  <span className="rounded bg-emerald-500/15 px-1 text-[9px] text-emerald-700 dark:text-emerald-300">
                    {ns.refLabel}
                  </span>
                )}
                {Object.entries(ns.programCounts).map(([pt, cnt]) => (
                  <span key={pt} className="rounded bg-[var(--bg-sidebar)] px-1 text-[10px] text-[var(--text-secondary)]">
                    {copy.nonCyclingBadgeCount(copy.nonCyclingKindLabel(pt), cnt)}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </details>
      )}

      {/* 未归类文件折叠列表（支持直接勾选并就地归入样品或忽略） */}
      {unlinkedMembers.length > 0 && (
        <div className="border-t border-[var(--divider)] bg-[var(--bg-sidebar)]/35 px-3 py-1.5 text-[11px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[var(--text-secondary)]">
              {copy.unlinkedSectionHint(unlinkedMembers.length)}
            </span>
            <button
              type="button"
              onClick={() => setShowUnlinkedInReplicate(!showUnlinkedInReplicate)}
              className="text-[var(--accent)] hover:underline"
            >
              {showUnlinkedInReplicate ? copy.hideUnlinkedInReplicate : copy.showUnlinkedInReplicate}
            </button>
            {compactFallback && showUnlinkedInReplicate && activeUnlinkedSelectedIds.length > 0 && (
              <div className="flex items-center gap-1.5">
                <span className="font-medium tabular-nums text-[var(--accent)]">
                  已选 {activeUnlinkedSelectedIds.length} 份
                </span>
                <OverviewQuickAssignPopover
                  fileIds={activeUnlinkedSelectedIds}
                  digests={activeUnlinkedDigests}
                  rootId={target?.rootId ?? null}
                  align="start"
                  side="top"
                  onDone={() => setUnlinkedSelectedIds(new Set())}
                  trigger={
                    <Button kind="primary" className="h-6 px-2 text-[11px]">
                      <FolderPlus size={11} /> {copy.bulkAssign}
                    </Button>
                  }
                />
                <Button
                  kind="secondary"
                  className="h-6 px-2 text-[11px]"
                  disabled={unlinkedIgnoring}
                  onClick={() => void handleIgnoreUnlinked()}
                >
                  <EyeOff size={11} /> {copy.bulkIgnore}
                </Button>
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                jumpToHubInbox("ec", target ? {
                  rootId: target.rootId,
                  scopeKey: target.scopeKey,
                  scopeName: target.scopeName,
                  scopeKeys: target.scopeKeys,
                  directKeys: target.directKeys,
                } : undefined);
              }}
              className="ml-auto inline-flex items-center gap-1 font-medium text-[var(--accent)] hover:underline"
            >
              <ExternalLink size={11} /> {copy.unlinkedBannerButton}
            </button>
          </div>
          {showUnlinkedInReplicate && (
            <div className="mt-1.5 max-h-56 overflow-auto rounded border border-[var(--divider)] bg-[var(--bg-panel)]">
              <table className="w-full border-collapse text-[11px]">
                <thead className="sticky top-0 bg-[var(--bg-app)] text-[var(--text-secondary)]">
                  <tr className="border-b border-[var(--divider)]">
                    <th className="w-7 px-2 py-1 text-center">
                      <input
                        type="checkbox"
                        aria-label="全选未归类文件"
                        checked={allUnlinkedChecked}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setUnlinkedSelectedIds(new Set(unlinkedMembers.map((m) => m.row.fileId)));
                          } else {
                            setUnlinkedSelectedIds(new Set());
                          }
                        }}
                      />
                    </th>
                    <th className="px-2 py-1 text-left font-medium">文件名</th>
                    <th className="px-2 py-1 text-left font-medium">目录</th>
                    <th className="px-2 py-1 text-left font-medium">倍率</th>
                    <th className="px-2 py-1 text-right font-medium">状态</th>
                  </tr>
                </thead>
                <tbody>
                  {unlinkedMembers.map((m) => {
                    const checked = unlinkedSelectedIds.has(m.row.fileId);
                    return (
                      <tr
                        key={`unlinked::${m.row.fileId}`}
                        onDoubleClick={() => {
                          if (m.row.state === "ok" && m.row.summary) onOpenDetail(m.row.path);
                        }}
                        className={cn(
                          "border-b border-[var(--divider)] last:border-b-0 hover:bg-[var(--hover)]",
                          checked && "bg-[color-mix(in_srgb,var(--selected)_60%,var(--bg-panel))]",
                        )}
                      >
                        <td className="px-2 py-1 text-center">
                          <input
                            type="checkbox"
                            aria-label={`选择未归类 ${m.row.fileName}`}
                            checked={checked}
                            onChange={() => {
                              setUnlinkedSelectedIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(m.row.fileId)) next.delete(m.row.fileId);
                                else next.add(m.row.fileId);
                                return next;
                              });
                            }}
                          />
                        </td>
                        <td className="px-2 py-1 font-medium">{m.row.fileName}</td>
                        <td className="px-2 py-1 text-[var(--text-tertiary)]">{m.row.folderPath || "根目录"}</td>
                        <td className="px-2 py-1 text-[var(--text-secondary)]">{m.rateBucket}</td>
                        <td className="px-2 py-1 text-right">
                          {statusAndHealthBadges(m, cutoffCycle)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {dockHost ? createPortal(unlinkedDockNode, dockHost) : unlinkedDockNode}
    </div>
  );
});
