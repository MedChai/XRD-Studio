/** 左侧 Library(§17/§18):Sample 条目卡片式,选中淡蓝不亮白。
 *
 * 每一层(项目 / 样品 / 数据集)都有 hover 才出现的「⋯」菜单,提供重命名与
 * 移到回收站。菜单用 Radix Popover,与顶栏 ProjectSwitcher 同一范式。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as Popover from "@radix-ui/react-popover";
import * as Dialog from "@radix-ui/react-dialog";
import {
  Boxes, ChevronDown, ChevronRight, FlaskConical, FolderPlus,
  Layers, MoreHorizontal, Plus, Trash2, X,
} from "lucide-react";
import {
  useProjectStore,
  useSelectionStore,
  useAnalysisStore,
  useUiStore,
} from "../stores";
import type { DatasetNode, ProjectNode, TrashKind } from "../types/engine";
import { CapsuleButton, CapsuleDivider, CapsuleIsland } from "./CapsuleIsland";
import { cn } from "./cn";
import { FloatingCapsuleDock } from "./FloatingCapsuleDock";
import { RowMenuItems } from "../features/library/TrashDialog";
import { EcFolderSidebar } from "../features/echem/EcFolderSidebar";
import { openXrdCompareWithSelection } from "../features/echem/open";
import { XrdHubTagsPopover, XrdQuickAssignPopover } from "../features/hub/XrdQuickAssignPopover";
import { useHubStore } from "../features/hub/store";
import {
  useRowContextMenu,
  type RowContextOpen,
} from "./RowContextMenu";
import { Button } from "./controls";
import { engineCommand } from "../services/engine";
import { t } from "../i18n";

export const XRD_SIDEBAR_NARROW_WIDTH = 210;

/** 侧栏拖窄到 < 210px 时将多选胶囊岛折叠为「N 条 · 操作 ▾ · ×」，避免挤压换行。 */
export function isNarrowXrdSidebar(widthPx: number | null | undefined): boolean {
  return widthPx != null && widthPx > 0 && widthPx < XRD_SIDEBAR_NARROW_WIDTH;
}

/** 将已选谱图 ID 与当前可见顺序核对：剔除被搜索或折叠隐藏的 ID，并去重保序。 */
export function reconcileVisibleSelection(
  selectedIds: readonly number[],
  visibleOrder: readonly number[],
): number[] {
  const visible = new Set(visibleOrder);
  const next: number[] = [];
  const seen = new Set<number>();
  for (const id of selectedIds) {
    if (!visible.has(id) || seen.has(id)) continue;
    seen.add(id);
    next.push(id);
  }
  return next;
}

/** 仅当可见已选谱图数 ≥ 2 时显示侧栏多选浮空胶囊岛。 */
export function shouldShowXrdMultiDock(visibleSelectedCount: number): boolean {
  return visibleSelectedCount >= 2;
}

export function LibrarySidebar() {
  const activeWorkspace = useSelectionStore((s) => s.activeWorkspace);
  const ecActive = activeWorkspace === "ec";
  return (
    <aside className="blur-surface flex h-full min-h-0 flex-col bg-[var(--bg-sidebar)]">
      <SampleLibrarySidebar active={!ecActive} />
      <EcFolderSidebar active={ecActive} />
    </aside>
  );
}

function SampleLibrarySidebar({ active }: { active: boolean }) {
  const samples = useProjectStore((s) => s.samples);
  const projects = useProjectStore((s) => s.projects);
  const datasetId = useSelectionStore((s) => s.datasetId);
  const selectDataset = useSelectionStore((s) => s.selectDataset);
  const loadDataset = useAnalysisStore((s) => s.loadDataset);
  const setImportOpen = useUiStore((s) => s.setImportOpen);
  const setTrashOpen = useUiStore((s) => s.setTrashOpen);
  const trashCount = useProjectStore((s) => s.trash.length);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [collapsedProjects, setCollapsedProjects] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState("");
  const [createSampleOpen, setCreateSampleOpen] = useState(false);
  const [selectedDsIds, setSelectedDsIds] = useState<number[]>([]);
  const [anchorDsId, setAnchorDsId] = useState<number | null>(null);
  const [batchAssignTarget, setBatchAssignTarget] = useState<{ title: string; datasetIds: number[] } | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState<number>(260);
  const [xrdDockHeight, setXrdDockHeight] = useState<number>(0);
  const [compareBusy, setCompareBusy] = useState(false);
  const [compareConfirm, setCompareConfirm] = useState<{
    datasetIds: number[];
    existingCount: number;
  } | null>(null);
  const [narrowMenuOpen, setNarrowMenuOpen] = useState(false);
  const listPaneRef = useRef<HTMLDivElement>(null);
  const { state: ctxMenu, open: openRowMenu, close: closeRowMenu } =
    useRowContextMenu();
  useEffect(() => {
    if (!active) closeRowMenu();
  }, [active, closeRowMenu]);

  useEffect(() => {
    const el = listPaneRef.current;
    if (!el) return;
    const read = (entry?: ResizeObserverEntry) => {
      const w = entry?.contentRect?.width ?? el.getBoundingClientRect().width;
      if (w > 0) setSidebarWidth(Math.round(w));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => read(entries[0]));
    observer.observe(el);
    return () => observer.disconnect();
  }, [active]);

  const byProject = useMemo(
    () => projects.map((p) => ({
      project: p,
      samples: samples.filter(
        (s) =>
          s.project_id === p.id
          && (query === "" || s.name.toLowerCase().includes(query.toLowerCase())),
      ),
    })),
    [projects, samples, query],
  );

  // 当前展开且未被搜索/折叠隐藏的谱图顺序，供 Shift 连选与多选可见性核对
  const visibleDatasetOrder = useMemo(() => {
    const out: number[] = [];
    for (const { project, samples: ss } of byProject) {
      if (collapsedProjects.has(project.id)) continue;
      for (const s of ss) {
        if (!expanded.has(s.id)) continue;
        for (const b of s.batches ?? []) {
          for (const d of b.datasets) out.push(d.id);
        }
        for (const d of s.datasets) {
          if (d.batch_id == null) out.push(d.id);
        }
      }
    }
    return out;
  }, [byProject, expanded, collapsedProjects]);

  const visibleSelectedDsIds = useMemo(
    () => reconcileVisibleSelection(selectedDsIds, visibleDatasetOrder),
    [selectedDsIds, visibleDatasetOrder],
  );

  useEffect(() => {
    if (visibleSelectedDsIds.length !== selectedDsIds.length) {
      setSelectedDsIds(visibleSelectedDsIds);
    }
  }, [visibleSelectedDsIds, selectedDsIds]);

  const visibleSelectedKey = visibleSelectedDsIds.join(",");
  useEffect(() => {
    setCompareConfirm(null);
    if (visibleSelectedDsIds.length < 2) setNarrowMenuOpen(false);
  }, [visibleSelectedKey, visibleSelectedDsIds.length]);

  const selectedDsSet = useMemo(() => new Set(visibleSelectedDsIds), [visibleSelectedDsIds]);
  const showMultiDock = shouldShowXrdMultiDock(visibleSelectedDsIds.length);
  const narrowSidebar = isNarrowXrdSidebar(sidebarWidth);

  async function handleOpenXrdCompare(mode?: "replace" | "append") {
    const targetIds = mode && compareConfirm ? compareConfirm.datasetIds : visibleSelectedDsIds;
    if (targetIds.length < 2 && !mode) return;
    setCompareBusy(true);
    setNarrowMenuOpen(false);
    try {
      const res = await openXrdCompareWithSelection(targetIds, mode);
      if (res.status === "needs_confirm") {
        setCompareConfirm({ datasetIds: [...res.requestedIds], existingCount: res.existingCount });
        return;
      }
      if (res.status === "overflow") {
        useUiStore.getState().showToast("error", res.message);
        return;
      }
      if (res.status === "ok") {
        setCompareConfirm(null);
        setSelectedDsIds([]);
      }
    } finally {
      setCompareBusy(false);
    }
  }

  function handleDatasetClick(
    sampleId: number,
    dsId: number,
    e: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean },
  ) {
    if (e.shiftKey) {
      const startIdx = anchorDsId != null ? visibleDatasetOrder.indexOf(anchorDsId) : -1;
      const endIdx = visibleDatasetOrder.indexOf(dsId);
      if (startIdx >= 0 && endIdx >= 0) {
        const range = visibleDatasetOrder.slice(Math.min(startIdx, endIdx), Math.max(startIdx, endIdx) + 1);
        setSelectedDsIds(range);
        return;
      }
      setSelectedDsIds([dsId]);
      setAnchorDsId(dsId);
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      setSelectedDsIds((prev) => (prev.includes(dsId) ? prev.filter((id) => id !== dsId) : [...prev, dsId]));
      setAnchorDsId(dsId);
      return;
    }
    setSelectedDsIds([]);
    setAnchorDsId(dsId);
    selectDataset(sampleId, dsId);
    void loadDataset(dsId);
  }

  // 右键菜单对应的实验/批次所包含的谱图 ID
  const ctxGroupDatasetIds = useMemo(() => {
    if (!ctxMenu) return [];
    if (ctxMenu.table === "samples") {
      const s = samples.find((item) => item.id === ctxMenu.id);
      return s ? s.datasets.map((d) => d.id) : [];
    }
    if (ctxMenu.table === "batches") {
      for (const s of samples) {
        const b = (s.batches ?? []).find((item) => item.id === ctxMenu.id);
        if (b) return b.datasets.map((d) => d.id);
      }
    }
    return [];
  }, [ctxMenu, samples]);

  return (
    <div className={cn("min-h-0 flex-1 flex-col", active ? "flex" : "hidden")}>
      <div className="px-3 pb-2 pt-2.5">
        <div className="flex items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 py-1">
          <span className="text-[12px] text-[var(--text-tertiary)]">⌕</span>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.library.search}
            className="w-full bg-transparent text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
          />
        </div>
      </div>

      <div ref={listPaneRef} className="relative min-h-0 flex-1">
        <div
          className="h-full overflow-y-auto pb-3"
          style={showMultiDock ? { paddingBottom: Math.max(64, xrdDockHeight + 20) } : undefined}
        >
          {byProject.map(({ project, samples: ss }) => (
            <ProjectGroup
              key={project.id}
              project={project}
              samples={ss}
              open={!collapsedProjects.has(project.id)}
              onToggleOpen={() =>
                setCollapsedProjects((prev) => {
                  const next = new Set(prev);
                  next.has(project.id) ? next.delete(project.id) : next.add(project.id);
                  return next;
                })
              }
              expanded={expanded}
              toggle={(id) =>
                setExpanded((prev) => {
                  const next = new Set(prev);
                  next.has(id) ? next.delete(id) : next.add(id);
                  return next;
                })
              }
              selectedDatasetId={datasetId}
              selectedDsSet={selectedDsSet}
              onRowContext={openRowMenu}
              onSelect={handleDatasetClick}
              onBatchAssignGroup={(label, ids) => setBatchAssignTarget({ title: label, datasetIds: ids })}
            />
          ))}
          {samples.length === 0 && projects.length === 0 && (
            <div className="px-4 py-6 text-[12px] text-[var(--text-tertiary)]">
              {t.library.empty}
            </div>
          )}
          {samples.length === 0 && projects.length > 0 && (
            <div className="flex flex-col gap-2 px-4 py-6 text-[12px] text-[var(--text-tertiary)]">
              <span>{t.library.noExperiments}</span>
              <button
                className="tr self-start rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--hover)]"
                onClick={() => setCreateSampleOpen(true)}
              >
                {t.library.createFirst}
              </button>
            </div>
          )}
        </div>

        <FloatingCapsuleDock
          position="bottom"
          align="center"
          offsetPx={12}
          zIndex={30}
          open={showMultiDock}
          safeInsetClassName="px-2"
          onMeasureHeight={setXrdDockHeight}
        >
          {compareConfirm ? (
            <div
              data-xrd-compare-confirm="true"
              role="dialog"
              aria-label="确认加入叠加对比方式"
              className="capsule-glass-dark capsule-transition flex max-w-[calc(100vw-24px)] flex-col gap-1.5 rounded-[var(--radius-panel)] px-2.5 py-2 text-[11.5px]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-white/95">
                  对比组已有 {compareConfirm.existingCount} 条
                </span>
                <button
                  type="button"
                  aria-label="取消"
                  onClick={() => setCompareConfirm(null)}
                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-white/70 hover:bg-white/15 hover:text-white"
                >
                  <X size={11} />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <CapsuleButton
                  tone="dark"
                  size="sm"
                  disabled={compareBusy}
                  onClick={() => void handleOpenXrdCompare("append")}
                  className="h-6 px-2 text-[11px]"
                >
                  {narrowSidebar ? "追加" : "追加到现有对比"}
                </CapsuleButton>
                <CapsuleButton
                  tone="dark"
                  size="sm"
                  primary
                  disabled={compareBusy}
                  onClick={() => void handleOpenXrdCompare("replace")}
                  className="h-6 px-2 text-[11px]"
                >
                  {narrowSidebar ? `替换(${compareConfirm.datasetIds.length})` : `替换为所选 ${compareConfirm.datasetIds.length} 条`}
                </CapsuleButton>
              </div>
            </div>
          ) : narrowSidebar ? (
            <CapsuleIsland
              tone="dark"
              size="sm"
              data-xrd-multi-bar="true"
              data-xrd-multi-dock="true"
              data-xrd-multi-narrow="true"
              className="px-1.5 py-0.5"
            >
              <span className="shrink-0 pl-1 text-[11.5px] font-medium tabular-nums text-white/95">
                {visibleSelectedDsIds.length} 条
              </span>
              <CapsuleDivider tone="dark" className="h-3.5" />
              <Popover.Root open={narrowMenuOpen} onOpenChange={setNarrowMenuOpen}>
                <Popover.Trigger asChild>
                  <CapsuleButton tone="dark" size="sm" primary className="h-6 gap-0.5 px-2 text-[11px]">
                    操作
                    <ChevronDown size={11} />
                  </CapsuleButton>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    side="top"
                    align="center"
                    sideOffset={8}
                    avoidCollisions
                    collisionPadding={8}
                    className="capsule-popover z-50 w-44 p-1 text-[12px] text-[var(--text-primary)]"
                  >
                    <button
                      type="button"
                      disabled={compareBusy}
                      onClick={() => void handleOpenXrdCompare()}
                      className="flex w-full items-center gap-1.5 rounded-[var(--radius-control)] px-2.5 py-1.5 text-left hover:bg-[var(--hover)] disabled:opacity-45"
                    >
                      <Layers size={13} className="shrink-0 text-[var(--accent)]" />
                      <span>进入叠加对比</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const ids = [...visibleSelectedDsIds];
                        setNarrowMenuOpen(false);
                        setBatchAssignTarget({
                          title: `批量归入 ${ids.length} 条谱图到总样品库`,
                          datasetIds: ids,
                        });
                      }}
                      className="flex w-full items-center gap-1.5 rounded-[var(--radius-control)] px-2.5 py-1.5 text-left hover:bg-[var(--hover)]"
                    >
                      <FolderPlus size={13} className="shrink-0 text-[var(--accent)]" />
                      <span>归入总样品库</span>
                    </button>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
              <CapsuleButton
                tone="dark"
                size="sm"
                circle
                aria-label="清除多选"
                title="清除多选"
                onClick={() => setSelectedDsIds([])}
                className="h-6 w-6"
              >
                <X size={11} />
              </CapsuleButton>
            </CapsuleIsland>
          ) : (
            <CapsuleIsland
              tone="dark"
              size="sm"
              data-xrd-multi-bar="true"
              data-xrd-multi-dock="true"
              className="gap-1 px-2 py-0.5"
            >
              <span className="shrink-0 pl-0.5 text-[11.5px] font-medium tabular-nums text-white/95">
                {visibleSelectedDsIds.length} 条
              </span>
              <CapsuleDivider tone="dark" className="h-3.5" />
              <CapsuleButton
                tone="dark"
                size="sm"
                primary
                disabled={compareBusy}
                onClick={() => void handleOpenXrdCompare()}
                title="仅将勾选的谱图传入叠加对比"
                className="h-6 px-2 text-[11px]"
              >
                <Layers size={11} /> 对比
              </CapsuleButton>
              <XrdQuickAssignPopover
                datasetIds={visibleSelectedDsIds}
                align="start"
                onAssigned={() => setSelectedDsIds([])}
                trigger={
                  <CapsuleButton tone="dark" size="sm" className="h-6 px-2 text-[11px]">
                    <FolderPlus size={11} /> 归入
                  </CapsuleButton>
                }
              />
              <CapsuleButton
                tone="dark"
                size="sm"
                circle
                aria-label="清除多选"
                title="清除多选"
                onClick={() => setSelectedDsIds([])}
                className="h-6 w-6"
              >
                <X size={11} />
              </CapsuleButton>
            </CapsuleIsland>
          )}
        </FloatingCapsuleDock>
      </div>

      {batchAssignTarget && (
        <div className="fixed bottom-10 left-4 z-50">
          <XrdQuickAssignPopover
            open
            datasetIds={batchAssignTarget.datasetIds}
            title={batchAssignTarget.title}
            align="start"
            onOpenChange={(next) => { if (!next) setBatchAssignTarget(null); }}
            onAssigned={() => setBatchAssignTarget(null)}
          />
        </div>
      )}

      <div className="flex flex-col border-t border-[var(--divider)]">
        <button
          className="tr flex items-center gap-1.5 px-4 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
          onClick={() => useUiStore.getState().setNewProjectOpen(true)}
        >
          <Plus size={13} /> {t.library.newProject}
        </button>
        <button
          className="tr flex items-center gap-1.5 px-4 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
          onClick={() => setImportOpen(true)}
        >
          <Plus size={13} /> {t.library.importNewSample}
        </button>
        <button
          className="tr flex items-center gap-1.5 px-4 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
          onClick={() => setCreateSampleOpen(true)}
        >
          <FlaskConical size={13} /> {t.library.newExperiment}
        </button>
        <button
          className="tr flex items-center gap-1.5 px-4 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
          onClick={() => setTrashOpen(true)}
        >
          <Trash2 size={13} /> {t.library.trash}
          {trashCount > 0 && (
            <span className="tabular rounded-full bg-[var(--selected)] px-1.5 text-[11px] text-[var(--accent)]">
              {trashCount}
            </span>
          )}
        </button>
      </div>
      <NewExperimentDialog open={createSampleOpen} onOpenChange={setCreateSampleOpen} />
      {ctxMenu &&
        createPortal(
          <div
            data-row-menu
            className="fixed z-50 w-44 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-1 shadow-[var(--shadow-dialog)] backdrop-blur-2xl"
            style={{ left: ctxMenu.x, top: ctxMenu.y }}
          >
            <RowMenuItems
              table={ctxMenu.table}
              id={ctxMenu.id}
              name={ctxMenu.name}
              onClose={closeRowMenu}
            />
            {ctxGroupDatasetIds.length > 0 && (
              <div className="mt-1 border-t border-[var(--divider)] pt-1">
                <button
                  type="button"
                  onClick={() => {
                    const label = `将「${ctxMenu.name}」的 ${ctxGroupDatasetIds.length} 条谱图归入总样品库`;
                    const ids = [...ctxGroupDatasetIds];
                    closeRowMenu();
                    setBatchAssignTarget({ title: label, datasetIds: ids });
                  }}
                  className="tr flex w-full items-center gap-1.5 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-[12px] font-medium text-[var(--accent)] hover:bg-[var(--hover)]"
                >
                  <FolderPlus size={13} className="shrink-0" />
                  <span className="truncate">
                    将本组 {ctxGroupDatasetIds.length} 条谱图归入总样品库…
                  </span>
                </button>
              </div>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}

/** 新建实验。侧栏此前没有这个入口 —— 样品只能作为导入的副作用产生,
 *  于是"先建好实验再往里导数据"做不到,导完发现归错组也只能删掉重来。 */
function NewExperimentDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const showToast = useUiStore((s) => s.showToast);
  const projects = useProjectStore((s) => s.projects);
  const currentProjectId = useProjectStore((s) => s.currentProjectId);
  const load = useProjectStore((s) => s.load);
  const [name, setName] = useState("");
  const [projectId, setProjectId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const project = projectId ?? currentProjectId ?? projects[0]?.id ?? null;

  async function submit() {
    if (!name.trim() || project == null) return;
    setBusy(true);
    const r = await engineCommand<{ sampleId: number }>("samples.create", {
      project_id: project,
      name: name.trim(),
    });
    setBusy(false);
    if (!r.ok) {
      showToast("error", r.error);
      return;
    }
    showToast("success", t.library.experimentCreated);
    setName("");
    onOpenChange(false);
    void load();
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/25 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[380px] -translate-x-1/2 -translate-y-1/2 rounded-[var(--radius-dialog)] bg-[var(--bg-panel)] p-5 shadow-[var(--shadow-dialog)]">
          <Dialog.Title className="text-[17px] font-semibold">
            {t.library.newExperiment}
          </Dialog.Title>
          {projects.length === 0 ? (
            <div className="mt-4 text-[12px] text-[var(--text-tertiary)]">
              {t.library.empty}
            </div>
          ) : (
            <div className="mt-4 flex flex-col gap-3">
              <label className="flex items-center justify-between text-[13px] text-[var(--text-secondary)]">
                {t.import.projectLabel}
                <select
                  value={project ?? ""}
                  onChange={(e) => setProjectId(Number(e.target.value))}
                  className="w-52 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 py-1 text-[12px]"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center justify-between text-[13px] text-[var(--text-secondary)]">
                {t.library.newExperimentName}
                <input
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void submit();
                  }}
                  placeholder={t.library.newExperimentPlaceholder}
                  className="w-52 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 py-1 text-[12px] focus:border-[var(--accent)] focus:outline-none"
                />
              </label>
              <div className="mt-1 flex justify-end gap-2">
                <Button onClick={() => onOpenChange(false)}>{t.import.cancel}</Button>
                <Button kind="primary" onClick={() => void submit()} disabled={busy || !name.trim()}>
                  {t.import.import}
                </Button>
              </div>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** 一行的「⋯」菜单。Radix Popover,trigger 只在 hover / 聚焦时显形。 */
function RowMenu({
  table,
  id,
  name,
  className,
}: {
  table: TrashKind;
  id: number;
  name: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          className={cn(
            "tr flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-tertiary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]",
            !open && "opacity-0 group-hover:opacity-100 focus:opacity-100",
            className,
          )}
          title={t.library.more}
          onClick={(e) => e.stopPropagation()}
        >
          <MoreHorizontal size={13} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          className="z-50 w-36 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-1 shadow-[var(--shadow-dialog)] backdrop-blur-2xl"
        >
          <RowMenuItems
            table={table}
            id={id}
            name={name}
            onClose={() => setOpen(false)}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ProjectGroup({
  project,
  samples,
  open,
  onToggleOpen,
  expanded,
  toggle,
  selectedDatasetId,
  selectedDsSet,
  onSelect,
  onRowContext,
  onBatchAssignGroup,
}: {
  project: ProjectNode;
  samples: ReturnType<typeof useProjectStore.getState>["samples"];
  open: boolean;
  onToggleOpen: () => void;
  expanded: Set<number>;
  toggle: (id: number) => void;
  selectedDatasetId: number | null;
  selectedDsSet: ReadonlySet<number>;
  onSelect: (sampleId: number, datasetId: number, e: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }) => void;
  /** 行右键 → 光标处的上下文菜单(文件行带"在资源管理器中显示") */
  onRowContext: RowContextOpen;
  onBatchAssignGroup: (label: string, datasetIds: number[]) => void;
}) {
  return (
    <div className="mb-1">
      <div
        className="group flex items-center gap-1 px-3 py-1"
        onContextMenu={(e) =>
          onRowContext(e, { table: "projects", id: project.id, name: project.name })
        }
      >
        <button
          className="tr flex min-w-0 flex-1 items-center gap-1 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          onClick={onToggleOpen}
        >
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <span className="truncate">{project.name}</span>
        </button>
        <RowMenu table="projects" id={project.id} name={project.name} />
      </div>
      {open &&
        samples.map((s) => {
          const isOpen = expanded.has(s.id);
          const hasSelected = s.datasets.some((d) => d.id === selectedDatasetId);
          return (
            <div key={s.id}>
              <div
                className={cn(
                  "tr group mx-2 my-0.5 flex w-[calc(100%-16px)] items-center gap-1.5 rounded-[var(--radius-card)] px-2 py-1.5",
                  hasSelected ? "bg-[var(--selected)]" : "hover:bg-[var(--hover)]",
                )}
                onContextMenu={(e) =>
                  onRowContext(e, { table: "samples", id: s.id, name: s.name })
                }
              >
                <button
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  onClick={() => toggle(s.id)}
                >
                  <span
                    className={cn(
                      "h-2 w-2 shrink-0 rounded-full",
                      hasSelected ? "bg-[var(--accent)]" : "bg-[var(--text-tertiary)]",
                    )}
                  />
                  <span className="flex-1 truncate text-[13px] text-[var(--text-primary)]">
                    {s.name}
                  </span>
                  <span className="tabular text-[11px] text-[var(--text-tertiary)]"
                    title={"XRD " + s.dataset_count}>
                    {s.dataset_count}
                  </span>
                </button>
                {s.datasets.length > 0 && (
                  <button
                    type="button"
                    title={`将本组 ${s.datasets.length} 条谱图归入总样品库…`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onBatchAssignGroup(
                        `将「${s.name}」的 ${s.datasets.length} 条谱图归入总样品库`,
                        s.datasets.map((d) => d.id),
                      );
                    }}
                    className="tr flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-tertiary)] opacity-0 hover:bg-[var(--hover)] hover:text-[var(--accent)] group-hover:opacity-100 focus:opacity-100"
                  >
                    <FolderPlus size={12} />
                  </button>
                )}
                <RowMenu table="samples" id={s.id} name={s.name} />
              </div>
              {/* 批次:同样品多批送样时才有。没有批次的数据集直接挂在
                  实验下 —— 不强迫用户维护一个他不需要的层级。 */}
              {isOpen &&
                (s.batches ?? []).map((b) => (
                  <div key={`b${b.id}`}>
                    <div
                      className="tr group mx-2 my-0.5 flex w-[calc(100%-16px)] items-center gap-1.5 rounded-[var(--radius-card)] px-2 py-1 pl-6 hover:bg-[var(--hover)]"
                      onContextMenu={(e) =>
                        onRowContext(e, { table: "batches", id: b.id, name: b.name })
                      }
                    >
                      <Boxes size={11} className="shrink-0 text-[var(--text-tertiary)]" />
                      <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--text-secondary)]">
                        {b.name}
                      </span>
                      <span className="tabular text-[11px] text-[var(--text-tertiary)]">
                        {b.datasets.length}
                      </span>
                      {b.datasets.length > 0 && (
                        <button
                          type="button"
                          title={`将本批 ${b.datasets.length} 条谱图归入总样品库…`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onBatchAssignGroup(
                              `将「${b.name}」的 ${b.datasets.length} 条谱图归入总样品库`,
                              b.datasets.map((d) => d.id),
                            );
                          }}
                          className="tr flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-tertiary)] opacity-0 hover:bg-[var(--hover)] hover:text-[var(--accent)] group-hover:opacity-100 focus:opacity-100"
                        >
                          <FolderPlus size={12} />
                        </button>
                      )}
                      <RowMenu table="batches" id={b.id} name={b.name} />
                    </div>
                    {b.datasets.map((d: DatasetNode) => {
                      const inMulti = selectedDsSet.has(d.id);
                      return (
                        <div
                          key={`bd${d.id}`}
                          className={cn(
                            "tr group mx-2 my-0.5 flex w-[calc(100%-16px)] items-center gap-1 rounded-[var(--radius-card)] px-2 py-1 pl-10",
                            inMulti ? "bg-[color-mix(in_srgb,var(--accent)_14%,transparent)]" : "hover:bg-[var(--hover)]",
                          )}
                          onContextMenu={(e) =>
                            onRowContext(e, { table: "datasets", id: d.id, name: d.name })
                          }
                        >
                          <button
                            className={cn(
                              "min-w-0 flex-1 truncate py-1 pr-1 text-left text-[12px]",
                              d.id === selectedDatasetId || inMulti
                                ? "text-[var(--accent)] font-medium"
                                : "text-[var(--text-secondary)]",
                            )}
                            onClick={(e) => onSelect(s.id, d.id, e)}
                          >
                            {d.name}
                          </button>
                          <XrdHubTagPill datasetId={d.id} />
                          <XrdQuickAssignPopover datasetId={d.id} />
                          <RowMenu table="datasets" id={d.id} name={d.name} />
                        </div>
                      );
                    })}
                  </div>
                ))}

              {isOpen &&
                s.datasets
                  .filter((d: DatasetNode) => d.batch_id == null)
                  .map((d: DatasetNode) => {
                    const inMulti = selectedDsSet.has(d.id);
                    return (
                      <div
                        key={d.id}
                        className={cn(
                          "tr group flex w-full items-center gap-1 pl-8 pr-2",
                          inMulti
                            ? "bg-[color-mix(in_srgb,var(--accent)_14%,transparent)]"
                            : d.id === selectedDatasetId
                              ? "bg-[var(--selected)]"
                              : "hover:bg-[var(--hover)]",
                        )}
                        onContextMenu={(e) =>
                          onRowContext(e, { table: "datasets", id: d.id, name: d.name })
                        }
                      >
                        <button
                          className={cn(
                            "min-w-0 flex-1 truncate py-1 pr-1 text-left text-[12px]",
                            d.id === selectedDatasetId || inMulti
                              ? "text-[var(--accent)] font-medium"
                              : "text-[var(--text-secondary)]",
                          )}
                          onClick={(e) => onSelect(s.id, d.id, e)}
                        >
                          {d.name}
                        </button>
                        <XrdHubTagPill datasetId={d.id} />
                        <XrdQuickAssignPopover datasetId={d.id} />
                        <RowMenu table="datasets" id={d.id} name={d.name} />
                      </div>
                    );
                  })}
            </div>
          );
        })}
    </div>
  );
}

/** 轻量总样品库归属 pill：单归属直跳样品档案，多归属 (+N) 弹出完整可点击列表。 */
function XrdHubTagPill({ datasetId }: { datasetId: number }) {
  const tags = useHubStore((s) => s.xrdTagsByDatasetId[datasetId]);
  if (!tags || tags.length === 0) return null;
  return <XrdHubTagsPopover tags={tags} />;
}
