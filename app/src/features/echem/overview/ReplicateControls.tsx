/** 平行电池统计交互控件：单电池标注弹窗（星标 / 剔除+理由 / 备注 / 总样品库归属跳转）与视图操作菜单。 */

import { useEffect, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  Ban, Check, ChevronsDownUp, ChevronsUpDown, ExternalLink, MoreHorizontal,
  RotateCcw, Star,
} from "lucide-react";
import { cn } from "../../../components/cn";
import { Button } from "../../../components/controls";
import { useUiStore } from "../../../stores";
import { jumpToHubInbox, jumpToHubSample } from "../open";
import { menuRow, MenuSection, OverviewMenu } from "./Controls";
import { overviewItem17Copy as copy } from "./copy";
import type { OverviewRow } from "./model";
import {
  EXCLUDE_QUICK_REASONS,
  resolveRowAnnotation,
  type CellAnnotation,
  type ReplicateMemberInfo,
} from "./replicates";
import { useOverviewStore } from "./store";

// ============================================================
// 单电池标注弹窗（星标 / 剔除+理由 / 备注 / 只读总样品库归属）
// ============================================================

export function CellMetaPopover({
  row,
  member,
  trigger,
  align = "end",
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
}: {
  row: OverviewRow;
  member?: ReplicateMemberInfo;
  trigger?: React.ReactNode;
  align?: "start" | "end";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = controlledOnOpenChange ?? setInternalOpen;

  const hubContext = useOverviewStore((s) => s.hubContext);
  const replicateMeta = useOverviewStore((s) => s.replicateMeta);
  const annotateCells = useOverviewStore((s) => s.annotateCells);
  const notify = useUiStore((s) => s.showToast);

  const ann: CellAnnotation | null = member?.annotation ?? resolveRowAnnotation(row, replicateMeta);
  const hubMatch = hubContext.resolvedEcByFileId[row.fileId];
  const sampleId = member?.hubSampleId ?? hubMatch?.sampleId ?? null;
  const isIgnored = member?.ignored ?? hubMatch?.ignored ?? false;
  const sample = sampleId != null ? hubContext.samples.find((s) => s.id === sampleId) : undefined;
  const scheme = sample ? hubContext.schemes.find((sc) => sc.id === sample.schemeId) : undefined;

  const [reason, setReason] = useState(ann?.excludeReason ?? "");
  const [note, setNote] = useState(ann?.note ?? "");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setReason(ann?.excludeReason ?? "");
    setNote(ann?.note ?? "");
  }, [open, ann?.excludeReason, ann?.note]);

  const digest = member?.digest || row.digest;
  const inheritFromDigest =
    member && member.matchSource !== "digest" && member.matchedDigest && member.matchedDigest !== digest
      ? member.matchedDigest
      : undefined;
  const canPersist = Boolean(digest);

  async function toggleStar() {
    if (!canPersist) return;
    setBusy(true);
    try {
      const next = !(ann?.starred === true);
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
      else notify("success", next ? "已设为手动代表样（星标）" : "已取消手动星标");
    } finally {
      setBusy(false);
    }
  }

  async function toggleExclude() {
    if (!canPersist) return;
    setBusy(true);
    try {
      const willExclude = !(ann?.excluded === true);
      const res = await annotateCells([{
        digest,
        ...(inheritFromDigest ? { inheritFromDigest } : {}),
        relativePath: row.relativePath,
        fileName: row.fileName,
        size: row.size,
        mtimeNs: row.mtimeNs,
        excluded: willExclude,
        ...(willExclude ? { excludeReason: reason.trim() } : {}),
      }]);
      if (!res.ok) notify("error", res.error || "更新剔除状态失败");
      else notify("success", willExclude ? "已移入剔除站（可在剔除站一键恢复）" : "已从剔除站恢复");
    } finally {
      setBusy(false);
    }
  }

  async function saveNoteAndReason() {
    if (!canPersist) return;
    setBusy(true);
    try {
      const res = await annotateCells([{
        digest,
        ...(inheritFromDigest ? { inheritFromDigest } : {}),
        relativePath: row.relativePath,
        fileName: row.fileName,
        size: row.size,
        mtimeNs: row.mtimeNs,
        excludeReason: reason.trim(),
        note: note.trim(),
      }]);
      if (!res.ok) notify("error", res.error || "保存失败");
      else notify("success", "已保存电池标注");
    } finally {
      setBusy(false);
    }
  }

  const isExcluded = ann?.excluded === true;
  const isStarred = ann?.starred === true;
  const isCex = row.kind === "cex";

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        {trigger ?? (
          <button
            type="button"
            title={isCex ? "电池标注 / 移入剔除站 / 查看所属样品" : "文件备注 / 移入剔除站 / 查看所属样品"}
            aria-label={`标注 ${row.fileName}`}
            onClick={(e) => e.stopPropagation()}
            className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
          >
            <MoreHorizontal size={13} />
          </button>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align={align}
          sideOffset={4}
          collisionPadding={10}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          className="z-50 max-h-[var(--radix-popover-content-available-height)] w-[340px] max-w-[calc(100vw-20px)] overflow-auto rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-3 text-[12px] text-[var(--text-primary)] shadow-[var(--shadow-dialog)]"
        >
          <div className="mb-2 border-b border-[var(--divider)] pb-1.5">
            <div className="truncate font-semibold" title={row.relativePath}>{row.fileName}</div>
            <div className="truncate text-[10px] text-[var(--text-tertiary)]">
              {row.folderPath || "根目录"}
              {!isCex && <span className="ml-1.5 rounded bg-[var(--bg-sidebar)] px-1 py-0 text-[9px]">{row.kind}</span>}
              {member && member.matchSource !== "digest" && (
                <span className="ml-1.5 text-[var(--warning)]">
                  · 内容已变更，沿用{member.matchSource === "history" ? "历史" : "原路径"}标注
                </span>
              )}
              {member?.duplicateElsewhere && (
                <span className="ml-1.5 text-[var(--warning)]">· 其他样品中存在相同文件</span>
              )}
            </div>
          </div>

          {/* 1. 星标（仅蓝电循环）与移入剔除站 */}
          <div className="mb-2.5 flex items-center justify-between gap-2">
            {isCex && (
              <button
                type="button"
                disabled={busy || !canPersist}
                onClick={() => void toggleStar()}
                title={isStarred ? copy.starPriorityActiveTip : copy.starPriorityTip}
                className={cn(
                  "inline-flex flex-1 items-center justify-center gap-1.5 rounded-[var(--radius-button)] border px-2.5 py-1 text-[12px] font-medium transition-colors",
                  isStarred
                    ? "border-amber-500/60 bg-amber-500/15 text-amber-600 dark:text-amber-300"
                    : "border-[var(--divider)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--hover)]",
                )}
              >
                <Star size={13} fill={isStarred ? "currentColor" : "none"} />
                {isStarred ? "已标优先候选" : "标为优先候选"}
              </button>
            )}
            <button
              type="button"
              disabled={busy || !canPersist}
              onClick={() => void toggleExclude()}
              title={isExcluded ? "从剔除站恢复回列表与统计" : "移入剔除站，不再参与表格、排序和图表"}
              className={cn(
                "inline-flex flex-1 items-center justify-center gap-1.5 rounded-[var(--radius-button)] border px-2.5 py-1 text-[12px] font-medium transition-colors",
                isExcluded
                  ? "border-emerald-500/50 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                  : "border-[color-mix(in_srgb,var(--danger)_40%,var(--divider))] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] text-[var(--danger)] hover:bg-[color-mix(in_srgb,var(--danger)_16%,transparent)]",
              )}
            >
              {isExcluded ? <RotateCcw size={13} /> : <Ban size={13} />}
              {isExcluded ? "从剔除站恢复" : "移入剔除站"}
            </button>
          </div>

          {/* 2. 剔除理由 */}
          <div className="mb-2.5">
            <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
              <span>{isExcluded ? "剔除理由" : "历史/预设剔除理由（恢复后仍保留）"}</span>
            </div>
            <div className="mb-1.5 flex flex-wrap gap-1">
              {EXCLUDE_QUICK_REASONS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setReason((prev) => (prev === tag ? "" : tag))}
                  className={cn(
                    "rounded-full border px-2 py-0.5 text-[10px] transition-colors",
                    reason === tag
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
              value={reason}
              maxLength={1000}
              onChange={(e) => setReason(e.target.value)}
              placeholder="输入或选择剔除理由…"
              className="cex-input h-7 w-full text-[11px]"
            />
          </div>

          {/* 3. 电池备注 */}
          <div className="mb-2.5">
            <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">电池备注</label>
            <textarea
              rows={2}
              value={note}
              maxLength={1000}
              onChange={(e) => setNote(e.target.value)}
              placeholder="例如：轻微漏液、第60圈起容量跳水…"
              className="cex-input w-full resize-y py-1 text-[11px]"
            />
          </div>

          {/* 4. 只读显示总样品库归属 + 直达按钮 */}
          <div className="mb-2.5 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-sidebar)]/60 px-2.5 py-2">
            <div className="mb-1 text-[10px] text-[var(--text-tertiary)]">{copy.currentHubSampleLabel}</div>
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 truncate text-[11px] font-medium text-[var(--text-primary)]">
                {sample ? (
                  <>
                    {scheme ? `${scheme.name} / ` : ""}
                    {sample.name}
                  </>
                ) : isIgnored ? (
                  <span className="text-[var(--text-secondary)]">{copy.ignoredSampleText}</span>
                ) : (
                  <span className="text-[var(--warning)]">{copy.unlinkedSampleText}</span>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  if (sample) jumpToHubSample(sample.id);
                  else {
                    const t = useOverviewStore.getState().target;
                    jumpToHubInbox("ec", t ? {
                      rootId: t.rootId,
                      scopeKey: t.scopeKey,
                      scopeName: t.scopeName,
                      scopeKeys: t.scopeKeys,
                      directKeys: t.directKeys,
                    } : undefined);
                  }
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--selected)]"
              >
                <ExternalLink size={11} />
                {sample ? copy.goToHubToEdit : copy.unlinkedBannerButton}
              </button>
            </div>
          </div>

          {/* 保存 */}
          <div className="flex items-center justify-between border-t border-[var(--divider)] pt-2">
            <span className="text-[10px] text-[var(--text-tertiary)]">
              {ann?.excludeHistory?.length ? `历史记录 ${ann.excludeHistory.length} 条` : "按文件内容指纹持久保存"}
            </span>
            <Button
              kind="primary"
              className="h-7 px-2.5 text-[11px]"
              disabled={busy || !canPersist}
              onClick={() => void saveNoteAndReason()}
            >
              <Check size={12} /> 保存备注/理由
            </Button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// ============================================================
// 配方统计模式轻量「视图操作」菜单（已下线旧自定义组编辑入口）
// ============================================================

export function ReplicateGroupManageMenu({
  allBucketIds,
}: {
  allBucketIds: string[];
}) {
  const setAllBucketsExpanded = useOverviewStore((s) => s.setAllBucketsExpanded);

  return (
    <OverviewMenu wide label={copy.groupManageLabel}>
      <MenuSection title="视图展开">
        <div className={menuRow}>
          <Button
            kind="ghost"
            className="h-7 flex-1 justify-center px-2 text-[11px]"
            onClick={() => setAllBucketsExpanded(allBucketIds, true)}
          >
            <ChevronsUpDown size={13} /> 全部展开
          </Button>
          <Button
            kind="ghost"
            className="h-7 flex-1 justify-center px-2 text-[11px]"
            onClick={() => setAllBucketsExpanded(allBucketIds, false)}
          >
            <ChevronsDownUp size={13} /> 全部收起
          </Button>
        </div>
      </MenuSection>
      <div className="py-2">
        <p className="mb-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
          {copy.groupManageHubHint}
        </p>
        <Popover.Close asChild>
          <Button
            kind="secondary"
            className="h-7 w-full justify-center gap-1.5 text-[11px]"
            onClick={() => {
              const t = useOverviewStore.getState().target;
              jumpToHubInbox("ec", t ? {
                rootId: t.rootId,
                scopeKey: t.scopeKey,
                scopeName: t.scopeName,
                scopeKeys: t.scopeKeys,
                directKeys: t.directKeys,
              } : undefined);
            }}
          >
            <ExternalLink size={12} /> {copy.unlinkedBannerButton}
          </Button>
        </Popover.Close>
      </div>
    </OverviewMenu>
  );
}
