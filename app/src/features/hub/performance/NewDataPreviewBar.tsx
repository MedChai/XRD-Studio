import * as Popover from "@radix-ui/react-popover";
import { useState } from "react";
import { ArrowLeft, Check, ChevronDown, ChevronRight, FolderInput, Sparkles } from "lucide-react";
import { CapsuleButton, CapsuleIsland, CapsuleSegment } from "../../../components/CapsuleIsland";
import { Button } from "../../../components/controls";
import type { HubSample, HubScheme } from "../../../types/hub";
import { isCexSummary, isCvSummary, isEisSummary, type OverviewRow } from "../../echem/overview/model";
import type { SlimNewDataTab, SlimSampleInfo } from "./slimOverviewModel";

function formatNewDataResult(row: OverviewRow): string {
  if (row.state === "pending" || row.state === "loading") return "正在读取…";
  if (row.state === "error") return row.error || "读取失败";
  if (isCexSummary(row)) {
    const s = row.summary;
    const parts: string[] = [];
    if (row.changeKind === "updated" && row.prevCycleCount != null && s.totalCycles != null && row.prevCycleCount !== s.totalCycles) {
      parts.push(`${row.prevCycleCount} → ${s.totalCycles} 圈`);
    } else if (s.totalCycles != null) {
      parts.push(`${s.totalCycles} 圈`);
    }
    if (s.endSqDischarge != null && s.massMg && s.massMg > 0) {
      parts.push(`末放 ${s.endSqDischarge.toFixed(1)} mAh/g`);
    } else if (row.hasNoDischarge) {
      parts.push("未放电");
    } else if (!s.massMg) {
      parts.push("缺质量");
    }
    return parts.join(" · ") || "常规记录";
  }
  if (isCvSummary(row)) {
    const s = row.summary;
    const parts = ["CV"];
    if (s.scanRateVs != null) parts.push(`${Number((s.scanRateVs * 1000).toFixed(2))} mV/s`);
    parts.push(`${s.measuredSegments} 段`);
    return parts.join(" · ");
  }
  if (isEisSummary(row)) {
    const s = row.summary;
    return `EIS · ${s.freqMinHz}–${s.freqMaxHz} Hz`;
  }
  return "待核对";
}

function AssignSampleMenu({
  schemes,
  samples,
  onAssign,
}: {
  schemes: readonly HubScheme[];
  samples: readonly HubSample[];
  onAssign: (sampleId: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const needle = q.trim().toLocaleLowerCase();
  const visible = samples.filter((s) => !needle || s.name.toLocaleLowerCase().includes(needle));
  const schemeById = new Map(schemes.map((sc) => [sc.id, sc.name]));

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="hub-action text-[11px] text-[var(--accent)]">
          <FolderInput size={12} />
          归入样品
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={4} className="hub-popup flex w-56 flex-col gap-1.5 p-2">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜样品名…"
            className="hub-input text-[11.5px]"
          />
          <div className="flex max-h-52 flex-col gap-0.5 overflow-y-auto">
            {visible.length === 0 ? (
              <span className="hub-muted p-1.5 text-[11px]">暂无匹配样品</span>
            ) : (
              visible.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="hub-action w-full justify-between text-[11.5px]"
                  onClick={() => {
                    setOpen(false);
                    onAssign(s.id);
                  }}
                >
                  <span className="truncate">{s.name}</span>
                  <span className="hub-muted truncate text-[10px]">{schemeById.get(s.schemeId) ?? ""}</span>
                </button>
              ))
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export interface NewDataPreviewBarProps {
  tab: SlimNewDataTab;
  onTabChange: (tab: SlimNewDataTab) => void;
  totalCount: number;
  newCount: number;
  updatedCount: number;
  activeRows: readonly OverviewRow[];
  excludedOrIgnoredRows: readonly OverviewRow[];
  sampleMap: ReadonlyMap<number, SlimSampleInfo>;
  schemes: readonly HubScheme[];
  samples: readonly HubSample[];
  loading: boolean;
  onBack: () => void;
  onViewCurve: (row: OverviewRow) => void;
  onAssignRow: (row: OverviewRow, sampleId: number) => void;
  onMarkSeenRows: (rows: readonly OverviewRow[]) => void;
}

export function NewDataPreviewBar({
  tab,
  onTabChange,
  totalCount,
  newCount,
  updatedCount,
  activeRows,
  excludedOrIgnoredRows,
  sampleMap,
  schemes,
  samples,
  loading,
  onBack,
  onViewCurve,
  onAssignRow,
  onMarkSeenRows,
}: NewDataPreviewBarProps) {
  const onlyFolded = activeRows.length === 0 && excludedOrIgnoredRows.length > 0;
  const [foldedOpen, setFoldedOpen] = useState(false);
  const showFolded = onlyFolded || foldedOpen;

  const displayedCount = activeRows.length + (showFolded ? excludedOrIgnoredRows.length : 0);
  const markVisible = () => {
    const targets = showFolded ? [...activeRows, ...excludedOrIgnoredRows] : [...activeRows];
    if (targets.length > 0) onMarkSeenRows(targets);
  };

  const renderRow = (row: OverviewRow, isFolded = false) => {
    const info = sampleMap.get(row.fileId);
    const isNew = row.changeKind === "new";
    return (
      <tr key={row.fileId} className="border-b border-[var(--divider)] hover:bg-[var(--hover)]" data-newdata-row={row.fileId}>
        <td className="w-[82px] px-3 py-2">
          <span
            className={
              isNew
                ? "hub-inline-chip hub-inline-chip-accent"
                : "hub-inline-chip hub-inline-chip-warn"
            }
          >
            {isNew ? "新加入" : "有更新"}
          </span>
        </td>
        <td className="min-w-[180px] max-w-[320px] px-2 py-2">
          <button
            type="button"
            className="block max-w-full truncate text-left font-medium hover:text-[var(--accent)]"
            title={row.relativePath || row.fileName}
            onClick={() => onViewCurve(row)}
          >
            {row.fileName}
          </button>
          <div className="hub-muted truncate text-[10.5px]">{row.folderPath || "根目录"}</div>
        </td>
        <td className="min-w-[140px] px-2 py-2 text-[11.5px]">
          {info ? (
            <span>已归入 {info.sampleName}</span>
          ) : (
            <span className="hub-warn">待归类</span>
          )}
          {isFolded && <span className="hub-inline-chip ml-1.5">已剔除/忽略</span>}
        </td>
        <td className="px-2 py-2 text-[11.5px] tabular-nums">
          {formatNewDataResult(row)}
        </td>
        <td className="w-[210px] px-3 py-2">
          <div className="flex items-center justify-end gap-1">
            <button type="button" className="hub-action text-[11px] text-[var(--accent)]" onClick={() => onViewCurve(row)}>
              看曲线
            </button>
            {!info && (
              <AssignSampleMenu
                schemes={schemes}
                samples={samples}
                onAssign={(sampleId) => onAssignRow(row, sampleId)}
              />
            )}
            <button type="button" className="hub-action text-[11px]" onClick={() => onMarkSeenRows([row])}>
              <Check size={12} />
              已读
            </button>
          </div>
        </td>
      </tr>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-4 pb-4 pt-14" data-newdata-preview="true">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CapsuleIsland size="sm" className="hub-pill">
            <CapsuleButton onClick={onBack} title="返回并恢复进入前的筛选和选择">
              <ArrowLeft size={13} />
              返回
            </CapsuleButton>
          </CapsuleIsland>
          <CapsuleIsland size="sm" className="hub-pill">
            <CapsuleSegment>
              <CapsuleButton active={tab === "all"} onClick={() => onTabChange("all")}>
                全部 {totalCount}
              </CapsuleButton>
              <CapsuleButton active={tab === "new"} onClick={() => onTabChange("new")}>
                新加入 {newCount}
              </CapsuleButton>
              <CapsuleButton active={tab === "updated"} onClick={() => onTabChange("updated")}>
                有更新 {updatedCount}
              </CapsuleButton>
            </CapsuleSegment>
          </CapsuleIsland>
        </div>

        <Button
          kind="primary"
          disabled={displayedCount === 0}
          onClick={markVisible}
          data-newdata-mark-visible="true"
        >
          <Check size={13} />
          本页已显示的 {displayedCount} 份标为已读
        </Button>
      </div>

      {!loading && totalCount === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--bg-panel)] p-8">
          <Sparkles size={24} className="text-[var(--accent)]" />
          <p className="text-[14px] font-medium">这次的新数据都看过了</p>
          <Button kind="secondary" onClick={onBack}>返回性能总览</Button>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--bg-panel)]">
          <table className="w-full border-collapse text-left text-[12px]">
            <thead className="sticky top-0 z-10 border-b border-[var(--divider)] bg-[var(--bg-sidebar)] text-[11px] text-[var(--text-secondary)]">
              <tr>
                <th className="px-3 py-2 font-medium">状态</th>
                <th className="px-2 py-2 font-medium">文件</th>
                <th className="px-2 py-2 font-medium">样品归属</th>
                <th className="px-2 py-2 font-medium">最新结果</th>
                <th className="px-3 py-2 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {activeRows.map((row) => renderRow(row, false))}
              {excludedOrIgnoredRows.length > 0 && (
                <tr className="border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/60">
                  <td colSpan={5} className="px-3 py-1.5">
                    <button
                      type="button"
                      className="hub-action hub-muted text-[11.5px]"
                      aria-expanded={showFolded}
                      onClick={() => setFoldedOpen((v) => !v)}
                    >
                      {showFolded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      另有 {excludedOrIgnoredRows.length} 份已剔除或已忽略
                    </button>
                  </td>
                </tr>
              )}
              {showFolded && excludedOrIgnoredRows.map((row) => renderRow(row, true))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
