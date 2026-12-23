/** 性能总览顶栏「文件夹范围选择器」胶囊浮窗：多层树、三态勾选、混合目录直属文件与搜索。 */

import { useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FileText,
  Home,
  Loader2,
  Search,
  X,
} from "lucide-react";
import { cn } from "../../../components/cn";
import { Button } from "../../../components/controls";
import { ecOverviewFolders } from "../folderWatch";
import type { OverviewFoldersResponse, OverviewTarget } from "./model";
import { clearSavedCustomScope, saveCustomScope } from "./scopeStorage";
import {
  buildCustomOverviewTarget,
  buildScopeTree,
  computeCheckState,
  encodeScopeKey,
  expandScopeToLeaves,
  filterScopeTree,
  formatScopeDetailList,
  formatScopeLabel,
  hasExplicitMultiScope,
  reduceSelectionToScopeParams,
  toggleNodeSelection,
  type ScopeTreeNode,
} from "./scopeTree";

function TriCheckbox({
  state,
  disabled,
  label,
  onChange,
}: {
  state: "checked" | "indeterminate" | "unchecked";
  disabled?: boolean;
  label: string;
  onChange: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = state === "indeterminate";
    }
  }, [state]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      checked={state === "checked"}
      disabled={disabled}
      onChange={onChange}
      onClick={(e) => e.stopPropagation()}
      className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-[var(--accent)] disabled:cursor-not-allowed"
    />
  );
}

export function ScopePickerPopover({
  target,
  rootName,
  onApply,
  onClear,
  variant = "default",
  compact = false,
  align = "start",
  tooltipPrefix = "当前文件夹范围",
  triggerProps,
}: {
  target: OverviewTarget;
  rootName?: string;
  onApply: (nextTarget: OverviewTarget) => void;
  onClear?: () => void;
  variant?: "default" | "capsule";
  compact?: boolean;
  align?: "start" | "center" | "end";
  tooltipPrefix?: string;
  triggerProps?: Record<string, string | undefined>;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [foldersResp, setFoldersResp] = useState<OverviewFoldersResponse | null>(null);
  const [query, setQuery] = useState("");
  const [onlyWithFiles, setOnlyWithFiles] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [selectedLeaves, setSelectedLeaves] = useState<Set<string>>(() => new Set());

  const resolvedRootName = rootName || foldersResp?.rootName || "整个总文件夹";
  const isCustom = hasExplicitMultiScope(target) || Boolean(target.scopeKey);
  const encodedScope = useMemo(() => encodeScopeKey(target), [target]);
  const triggerLabel = useMemo(() => {
    if (!target.scopeKey && !isCustom) return "整个总文件夹";
    return formatScopeLabel(target, "整个总文件夹");
  }, [target, isCustom]);
  const tooltipLines = useMemo(() => formatScopeDetailList(target), [target]);

  const targetRef = useRef(target);
  targetRef.current = target;

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const snap = targetRef.current;
    setLoading(true);
    setError("");
    setQuery("");
    void ecOverviewFolders(snap.rootId)
      .then((res) => {
        if (!alive) return;
        if (!res.ok) {
          setError(res.error || "读取子文件夹列表失败");
          setFoldersResp(null);
          return;
        }
        const data = res.data;
        setFoldersResp(data);
        const initialLeaves = expandScopeToLeaves(data, {
          scopeKey: snap.scopeKey,
          scopeKeys: snap.scopeKeys,
          directKeys: snap.directKeys,
        });
        setSelectedLeaves(initialLeaves);
        // 默认展开第一层目录，便于一眼看到子批次
        const initExp = new Set<string>();
        const built = buildScopeTree(data);
        for (const root of built.roots) {
          if (root.children.length > 0) initExp.add(root.id);
        }
        setExpanded(initExp);
      })
      .catch(() => {
        if (!alive) return;
        setError("读取子文件夹列表失败");
        setFoldersResp(null);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, target.rootId, encodedScope, target.version]);

  const tree = useMemo(
    () => (foldersResp ? buildScopeTree(foldersResp) : null),
    [foldersResp],
  );
  const filtered = useMemo(
    () => (tree ? filterScopeTree(tree.roots, query, onlyWithFiles) : { nodes: [], autoExpandIds: new Set<string>() }),
    [tree, query, onlyWithFiles],
  );
  const preview = useMemo(
    () => (foldersResp ? reduceSelectionToScopeParams(foldersResp, selectedLeaves) : null),
    [foldersResp, selectedLeaves],
  );

  const visibleLeafIds = useMemo(() => {
    const out: string[] = [];
    const collect = (nodes: ScopeTreeNode[]) => {
      for (const n of nodes) {
        if (!n.children.length) out.push(...n.leafIds);
        else collect(n.children);
      }
    };
    collect(filtered.nodes);
    return out;
  }, [filtered.nodes]);

  const handleToggleExpand = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAllVisible = () => {
    if (!tree) return;
    setSelectedLeaves((prev) => {
      const next = new Set(prev);
      for (const id of visibleLeafIds) next.add(id);
      return next;
    });
  };

  const handleInvertVisible = () => {
    if (!tree) return;
    setSelectedLeaves((prev) => {
      const next = new Set(prev);
      for (const id of visibleLeafIds) {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  };

  const handleResetWholeRoot = () => {
    clearSavedCustomScope(target.rootId);
    const next = buildCustomOverviewTarget(
      { rootId: target.rootId, version: foldersResp?.version ?? target.version },
      { scopeKeys: [""], directKeys: [] },
      resolvedRootName,
    );
    setOpen(false);
    onApply(next);
  };

  const handleConfirm = () => {
    if (!foldersResp || !preview || selectedLeaves.size === 0) return;
    if (preview.isWholeRoot) {
      clearSavedCustomScope(target.rootId);
    } else {
      saveCustomScope(target.rootId, {
        scopeKeys: preview.scopeKeys,
        directKeys: preview.directKeys,
      });
    }
    const next = buildCustomOverviewTarget(
      { rootId: target.rootId, version: foldersResp.version },
      { scopeKeys: preview.scopeKeys, directKeys: preview.directKeys },
      resolvedRootName,
    );
    setOpen(false);
    onApply(next);
  };

  const renderNode = (node: ScopeTreeNode, level: number): React.ReactNode => {
    const checkState = computeCheckState(node, selectedLeaves);
    const hasKids = node.children.length > 0;
    const isExp = expanded.has(node.id) || filtered.autoExpandIds.has(node.id);
    const count = node.kind === "direct" ? node.directCounts.total : node.subtreeCounts.total;
    const isEmpty = count === 0;
    const indentPx = 8 + level * 16;

    return (
      <div key={node.id}>
        <div
          role="treeitem"
          aria-expanded={hasKids ? isExp : undefined}
          aria-selected={checkState === "checked"}
          onClick={() => {
            setSelectedLeaves((prev) => toggleNodeSelection(node, prev));
          }}
          style={{ paddingLeft: indentPx }}
          className={cn(
            "group relative flex cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] py-1 pr-2 text-[12px] transition-colors hover:bg-[var(--hover)]",
            checkState === "checked" && "bg-[color-mix(in_srgb,var(--accent)_9%,transparent)]",
            isEmpty && "text-[var(--text-tertiary)]",
          )}
        >
          {level > 0 && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute bottom-0 top-0 border-l border-[var(--divider)]"
              style={{ left: indentPx - 9 }}
            />
          )}
          {hasKids ? (
            <button
              type="button"
              aria-label={isExp ? `收起 ${node.name}` : `展开 ${node.name}`}
              onClick={(e) => {
                e.stopPropagation();
                handleToggleExpand(node.id);
              }}
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-sidebar)]"
            >
              {isExp ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
          ) : (
            <span className="h-4 w-4 shrink-0" />
          )}
          <TriCheckbox
            state={checkState}
            label={node.kind === "direct"
              ? `选择 ${node.key || "根目录"} 本层直属文件`
              : `选择 ${node.key || node.name}`}
            onChange={() => {
              setSelectedLeaves((prev) => toggleNodeSelection(node, prev));
            }}
          />
          {node.kind === "direct" ? (
            <FileText size={13} className="shrink-0 text-[var(--text-tertiary)]" />
          ) : hasKids && isExp ? (
            <FolderOpen size={13} className={cn("shrink-0", isEmpty ? "text-[var(--text-tertiary)]" : "text-[var(--accent)]")} />
          ) : (
            <Folder size={13} className={cn("shrink-0", isEmpty ? "text-[var(--text-tertiary)]" : "text-[var(--accent)]/85")} />
          )}
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              node.kind === "direct" ? "text-[11px] italic text-[var(--text-secondary)]" : "",
              isEmpty && "opacity-70",
            )}
            title={node.key || node.name}
          >
            {node.name}
          </span>
          <span
            className={cn(
              "shrink-0 tabular-nums text-[11px]",
              isEmpty ? "text-[var(--text-tertiary)] opacity-60" : "text-[var(--text-secondary)]",
            )}
          >
            {count} 份
          </span>
        </div>
        {hasKids && isExp && node.children.map((child) => renderNode(child, level + 1))}
      </div>
    );
  };

  const triggerButton = (
    <Popover.Trigger asChild>
      <button
        type="button"
        data-overview-scope-trigger="true"
        {...triggerProps}
        title={`${tooltipPrefix}：\n${tooltipLines.join("\n")}\n点击可多选子文件夹（与性能总览 / 总样品库同步）`}
        className={cn(
          variant === "capsule"
            ? "inline-flex h-full max-w-[200px] shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium transition-colors hover:bg-[var(--hover)]"
            : cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-full border font-medium transition-colors",
                compact ? "h-6 max-w-[200px] px-2 text-[11px]" : "h-7 max-w-[260px] px-2.5 text-[12px]",
                isCustom
                  ? "border-[color-mix(in_srgb,var(--accent)_42%,var(--divider))] bg-[color-mix(in_srgb,var(--accent)_10%,var(--bg-panel))] text-[var(--text-primary)]"
                  : "border-[var(--divider)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--hover)]",
              ),
          variant === "capsule" && isCustom && "text-[var(--accent)]",
        )}
      >
        <Folder size={compact ? 11 : 13} className="shrink-0 text-[var(--accent)]" />
        <span className="truncate">{triggerLabel}</span>
        <ChevronDown size={compact ? 10 : 12} className="shrink-0 text-[var(--text-secondary)]" />
      </button>
    </Popover.Trigger>
  );

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {variant === "capsule" ? (
        <div
          className={cn(
            "inline-flex h-full max-w-[236px] items-center gap-0.5 rounded-full",
            isCustom && "bg-[color-mix(in_srgb,var(--accent)_10%,transparent)]",
          )}
          data-hub-scope-chip={isCustom ? "true" : undefined}
        >
          {triggerButton}
          {isCustom && onClear && (
            <button
              type="button"
              aria-label="清除限定范围"
              title="回到整个总文件夹（同步更新性能总览与总样品库）"
              onClick={(e) => {
                e.stopPropagation();
                onClear();
              }}
              className="mr-1 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
            >
              <X size={11} />
            </button>
          )}
        </div>
      ) : (
        <div className="inline-flex shrink-0 items-center gap-0.5">
          {triggerButton}
          {isCustom && onClear && (
            <button
              type="button"
              aria-label="清除限定范围"
              title="回到整个总文件夹（同步更新性能总览与总样品库）"
              onClick={(e) => {
                e.stopPropagation();
                onClear();
              }}
              className={cn(
                "inline-flex shrink-0 items-center justify-center rounded-full border border-[var(--divider)] bg-[var(--bg-panel)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--text-primary)]",
                compact ? "h-5 w-5" : "h-6 w-6",
              )}
            >
              <X size={11} />
            </button>
          )}
        </div>
      )}
      <Popover.Portal>
        <Popover.Content
          align={align}
          sideOffset={6}
          collisionPadding={10}
          data-overview-scope-popover="true"
          className="z-50 flex w-[410px] max-w-[calc(100vw-20px)] flex-col overflow-hidden rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-elevated)] text-[12px] text-[var(--text-primary)] shadow-[var(--shadow-dialog)] backdrop-blur-2xl"
          style={{ maxHeight: "min(540px, 75vh)" }}
        >
          {/* 搜索栏 */}
          <div className="shrink-0 border-b border-[var(--divider)] p-2.5">
            <div className="relative flex items-center">
              <Search size={13} className="pointer-events-none absolute left-2.5 text-[var(--text-tertiary)]" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索子文件夹名称或路径…"
                aria-label="搜索子文件夹"
                className="cex-input h-7 w-full pl-7 pr-7 text-[12px]"
              />
              {query && (
                <button
                  type="button"
                  aria-label="清空搜索"
                  onClick={() => setQuery("")}
                  className="absolute right-2 rounded p-0.5 text-[var(--text-tertiary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
                >
                  <X size={12} />
                </button>
              )}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
              <button
                type="button"
                disabled={loading || !visibleLeafIds.length}
                onClick={handleSelectAllVisible}
                className="rounded px-1.5 py-0.5 text-[var(--accent)] hover:bg-[var(--selected)] disabled:opacity-40"
              >
                全选
              </button>
              <button
                type="button"
                disabled={loading || !visibleLeafIds.length}
                onClick={handleInvertVisible}
                className="rounded px-1.5 py-0.5 text-[var(--accent)] hover:bg-[var(--selected)] disabled:opacity-40"
              >
                反选
              </button>
              <label className="ml-1 inline-flex cursor-pointer items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  checked={onlyWithFiles}
                  onChange={(e) => setOnlyWithFiles(e.target.checked)}
                  className="h-3 w-3 accent-[var(--accent)]"
                />
                <span>仅看有文件</span>
              </label>
              <button
                type="button"
                onClick={handleResetWholeRoot}
                className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
                title="清除自定义勾选，回到整个总文件夹"
              >
                <Home size={11} />
                <span>回到整个总文件夹</span>
              </button>
            </div>
          </div>

          {/* 树列表 */}
          <div role="tree" aria-label="子文件夹范围" className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5">
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-[var(--text-secondary)]">
                <Loader2 size={14} className="animate-spin text-[var(--accent)]" />
                <span>正在读取子文件夹列表…</span>
              </div>
            ) : error ? (
              <div className="px-3 py-8 text-center text-[var(--danger)]">{error}</div>
            ) : !filtered.nodes.length ? (
              <div className="px-3 py-8 text-center text-[var(--text-tertiary)]">
                {query ? "没有匹配的子文件夹" : onlyWithFiles ? "没有包含有效数据的文件夹" : "当前总文件夹下没有子文件夹"}
              </div>
            ) : (
              filtered.nodes.map((node) => renderNode(node, 0))
            )}
          </div>

          {/* 底部确认栏 */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--divider)] bg-[var(--bg-sidebar)]/60 px-3 py-2">
            <div className="min-w-0 truncate text-[11px] text-[var(--text-secondary)] tabular-nums">
              {selectedLeaves.size === 0 ? (
                <span className="text-[var(--warning)]">请至少选 1 个文件夹</span>
              ) : preview?.isWholeRoot ? (
                <span>已选整个总文件夹 · 共 {foldersResp?.totalCounts.total ?? 0} 份文件</span>
              ) : (
                <span>
                  已选 {preview?.selectedNodeCount ?? 0} 项 · 共 {preview?.totalFiles ?? 0} 份文件
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button kind="ghost" className="h-7 px-2.5 text-[11px]" onClick={() => setOpen(false)}>
                取消
              </Button>
              <Button
                kind="primary"
                className="h-7 px-3 text-[11px]"
                disabled={loading || !foldersResp || selectedLeaves.size === 0}
                onClick={handleConfirm}
              >
                应用范围
              </Button>
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
