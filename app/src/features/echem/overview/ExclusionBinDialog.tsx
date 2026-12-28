/** 性能总览「剔除站」宽浮窗：统一管理已剔除的蓝电(.cex) / CV / EIS 文件，支持搜索、改理由、批量恢复与看曲线。 */

import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import {
  Activity,
  Check,
  Pencil,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "../../../components/cn";
import { Button } from "../../../components/controls";
import { useUiStore } from "../../../stores";
import { formatNum, isCexSummary, isCvSummary, isEisSummary, type OverviewKind, type OverviewRow } from "./model";
import {
  inferAnnotationKind,
  resolveRowAnnotation,
  type CellAnnotation,
  type ReplicateMetaPayload,
} from "./replicates";
import { useOverviewStore } from "./store";

export const BULK_EXCLUDE_QUICK_REASONS = [
  "短路/漏液",
  "容量异常",
  "接触不良",
  "测试中断",
] as const;

export type ExclusionBinScope = "current" | "all";
export type ExclusionBinKindFilter = "all" | OverviewKind;

export interface ExclusionBinEntry {
  key: string;
  digest: string;
  matchedDigest: string;
  inheritFromDigest?: string;
  kind: OverviewKind;
  fileName: string;
  relativePath: string;
  folderPath: string;
  sampleName: string;
  excludeReason: string;
  note: string;
  excludedAt: string | null;
  availability: "online" | "out_of_scope" | "offline" | "other_root";
  row?: OverviewRow;
  metricsText: string;
  annotation: CellAnnotation | null;
}

function formatExcludedAt(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso.slice(0, 16).replace("T", " ");
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function summarizeMetrics(row: OverviewRow | undefined): string {
  if (!row || row.state !== "ok" || !row.summary) return "—";
  if (isCexSummary(row)) {
    const s = row.summary;
    const parts: string[] = [];
    if (s.totalCycles > 0) parts.push(`${s.totalCycles} 圈`);
    if (s.firstSqDischarge != null) parts.push(`首放 ${formatNum(s.firstSqDischarge, 1)}`);
    if (s.ice != null) parts.push(`首效 ${formatNum(s.ice, 1)}%`);
    if (s.retention != null) parts.push(`保持 ${formatNum(s.retention, 1)}%`);
    return parts.join(" · ") || "—";
  }
  if (isCvSummary(row)) {
    const s = row.summary;
    const parts: string[] = [];
    if (s.scanRateVs != null) parts.push(`${formatNum(s.scanRateVs * 1000, 1)} mV/s`);
    parts.push(`${s.potentialMinV.toFixed(2)}–${s.potentialMaxV.toFixed(2)} V`);
    parts.push(`${s.measuredSegments} 段`);
    return parts.join(" · ");
  }
  if (isEisSummary(row)) {
    const s = row.summary;
    const parts: string[] = [];
    if (s.fitRsOhm != null) parts.push(`Rs ${formatNum(s.fitRsOhm, 2)} Ω`);
    if (s.fitR1Ohm != null) parts.push(`R1 ${formatNum(s.fitR1Ohm, 1)} Ω`);
    else parts.push(`高频实部 ${formatNum(s.highFreqZRealOhm, 2)} Ω`);
    return parts.join(" · ");
  }
  return "—";
}

function kindBadgeLabel(kind: OverviewKind): string {
  if (kind === "cex") return "蓝电 .cex";
  return kind;
}

export function buildExclusionBinEntries(params: {
  rows: readonly OverviewRow[];
  meta: ReplicateMetaPayload;
  sampleNameByFileId: ReadonlyMap<number, string>;
  scope: ExclusionBinScope;
}): {
  entries: ExclusionBinEntry[];
  currentCount: number;
  allCount: number;
} {
  const { rows, meta, sampleNameByFileId, scope } = params;
  const rowByDigest = new Map<string, OverviewRow>();
  for (const r of rows) {
    if (r.digest) rowByDigest.set(r.digest, r);
  }

  // 当前范围已剔除条目（在线）
  const currentEntries: ExclusionBinEntry[] = [];
  const coveredMatchedDigests = new Set<string>();
  const coveredRowDigests = new Set<string>();
  for (const row of rows) {
    const ann = resolveRowAnnotation(row, meta);
    if (ann?.excluded !== true) continue;
    const resolved = meta.resolvedByFileId?.[row.fileId];
    const matchedDigest = resolved?.matchedDigest || ann.digest || row.digest;
    if (row.digest && coveredRowDigests.has(row.digest)) continue;
    if (matchedDigest) coveredMatchedDigests.add(matchedDigest);
    if (row.digest) coveredRowDigests.add(row.digest);
    const sampleName = sampleNameByFileId.get(row.fileId) ?? "";
    currentEntries.push({
      key: `row:${row.fileId}`,
      digest: row.digest || matchedDigest,
      matchedDigest,
      inheritFromDigest:
        resolved && resolved.matchSource !== "digest" && matchedDigest && matchedDigest !== row.digest
          ? matchedDigest
          : undefined,
      kind: row.kind,
      fileName: row.fileName,
      relativePath: row.relativePath,
      folderPath: row.folderPath,
      sampleName,
      excludeReason: ann.excludeReason ?? "",
      note: ann.note ?? "",
      excludedAt: ann.excludedAt ?? ann.updatedAt ?? null,
      availability: "online",
      row,
      metricsText: summarizeMetrics(row),
      annotation: ann,
    });
  }

  // 全部历史（含当前范围外与已离线记录）
  const extraHistoryEntries: ExclusionBinEntry[] = [];
  for (const [digest, ann] of Object.entries(meta.annotationsByDigest ?? {})) {
    if (ann?.excluded !== true) continue;
    if (coveredMatchedDigests.has(digest) || coveredRowDigests.has(digest)) continue;
    const kind = inferAnnotationKind(ann, rowByDigest);
    const rel = ann.lastRelPath || ann.canonicalRelPath || "";
    const folderPath = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : rel.includes("\\") ? rel.slice(0, rel.lastIndexOf("\\")) : "";
    const fileName = ann.lastFileName || (rel ? rel.split(/[\\/]/).pop() ?? rel : digest.slice(0, 12));
    // 根据 lastRootKey 与当前 meta.rootKey 精准区分「当前范围外」「其他目录」「文件已离线」
    const currentRootNorm = (meta.rootKey ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const annRootNorm = (ann.lastRootKey ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    let availability: ExclusionBinEntry["availability"];
    if (!rel) {
      availability = "offline";
    } else if (annRootNorm && currentRootNorm && annRootNorm !== currentRootNorm) {
      availability = "other_root";
    } else if (annRootNorm && currentRootNorm && annRootNorm === currentRootNorm) {
      availability = "out_of_scope";
    } else {
      availability = currentRootNorm ? "out_of_scope" : "offline";
    }
    extraHistoryEntries.push({
      key: `hist:${digest}`,
      digest,
      matchedDigest: digest,
      kind,
      fileName,
      relativePath: rel,
      folderPath,
      sampleName: "",
      excludeReason: ann.excludeReason ?? "",
      note: ann.note ?? "",
      excludedAt: ann.excludedAt ?? ann.updatedAt ?? null,
      availability,
      metricsText: "—",
      annotation: ann,
    });
  }

  const sortByTimeDesc = (a: ExclusionBinEntry, b: ExclusionBinEntry) => {
    const ta = a.excludedAt ? Date.parse(a.excludedAt) : 0;
    const tb = b.excludedAt ? Date.parse(b.excludedAt) : 0;
    if (Number.isFinite(tb) && Number.isFinite(ta) && tb !== ta) return tb - ta;
    return a.fileName.localeCompare(b.fileName, "zh-CN");
  };

  currentEntries.sort(sortByTimeDesc);
  extraHistoryEntries.sort(sortByTimeDesc);

  return {
    entries: scope === "current" ? currentEntries : [...currentEntries, ...extraHistoryEntries],
    currentCount: currentEntries.length,
    allCount: currentEntries.length + extraHistoryEntries.length,
  };
}

export function ExclusionBinDialog({
  open,
  onOpenChange,
  initialSearch = "",
  filterDigests, filterFileIds,
  filterLabel = "",
  rows,
  meta,
  sampleNameByFileId,
  onViewCurve,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialSearch?: string;
  filterDigests?: readonly string[];
  filterFileIds?: readonly number[];
  filterLabel?: string;
  rows: readonly OverviewRow[];
  meta: ReplicateMetaPayload;
  sampleNameByFileId: ReadonlyMap<number, string>;
  onViewCurve: (row: OverviewRow) => void;
}) {
  const annotateCells = useOverviewStore((s) => s.annotateCells);
  const notify = useUiStore((s) => s.showToast);

  const [scope, setScope] = useState<ExclusionBinScope>("current");
  const [kindFilter, setKindFilter] = useState<ExclusionBinKindFilter>("all");
  const [search, setSearch] = useState(initialSearch);
  const [activeDigests, setActiveDigests] = useState<readonly string[] | null>(filterDigests ?? null);
  const [activeFilterLabel, setActiveFilterLabel] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editingReason, setEditingReason] = useState("");
  const [busy, setBusy] = useState(false);

  useLayoutEffect(() => {
    if (!open) return;
    setSearch(initialSearch);
    setActiveDigests(filterDigests ?? null);
    setActiveFilterLabel(filterDigests ? filterLabel : "");
    setKindFilter("all");
    setSelectedKeys(new Set());
    setEditingKey(null);
    setScope("current");
  }, [open, initialSearch, filterDigests, filterLabel]);

  const built = useMemo(
    () => {
      const ids = activeDigests && filterFileIds ? new Set(filterFileIds) : null;
      return buildExclusionBinEntries({ rows: ids ? rows.filter(r => ids.has(r.fileId)) : rows, meta, sampleNameByFileId, scope });
    },
    [rows, meta, sampleNameByFileId, scope, activeDigests, filterFileIds],
  );

  // 当前范围为空但全部历史有记录时，打开时自动切到全部历史，避免扑空
  useEffect(() => {
    if (open && !initialSearch && activeDigests == null && built.currentCount === 0 && built.allCount > 0 && scope === "current") {
      setScope("all");
    }
  }, [open, initialSearch, activeDigests, built.currentCount, built.allCount, scope]);

  const activeDigestSet = useMemo(
    () => (activeDigests ? new Set(activeDigests) : null),
    [activeDigests],
  );

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLocaleLowerCase();
    return built.entries.filter((entry) => {
      if (activeDigestSet && filterFileIds && !entry.row) return false;
      if (activeDigestSet && !activeDigestSet.has(entry.digest) && !activeDigestSet.has(entry.matchedDigest)) {
        return false;
      }
      if (kindFilter !== "all" && entry.kind !== kindFilter) return false;
      if (!q) return true;
      return [
        entry.fileName,
        entry.relativePath,
        entry.folderPath,
        entry.sampleName,
        entry.excludeReason,
        entry.note,
      ].some((s) => s && s.toLocaleLowerCase().includes(q));
    });
  }, [built.entries, activeDigestSet, filterFileIds, kindFilter, search]);

  const visibleKeys = useMemo(() => filteredEntries.map((e) => e.key), [filteredEntries]);
  const selectedEntries = useMemo(
    () => filteredEntries.filter((e) => selectedKeys.has(e.key)),
    [filteredEntries, selectedKeys],
  );
  const allChecked = visibleKeys.length > 0 && selectedEntries.length === visibleKeys.length;

  const toggleAll = (checked: boolean) => {
    if (checked) setSelectedKeys(new Set(visibleKeys));
    else setSelectedKeys(new Set());
  };

  const toggleOne = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  async function restoreEntries(entries: ExclusionBinEntry[]) {
    if (!entries.length) return;
    setBusy(true);
    try {
      const byDigest = new Map<string, ExclusionBinEntry>();
      for (const e of entries) {
        if (e.digest && !byDigest.has(e.digest)) byDigest.set(e.digest, e);
      }
      const items = [...byDigest.values()].map((e) => ({
        digest: e.digest,
        ...(e.inheritFromDigest ? { inheritFromDigest: e.inheritFromDigest } : {}),
        relativePath: e.relativePath || undefined,
        fileName: e.fileName || undefined,
        size: e.row?.size ?? null,
        mtimeNs: e.row?.mtimeNs ?? null,
        excluded: false,
      }));
      const res = await annotateCells(items);
      if (!res.ok) {
        notify("error", res.error || "恢复失败");
        return;
      }
      setSelectedKeys(new Set());
      notify("success", items.length === 1 ? `已恢复「${entries[0].fileName}」` : `已恢复 ${items.length} 份文件`);
    } finally {
      setBusy(false);
    }
  }

  async function saveReason(entry: ExclusionBinEntry) {
    setBusy(true);
    try {
      const res = await annotateCells([{
        digest: entry.digest,
        ...(entry.inheritFromDigest ? { inheritFromDigest: entry.inheritFromDigest } : {}),
        relativePath: entry.relativePath || undefined,
        fileName: entry.fileName || undefined,
        size: entry.row?.size ?? null,
        mtimeNs: entry.row?.mtimeNs ?? null,
        excludeReason: editingReason.trim(),
      }]);
      if (!res.ok) {
        notify("error", res.error || "保存理由失败");
        return;
      }
      setEditingKey(null);
      notify("success", "已更新剔除理由");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/30 backdrop-blur-[3px]" />
        <Dialog.Content
          aria-describedby={undefined}
          data-exclusion-bin-dialog="true"
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[82vh] w-[92vw] max-w-[960px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[var(--radius-dialog)] border border-[var(--divider)] bg-[var(--bg-elevated)] text-[12px] text-[var(--text-primary)] shadow-[var(--shadow-dialog)] backdrop-blur-2xl"
        >
          {/* 标题栏 */}
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--divider)] px-5 py-3.5">
            <Dialog.Title className="flex items-center gap-2 text-[15px] font-semibold">
              <Trash2 size={16} className="text-[var(--danger)]" />
              <span>剔除站</span>
              <span className="rounded-full bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[var(--danger)]">
                {filteredEntries.length}
              </span>
            </Dialog.Title>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="关闭剔除站"
                className="rounded-full p-1 text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
              >
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>

          {/* 范围切换、类型过滤、搜索 */}
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/55 px-5 py-2.5">
            <div className="inline-flex rounded-full border border-[var(--divider)] bg-[var(--bg-panel)] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => { setScope("current"); setSelectedKeys(new Set()); }}
                className={cn(
                  "rounded-full px-2.5 py-0.5 font-medium transition-colors tabular-nums",
                  scope === "current"
                    ? "bg-[var(--accent)] text-white"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                )}
              >
                当前范围 ({built.currentCount})
              </button>
              <button
                type="button"
                onClick={() => { setScope("all"); setSelectedKeys(new Set()); }}
                className={cn(
                  "rounded-full px-2.5 py-0.5 font-medium transition-colors tabular-nums",
                  scope === "all"
                    ? "bg-[var(--accent)] text-white"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                )}
              >
                全部历史 ({built.allCount})
              </button>
            </div>

            <div className="inline-flex items-center gap-1 text-[11px]">
              {([
                { id: "all", label: "全部" },
                { id: "cex", label: "蓝电 .cex" },
                { id: "CV", label: "CV" },
                { id: "EIS", label: "EIS" },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setKindFilter(opt.id)}
                  className={cn(
                    "rounded-full border px-2 py-0.5 transition-colors",
                    kindFilter === opt.id
                      ? "border-[var(--accent)] bg-[var(--selected)] font-medium text-[var(--accent)]"
                      : "border-[var(--divider)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--hover)]",
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>

              {activeDigestSet && (
                <button
                  type="button"
                  data-exclusion-bin-group-chip="true"
                  onClick={() => {
                    setActiveDigests(null);
                    setActiveFilterLabel("");
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-[color-mix(in_srgb,var(--accent)_38%,var(--divider))] bg-[var(--selected)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:opacity-85"
                >
                  <span>仅看{activeFilterLabel ? `「${activeFilterLabel}」` : "该组"}被剔除的 {filteredEntries.length} 份 · 查看全部</span>
                  <X size={11} />
                </button>
              )}
              <div className="relative ml-auto min-w-[200px] flex-1 sm:max-w-[280px]">
              <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜文件名、样品、目录、理由…"
                aria-label="搜索剔除站"
                className="cex-input h-7 w-full pl-7 pr-7 text-[12px]"
              />
              {search && (
                <button
                  type="button"
                  aria-label="清空搜索"
                  onClick={() => setSearch("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>

          {/* 列表 */}
          <div className="min-h-0 flex-1 overflow-auto bg-[var(--bg-panel)]">
            {filteredEntries.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-14 text-center text-[var(--text-secondary)]">
                <Trash2 size={24} className="opacity-35" />
                <div className="text-[13px] font-medium">
                  {built.entries.length === 0
                    ? (scope === "current" ? "当前范围内没有已剔除的文件" : "剔除站目前是空的")
                    : "没有符合当前筛选条件的记录"}
                </div>
                <p className="max-w-[380px] text-[11px] text-[var(--text-tertiary)]">
                  在单颗明细或按样品统计里移入剔除站的文件（蓝电、CV、EIS）都会统一暂存在这里，随时可以一键恢复。
                </p>
              </div>
            ) : (
              <table className="w-full border-separate border-spacing-0 text-[12px]">
                <thead className="sticky top-0 z-10 bg-[var(--bg-sidebar)] text-[11px] text-[var(--text-secondary)] [&_th]:border-b [&_th]:border-[var(--divider)]">
                  <tr>
                    <th className="w-9 whitespace-nowrap px-3 py-2 text-center">
                      <input
                        type="checkbox"
                        aria-label="全选当前剔除站列表"
                        checked={allChecked}
                        onChange={(e) => toggleAll(e.target.checked)}
                      />
                    </th>
                    <th className="whitespace-nowrap px-2 py-2 text-left font-medium">文件与类型</th>
                    <th className="whitespace-nowrap px-2 py-2 text-left font-medium">所属样品 / 目录</th>
                    <th className="whitespace-nowrap px-2 py-2 text-left font-medium">剔除理由</th>
                    <th className="whitespace-nowrap px-2 py-2 text-left font-medium">剔除时间</th>
                    <th className="whitespace-nowrap px-2 py-2 text-left font-medium">关键指标</th>
                    <th className="whitespace-nowrap px-3 py-2 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredEntries.map((entry) => {
                    const checked = selectedKeys.has(entry.key);
                    const isOnline = entry.availability === "online" && entry.row != null;
                    const isEditing = editingKey === entry.key;
                    return (
                      <tr
                        key={entry.key}
                        onDoubleClick={() => {
                          if (isOnline && entry.row) {
                            onOpenChange(false);
                            onViewCurve(entry.row);
                          }
                        }}
                        className={cn(
                          "border-b border-[var(--divider)] transition-colors hover:bg-[color-mix(in_srgb,var(--accent)_7%,transparent)]",
                          checked && "bg-[color-mix(in_srgb,var(--accent)_10%,transparent)]",
                          "[&_td]:border-b [&_td]:border-[var(--divider)]",
                        )}
                      >
                        <td className="px-3 py-2 text-center">
                          <input
                            type="checkbox"
                            aria-label={`选择 ${entry.fileName}`}
                            checked={checked}
                            onChange={() => toggleOne(entry.key)}
                          />
                        </td>
                        <td className="max-w-[230px] px-2 py-2">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-medium text-[var(--text-primary)]" title={entry.relativePath || entry.fileName}>
                              {entry.fileName}
                            </span>
                            <span className="shrink-0 rounded bg-[var(--bg-sidebar)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)]">
                              {kindBadgeLabel(entry.kind)}
                            </span>
                          </div>
                          {entry.availability === "out_of_scope" && (
                            <span className="mt-0.5 inline-block rounded bg-amber-500/12 px-1 py-0 text-[10px] text-amber-700 dark:text-amber-300">
                              当前范围外
                            </span>
                          )}
                          {entry.availability === "other_root" && (
                            <span className="mt-0.5 inline-block rounded bg-sky-500/12 px-1 py-0 text-[10px] text-sky-700 dark:text-sky-300">
                              其他目录
                            </span>
                          )}
                          {entry.availability === "offline" && (
                            <span className="mt-0.5 inline-block rounded bg-zinc-500/15 px-1 py-0 text-[10px] text-zinc-600 dark:text-zinc-300">
                              文件已离线
                            </span>
                          )}
                        </td>
                        <td className="max-w-[160px] px-2 py-2 text-[11px] text-[var(--text-secondary)]">
                          {entry.sampleName && (
                            <div className="truncate font-medium text-[var(--text-primary)]">{entry.sampleName}</div>
                          )}
                          <div className="truncate" title={entry.folderPath || "根目录"}>
                            {entry.folderPath || "根目录"}
                          </div>
                        </td>
                        <td className="max-w-[210px] px-2 py-2">
                          {isEditing ? (
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                autoFocus
                                value={editingReason}
                                maxLength={1000}
                                onChange={(e) => setEditingReason(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") void saveReason(entry);
                                  else if (e.key === "Escape") setEditingKey(null);
                                }}
                                placeholder="留空表示无特定理由"
                                className="cex-input h-6 min-w-0 flex-1 text-[11px]"
                              />
                              <button
                                type="button"
                                aria-label="保存理由"
                                disabled={busy}
                                onClick={() => void saveReason(entry)}
                                className="rounded p-1 text-emerald-600 hover:bg-emerald-500/15"
                              >
                                <Check size={12} />
                              </button>
                              <button
                                type="button"
                                aria-label="取消编辑"
                                onClick={() => setEditingKey(null)}
                                className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                              >
                                <X size={12} />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingKey(entry.key);
                                setEditingReason(entry.excludeReason);
                              }}
                              title="点击修改剔除理由"
                              className="group/reason inline-flex max-w-full items-center gap-1 rounded px-1 py-0.5 text-left text-[11px] hover:bg-[var(--hover)]"
                            >
                              <span className={cn("truncate", entry.excludeReason ? "text-[var(--text-primary)]" : "text-[var(--text-tertiary)]")}>
                                {entry.excludeReason || "添加理由…"}
                              </span>
                              <Pencil size={10} className="shrink-0 text-[var(--text-tertiary)] opacity-0 group-hover/reason:opacity-100" />
                            </button>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-[11px] tabular-nums text-[var(--text-secondary)]">
                          {formatExcludedAt(entry.excludedAt)}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-[11px] tabular-nums text-[var(--text-secondary)]">
                          {isOnline
                            ? entry.metricsText
                            : entry.availability === "out_of_scope"
                              ? "当前范围外"
                              : entry.availability === "other_root"
                                ? "其他目录"
                                : "文件已离线"}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right">
                          <div className="inline-flex items-center gap-1">
                            {isOnline && entry.row && (
                              <Button
                                kind="ghost"
                                className="h-6 px-2 text-[11px]"
                                onClick={() => {
                                  onOpenChange(false);
                                  onViewCurve(entry.row!);
                                }}
                              >
                                <Activity size={11} /> 看曲线
                              </Button>
                            )}
                            <Button
                              kind="secondary"
                              className="h-6 px-2 text-[11px]"
                              disabled={busy}
                              onClick={() => void restoreEntries([entry])}
                            >
                              <RotateCcw size={11} /> 恢复
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* 底部批量恢复操作栏 */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--divider)] bg-[var(--bg-sidebar)]/60 px-5 py-2.5">
            <span className="text-[11px] text-[var(--text-secondary)] tabular-nums">
              {selectedEntries.length > 0
                ? `已勾选 ${selectedEntries.length} 份文件`
                : `共显示 ${filteredEntries.length} 条 · 双击在线行可直接查看曲线`}
            </span>
            <div className="flex items-center gap-2">
              {selectedEntries.length > 0 && (
                <Button
                  kind="primary"
                  className="h-7 px-3 text-[12px]"
                  disabled={busy}
                  onClick={() => void restoreEntries(selectedEntries)}
                >
                  <RotateCcw size={12} /> 批量恢复 ({selectedEntries.length})
                </Button>
              )}
              <Button kind="secondary" className="h-7 px-3 text-[12px]" onClick={() => onOpenChange(false)}>
                关闭
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
