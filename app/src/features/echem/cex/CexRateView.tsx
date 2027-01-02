/** 蓝电原生连续倍率台阶性能视图（Item 38：支持首段与回测拆分、段间断开、原生工步 C 倍率标注、Origin 3 行导出）。 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, Gauge, RefreshCw } from "lucide-react";
import { Button, Segmented } from "../../../components/controls";
import { t } from "../../../i18n";
import { exportCexOriginCsv } from "../../../services/exports";
import { useUiStore } from "../../../stores";
import { useHubStore } from "../../hub/store";
import { ecPublicationAxis } from "../../plot/publicationLabels";
import {
  EcLineChart,
  type EcChartExportActions,
  type EcChartMode,
  type EcRateBandLabel,
  type EcSeries,
} from "../EcLineChart";
import { EcInspectorDrawer } from "../EcInspectorDrawer";
import type { EcExportCapabilities } from "../EcUnifiedExportMenu";
import { resolvePlotAxisRanges } from "../plotStyle";
import { samePath } from "../tabs";
import {
  cexCommand,
  errorText,
  type CexDocument,
  type CexSeries,
  type Unit,
} from "./model";
import { sampleCategoricalStyle } from "./palettes";
import { buildOriginWideCsv, disambiguateLabels, suggestShortSampleName, type OriginColumnSpec } from "./vqMetrics";
import { useEcWorkspaceStore, useViewPlotStyle } from "./workspaceStore";

export type CexRateMetric = "specificDischarge" | "relative" | "discharge";

export interface CexRateCyclePoint {
  cycle: number;
  sqDischarge: number | null;
  qDischarge: number | null;
  efficiency: number | null;
}

export interface CexRateStage {
  stageIndex: number;
  stageKey: string;
  label: string;
  rateC: number;
  cycleStart: number;
  cycleEnd: number;
  midCycle: number;
  count: number;
  meanSqDischarge: number | null;
  meanQDischarge: number | null;
  cycles: CexRateCyclePoint[];
}

export interface CexRateStageBand {
  stageIndex: number;
  stageKey: string;
  label: string;
  rateC: number;
  cycleStart: number;
  cycleEnd: number;
  midCycle: number;
}

export interface CexRateSourceProfile {
  id: string;
  name: string;
  filename: string;
  channel: string;
  massMg: number | null;
  hasMass: boolean;
  hasRateProfile: boolean;
  reason: string;
  stages: CexRateStage[];
}

export interface CexRateProfileResult {
  metric: CexRateMetric;
  metricLabel: string;
  metricUnit: Unit;
  disconnect: boolean;
  hasAnyRate: boolean;
  protocolMismatch?: boolean;
  warning?: string;
  stageBands: CexRateStageBand[];
  sources: CexRateSourceProfile[];
  series: CexSeries[];
}

const RATE_METRICS: { value: CexRateMetric; label: string }[] = [
  { value: "specificDischarge", label: "放电比容量" },
  { value: "relative", label: "相对首档 (%)" },
  { value: "discharge", label: "放电容量" },
];

export function CexRateView({
  docs,
  primary,
  active,
  onExportCapabilities,
  onEditMass,
  onOpenWorkInfo,
}: {
  docs: CexDocument[];
  primary: CexDocument | null;
  active: boolean;
  onExportCapabilities?: (caps: EcExportCapabilities) => void;
  onEditMass?: (doc: CexDocument) => void;
  onOpenWorkInfo?: (doc: CexDocument) => void;
}) {
  const notify = useUiStore((s) => s.showToast);
  const hubSamples = useHubStore((s) => s.samples);
  const hubEcLinks = useHubStore((s) => s.ecLinks);

  const checkedIds = useEcWorkspaceStore((s) => s.checkedIds);
  const aliases = useEcWorkspaceStore((s) => s.aliases);
  const colorOverrides = useEcWorkspaceStore((s) => s.colorOverrides);
  const [plotStyle] = useViewPlotStyle("rate");
  const paperViewMode = useEcWorkspaceStore((s) => s.paperViewMode);
  const openInspectorForAxis = useEcWorkspaceStore((s) => s.openInspectorForAxis);
  const setRenameTargetId = useEcWorkspaceStore((s) => s.setRenameTargetId);
  const setSidebarTab = useEcWorkspaceStore((s) => s.setSidebarTab);

  const [metric, setMetric] = useState<CexRateMetric>("specificDischarge");
  const [disconnect, setDisconnect] = useState(true);
  const [showStageLabels, setShowStageLabels] = useState(true);
  const [chartMode, setChartMode] = useState<EcChartMode>("lineAndPoints");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<CexRateProfileResult | null>(null);
  const seqRef = useRef(0);
  const exportActionsRef = useRef<EcChartExportActions | null>(null);

  const hubSampleNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const doc of docs) {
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
  }, [docs, hubEcLinks, hubSamples]);

  const displayNameOf = useCallback(
    (doc: CexDocument) => aliases[doc.id]?.trim() || suggestShortSampleName(doc, hubSampleNameById.get(doc.id)),
    [aliases, hubSampleNameById],
  );

  // 共享对比集优先；若尚未勾选对比集，则自动展示当前聚焦单电池，保证单电池体验丝滑。
  const targetDocs = useMemo(() => {
    const checkedSet = new Set(checkedIds);
    const checked = docs.filter((d) => d.counts.cycles > 0 && checkedSet.has(d.id));
    if (checked.length > 0) return checked;
    if (primary && primary.counts.cycles > 0) return [primary];
    return [];
  }, [docs, checkedIds, primary]);

  const targetKey = useMemo(
    () => `${metric}:${disconnect}:${targetDocs.map((d) => `${d.id}:${d.massMg ?? "n"}`).join(",")}`,
    [metric, disconnect, targetDocs],
  );

  const loadRateProfile = useCallback(async () => {
    if (!targetDocs.length) {
      setResult(null);
      setError("");
      setBusy(false);
      return;
    }
    const seq = ++seqRef.current;
    setBusy(true);
    setError("");
    try {
      const res = await cexCommand<CexRateProfileResult>("rate_profile", {
        metric,
        disconnect,
        sources: targetDocs.map((doc) => ({ id: doc.id, label: displayNameOf(doc) })),
      });
      if (seq === seqRef.current) setResult(res);
    } catch (err) {
      if (seq === seqRef.current) {
        setResult(null);
        setError(errorText(err));
      }
    } finally {
      if (seq === seqRef.current) setBusy(false);
    }
  }, [targetDocs, metric, disconnect, displayNameOf]);

  useEffect(() => {
    if (!active) return;
    void loadRateProfile();
  }, [active, targetKey, loadRateProfile]);

  const docIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    targetDocs.forEach((doc, idx) => map.set(doc.id, idx));
    return map;
  }, [targetDocs]);

  const aliasById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const doc of targetDocs) map[doc.id] = displayNameOf(doc);
    return map;
  }, [targetDocs, displayNameOf]);

  const chartSeries = useMemo<EcSeries[]>(() => {
    if (!result?.series.length) return [];
    return result.series.map((s) => {
      const docId = s.group ?? s.id.split(":")[0];
      const idx = docIndexMap.get(docId) ?? 0;
      const cat = sampleCategoricalStyle(plotStyle.categoricalPalette, idx);
      const color = colorOverrides[docId] || cat.color;
      return {
        key: s.id,
        name: aliasById[docId] || s.name,
        yAxisIndex: 0,
        data: s.points.map(([x, y]) => [x, y]),
        color,
        lineType: cat.lineType,
        symbol: cat.symbol,
      };
    });
  }, [result, docIndexMap, plotStyle.categoricalPalette, colorOverrides, aliasById]);

  const rateBandLabels = useMemo<EcRateBandLabel[]>(() => {
    if (!showStageLabels || !result?.stageBands.length) return [];
    return result.stageBands.map((b) => ({ x: b.midCycle, label: b.label }));
  }, [showStageLabels, result]);

  const axisResolved = useMemo(() => resolvePlotAxisRanges(plotStyle), [plotStyle]);
  const xName = ecPublicationAxis("循环序号", plotStyle.language);
  const yName = ecPublicationAxis(
    result ? `${result.metricLabel} (${result.metricUnit})` : "放电比容量 (mAh/g)",
    plotStyle.language,
  );

  const handleLegendClickRename = useCallback(
    (seriesName: string) => {
      const matched = targetDocs.find((d) => displayNameOf(d) === seriesName);
      if (!matched) return;
      setSidebarTab("workset");
      setRenameTargetId(matched.id);
    },
    [targetDocs, displayNameOf, setSidebarTab, setRenameTargetId],
  );

  const handleExportOrigin = useCallback(async () => {
    if (!result?.hasAnyRate || !targetDocs.length) {
      notify("error", "当前选中文件中没有可导出的多档原生倍率数据");
      return;
    }
    try {
      const buildClientCsv = () => {
        const validSources = result.sources.filter((sp) => sp.hasRateProfile);
        const cycleRate = new Map<number, string>();
        const sourceMaps = validSources.map((sp) => {
          const firstStage = sp.stages[0];
          const baseSq = firstStage?.meanSqDischarge ?? null;
          const baseQ = firstStage?.meanQDischarge ?? null;
          const map = new Map<number, number | null>();
          for (const st of sp.stages) {
            for (const pt of st.cycles) {
              if (!cycleRate.has(pt.cycle)) cycleRate.set(pt.cycle, st.label);
              let val: number | null = null;
              if (metric === "specificDischarge") val = pt.sqDischarge;
              else if (metric === "discharge") val = pt.qDischarge;
              else if (pt.sqDischarge != null && baseSq && baseSq > 0) val = (pt.sqDischarge / baseSq) * 100;
              else if (pt.qDischarge != null && baseQ && baseQ > 0) val = (pt.qDischarge / baseQ) * 100;
              map.set(pt.cycle, val);
            }
          }
          return { sp, map };
        });
        const cycles = [...cycleRate.keys()].sort((a, b) => a - b);
        const uniqueLabels = disambiguateLabels(sourceMaps.map(({ sp }) => aliasById[sp.id] || sp.name));
        const cols: OriginColumnSpec[] = [
          { longName: "Cycle", unit: "", comment: "Original cycle order", values: cycles },
          {
            longName: "Rate_Stage",
            unit: "C",
            comment: "Native C-rate stage",
            values: cycles.map((c) => cycleRate.get(c) ?? ""),
          },
          ...sourceMaps.map(({ sp, map }, idx) => ({
            longName: `${uniqueLabels[idx]}_Rate`,
            unit: result.metricUnit,
            comment: `${sp.filename} · ${result.metricLabel}`,
            values: cycles.map((c) => map.get(c) ?? null),
          })),
        ];
        return buildOriginWideCsv(cols);
      };

      const res = await exportCexOriginCsv(
        "cex.export_rate_origin",
        `蓝电倍率性能-${metric}-Origin.csv`,
        {
          metric,
          disconnect: false,
          sources: targetDocs.map((doc) => ({ id: doc.id, label: displayNameOf(doc) })),
        },
        buildClientCsv,
      );
      if (!res.cancelled) {
        notify(res.ok ? "success" : "error", res.ok ? t.ecPlot.dqdv.originExported : (res.error ?? "导出失败"));
      }
    } catch (err) {
      notify("error", errorText(err));
    }
  }, [result, targetDocs, metric, aliasById, displayNameOf, notify]);

  const canExportPlot = Boolean(result?.hasAnyRate && chartSeries.length > 0);
  useEffect(() => {
    if (!active || !onExportCapabilities) return;
    onExportCapabilities({
      canQuickImage: canExportPlot,
      onQuickPng: () => void exportActionsRef.current?.quickPng(),
      onQuickSvg: () => void exportActionsRef.current?.quickSvg(),
      canOriginCsv: canExportPlot,
      originLabel: "导出倍率 Origin 宽表 CSV",
      onOriginCsv: () => void handleExportOrigin(),
      canPublication: canExportPlot,
      onPublication: () => exportActionsRef.current?.openPublication(),
    });
  }, [active, onExportCapabilities, canExportPlot, handleExportOrigin]);

  const copyStageSummary = useCallback(async () => {
    if (!result?.hasAnyRate) return;
    const valid = result.sources.filter((sp) => sp.hasRateProfile);
    const lines = [["样品", "阶梯", "圈段", "均放电比容量 (mAh/g)", "均放电容量 (mAh)"].join("\t")];
    for (const sp of valid) {
      const label = aliasById[sp.id] || sp.name;
      for (const st of sp.stages) {
        lines.push([
          label,
          st.label,
          `C${st.cycleStart}–C${st.cycleEnd}`,
          st.meanSqDischarge != null ? st.meanSqDischarge.toFixed(2) : "—",
          st.meanQDischarge != null ? st.meanQDischarge.toFixed(4) : "—",
        ].join("\t"));
      }
    }
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      notify("success", "已复制倍率阶梯摘要表");
    } catch (err) {
      notify("error", errorText(err));
    }
  }, [result, aliasById, notify]);

  const missingRateSources = useMemo(
    () => (result?.sources ?? []).filter((sp) => !sp.hasRateProfile),
    [result],
  );
  const validRateSources = useMemo(
    () => (result?.sources ?? []).filter((sp) => sp.hasRateProfile),
    [result],
  );
  const missingMassForSpecific =
    metric === "specificDischarge" && validRateSources.some((sp) => !sp.hasMass);

  const analysisContent = (
    <div className="space-y-3">
      <div className="space-y-2 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5">
        <div className="text-[11px] font-semibold text-[var(--text-secondary)]">曲线与阶梯显示</div>
        <label className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
          <span>线型</span>
          <select
            aria-label="倍率曲线样式"
            className="cex-input h-6 text-[11px]"
            value={chartMode}
            onChange={(e) => setChartMode(e.target.value as EcChartMode)}
          >
            <option value="lineAndPoints">点线</option>
            <option value="line">折线</option>
            <option value="scatter">散点</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
          <input type="checkbox" checked={disconnect} onChange={(e) => setDisconnect(e.target.checked)} />
          <span>相邻倍率阶梯之间断开不连线</span>
        </label>
        <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
          <input type="checkbox" checked={showStageLabels} onChange={(e) => setShowStageLabels(e.target.checked)} />
          <span>图顶居中标注原生 C 倍率</span>
        </label>
      </div>

      {validRateSources.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">分阶梯均容量摘要</span>
            <button
              type="button"
              onClick={() => void copyStageSummary()}
              className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline"
            >
              <Copy size={11} /> 复制 TSV
            </button>
          </div>
          {validRateSources.map((sp) => (
            <div
              key={sp.id}
              className="overflow-hidden rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)]"
            >
              <div className="border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/70 px-2 py-1 text-[11px] font-medium text-[var(--text-primary)]">
                {aliasById[sp.id] || sp.name}
              </div>
              <table className="w-full text-left text-[11px] tabular-nums">
                <thead className="text-[var(--text-tertiary)]">
                  <tr>
                    <th className="px-2 py-1 font-medium">倍率</th>
                    <th className="px-2 py-1 font-medium">圈段</th>
                    <th className="px-2 py-1 text-right font-medium">均比容量</th>
                  </tr>
                </thead>
                <tbody>
                  {sp.stages.map((st) => (
                    <tr key={st.stageKey} className="border-t border-[var(--divider)]/60">
                      <td className="px-2 py-1 font-medium text-[var(--text-primary)]">{st.label}</td>
                      <td className="px-2 py-1 text-[var(--text-secondary)]">
                        C{st.cycleStart}–{st.cycleEnd}
                      </td>
                      <td className="px-2 py-1 text-right text-[var(--text-primary)]">
                        {st.meanSqDischarge != null ? `${st.meanSqDischarge.toFixed(1)}` : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* L2 轻量单行语境条（38px，0 换行） */}
        <div
          data-ec-l2-strip="rate"
          className="flex h-[38px] shrink-0 items-center gap-2 overflow-x-auto border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/55 px-3 text-[12px]"
        >
          <Segmented<CexRateMetric>
            value={metric}
            onChange={setMetric}
            options={RATE_METRICS}
          />
          <button
            type="button"
            aria-pressed={disconnect}
            onClick={() => setDisconnect((v) => !v)}
            className={
              disconnect
                ? "h-7 shrink-0 rounded-[var(--radius-button)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
                : "h-7 shrink-0 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
            }
          >
            阶梯断开
          </button>
          <button
            type="button"
            aria-pressed={showStageLabels}
            onClick={() => setShowStageLabels((v) => !v)}
            className={
              showStageLabels
                ? "h-7 shrink-0 rounded-[var(--radius-button)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
                : "h-7 shrink-0 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
            }
          >
            C 档标注
          </button>
          <span className="flex-1" />
          {result?.stageBands.length ? (
            <span className="hidden shrink-0 text-[11px] tabular-nums text-[var(--text-secondary)] lg:inline">
              {result.stageBands.map((b) => b.label).join(" → ")}
            </span>
          ) : null}
          <Button
            kind="ghost"
            className="h-7 shrink-0 px-2 text-[11px]"
            disabled={busy || !targetDocs.length}
            onClick={() => void loadRateProfile()}
          >
            <RefreshCw size={12} className={busy ? "animate-spin" : ""} />
            刷新
          </Button>
        </div>

        {/* 缺倍率、协议不一致或缺质量提示条（绝不静默代选） */}
        {result?.warning && (
          <div
            role="status"
            data-ec-rate-mismatch-warning="true"
            className="shrink-0 border-b border-[var(--divider)] bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] px-3 py-1 text-[11px] text-[var(--warning-text)]"
          >
            {result.warning}
          </div>
        )}
        {missingRateSources.length > 0 && validRateSources.length > 0 && (
          <div className="shrink-0 border-b border-[var(--divider)] bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] px-3 py-1 text-[11px] text-[var(--warning-text)]">
            以下电池不含多档原生倍率工步，已排除（不自动替换）：
            {missingRateSources.map((sp) => `${aliasById[sp.id] || sp.name}（${sp.reason}）`).join("；")}
          </div>
        )}
        {missingMassForSpecific && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--divider)] bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] px-3 py-1 text-[11px] text-[var(--warning-text)]">
            <span>部分倍率电池未填写活性物质质量，无法绘制放电比容量（mAh/g）。可切「放电容量」或补填质量。</span>
            {primary && primary.massMg == null && onEditMass && (
              <button
                type="button"
                onClick={() => onEditMass(primary)}
                className="shrink-0 font-medium text-[var(--accent)] hover:underline"
              >
                立即补填质量
              </button>
            )}
          </div>
        )}

        {/* 主画布 */}
        <div className="relative min-h-0 flex-1 p-2">
          {error ? (
            <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 text-center text-[13px] text-[var(--danger-text)]">
              <span>{error}</span>
              <Button kind="secondary" onClick={() => void loadRateProfile()}>重试</Button>
            </div>
          ) : busy && !result ? (
            <div role="status" className="flex h-full items-center justify-center text-[13px] text-[var(--text-secondary)]">
              正在解析原生倍率工步阶梯…
            </div>
          ) : chartSeries.length > 0 ? (
            <EcLineChart
              series={chartSeries}
              mode={chartMode}
              height="100%"
              xName={xName}
              y1Name={yName}
              xMinInterval={1}
              xRange={axisResolved.xRange}
              y1Range={axisResolved.y1Range}
              xInterval={axisResolved.xInterval}
              y1Interval={axisResolved.y1Interval}
              zeroLine={false}
              symmetricY={false}
              plotStyle={plotStyle}
              paperPreview={paperViewMode}
              rateBandLabels={rateBandLabels}
              onAxisTitleClick={openInspectorForAxis}
              onLegendClickRename={handleLegendClickRename}
              hideFloatingExport
              exportActionsRef={exportActionsRef}
              exportName={`蓝电倍率性能-${metric}`}
            />
          ) : (
            <div role="status" className="flex h-full flex-col items-center justify-center gap-2.5 p-6 text-center">
              <Gauge size={24} className="text-[var(--text-tertiary)]" />
              <div className="text-[13px] font-medium text-[var(--text-primary)]">
                {targetDocs.length === 0
                  ? "当前没有可分析的蓝电文件"
                  : "当前所选电池不含多档原生倍率阶梯"}
              </div>
              <div className="max-w-md text-[12px] leading-relaxed text-[var(--text-secondary)]">
                {missingRateSources.length > 0
                  ? missingRateSources.map((sp) => `${aliasById[sp.id] || sp.name}：${sp.reason}`).join("；")
                  : "系统仅依据蓝电工步或 Format 55 计划程序记录的真实 C 倍率生成阶梯图，绝不凭电流臆测或静默代选其他电池。"}
              </div>
              {docs.length > 1 && (
                <Button kind="secondary" onClick={() => setSidebarTab("workset")}>
                  在左侧工作集切换倍率测试电池
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      <EcInspectorDrawer
        viewKey="rate"
        styleConfig={{ paletteMode: "categorical", hasY2: false }}
        analysisContent={analysisContent}
        focusedCex={primary}
        onEditMass={onEditMass}
        onOpenWorkInfo={onOpenWorkInfo}
      />
    </div>
  );
}
