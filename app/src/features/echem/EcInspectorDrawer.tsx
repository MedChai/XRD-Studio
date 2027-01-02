/** L3 右侧统一可折叠「参数与专业分析抽屉（Inspector）」（默认收起，展开 304px）。
 *
 *  三组清晰收纳全部低频与专业功能：
 *  - 样式：EcPlotStylePanel（色板/线宽/点径/图例/语言/坐标轴上下限与步长 + 点轴题自动聚焦）；
 *  - 分析：由当前活跃视图注入（V-Q 极化表 / dQ/dV 平滑与标峰 / 循环活化与基准圈 / 倍率设置 / GITT 模型 / CHI 拟合）；
 *  - 电池：活性物质质量修改、Format 55 工作信息与程序核对、总样品库关联与归档到项目实验。
 */

import type { ReactNode } from "react";
import { Archive, Info, Pencil, X } from "lucide-react";
import { Button, Segmented } from "../../components/controls";
import { useSelectionStore } from "../../stores";
import { useHubStore } from "../hub/store";
import { EcPlotStylePanel, type EcPlotStylePopoverProps } from "./EcPlotStylePopover";
import { cexArchiveItem, chiArchiveItem, useEcArchive } from "./EcArchiveDialog";
import type { CexDocument } from "./cex/model";
import { useEcWorkspaceStore, useViewPlotStyle, type EcInspectorTab, type EcPlotViewKey } from "./cex/workspaceStore";
import type { ChiFile } from "./chi/model";
import { jumpToHubInbox, jumpToHubSample } from "./open";
import { OverviewQuickAssignPopover } from "./overview/QuickAssignPopover";
import { useOverviewStore } from "./overview/store";
import { samePath } from "./tabs";

export interface EcInspectorDrawerProps {
  viewKey: EcPlotViewKey;
  styleConfig: Omit<EcPlotStylePopoverProps, "style" | "onChange" | "focusAxis" | "focusSeq">;
  analysisContent: ReactNode;
  focusedCex?: CexDocument | null;
  focusedChi?: ChiFile | null;
  onEditMass?: (doc: CexDocument) => void;
  onOpenWorkInfo?: (doc: CexDocument) => void;
}

export function EcInspectorDrawer({
  viewKey,
  styleConfig,
  analysisContent,
  focusedCex,
  focusedChi,
  onEditMass,
  onOpenWorkInfo,
}: EcInspectorDrawerProps) {
  const open = useEcWorkspaceStore((s) => s.inspectorOpen);
  const tab = useEcWorkspaceStore((s) => s.inspectorTab);
  const setTab = useEcWorkspaceStore((s) => s.setInspectorTab);
  const setOpen = useEcWorkspaceStore((s) => s.setInspectorOpen);
  const [plotStyle, setPlotStyle] = useViewPlotStyle(viewKey);
  const focusAxis = useEcWorkspaceStore((s) => s.inspectorFocusAxis);
  const focusSeq = useEcWorkspaceStore((s) => s.inspectorFocusSeq);

  const sampleId = useSelectionStore((s) => s.sampleId);
  const hubSamples = useHubStore((s) => s.samples);
  const hubSchemes = useHubStore((s) => s.schemes);
  const hubEcLinks = useHubStore((s) => s.ecLinks);
  const overviewRows = useOverviewStore((s) => s.rows);
  const overviewTarget = useOverviewStore((s) => s.target);

  if (!open) return null;

  const hubInfo = (() => {
    if (!focusedCex) return null;
    const link = hubEcLinks.find(
      (l) =>
        (focusedCex.sha256 && (l.digest === focusedCex.sha256 || l.currentDigest === focusedCex.sha256))
        || (l.currentPath && samePath(l.currentPath, focusedCex.path)),
    );
    if (!link) return null;
    const sample = hubSamples.find((s) => s.id === link.sampleId);
    if (!sample) return null;
    const scheme = hubSchemes.find((sc) => sc.id === sample.schemeId);
    return { sample, scheme };
  })();

  const overviewRow = focusedCex
    ? overviewRows.find((r) => samePath(r.path, focusedCex.path)) ?? null
    : null;

  return (
    <aside
      aria-label="电化学参数与分析抽屉"
      className="flex h-full w-[304px] shrink-0 flex-col border-l border-[var(--divider)] bg-[var(--bg-sidebar)]"
    >
      <div className="flex items-center gap-2 border-b border-[var(--divider)] px-2.5 py-2">
        <div className="min-w-0 flex-1">
          <Segmented<EcInspectorTab>
            value={tab}
            onChange={setTab}
            options={[
              { value: "style", label: "样式" },
              { value: "analysis", label: "分析" },
              { value: "cell", label: "电池" },
            ]}
          />
        </div>
        <button
          type="button"
          aria-label="收起参数抽屉"
          title="收起参数抽屉"
          onClick={() => setOpen(false)}
          className="tr flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
        >
          <X size={14} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {tab === "style" && (
          <EcPlotStylePanel
            {...styleConfig}
            style={plotStyle}
            onChange={setPlotStyle}
            focusAxis={focusAxis}
            focusSeq={focusSeq}
          />
        )}

        {tab === "analysis" && (
          <div className="space-y-3 text-[12px]">
            {analysisContent ?? (
              <div className="rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] p-3 text-[12px] text-[var(--text-secondary)]">
                当前视图没有额外的专业分析参数。
              </div>
            )}
          </div>
        )}

        {tab === "cell" && (
          <div className="space-y-3 text-[12px]">
            {focusedCex ? (
              <>
                <div className="space-y-2 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-3">
                  <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]" title={focusedCex.path}>
                    {focusedCex.name}
                  </div>
                  <div className="truncate text-[11px] text-[var(--text-secondary)]" title={focusedCex.filename}>
                    {focusedCex.filename}
                    {focusedCex.channel ? ` · 通道 ${focusedCex.channel}` : ""}
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] tabular-nums text-[var(--text-secondary)]">
                    <span>{focusedCex.counts.cycles.toLocaleString()} 圈</span>
                    <span>{focusedCex.counts.steps.toLocaleString()} 工步</span>
                    <span>{focusedCex.counts.records.toLocaleString()} 条记录</span>
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-[var(--divider)] pt-2 text-[11px]">
                    <span className="text-[var(--text-secondary)]">活性物质质量</span>
                    <button
                      type="button"
                      onClick={() => onEditMass?.(focusedCex)}
                      className="inline-flex items-center gap-1 font-medium tabular-nums text-[var(--accent)] hover:underline"
                    >
                      <Pencil size={11} />
                      {focusedCex.massMg != null ? `${Number(focusedCex.massMg.toFixed(4))} mg · 修改` : "未记录 · 补填"}
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-[var(--text-secondary)]">总样品库归属</span>
                    {hubInfo ? (
                      <button
                        type="button"
                        onClick={() => jumpToHubSample(hubInfo.sample.id)}
                        className="inline-flex items-center gap-1 rounded-full bg-[var(--selected)] px-2 py-0.5 font-medium text-[var(--accent)] hover:opacity-85"
                      >
                        {hubInfo.sample.name}
                      </button>
                    ) : overviewRow && overviewTarget ? (
                      <OverviewQuickAssignPopover
                        fileIds={[overviewRow.fileId]}
                        digests={[overviewRow.digest]}
                        rootId={overviewTarget.rootId}
                        align="end"
                        title="将此文件归入总样品库"
                        trigger={
                          <button
                            type="button"
                            className="rounded-full bg-[color-mix(in_srgb,var(--warning)_14%,transparent)] px-2 py-0.5 font-medium text-[var(--warning-text)] hover:opacity-85"
                          >
                            未归类 · 点击归入
                          </button>
                        }
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => jumpToHubInbox("ec")}
                        className="rounded-full bg-[color-mix(in_srgb,var(--warning)_14%,transparent)] px-2 py-0.5 font-medium text-[var(--warning-text)] hover:opacity-85"
                      >
                        未归类 · 去收件箱
                      </button>
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-[var(--text-secondary)]">程序核对与归档</div>
                  <Button
                    kind="secondary"
                    className="w-full justify-center"
                    onClick={() => onOpenWorkInfo?.(focusedCex)}
                  >
                    <Info size={13} /> 工作信息与 Format 55 程序
                  </Button>
                  {focusedCex.cellId == null && (
                    <Button
                      kind="primary"
                      className="w-full justify-center"
                      title="复制一份归档到项目实验（区别于总样品库轻量关联）"
                      onClick={() =>
                        useEcArchive.getState().open({ items: [cexArchiveItem(focusedCex)], sampleId })
                      }
                    >
                      <Archive size={13} /> 归档到项目实验
                    </Button>
                  )}
                </div>
              </>
            ) : focusedChi ? (
              <div className="space-y-2.5 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-3">
                <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]" title={focusedChi.path}>
                  {focusedChi.name}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  {focusedChi.kind === "CV" ? "循环伏安 (CV)" : "交流阻抗 (EIS)"} · {focusedChi.pointCount.toLocaleString()} 点
                </div>
                {focusedChi.metadata.instrument && (
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[var(--text-secondary)]">仪器</span>
                    <span>{focusedChi.metadata.instrument}</span>
                  </div>
                )}
                {focusedChi.metadata.date && (
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[var(--text-secondary)]">测量时间</span>
                    <span>{focusedChi.metadata.date}</span>
                  </div>
                )}
                {focusedChi.chiId == null && (
                  <Button
                    kind="primary"
                    className="mt-1 w-full justify-center"
                    onClick={() => useEcArchive.getState().open({ items: [chiArchiveItem(focusedChi)], sampleId })}
                  >
                    <Archive size={13} /> 添加到项目实验
                  </Button>
                )}
              </div>
            ) : (
              <div className="rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] p-3 text-[12px] text-[var(--text-secondary)]">
                请先在左侧选择一颗电池。
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
