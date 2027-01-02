/** 蓝电多电池循环性能 / 比容量–电压对比视图（Item 38：复用统一左侧工作集与右侧 Inspector，彻底消除第二道侧栏）。 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  CheckSquare,
  ChevronDown,
  Copy,
  Layers,
  RefreshCw,
  Table2,
} from "lucide-react";
import { Button, Segmented } from "../../../components/controls";
import { t } from "../../../i18n";
import { exportCexOriginCsv } from "../../../services/exports";
import { useSelectionStore, useUiStore } from "../../../stores";
import { beginLoadingToast } from "../../../stores/loadingToast";
import { useHubStore } from "../../hub/store";
import { openHubOverview } from "../../hub/performance/openHubOverview";
import { ecPublicationAxis } from "../../plot/publicationLabels";
import {
  EcLineChart,
  type EcChartExportActions,
  type EcChartMode,
  type EcSeries,
} from "../EcLineChart";
import { EcInspectorDrawer } from "../EcInspectorDrawer";
import type { EcExportCapabilities } from "../EcUnifiedExportMenu";
import { resolvePlotAxisRanges } from "../plotStyle";
import { keepOpen, samePath } from "../tabs";
import { CexPlot, described } from "./CexPlotView";
import { cyclingOptions, cyclingSources, DEFAULT_CYCLING } from "./cycling";
import { initialCheckedIds } from "./comparisonState";
import { CycleSelector } from "./CycleSelector";
import {
  CEX_COLUMNS,
  cexCommand,
  errorText,
  formatValue,
  scaled,
  unitLabel,
  type CexColumn,
  type CexCompareMode,
  type CexComparison,
  type CexCyclingMetric,
  type CexCyclingSummaryRow,
  type CexDirectionFilter,
  type CexDocument,
  type CexSeries,
  type Unit,
} from "./model";
import { sampleCategoricalStyle } from "./palettes";
import {
  buildOriginWideCsv,
  computeVoltageMetrics,
  disambiguateLabels,
  suggestShortSampleName,
  type OriginColumnSpec,
} from "./vqMetrics";
import { useEcWorkspaceStore, useViewPlotStyle } from "./workspaceStore";

type ActivationHandling = "keep" | "hide" | "align";

interface VqComparisonRow extends CexComparison {
  displayName: string;
  avgChargeV: number | null;
  avgDischargeV: number | null;
  polarizationMv: number | null;
}

const VQ_COMPARISON_COLUMNS: CexColumn<VqComparisonRow>[] = [
  { key: "displayName", label: "样品" },
  { key: "channel", label: "通道" },
  { key: "number", label: "循环" },
  ...(CEX_COLUMNS.cycles.filter((column) =>
    ["sqCharge", "sqDischarge", "efficiency"].includes(column.key),
  ) as unknown as CexColumn<VqComparisonRow>[]),
  { key: "avgChargeV", label: "平均充电电压", unit: "V" },
  { key: "avgDischargeV", label: "平均放电电压", unit: "V" },
  { key: "polarizationMv", label: "极化压差 ΔV (mV)" },
];

interface CyclingSummaryDisplayRow extends CexCyclingSummaryRow {
  displayName: string;
}

const CYCLING_SUMMARY_COLUMNS: CexColumn<CyclingSummaryDisplayRow>[] = [
  { key: "displayName", label: "样品" },
  { key: "baseCycle", label: "基准圈" },
  { key: "ice", label: "首效", unit: "%" },
  { key: "baseSqDischarge", label: "基准放电比容量", unit: "mAh/g" },
  { key: "endCycle", label: "末圈" },
  { key: "endSqDischarge", label: "末圈放电比容量", unit: "mAh/g" },
  { key: "retention", label: "容量保持率", unit: "%" },
  { key: "meanEfficiency", label: "平均库仑效率", unit: "%" },
  { key: "baseReason", label: "基准判别" },
];

const METRICS = Object.keys(t.ecPlot.compare.metrics) as CexCyclingMetric[];
const toggleClass = "h-7 shrink-0 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--selected)] aria-pressed:font-medium aria-pressed:text-[var(--accent)]";

const VQ_QUICK_CYCLES = [
  { key: "vqQuickFirst", expr: "1" },
  { key: "vqQuickBase", expr: "base" },
  { key: "vqQuick50", expr: "50" },
  { key: "vqQuick100", expr: "100" },
  { key: "vqQuickLast", expr: "r1" },
] as const;

type CompareResult =
  | { mode: "voltageCapacity"; series: CexSeries[]; rows: CexComparison[] }
  | {
      mode: "cycling";
      metric: CexCyclingMetric;
      metricLabel: string;
      metricUnit: Unit;
      showEfficiency: boolean;
      showCharge: boolean;
      showRetention: boolean;
      alignFromBase: boolean;
      hideActivation?: boolean;
      series: CexSeries[];
      summaryRows: CexCyclingSummaryRow[];
    };

export function CexComparisonView({
  docs,
  activeDocId,
  selectedIds = null,
  compareSeq = 0,
  fixedMode,
  active = true,
  onExportCapabilities,
  onEditMass,
  onOpenWorkInfo,
  l2LeadingSlot,
}: {
  docs: CexDocument[];
  activeDocId: string | null;
  selectedIds?: string[] | null;
  compareSeq?: number;
  fixedMode?: CexCompareMode;
  active?: boolean;
  onExportCapabilities?: (caps: EcExportCapabilities) => void;
  onEditMass?: (doc: CexDocument) => void;
  onOpenWorkInfo?: (doc: CexDocument) => void;
  l2LeadingSlot?: React.ReactNode;
}) {
  const overviewTarget = useSelectionStore((s) => s.overviewTarget);
  const notify = useUiStore((s) => s.showToast);
  const hubSamples = useHubStore((s) => s.samples);
  const hubEcLinks = useHubStore((s) => s.ecLinks);

  const checkedIdsList = useEcWorkspaceStore((s) => s.checkedIds);
  const setStoreCheckedIds = useEcWorkspaceStore((s) => s.setCheckedIds);
  const checkOnlyId = useEcWorkspaceStore((s) => s.checkOnlyId);
  const setSidebarTab = useEcWorkspaceStore((s) => s.setSidebarTab);
  const aliases = useEcWorkspaceStore((s) => s.aliases);
  const colorOverrides = useEcWorkspaceStore((s) => s.colorOverrides);
  const [internalMode, setInternalMode] = useState<CexCompareMode>(fixedMode ?? "cycling");
  const compareMode = fixedMode ?? internalMode;
  const viewKey = compareMode === "voltageCapacity" ? "vq" : "cycle";
  const [plotStyle] = useViewPlotStyle(viewKey);
  const paperViewMode = useEcWorkspaceStore((s) => s.paperViewMode);
  const openInspectorForAxis = useEcWorkspaceStore((s) => s.openInspectorForAxis);
  const setRenameTargetId = useEcWorkspaceStore((s) => s.setRenameTargetId);
  const clearedFor = useEcWorkspaceStore((s) => s.cycleClearedFor);
  const [requestedMetric, setMetric] = useState<CexCyclingMetric>(DEFAULT_CYCLING.metric);
  const [charge, setCharge] = useState<boolean>();
  const [ce, setCe] = useState<boolean>(DEFAULT_CYCLING.showEfficiency);
  const [retention, setRetention] = useState<boolean>(DEFAULT_CYCLING.showRetention);
  const [activationMode, setActivationMode] = useState<ActivationHandling>("keep");

  const [perFile, setPerFile] = useState<Record<string, string>>({});
  const [perBaseCycle, setPerBaseCycle] = useState<Record<string, string>>({});
  const [commonCycling, setCommonCycling] = useState("");
  // V-Q 对比默认第 1 圈，绝不自动乱抽多圈。
  const [commonVq, setCommonVq] = useState("1");
  const [vqDirection, setVqDirection] = useState<CexDirectionFilter>("both");
  const [ignoreRest, setIgnoreRest] = useState(true);
  const [useAh, setBase] = useState(false);
  const [chartModes, setChartModes] = useState<Record<CexCompareMode, EcChartMode>>({
    cycling: DEFAULT_CYCLING.mode,
    voltageCapacity: "line",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<CompareResult>();
  const drawSequence = useRef(0);
  const exportActionsRef = useRef<EcChartExportActions | null>(null);
  const lastSeqRef = useRef(compareSeq);

  // 显式外部 compare(ids) 仍走白名单 initialCheckedIds(selectedIds)，绝不自动全选。
  useEffect(() => {
    if (compareSeq === lastSeqRef.current) return;
    lastSeqRef.current = compareSeq;
    const whitelist = initialCheckedIds(selectedIds);
    setStoreCheckedIds([...whitelist]);
  }, [compareSeq, selectedIds, setStoreCheckedIds]);

  useEffect(() => {
    const open = new Set(docs.map((item) => item.id));
    setPerFile((prev) => keepOpen(prev, open));
    setPerBaseCycle((prev) => keepOpen(prev, open));
  }, [docs]);

  const checkedSet = useMemo(() => new Set(checkedIdsList), [checkedIdsList]);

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

  const aliasByDocId = useMemo(() => {
    const map: Record<string, string> = {};
    for (const doc of docs) map[doc.id] = displayNameOf(doc);
    return map;
  }, [docs, displayNameOf]);

  const sources = useMemo(
    () => compareMode === "cycling"
      ? cyclingSources(docs, checkedSet, activeDocId, clearedFor)
      : docs.filter((doc) => doc.counts.cycles > 0 && checkedSet.has(doc.id)),
    [docs, checkedSet, compareMode, activeDocId, clearedFor],
  );

  const activeDoc = useMemo(
    () => docs.find((d) => d.id === activeDocId && d.counts.cycles > 0) ?? null,
    [docs, activeDocId],
  );

  const chartMode = chartModes[compareMode];
  const { metric, missing, capacity, pair, showCharge, showEfficiency, showRetention } =
    cyclingOptions(sources, requestedMetric, charge, ce, retention);
  const alignFromBase = activationMode === "align";
  const hideActivation = activationMode === "hide";
  const base = useAh && !missing;
  const showUnitSelect = !missing && compareMode === "cycling" && (metric === "discharge" || metric === "charge");

  const cyclingRequest = useMemo(() => ({
    metric, showCharge, showEfficiency, showRetention, alignFromBase, hideActivation,
    cycles: commonCycling.trim(),
    sources: sources.map((doc) => ({
      id: doc.id,
      cycles: perFile[doc.id]?.trim() || commonCycling.trim(),
      baseCycle: perBaseCycle[doc.id]?.trim() ? Number(perBaseCycle[doc.id].trim()) : null,
    })),
  }), [metric, showCharge, showEfficiency, showRetention, alignFromBase, hideActivation, commonCycling, sources, perFile, perBaseCycle]);

  // 逐颗圈段允许先编辑再应用。导出使用画布对应的参数快照，不读取未应用的输入草稿。
  const appliedCycling = useRef(cyclingRequest);
  const draw = useCallback(async () => {
    if (!sources.length) return;
    const sequence = ++drawSequence.current;
    const loading = beginLoadingToast(
      compareMode === "cycling" ? "正在生成循环对比曲线…" : "正在生成比容量–电压对比曲线…",
      `${sources.length} 个文件`,
    );
    setBusy(true);
    setError("");
    try {
      if (compareMode === "cycling") {
        const rendered = await cexCommand<Extract<CompareResult, { mode: "cycling" }>>("compare", {
          mode: "cycling", ...cyclingRequest,
        });
        if (sequence === drawSequence.current) {
          appliedCycling.current = cyclingRequest;
          setResult(rendered);
        }
      } else {
        const rendered = await cexCommand<Extract<CompareResult, { mode: "voltageCapacity" }>>("compare", {
          mode: "voltageCapacity",
          direction: vqDirection,
          ignoreRest,
          sources: sources.map((doc) => ({
            id: doc.id,
            cycles: perFile[doc.id]?.trim() || commonVq.trim() || "1",
          })),
        });
        if (sequence === drawSequence.current) setResult({ ...rendered, mode: "voltageCapacity" });
      }
    } catch (failure) {
      if (sequence !== drawSequence.current) return;
      setResult(undefined);
      setError(errorText(failure));
    } finally {
      loading.finish();
      if (sequence === drawSequence.current) setBusy(false);
    }
  }, [
    sources, compareMode, cyclingRequest,
    commonCycling, commonVq, vqDirection, ignoreRest, perFile, perBaseCycle,
  ]);

  const autoKey = `${compareMode}:${metric}:${showCharge}:${showEfficiency}:${showRetention}:${activationMode}:${vqDirection}:${ignoreRest}:${commonVq}:${commonCycling}:${sources.map((d) => `${d.id}:${d.massMg}`).join(",")}`;
  const lastAutoRef = useRef("");
  useEffect(() => {
    if (!active) return;
    if (lastAutoRef.current === autoKey) return;
    lastAutoRef.current = autoKey;
    if (!sources.length) {
      drawSequence.current++;
      setResult(undefined);
      setBusy(false);
      setError("");
      return;
    }
    setResult(undefined);
    void draw();
  }, [active, autoKey, sources.length, draw]);

  const docIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    sources.forEach((doc, idx) => map.set(doc.id, idx));
    return map;
  }, [sources]);

  const cyclingSeries = useMemo<EcSeries[]>(() => {
    if (!result || result.mode !== "cycling") return [];
    const single = sources.length === 1;
    return result.series.map((s) => {
      const docId = s.group ?? s.id.split(":")[0];
      const idx = docIndexMap.get(docId) ?? 0;
      const key = s.metric ?? (s.axis === 1 ? "efficiency" : result.metric);
      const isCharge = key === "specificCharge" || key === "charge";
      const isCe = key === "efficiency";
      const isRetention = key === "retention";
      // 单颗按量纲配色，空心/实心和三角/方形区分同组指标。多颗沿用工作集颜色。
      const colorIndex = single ? (isCe || isRetention ? 2 : 0) : idx;
      const style = sampleCategoricalStyle(plotStyle.categoricalPalette, colorIndex);
      const color = colorOverrides[docId] || style.color;
      const unit: Unit = s.metricUnit ?? (s.axis === 1 ? "%" : result.metricUnit);
      const sampleLabel = aliasByDocId[docId] || s.name;
      const title = isCe && plotStyle.language === "en" ? "CE" : ecPublicationAxis(t.ecPlot.compare.metrics[key], plotStyle.language);
      const name = `${sampleLabel} · ${title}`;
      return {
        key: s.id,
        name,
        yAxisIndex: s.axis,
        data: s.points.map(([x, y]) => [x, scaled(y, unit, base)]),
        color,
        dashed: s.dashed,
        lineType: isCharge ? "dashed" : isRetention ? "dotted" : s.dashed ? "dashed" : style.lineType,
        symbol: isCe ? "triangle" : isRetention ? "rect" : "circle",
        hollow: isCharge && chartMode !== "line",
        ce: isCe && s.axis === 1,
      };
    });
  }, [result, base, sources.length, chartMode, docIndexMap, plotStyle.categoricalPalette, plotStyle.language, colorOverrides, aliasByDocId]);

  const autoBaseMap = useMemo(() => {
    const map = new Map<string, number | null>();
    if (result?.mode === "cycling") {
      for (const row of result.summaryRows) map.set(row.id, row.autoBaseCycle);
    }
    return map;
  }, [result]);

  const cyclingSummaryRows = useMemo<CyclingSummaryDisplayRow[]>(() => {
    if (!result || result.mode !== "cycling") return [];
    return result.summaryRows.map((row) => ({
      ...row,
      displayName: aliasByDocId[row.id] || row.name || row.filename,
    }));
  }, [result, aliasByDocId]);

  const vqSummaryRows = useMemo<VqComparisonRow[]>(() => {
    if (!result || result.mode !== "voltageCapacity") return [];
    return result.rows.map((row) => {
      const vm = computeVoltageMetrics(row);
      return {
        ...row,
        displayName: aliasByDocId[row.id] || row.filename,
        avgChargeV: vm.avgChargeV,
        avgDischargeV: vm.avgDischargeV,
        polarizationMv: vm.polarizationMv == null ? null : Number(vm.polarizationMv.toFixed(1)),
      };
    });
  }, [result, aliasByDocId]);

  const copySummary = useCallback(async () => {
    if (!result) return;
    const text = result.mode === "cycling"
      ? [
          CYCLING_SUMMARY_COLUMNS.map((c) => c.unit ? `${c.label} (${unitLabel(c.unit, base)})` : c.label),
          ...cyclingSummaryRows.map((row) => CYCLING_SUMMARY_COLUMNS.map(({ key, unit }) => formatValue(row[key], unit, base))),
        ].map((row) => row.join("\t")).join("\n")
      : [
          VQ_COMPARISON_COLUMNS.map((c) => c.unit ? `${c.label} (${unitLabel(c.unit, base)})` : c.label),
          ...vqSummaryRows.map((row) => VQ_COMPARISON_COLUMNS.map(({ key, unit }) => formatValue(row[key], unit, base))),
        ].map((row) => row.join("\t")).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      notify("success", result.mode === "cycling" ? "已复制循环汇总表" : "已复制对比表");
    } catch (failure) {
      notify("error", errorText(failure));
    }
  }, [result, base, cyclingSummaryRows, vqSummaryRows, notify]);

  const exportOrigin = useCallback(async () => {
    if (!sources.length) {
      notify("error", "请先在左侧工作集勾选至少一颗电池");
      return;
    }
    try {
      if (compareMode === "cycling" && result?.mode === "cycling") {
        const buildCyclingCsv = () => {
          const cycleSet = new Set<number>();
          for (const s of result.series) {
            for (const [x] of s.points) cycleSet.add(x);
          }
          const cycles = [...cycleSet].sort((a, b) => a - b);
          const cols: OriginColumnSpec[] = [
            {
              longName: alignFromBase ? "Formal Cycle" : "Cycle",
              unit: "",
              comment: alignFromBase ? "Aligned from formal cycle 1" : hideActivation ? "Activation hidden" : "All cycles",
              values: cycles,
            },
          ];
          const inputs = appliedCycling.current.sources;
          const names = disambiguateLabels(inputs.map(({ id }) => aliasByDocId[id]));
          const labels = new Map(inputs.map(({ id }, i) => [id, names[i]]));
          for (const s of result.series) {
            const docId = s.group ?? s.id.split(":")[0];
            const label = labels.get(docId) ?? s.name;
            const key = s.metric ?? (s.axis === 1 ? "efficiency" : result.metric);
            const unit = s.metricUnit ?? (s.axis === 1 ? "%" : result.metricUnit);
            const ptMap = new Map<number, number | null>();
            for (const [x, y] of s.points) ptMap.set(x, scaled(y, unit, base));
            cols.push({
              longName: `${label}_${key === "efficiency" && s.axis === 1 ? "CE" : key}`,
              unit: unitLabel(unit, base),
              comment: `${label} · ${s.metricLabel ?? t.ecPlot.compare.metrics[key]}`,
              values: cycles.map((c) => ptMap.get(c) ?? null),
            });
          }
          return buildOriginWideCsv(cols);
        };
        const res = await exportCexOriginCsv(
          "cex.compare_export_origin",
          `蓝电循环对比-${metric}-Origin.csv`,
          {
            ...appliedCycling.current,
            baseUnits: base,
            sources: appliedCycling.current.sources.map((source) => ({ ...source, label: aliasByDocId[source.id] })),
          },
          buildCyclingCsv,
        );
        if (!res.cancelled) {
          notify(res.ok ? "success" : "error", res.ok ? t.ecPlot.dqdv.originExported : (res.error ?? "导出失败"));
        }
      } else if (compareMode === "voltageCapacity") {
        const missingMassDocs = sources.filter((d) => d.massMg == null);
        if (missingMassDocs.length === sources.length) {
          notify("error", "所选电池均未填写活性物质质量，请先补填质量再导出比容量 Origin 宽表");
          return;
        }
        const buildVqCsv = () => {
          const cols: OriginColumnSpec[] = [];
          for (const s of result?.mode === "voltageCapacity" ? result.series : []) {
            const docId = s.id.split(":")[0];
            const label = aliasByDocId[docId] || s.name;
            const isDis = s.direction === "discharge" || /放电/.test(s.name);
            const tag = `${label}_${isDis ? "Dis" : "Chg"}`;
            cols.push({ longName: `Q_${tag}`, unit: "mAh/g", comment: s.name, values: s.points.map(([x]) => x) });
            cols.push({ longName: `V_${tag}`, unit: "V", comment: s.name, values: s.points.map(([, y]) => y) });
          }
          return buildOriginWideCsv(cols);
        };
        const res = await exportCexOriginCsv(
          "cex.export_vq_origin",
          "蓝电比容量电压对比-Origin.csv",
          {
            direction: vqDirection,
            ignoreRest,
            sources: sources.map((doc) => ({
              id: doc.id,
              label: displayNameOf(doc),
              cycles: perFile[doc.id]?.trim() || commonVq.trim() || "1",
            })),
          },
          buildVqCsv,
        );
        if (!res.cancelled) {
          notify(res.ok ? "success" : "error", res.ok ? t.ecPlot.dqdv.originExported : (res.error ?? "导出失败"));
        }
      }
    } catch (err) {
      notify("error", errorText(err));
    }
  }, [
    sources, compareMode, result, alignFromBase, hideActivation, aliasByDocId, base, metric,
    perFile, displayNameOf,
    vqDirection, ignoreRest, commonVq, notify,
  ]);

  const hasChartData = Boolean(
    result && (result.mode === "cycling" ? cyclingSeries.length > 0 : result.series.length > 0),
  );

  useEffect(() => {
    if (!active || !onExportCapabilities) return;
    onExportCapabilities({
      canQuickImage: hasChartData,
      onQuickPng: () => void exportActionsRef.current?.quickPng(),
      onQuickSvg: () => void exportActionsRef.current?.quickSvg(),
      canOriginCsv: hasChartData,
      originLabel: compareMode === "cycling" ? "导出循环 Origin 宽表 CSV" : "导出 V-Q Origin 宽表 CSV",
      onOriginCsv: () => void exportOrigin(),
      canPublication: hasChartData,
      onPublication: () => exportActionsRef.current?.openPublication(),
    });
  }, [active, onExportCapabilities, hasChartData, compareMode, exportOrigin]);

  const handleLegendClickRename = useCallback(
    (seriesName: string) => {
      const cleaned = seriesName.replace(/\s*·\s*(CE|库仑效率|充电|放电|Charge|Discharge)$/, "").replace(/\s*\([^)]+\)$/, "").trim();
      const matched = sources.find((d) => seriesName.startsWith(`${displayNameOf(d)} · `))
        ?? sources.find((d) => displayNameOf(d) === cleaned || seriesName.startsWith(displayNameOf(d)));
      if (!matched) return;
      setSidebarTab("workset");
      setRenameTargetId(matched.id);
    },
    [sources, displayNameOf, setSidebarTab, setRenameTargetId],
  );

  const axisResolved = useMemo(() => resolvePlotAxisRanges(plotStyle), [plotStyle]);
  const cmp = t.ecPlot.compare;
  const maxCyclesInSelected = sources.reduce((m, d) => Math.max(m, d.counts.cycles), activeDoc?.counts.cycles ?? 100);
  const cycleCapableCount = docs.filter((d) => d.counts.cycles > 0).length;
  const leftLabel = result?.mode === "cycling" && result.showCharge
    ? (result.metricUnit === "mAh/g" ? cmp.specific : cmp.capacity) : undefined;
  const rightLabel = result?.mode === "cycling" && result.showRetention
    ? (result.showEfficiency ? cmp.percentAxis : cmp.metrics.retention)
    : result?.mode === "cycling" && result.showEfficiency ? cmp.metrics.efficiency : undefined;
  const missingMassCount = sources.filter((d) => d.massMg == null).length;

  const analysisContent = (
    <div className="space-y-3">
      {compareMode === "cycling" ? (
        <>
          <div className="space-y-2 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5">
            <div className="text-[11px] font-semibold text-[var(--text-secondary)]">活化圈与圈段设置</div>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[var(--text-secondary)]">默认圈段（留空为全部圈）</span>
              <input
                className="cex-input h-7 text-[11px]"
                value={commonCycling}
                placeholder="全部 · 如 1-200 或 4-100"
                onChange={(event) => setCommonCycling(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") void draw(); }}
              />
            </label>
            <div className="space-y-1">
              <span className="text-[11px] text-[var(--text-secondary)]">{cmp.activationMode}</span>
              <div className="grid gap-1">
                {([
                  ["keep", cmp.activationKeep],
                  ["hide", cmp.activationHide],
                  ["align", cmp.activationAlign],
                ] as [ActivationHandling, string][]).map(([val, label]) => (
                  <label
                    key={val}
                    className={`flex cursor-pointer items-center gap-2 rounded-[var(--radius-input)] border px-2 py-1 text-[11px] ${
                      activationMode === val
                        ? "border-[var(--accent)] bg-[var(--selected)] text-[var(--text-primary)]"
                        : "border-[var(--divider)] bg-[var(--bg-sidebar)]/40 text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                    }`}
                  >
                    <input
                      type="radio"
                      name="cex-activation-mode"
                      checked={activationMode === val}
                      onChange={() => setActivationMode(val)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px] text-[var(--text-secondary)]">
              <span>线型</span>
              <select
                aria-label="绘图样式"
                className="cex-input h-6 text-[11px]"
                value={chartMode}
                onChange={(e) => setChartModes((prev) => ({ ...prev, cycling: e.target.value as EcChartMode }))}
              >
                <option value="lineAndPoints">点线</option>
                <option value="line">折线</option>
                <option value="scatter">散点</option>
              </select>
            </div>
            {showUnitSelect && (
              <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
                <span>容量单位</span>
                <select
                  aria-label="电化学单位"
                  className="cex-input h-6 text-[11px]"
                  value={base ? "base" : "milli"}
                  onChange={(event) => setBase(event.target.value === "base")}
                >
                  <option value="milli">mAh</option>
                  <option value="base">Ah</option>
                </select>
              </div>
            )}
          </div>

          {sources.length > 0 && (
            <div className="space-y-1.5 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[var(--text-secondary)]">逐电池圈段与基准圈覆写</span>
                <button
                  type="button"
                  onClick={() => void draw()}
                  disabled={busy}
                  className="text-[11px] font-medium text-[var(--accent)] hover:underline"
                >
                  应用刷新
                </button>
              </div>
              <div className="space-y-1.5">
                {sources.map((doc) => {
                  const autoBase = autoBaseMap.get(doc.id);
                  return (
                    <div key={doc.id} className="space-y-1 rounded-[var(--radius-input)] border border-[var(--divider)]/70 p-1.5 text-[11px]">
                      <div className="truncate font-medium text-[var(--text-primary)]">{displayNameOf(doc)}</div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <input
                          className="cex-input h-6 text-[11px]"
                          aria-label={`${doc.name} 圈段`}
                          placeholder="默认全圈"
                          value={perFile[doc.id] ?? ""}
                          onChange={(e) => setPerFile((prev) => ({ ...prev, [doc.id]: e.target.value }))}
                          onKeyDown={(e) => { if (e.key === "Enter") void draw(); }}
                        />
                        <input
                          type="number"
                          min={1}
                          max={doc.counts.cycles}
                          className="cex-input h-6 text-[11px] tabular-nums"
                          aria-label={`${doc.name} 基准圈`}
                          placeholder={autoBase != null ? `基准 C${autoBase}` : "基准自动"}
                          value={perBaseCycle[doc.id] ?? ""}
                          onChange={(e) => setPerBaseCycle((prev) => ({ ...prev, [doc.id]: e.target.value }))}
                          onKeyDown={(e) => { if (e.key === "Enter") void draw(); }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {cyclingSummaryRows.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[var(--text-secondary)]">循环性能汇总</span>
                <button
                  type="button"
                  onClick={() => void copySummary()}
                  className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline"
                >
                  <Copy size={11} /> 复制 TSV
                </button>
              </div>
              <div className="max-h-56 overflow-auto rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)]">
                <table className="w-full text-left text-[11px] tabular-nums">
                  <thead className="sticky top-0 bg-[var(--bg-sidebar)] text-[var(--text-secondary)]">
                    <tr>
                      <th className="whitespace-nowrap px-2 py-1">样品</th>
                      <th className="whitespace-nowrap px-2 py-1">首效</th>
                      <th className="whitespace-nowrap px-2 py-1">基准</th>
                      <th className="whitespace-nowrap px-2 py-1">保持率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cyclingSummaryRows.map((row) => (
                      <tr key={row.id} className="border-t border-[var(--divider)]">
                        <td className="max-w-24 truncate px-2 py-1 font-medium" title={row.displayName}>{row.displayName}</td>
                        <td className="whitespace-nowrap px-2 py-1">{formatValue(row.ice, "%", base)}</td>
                        <td className="whitespace-nowrap px-2 py-1">{row.baseCycle != null ? `C${row.baseCycle}` : "—"}</td>
                        <td className="whitespace-nowrap px-2 py-1 font-medium text-[var(--text-primary)]">
                          {row.retention != null ? `${row.retention.toFixed(1)}%` : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="space-y-2 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5">
            <div className="text-[11px] font-semibold text-[var(--text-secondary)]">V-Q 多电池对比设置</div>
            <label className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
              <span>充放电方向</span>
              <select
                aria-label="充放电方向"
                className="cex-input h-6 text-[11px]"
                value={vqDirection}
                onChange={(event) => setVqDirection(event.target.value as CexDirectionFilter)}
              >
                <option value="both">充放电</option>
                <option value="charge">仅充电</option>
                <option value="discharge">仅放电</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
              <input type="checkbox" checked={ignoreRest} onChange={(event) => setIgnoreRest(event.target.checked)} />
              <span>忽略圈末静置段</span>
            </label>
            <label className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
              <span>线型</span>
              <select
                aria-label="绘图样式"
                className="cex-input h-6 text-[11px]"
                value={chartMode}
                onChange={(e) => setChartModes((prev) => ({ ...prev, voltageCapacity: e.target.value as EcChartMode }))}
              >
                <option value="line">折线</option>
                <option value="lineAndPoints">点线</option>
                <option value="scatter">散点</option>
              </select>
            </label>
          </div>

          {sources.length > 0 && (
            <div className="space-y-1.5 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[var(--text-secondary)]">逐电池选圈覆写</span>
                <button
                  type="button"
                  onClick={() => void draw()}
                  disabled={busy}
                  className="text-[11px] font-medium text-[var(--accent)] hover:underline"
                >
                  应用刷新
                </button>
              </div>
              {sources.map((doc) => (
                <div key={doc.id} className="flex items-center gap-1.5 text-[11px]">
                  <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">{displayNameOf(doc)}</span>
                  <input
                    className="cex-input h-6 w-20 text-[11px] tabular-nums"
                    placeholder={`默认 ${commonVq || "1"}`}
                    value={perFile[doc.id] ?? ""}
                    onChange={(e) => setPerFile((prev) => ({ ...prev, [doc.id]: e.target.value }))}
                    onKeyDown={(e) => { if (e.key === "Enter") void draw(); }}
                  />
                </div>
              ))}
            </div>
          )}

          {vqSummaryRows.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[var(--text-secondary)]">平均电压与极化 ΔV</span>
                <button
                  type="button"
                  onClick={() => void copySummary()}
                  className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline"
                >
                  <Copy size={11} /> 复制 TSV
                </button>
              </div>
              <div className="max-h-56 overflow-auto rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)]">
                <table className="w-full text-left text-[11px] tabular-nums">
                  <thead className="sticky top-0 bg-[var(--bg-sidebar)] text-[var(--text-secondary)]">
                    <tr>
                      <th className="whitespace-nowrap px-2 py-1">样品</th>
                      <th className="whitespace-nowrap px-2 py-1">首放</th>
                      <th className="whitespace-nowrap px-2 py-1">首效</th>
                      <th className="whitespace-nowrap px-2 py-1">ΔV(mV)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {vqSummaryRows.map((row) => (
                      <tr key={`${row.id}:${row.number}`} className="border-t border-[var(--divider)]">
                        <td className="max-w-24 truncate px-2 py-1 font-medium" title={row.displayName}>{row.displayName}</td>
                        <td className="whitespace-nowrap px-2 py-1">{formatValue(row.sqDischarge, "mAh/g", base)}</td>
                        <td className="whitespace-nowrap px-2 py-1">{formatValue(row.efficiency, "%", base)}</td>
                        <td className="whitespace-nowrap px-2 py-1">{row.polarizationMv != null ? row.polarizationMv.toFixed(1) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* L2 轻量单行语境条（38px，绝不换行） */}
        <div
          data-ec-l2-strip={compareMode === "cycling" ? "cycle" : "vq-multi"}
          className="flex h-[38px] shrink-0 flex-nowrap items-center gap-1.5 overflow-x-auto whitespace-nowrap border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/55 px-3 text-[12px]"
        >
          {l2LeadingSlot}
          {!fixedMode && (
            <Segmented<CexCompareMode>
              value={compareMode}
              onChange={setInternalMode}
              options={[
                { value: "cycling", label: "循环性能" },
                { value: "voltageCapacity", label: "比容量–电压" },
              ]}
            />
          )}

          {compareMode === "cycling" ? (
            <>
              <select aria-label={cmp.moreMetrics} className="cex-input h-7 shrink-0 text-[11px]"
                value={metric} onChange={(e) => setMetric(e.target.value as CexCyclingMetric)}>
                {METRICS.map((key) => (
                  <option key={key} value={key} disabled={!!missing && key.startsWith("specific")}>
                    {cmp.metrics[key]}{key === "charge" || key === "discharge" ? " (mAh)" : ""}
                  </option>
                ))}
              </select>
              {pair && (
                <button type="button" className={toggleClass} aria-pressed={showCharge} data-ec-overlay="charge"
                  onClick={() => setCharge(!showCharge)}>
                  {metric === "specificDischarge" ? cmp.metrics.specificCharge : cmp.metrics.charge}
                </button>
              )}
              {capacity && (
                <>
                  <button type="button" className={toggleClass} aria-pressed={showEfficiency} data-ec-overlay="ce"
                    onClick={() => setCe(!showEfficiency)}>{cmp.rightAxisCe}</button>
                  <button type="button" className={toggleClass} aria-pressed={showRetention} data-ec-overlay="retention"
                    onClick={() => setRetention(!showRetention)}>{showRetention ? cmp.metrics.retention : cmp.addRetention}</button>
                </>
              )}
              <button type="button" className={toggleClass} aria-pressed={activationMode !== "keep"} title={cmp.activationHide}
                data-ec-overlay="hide" onClick={() => setActivationMode((prev) => prev === "hide" ? "keep" : "hide")}>
                {alignFromBase ? cmp.align : cmp.hide}
              </button>
              {missing && onEditMass && (
                <button type="button" className="shrink-0 text-[11px] text-[var(--accent)] hover:underline"
                  title={cmp.fallbackMass} onClick={() => onEditMass(missing)}>{cmp.fillMass}</button>
              )}
            </>
          ) : (
            <>
              <div className="flex shrink-0 items-center gap-1">
                {VQ_QUICK_CYCLES.map((item) => {
                  const isOn = commonVq.trim().toLowerCase() === item.expr;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      className={
                        isOn
                          ? "h-7 shrink-0 rounded-[var(--radius-control)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
                          : "h-7 shrink-0 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                      }
                      onClick={() => setCommonVq(item.expr)}
                    >
                      {cmp[item.key]}
                    </button>
                  );
                })}
              </div>
              <Popover.Root>
                <Popover.Trigger asChild>
                  <button
                    type="button"
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                  >
                    <span>更多圈号 ({commonVq || "1"})</span>
                    <ChevronDown size={11} />
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content align="start" sideOffset={6} className="capsule-popover z-50 w-96 p-3">
                    <CycleSelector
                      total={maxCyclesInSelected}
                      value={commonVq === "base" ? "" : commonVq}
                      onChange={(expr) => setCommonVq(expr || "1")}
                      placeholder={commonVq === "base" ? "正式首圈（各自基准圈）" : "默认 1 · 如 1,50,100"}
                      ariaLabel="对比比容量选圈器"
                    />
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            </>
          )}

          <span className="flex-1" />
          <span className="truncate text-[11px] tabular-nums text-[var(--text-secondary)]">
            {sources.length === 1 ? cmp.current : cmp.selectedCount(sources.length, cycleCapableCount)}
          </span>
          <Button
            kind="ghost"
            className="h-7 shrink-0 px-2 text-[11px]"
            disabled={!sources.length || busy}
            onClick={() => void draw()}
          >
            <RefreshCw size={12} className={busy ? "animate-spin" : ""} />
            刷新
          </Button>
        </div>

        {missingMassCount > 0 && compareMode === "voltageCapacity" && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--divider)] bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] px-3 py-1 text-[11px] text-[var(--warning-text)]">
            <span>有 {missingMassCount} 颗已选电池缺少活性物质质量，比容量曲线暂不绘制。</span>
            {onEditMass && (
              <button
                type="button"
                onClick={() => {
                  const target = sources.find((d) => d.massMg == null);
                  if (target) onEditMass(target);
                }}
                className="shrink-0 font-medium text-[var(--accent)] hover:underline"
              >
                去补填质量
              </button>
            )}
          </div>
        )}

        {/* 主画布 */}
        <div className="relative min-h-0 flex-1 p-2">
          {!sources.length ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--selected)] text-[var(--accent)]">
                <Layers size={20} />
              </div>
              <div className="text-[14px] font-semibold text-[var(--text-primary)]">{cmp.emptyTitle}</div>
              <div className="max-w-md text-[12px] leading-relaxed text-[var(--text-secondary)]">
                {cmp.emptySub(cycleCapableCount)}
              </div>
              <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                {activeDoc && (
                  <Button kind="primary" onClick={() => compareMode === "cycling" ? useEcWorkspaceStore.getState().setActiveView("cycle") : checkOnlyId(activeDoc.id)}>
                    <CheckSquare size={13} />
                    {compareMode === "cycling" ? cmp.loadCurrent : cmp.checkCurrent}
                  </Button>
                )}
                <Button kind="secondary" onClick={() => setSidebarTab("workset")}>
                  在左侧工作集勾选电池
                </Button>
                {overviewTarget && (
                  <Button kind="ghost" onClick={() => openHubOverview({ entry: "hub" })}>
                    <Table2 size={13} />
                    返回性能总览
                  </Button>
                )}
              </div>
            </div>
          ) : error ? (
            <div role="alert" className="grid h-full place-items-center p-6 text-center text-[13px] text-[var(--danger-text)]">
              {error}
            </div>
          ) : result?.mode === "cycling" && cyclingSeries.length > 0 ? (
            <EcLineChart
              series={cyclingSeries}
              mode={chartMode}
              height="100%"
              xName={ecPublicationAxis(alignFromBase ? "正式循环序号" : "循环序号", plotStyle.language)}
              y1Name={ecPublicationAxis(described(leftLabel ?? result.metricLabel, result.metricUnit, base), plotStyle.language)}
              y2Name={rightLabel ? ecPublicationAxis(described(rightLabel, "%", false), plotStyle.language) : undefined}
              paperTopCeBand={paperViewMode && result.showEfficiency}
              xMinInterval={1}
              xRange={axisResolved.xRange}
              y1Range={axisResolved.y1Range}
              y2Range={axisResolved.y2Range}
              xInterval={axisResolved.xInterval}
              y1Interval={axisResolved.y1Interval}
              zeroLine={false}
              symmetricY={false}
              plotStyle={plotStyle}
              paperPreview={paperViewMode}
              onAxisTitleClick={openInspectorForAxis}
              onLegendClickRename={handleLegendClickRename}
              hideFloatingExport
              exportActionsRef={exportActionsRef}
              exportName={`蓝电循环对比-${result.metric}`}
            />
          ) : result?.mode === "voltageCapacity" && result.series.length > 0 ? (
            <CexPlot
              result={result.series}
              kind="voltageCapacity"
              base={base}
              mode={chartMode}
              plotStyle={plotStyle}
              paperPreview={paperViewMode}
              exportActionsRef={exportActionsRef}
              onAxisTitleClick={openInspectorForAxis}
              onLegendClickRename={handleLegendClickRename}
              isMultiSample
              aliasByDocId={aliasByDocId}
              colorOverrides={colorOverrides}
              exportName="蓝电比容量电压对比"
            />
          ) : (
            <div role="status" className="grid h-full place-items-center text-[13px] text-[var(--text-secondary)]">
              {busy ? "正在加载对比曲线…" : "所选文件暂无可绘制的数据"}
            </div>
          )}
        </div>
      </div>

      <EcInspectorDrawer
        viewKey={viewKey}
        styleConfig={{
          paletteMode: "categorical",
          showChargeDischarge: compareMode === "voltageCapacity",
          hasY2: compareMode === "cycling" && (showEfficiency || showRetention),
        }}
        analysisContent={analysisContent}
        focusedCex={activeDoc}
        onEditMass={onEditMass}
        onOpenWorkInfo={onOpenWorkInfo}
      />
    </div>
  );
}
