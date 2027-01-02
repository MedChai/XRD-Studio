/** 左侧栏「工作集」面板：统一管理已打开的蓝电 CEX 与辰华 CV/EIS 文件、
 *  共享对比集白名单勾选、稳定配色绑定与图例简称内联编辑。 */

import { useEffect, useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  FolderOpen, Pencil, RotateCcw, Search, Table2, X,
} from "lucide-react";
import { cn } from "../../components/cn";
import { Button } from "../../components/controls";
import { t } from "../../i18n";
import { useSelectionStore } from "../../stores";
import { openHubOverview } from "../hub/performance/openHubOverview";
import { useHubStore } from "../hub/store";
import { CexMassDialog } from "./cex/CexDialogs";
import { needsSelectAllConfirm } from "./cex/comparisonState";
import type { CexDocument } from "./cex/model";
import { getCategoricalPalette, sampleCategoricalStyle } from "./cex/palettes";
import { useCexSession } from "./cex/session";
import { suggestShortSampleName } from "./cex/vqMetrics";
import { useEcWorkspaceStore } from "./cex/workspaceStore";
import { useChiSession } from "./chi/session";
import { chooseEcFiles } from "./open";
import { samePath } from "./tabs";

export function EcWorksetList() {
  const cexDocs = useCexSession((s) => s.documents);
  const cexActive = useCexSession((s) => s.active);
  const selectCex = useCexSession((s) => s.select);
  const closeCex = useCexSession((s) => s.close);

  const chiDocs = useChiSession((s) => s.documents);
  const chiActive = useChiSession((s) => s.active);
  const selectChi = useChiSession((s) => s.select);
  const closeChi = useChiSession((s) => s.close);

  const ecDocKind = useSelectionStore((s) => s.ecDocKind);
  const hubSamples = useHubStore((s) => s.samples);
  const hubEcLinks = useHubStore((s) => s.ecLinks);

  const checkedIds = useEcWorkspaceStore((s) => s.checkedIds);
  const chiCheckedIds = useEcWorkspaceStore((s) => s.chiCheckedIds);
  const aliases = useEcWorkspaceStore((s) => s.aliases);
  const colorOverrides = useEcWorkspaceStore((s) => s.colorOverrides);
  const catPalette = useEcWorkspaceStore((s) => s.plotStyle.categoricalPalette);
  const renameTargetId = useEcWorkspaceStore((s) => s.renameTargetId);

  const toggleCheckedId = useEcWorkspaceStore((s) => s.toggleCheckedId);
  const setCheckedIds = useEcWorkspaceStore((s) => s.setCheckedIds);
  const checkOnlyId = useEcWorkspaceStore((s) => s.checkOnlyId);
  const clearCheckedIds = useEcWorkspaceStore((s) => s.clearCheckedIds);
  const toggleChiCheckedId = useEcWorkspaceStore((s) => s.toggleChiCheckedId);
  const setAlias = useEcWorkspaceStore((s) => s.setAlias);
  const setColorOverride = useEcWorkspaceStore((s) => s.setColorOverride);
  const setRenameTargetId = useEcWorkspaceStore((s) => s.setRenameTargetId);
  const setSidebarTab = useEcWorkspaceStore((s) => s.setSidebarTab);

  const [query, setQuery] = useState("");
  const [confirmAll, setConfirmAll] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [massDoc, setMassDoc] = useState<CexDocument | null>(null);

  const checkedSet = useMemo(() => new Set(checkedIds), [checkedIds]);
  const chiCheckedSet = useMemo(() => new Set(chiCheckedIds), [chiCheckedIds]);

  const hubNameByCexId = useMemo(() => {
    const map = new Map<string, string>();
    for (const doc of cexDocs) {
      const link = hubEcLinks.find(
        (l) =>
          (doc.sha256 && (l.digest === doc.sha256 || l.currentDigest === doc.sha256))
          || (l.currentPath && samePath(l.currentPath, doc.path)),
      );
      if (link) {
        const sample = hubSamples.find((s) => s.id === link.sampleId);
        if (sample?.name) map.set(doc.id, sample.name);
      }
    }
    return map;
  }, [cexDocs, hubEcLinks, hubSamples]);

  const cexNameOf = (doc: CexDocument) =>
    aliases[doc.id]?.trim() || suggestShortSampleName(doc, hubNameByCexId.get(doc.id));

  const chiNameOf = (id: string, fallback: string) => aliases[id]?.trim() || fallback;

  useEffect(() => {
    if (!renameTargetId) return;
    const cDoc = cexDocs.find((d) => d.id === renameTargetId);
    if (cDoc) {
      setDraftName(aliases[cDoc.id]?.trim() || suggestShortSampleName(cDoc, hubNameByCexId.get(cDoc.id)));
      return;
    }
    const hDoc = chiDocs.find((d) => d.id === renameTargetId);
    if (hDoc) {
      setDraftName(aliases[hDoc.id]?.trim() || hDoc.name);
    }
  }, [renameTargetId, cexDocs, chiDocs, aliases, hubNameByCexId]);

  const filteredCex = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return cexDocs;
    return cexDocs.filter((doc) => {
      const shortName = (aliases[doc.id]?.trim() || suggestShortSampleName(doc, hubNameByCexId.get(doc.id))).toLowerCase();
      return (
        shortName.includes(q)
        || doc.filename.toLowerCase().includes(q)
        || doc.channel.toLowerCase().includes(q)
        || doc.name.toLowerCase().includes(q)
      );
    });
  }, [cexDocs, query, aliases, hubNameByCexId]);

  const filteredChi = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return chiDocs;
    return chiDocs.filter((doc) => {
      const label = (aliases[doc.id]?.trim() || doc.name).toLowerCase();
      return label.includes(q) || doc.filename.toLowerCase().includes(q) || doc.kind.toLowerCase().includes(q);
    });
  }, [chiDocs, query, aliases]);

  const paletteSwatches = useMemo(() => getCategoricalPalette(catPalette).colors, [catPalette]);
  const cexIndexById = useMemo(() => new Map(cexDocs.map((d, i) => [d.id, i])), [cexDocs]);
  const chiIndexById = useMemo(() => new Map(chiDocs.map((d, i) => [d.id, i])), [chiDocs]);
  const cycleCapable = useMemo(() => cexDocs.filter((d) => d.counts.cycles > 0), [cexDocs]);
  const checkedCexCount = useMemo(
    () => cycleCapable.filter((d) => checkedSet.has(d.id)).length,
    [cycleCapable, checkedSet],
  );

  function startRename(id: string, currentText: string) {
    setDraftName(currentText);
    setRenameTargetId(id);
  }

  function commitRename(id: string) {
    setAlias(id, draftName);
    setRenameTargetId(null);
  }

  function handleSelectAll() {
    const eligible = filteredCex.filter((d) => d.counts.cycles > 0);
    if (needsSelectAllConfirm(eligible.length)) {
      setConfirmAll(true);
      return;
    }
    setCheckedIds([...new Set([...checkedIds, ...eligible.map((d) => d.id)])]);
  }

  function confirmSelectAll() {
    const eligible = filteredCex.filter((d) => d.counts.cycles > 0);
    setCheckedIds([...new Set([...checkedIds, ...eligible.map((d) => d.id)])]);
    setConfirmAll(false);
  }

  const totalOpen = cexDocs.length + chiDocs.length;
  const cmp = t.ecPlot.compare;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-2.5 pb-1.5">
        <div className="flex items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 py-1">
          <Search size={12} className="shrink-0 text-[var(--text-tertiary)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={cmp.searchPlaceholder}
            aria-label={cmp.searchPlaceholder}
            className="w-full bg-transparent text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              aria-label="清除搜索"
              onClick={() => setQuery("")}
              className="text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
            >
              <X size={11} />
            </button>
          )}
        </div>
      </div>

      {cexDocs.length > 0 && (
        <div className="flex items-center justify-between gap-1 border-b border-[var(--divider)] px-3 pb-1.5 text-[11px] text-[var(--text-secondary)]">
          <span className="tabular-nums">
            对比集 {checkedCexCount} / {cycleCapable.length}
          </span>
          <div className="flex items-center gap-2">
            {cexActive && (
              <button
                type="button"
                className="text-[var(--accent)] hover:underline"
                onClick={() => checkOnlyId(cexActive)}
              >
                仅当前
              </button>
            )}
            <button
              type="button"
              className="text-[var(--accent)] hover:underline"
              onClick={handleSelectAll}
            >
              {cmp.selectAll}
            </button>
            <button
              type="button"
              className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
              onClick={() => {
                clearCheckedIds(cexActive);
                setConfirmAll(false);
              }}
            >
              {cmp.clearCompare}
            </button>
          </div>
        </div>
      )}

      {confirmAll && (
        <div className="mx-2.5 mt-1.5 rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--warning)_40%,var(--divider))] bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] p-2 text-[11px]">
          <div className="text-[var(--text-primary)]">
            {cmp.selectAllConfirm(filteredCex.filter((d) => d.counts.cycles > 0).length)}
          </div>
          <div className="mt-1.5 flex justify-end gap-1.5">
            <Button kind="ghost" className="h-6 px-2 text-[11px]" onClick={() => setConfirmAll(false)}>
              {cmp.cancel}
            </Button>
            <Button kind="primary" className="h-6 px-2 text-[11px]" onClick={confirmSelectAll}>
              {cmp.confirmYes}
            </Button>
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2 py-2">
        {totalOpen === 0 ? (
          <div className="flex flex-col items-center gap-2 px-3 py-8 text-center text-[12px] text-[var(--text-secondary)]">
            <p>尚未打开电化学文件</p>
            <div className="flex flex-wrap justify-center gap-1.5">
              <Button kind="primary" className="h-7 px-2.5 text-[12px]" onClick={() => void chooseEcFiles()}>
                <FolderOpen size={13} /> 打开文件
              </Button>
              <Button kind="ghost" className="h-7 px-2.5 text-[12px]" onClick={() => setSidebarTab("folder")}>
                浏览文件夹
              </Button>
            </div>
          </div>
        ) : (
          <>
            {filteredCex.length > 0 && (
              <div className="space-y-1">
                <div className="flex items-center justify-between px-1 text-[11px] font-medium text-[var(--text-tertiary)]">
                  <span>蓝电 .cex（勾选跨视图共享）</span>
                  <span className="tabular-nums">{filteredCex.length}</span>
                </div>
                {filteredCex.map((doc, idx) => {
                  const checked = checkedSet.has(doc.id);
                  const focused = ecDocKind === "cex" && cexActive === doc.id;
                  const shortName = cexNameOf(doc);
                  const hubName = hubNameByCexId.get(doc.id);
                  const dotColor = colorOverrides[doc.id] || sampleCategoricalStyle(catPalette, cexIndexById.get(doc.id) ?? idx).color;
                  const isEditing = renameTargetId === doc.id;
                  return (
                    <div
                      key={doc.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => selectCex(doc.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && e.target === e.currentTarget) selectCex(doc.id);
                      }}
                      className={cn(
                        "tr group rounded-[var(--radius-input)] border px-2 py-1.5 text-left",
                        focused
                          ? "border-[var(--accent)] bg-[var(--selected)]"
                          : checked
                            ? "border-[color-mix(in_srgb,var(--accent)_35%,var(--divider))] bg-[var(--bg-panel)]"
                            : "border-transparent bg-[var(--bg-panel)]/70 hover:border-[var(--divider)] hover:bg-[var(--hover)]",
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-1.5 text-[12px]">
                        <input
                          type="checkbox"
                          className="h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                          checked={checked}
                          disabled={!doc.counts.cycles}
                          aria-label={`勾选 ${shortName} 加入共享对比集`}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => toggleCheckedId(doc.id)}
                        />
                        <Popover.Root>
                          <Popover.Trigger asChild>
                            <button
                              type="button"
                              aria-label={cmp.pickColor}
                              title={cmp.pickColor}
                              onClick={(e) => e.stopPropagation()}
                              className="h-3 w-3 shrink-0 rounded-full border border-[var(--divider)] transition-transform hover:scale-110"
                              style={{ backgroundColor: dotColor }}
                            />
                          </Popover.Trigger>
                          <Popover.Portal>
                            <Popover.Content
                              align="start"
                              sideOffset={5}
                              onClick={(e) => e.stopPropagation()}
                              className="capsule-popover z-50 w-40 p-2"
                            >
                              <div className="flex flex-wrap gap-1.5">
                                {paletteSwatches.map((swatch) => (
                                  <button
                                    key={swatch}
                                    type="button"
                                    aria-label={`选择颜色 ${swatch}`}
                                    className="h-4.5 w-4.5 rounded-full border border-[var(--divider)] transition-transform hover:scale-110"
                                    style={{ backgroundColor: swatch }}
                                    onClick={() => setColorOverride(doc.id, swatch)}
                                  />
                                ))}
                              </div>
                              {colorOverrides[doc.id] && (
                                <button
                                  type="button"
                                  onClick={() => setColorOverride(doc.id, null)}
                                  className="mt-2 flex w-full items-center justify-center gap-1 rounded-[var(--radius-control)] py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
                                >
                                  <RotateCcw size={11} /> 恢复色板默认
                                </button>
                              )}
                            </Popover.Content>
                          </Popover.Portal>
                        </Popover.Root>

                        {isEditing ? (
                          <input
                            autoFocus
                            value={draftName}
                            aria-label={`修改 ${doc.filename} 图例简称`}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => setDraftName(e.target.value)}
                            onBlur={() => commitRename(doc.id)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") commitRename(doc.id);
                              if (e.key === "Escape") setRenameTargetId(null);
                            }}
                            className="cex-input h-6 min-w-0 flex-1 text-[11px]"
                          />
                        ) : (
                          <span
                            className="min-w-0 flex-1 truncate font-medium text-[var(--text-primary)]"
                            title={`${doc.filename}（双击修改图例简称）`}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              startRename(doc.id, shortName);
                            }}
                          >
                            {shortName}
                          </span>
                        )}

                        <button
                          type="button"
                          aria-label={cmp.editAlias}
                          title={cmp.editAlias}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isEditing) commitRename(doc.id);
                            else startRename(doc.id, shortName);
                          }}
                          className="shrink-0 rounded p-0.5 text-[var(--text-tertiary)] opacity-0 hover:bg-[var(--hover)] hover:text-[var(--text-primary)] group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <Pencil size={11} />
                        </button>
                        <button
                          type="button"
                          aria-label={`关闭 ${doc.filename}`}
                          title="关闭此文件"
                          onClick={(e) => {
                            e.stopPropagation();
                            closeCex(doc.id);
                          }}
                          className="shrink-0 rounded p-0.5 text-[var(--text-tertiary)] opacity-0 hover:bg-[var(--hover)] hover:text-[var(--danger)] group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <X size={11} />
                        </button>
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-5 text-[11px] tabular-nums text-[var(--text-secondary)]">
                        <span>{doc.counts.cycles} 圈</span>
                        {doc.massMg != null ? (
                          <button
                            type="button"
                            title="点击修改活性物质质量"
                            onClick={(e) => {
                              e.stopPropagation();
                              setMassDoc(doc);
                            }}
                            className="hover:text-[var(--accent)] hover:underline"
                          >
                            {Number(doc.massMg.toFixed(3))} mg
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setMassDoc(doc);
                            }}
                            className="rounded bg-[color-mix(in_srgb,var(--warning)_14%,transparent)] px-1.5 py-0.2 font-medium text-[var(--warning-text)] hover:opacity-85"
                          >
                            缺质量 · 补填
                          </button>
                        )}
                        {hubName ? (
                          <span className="ml-auto rounded bg-[var(--selected)] px-1.5 text-[11px] text-[var(--accent)]">
                            总样品
                          </span>
                        ) : (
                          <span className="ml-auto text-[11px] text-[var(--text-tertiary)]">未归类</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {filteredChi.length > 0 && (
              <div className="space-y-1 pt-1">
                <div className="flex items-center justify-between px-1 text-[11px] font-medium text-[var(--text-tertiary)]">
                  <span>辰华 CV / EIS</span>
                  <span className="tabular-nums">{filteredChi.length}</span>
                </div>
                {filteredChi.map((doc, idx) => {
                  const checked = chiCheckedSet.has(doc.id);
                  const focused = ecDocKind === "chi" && chiActive === doc.id;
                  const label = chiNameOf(doc.id, doc.name);
                  const dotColor = colorOverrides[doc.id] || sampleCategoricalStyle(catPalette, chiIndexById.get(doc.id) ?? idx).color;
                  const isEditing = renameTargetId === doc.id;
                  return (
                    <div
                      key={doc.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => selectChi(doc.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && e.target === e.currentTarget) selectChi(doc.id);
                      }}
                      className={cn(
                        "tr group rounded-[var(--radius-input)] border px-2 py-1.5 text-left",
                        focused
                          ? "border-[var(--accent)] bg-[var(--selected)]"
                          : checked
                            ? "border-[color-mix(in_srgb,var(--accent)_35%,var(--divider))] bg-[var(--bg-panel)]"
                            : "border-transparent bg-[var(--bg-panel)]/70 hover:border-[var(--divider)] hover:bg-[var(--hover)]",
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-1.5 text-[12px]">
                        <input
                          type="checkbox"
                          className="h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                          checked={checked}
                          aria-label={`勾选 ${label} 加入辰华对比`}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => toggleChiCheckedId(doc.id)}
                        />
                        <Popover.Root>
                          <Popover.Trigger asChild>
                            <button
                              type="button"
                              aria-label={cmp.pickColor}
                              title={cmp.pickColor}
                              onClick={(e) => e.stopPropagation()}
                              className="h-3 w-3 shrink-0 rounded-full border border-[var(--divider)] transition-transform hover:scale-110"
                              style={{ backgroundColor: dotColor }}
                            />
                          </Popover.Trigger>
                          <Popover.Portal>
                            <Popover.Content
                              align="start"
                              sideOffset={5}
                              onClick={(e) => e.stopPropagation()}
                              className="capsule-popover z-50 w-40 p-2"
                            >
                              <div className="flex flex-wrap gap-1.5">
                                {paletteSwatches.map((swatch) => (
                                  <button
                                    key={swatch}
                                    type="button"
                                    aria-label={`选择颜色 ${swatch}`}
                                    className="h-4.5 w-4.5 rounded-full border border-[var(--divider)] transition-transform hover:scale-110"
                                    style={{ backgroundColor: swatch }}
                                    onClick={() => setColorOverride(doc.id, swatch)}
                                  />
                                ))}
                              </div>
                              {colorOverrides[doc.id] && (
                                <button
                                  type="button"
                                  onClick={() => setColorOverride(doc.id, null)}
                                  className="mt-2 flex w-full items-center justify-center gap-1 rounded-[var(--radius-control)] py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
                                >
                                  <RotateCcw size={11} /> 恢复色板默认
                                </button>
                              )}
                            </Popover.Content>
                          </Popover.Portal>
                        </Popover.Root>
                        {isEditing ? (
                          <input
                            autoFocus
                            value={draftName}
                            aria-label={`修改 ${doc.filename} 图例简称`}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => setDraftName(e.target.value)}
                            onBlur={() => commitRename(doc.id)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") commitRename(doc.id);
                              if (e.key === "Escape") setRenameTargetId(null);
                            }}
                            className="cex-input h-6 min-w-0 flex-1 text-[11px]"
                          />
                        ) : (
                          <span
                            className="min-w-0 flex-1 truncate font-medium text-[var(--text-primary)]"
                            title={`${doc.filename}（双击修改图例简称）`}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              startRename(doc.id, label);
                            }}
                          >
                            {label}
                          </span>
                        )}
                        <button
                          type="button"
                          aria-label={cmp.editAlias}
                          title={cmp.editAlias}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isEditing) commitRename(doc.id);
                            else startRename(doc.id, label);
                          }}
                          className="shrink-0 rounded p-0.5 text-[var(--text-tertiary)] opacity-0 hover:bg-[var(--hover)] hover:text-[var(--text-primary)] group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <Pencil size={11} />
                        </button>
                        <button
                          type="button"
                          aria-label={`关闭 ${doc.filename}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            closeChi(doc.id);
                          }}
                          className="shrink-0 rounded p-0.5 text-[var(--text-tertiary)] opacity-0 hover:bg-[var(--hover)] hover:text-[var(--danger)] group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <X size={11} />
                        </button>
                      </div>
                      <div className="mt-1 flex items-center gap-2 pl-5 text-[11px] tabular-nums text-[var(--text-secondary)]">
                        <span className="rounded bg-[var(--selected)] px-1.5 font-medium text-[var(--accent)]">
                          {doc.kind}
                        </span>
                        <span>{doc.pointCount.toLocaleString()} 点</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      <div className="grid grid-cols-2 gap-1.5 border-t border-[var(--divider)] p-2">
        <button
          type="button"
          onClick={() => openHubOverview({ entry: "hub" })}
          className="tr flex h-7 items-center justify-center gap-1 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
        >
          <Table2 size={12} /> 性能总览
        </button>
        <button
          type="button"
          onClick={() => void chooseEcFiles()}
          className="tr flex h-7 items-center justify-center gap-1 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
        >
          <FolderOpen size={12} /> 打开文件
        </button>
      </div>

      {massDoc && <CexMassDialog doc={massDoc} onClose={() => setMassDoc(null)} />}
    </div>
  );
}
