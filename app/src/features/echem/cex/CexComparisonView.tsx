/** 蓝电多电池循环性能 / 比容量–电压对比视图（白名单勾选，绝不默认全选乱画）。 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  ArrowLeft, CheckSquare, Download, FileSpreadsheet, Layers, Pencil, Search, Table2,
} from "lucide-react";
import { Button, Segmented } from "../../../components/controls";
import { t } from "../../../i18n";
import { exportCexOriginCsv } from "../../../services/exports";
import { useSelectionStore, useUiStore } from "../../../stores";
import { beginLoadingToast } from "../../../stores/loadingToast";
import { useHubStore } from "../../hub/store";
import { openHubOverview } from "../../hub/performance/openHubOverview";
import { ecPublicationAxis } from "../../plot/publicationLabels";
import { EcChartModeSelect, EcLineChart, type EcChartMode, type EcSeries } from "../EcLineChart";
import { EcPlotStylePopover } from "../EcPlotStylePopover";
import { createDefaultPlotStyle, resolvePlotAxisRanges, type EcPlotStyle } from "../plotStyle";
import { keepOpen, samePath } from "../tabs";
import { CexTable } from "./CexDataPane";
import { CexMassDialog } from "./CexDialogs";
import { CexPlot, described } from "./CexPlotView";
import {
  initialCheckedIds,
  needsSelectAllConfirm,
  pruneClosedCheckedIds,
} from "./comparisonState";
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
import { getCategoricalPalette, sampleCategoricalStyle } from "./palettes";
import {
  buildOriginWideCsv,
  computeVoltageMetrics,
  suggestShortSampleName,
  type OriginColumnSpec,
} from "./vqMetrics";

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
  ...CEX_COLUMNS.cycles.filter((column) =>
    ["sqCharge", "sqDischarge", "efficiency"].includes(column.key),
  ) as unknown as CexColumn<VqComparisonRow>[],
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

const PRIMARY_METRICS: { value: CexCyclingMetric; label: string }[] = [
  { value: "specificDischarge", label: "放电比容量" },
  { value: "retention", label: "容量保持率" },
  { value: "efficiency", label: "库仑效率" },
];

const EXTRA_METRICS: { value: CexCyclingMetric; label: string }[] = [
  { value: "specificCharge", label: "充电比容量 (mAh/g)" },
  { value: "discharge", label: "放电容量 (mAh)" },
  { value: "charge", label: "充电容量 (mAh)" },
];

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
      alignFromBase: boolean;
      hideActivation?: boolean;
      series: CexSeries[];
      summaryRows: CexCyclingSummaryRow[];
    };

export function CexComparisonView({
  docs,
  activeDocId,
  selectedIds,
  compareSeq,
}: {
  docs: CexDocument[];
  activeDocId: string | null;
  selectedIds: string[] | null;
  compareSeq: number;
}) {
  const overviewTarget = useSelectionStore((s) => s.overviewTarget);
  const notify = useUiStore((s) => s.showToast);
  const hubSamples = useHubStore((s) => s.samples);
  const hubEcLinks = useHubStore((s) => s.ecLinks);

  const [compareMode, setCompareMode] = useState<CexCompareMode>("cycling");
  const [metric, setMetric] = useState<CexCyclingMetric>("specificDischarge");
  const [showEfficiency, setShowEfficiency] = useState(false);
  const [activationMode, setActivationMode] = useState<ActivationHandling>("keep");
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => initialCheckedIds(selectedIds));
  const [searchQuery, setSearchQuery] = useState("");
  const [confirmSelectAll, setConfirmSelectAll] = useState(false);
  const [aliases, setAliases] = useState<Record<string, string>>({});
  const [editingAliasId, setEditingAliasId] = useState<string | null>(null);
  const [colorOverrides, setColorOverrides] = useState<Record<string, string>>({});
  const [massDialogDoc, setMassDialogDoc] = useState<CexDocument | null>(null);
  const [plotStyle, setPlotStyle] = useState<EcPlotStyle>(() =>
    createDefaultPlotStyle({ mergeCycleLegend: true, chargeDischargeStyle: "solid" }),
  );
  const exportTriggerRef = useRef<(() => void) | null>(null);

  // 仅响应外部显式 compare(ids)（compareSeq 递增）时更新白名单；无显式参数时不自动全选。
  useEffect(() => {
    if (selectedIds) {
      setCheckedIds(new Set(selectedIds));
    } else if (compareSeq > 0) {
      setCheckedIds(new Set());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareSeq]);

  const [perFile, setPerFile] = useState<Record<string, string>>({});
  const [perBaseCycle, setPerBaseCycle] = useState<Record<string, string>>({});
  const [commonCycling, setCommonCycling] = useState("");
  const [commonVq, setCommonVq] = useState("1");
  const [vqDirection, setVqDirection] = useState<CexDirectionFilter>("both");
  const [ignoreRest, setIgnoreRest] = useState(true);
  const [base, setBase] = useState(false);
  const [chartModes, setChartModes] = useState<Record<CexCompareMode, EcChartMode>>({
    cycling: "lineAndPoints",
    voltageCapacity: "line",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<CompareResult>();
  const drawSequence = useRef(0);

  // 清理已关闭的文件 ID；新开标签绝不自动勾进白名单！
  useEffect(() => {
    const open = new Set(docs.map((item) => item.id));
    setCheckedIds((prev) => pruneClosedCheckedIds(prev, open));
    setPerFile((prev) => keepOpen(prev, open));
    setPerBaseCycle((prev) => keepOpen(prev, open));
    setAliases((prev) => keepOpen(prev, open));
    setColorOverrides((prev) => keepOpen(prev, open));
  }, [docs]);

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
    () => docs.filter((doc) => doc.counts.cycles > 0 && checkedIds.has(doc.id)),
    [docs, checkedIds],
  );

  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return docs;
    return docs.filter((doc) => {
      const shortName = displayNameOf(doc).toLowerCase();
      return (
        shortName.includes(q)
        || doc.filename.toLowerCase().includes(q)
        || doc.channel.toLowerCase().includes(q)
        || doc.name.toLowerCase().includes(q)
      );
    });
  }, [docs, searchQuery, displayNameOf]);

  const activeDoc = useMemo(
    () => docs.find((d) => d.id === activeDocId && d.counts.cycles > 0) ?? docs.find((d) => d.counts.cycles > 0) ?? null,
    [docs, activeDocId],
  );

  const chartMode = chartModes[compareMode];
  const canOverlayCe = metric !== "retention" && metric !== "efficiency";
  const alignFromBase = activationMode === "align";
  const hideActivation = activationMode === "hide";
  const showUnitSelect = compareMode === "cycling" && (metric === "discharge" || metric === "charge");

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
          mode: "cycling",
          metric,
          showEfficiency: canOverlayCe && showEfficiency,
          alignFromBase,
          hideActivation,
          cycles: commonCycling.trim(),
          sources: sources.map((doc) => ({
            id: doc.id,
            cycles: perFile[doc.id]?.trim() || commonCycling.trim(),
            baseCycle: perBaseCycle[doc.id]?.trim() ? Number(perBaseCycle[doc.id].trim()) : null,
          })),
        });
        if (sequence === drawSequence.current) setResult(rendered);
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
    sources, compareMode, metric, canOverlayCe, showEfficiency, alignFromBase, hideActivation,
    commonCycling, commonVq, vqDirection, ignoreRest, perFile, perBaseCycle,
  ]);

  // 只有当用户勾选了至少 1 个电池时才触发后端请求；空勾选零请求。
  const autoKey = `${compareMode}:${metric}:${showEfficiency}:${activationMode}:${vqDirection}:${ignoreRest}:${commonVq}:${sources.map((d) => `${d.id}:${d.massMg}`).join(",")}`;
  const lastAutoRef = useRef("");
  useEffect(() => {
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
  }, [autoKey, sources.length, draw]);

  const docIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    sources.forEach((doc, idx) => map.set(doc.id, idx));
    return map;
  }, [sources]);

  const cyclingSeries = useMemo<EcSeries[]>(() => {
    if (!result || result.mode !== "cycling") return [];
    const ceSuffix = plotStyle.language === "en" ? "CE" : "库仑效率";
    return result.series.map((s) => {
      const docId = s.group ?? s.id.split(":")[0];
      const idx = docIndexMap.get(docId) ?? 0;
      const style = sampleCategoricalStyle(plotStyle.categoricalPalette, idx);
      const color = colorOverrides[docId] || style.color;
      const unit: Unit = s.axis === 1 ? "%" : result.metricUnit;
      const sampleLabel = aliasByDocId[docId] || s.name;
      const name = s.axis === 1 ? `${sampleLabel} · ${ceSuffix}` : sampleLabel;
      return {
        key: s.id,
        name,
        yAxisIndex: s.axis,
        data: s.points.map(([x, y]) => [x, scaled(y, unit, base)]),
        color,
        dashed: s.dashed,
        lineType: s.dashed ? "dashed" : style.lineType,
        symbol: s.axis === 1 ? "triangle" : style.symbol,
      };
    });
  }, [result, base, docIndexMap, plotStyle.categoricalPalette, plotStyle.language, colorOverrides, aliasByDocId]);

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

  async function copySummary() {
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
  }

  async function exportOrigin() {
    if (!sources.length) return;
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
          for (const s of result.series) {
            const docId = s.group ?? s.id.split(":")[0];
            const label = aliasByDocId[docId] || s.name;
            const unitStr = s.axis === 1 ? "%" : unitLabel(result.metricUnit, base);
            const ptMap = new Map<number, number | null>();
            for (const [x, y] of s.points) ptMap.set(x, scaled(y, s.axis === 1 ? "%" : result.metricUnit, base));
            cols.push({
              longName: s.axis === 1 ? `${label}_CE` : `${label}_${result.metric}`,
              unit: unitStr,
              comment: s.axis === 1 ? `${label} · Coulombic Efficiency` : `${label} · ${result.metricLabel}`,
              values: cycles.map((c) => ptMap.get(c) ?? null),
            });
          }
          return buildOriginWideCsv(cols);
        };
        const res = await exportCexOriginCsv(
          "cex.compare_export_origin",
          `蓝电循环对比-${metric}-Origin.csv`,
          {
            metric,
            showEfficiency: canOverlayCe && showEfficiency,
            alignFromBase,
            hideActivation,
            cycles: commonCycling.trim(),
            sources: sources.map((doc) => ({
              id: doc.id,
              label: displayNameOf(doc),
              cycles: perFile[doc.id]?.trim() || commonCycling.trim(),
              baseCycle: perBaseCycle[doc.id]?.trim() ? Number(perBaseCycle[doc.id].trim()) : null,
            })),
          },
          buildCyclingCsv,
        );
        if (!res.cancelled) {
          notify(res.ok ? "success" : "error", res.ok ? t.ecPlot.dqdv.originExported : (res.error ?? "导出失败"));
        }
      } else if (compareMode === "voltageCapacity") {
        const buildVqCsv = () => {
          const cols: OriginColumnSpec[] = [];
          for (const s of result?.mode === "voltageCapacity" ? result.series : []) {
            const docId = s.id.split(":")[0];
            const label = aliasByDocId[docId] || s.name;
            const isDis = s.direction === "discharge" || /放电/.test(s.name);
            const tag = `${label}_${isDis ? "Dis" : "Chg"}`;
            cols.push({
              longName: `Q_${tag}`,
              unit: "mAh/g",
              comment: s.name,
              values: s.points.map(([x]) => x),
            });
            cols.push({
              longName: `V_${tag}`,
              unit: "V",
              comment: s.name,
              values: s.points.map(([, y]) => y),
            });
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
  }

  function handleSelectAllClick() {
    const eligible = filteredDocs.filter((d) => d.counts.cycles > 0);
    if (needsSelectAllConfirm(eligible.length)) {
      setConfirmSelectAll(true);
      return;
    }
    setCheckedIds((prev) => {
      const next = new Set(prev);
      for (const doc of eligible) next.add(doc.id);
      return next;
    });
  }

  function confirmSelectAllNow() {
    const eligible = filteredDocs.filter((d) => d.counts.cycles > 0);
    setCheckedIds((prev) => {
      const next = new Set(prev);
      for (const doc of eligible) next.add(doc.id);
      return next;
    });
    setConfirmSelectAll(false);
  }

  const axisResolved = useMemo(() => resolvePlotAxisRanges(plotStyle), [plotStyle]);
  const paletteSwatches = getCategoricalPalette(plotStyle.categoricalPalette).colors;
  const cmp = t.ecPlot.compare;
  const ep = t.ecPlot;
  const maxCyclesInSelected = sources.reduce((m, d) => Math.max(m, d.counts.cycles), activeDoc?.counts.cycles ?? 100);
  const hasAnyChecked = sources.length > 0;
  const cycleCapableCount = docs.filter((d) => d.counts.cycles > 0).length;

  return (
    <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(180px,1fr)] min-[1060px]:grid-cols-[minmax(284px,26%)_minmax(0,1fr)] min-[1060px]:grid-rows-1">
      <section aria-label="选择对比循环" className="max-h-64 min-w-0 space-y-2.5 overflow-y-auto border-b border-[var(--divider)] p-3 text-[12px] min-[1060px]:max-h-none min-[1060px]:border-b-0 min-[1060px]:border-r">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {overviewTarget && (
              <Button kind="ghost" className="h-7 px-1.5 text-[11px]" onClick={() => openHubOverview({ entry: "hub" })}>
                <ArrowLeft size={13} /> 返回总览
              </Button>
            )}
            <h2 className="text-[14px] font-semibold">循环对比</h2>
          </div>
          <Button kind="primary" onClick={() => void draw()} disabled={!sources.length || busy}>
            {busy ? "正在绘制…" : "刷新叠图"}
          </Button>
        </div>

        <Segmented
          value={compareMode}
          onChange={setCompareMode}
          options={[
            { value: "cycling", label: "循环性能" },
            { value: "voltageCapacity", label: "比容量–电压" },
          ]}
        />

        {compareMode === "cycling" ? (
          <div className="space-y-2">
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
                        : "border-[var(--divider)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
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
          </div>
        ) : (
          <div className="space-y-2">
            <div className="space-y-1">
              <span className="text-[11px] text-[var(--text-secondary)]">快速选圈</span>
              <div className="flex flex-wrap gap-1">
                {VQ_QUICK_CYCLES.map((item) => {
                  const active = commonVq.trim().toLowerCase() === item.expr;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      className={
                        active
                          ? "h-6 rounded-[var(--radius-control)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
                          : "h-6 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                      }
                      onClick={() => setCommonVq(item.expr)}
                    >
                      {cmp[item.key]}
                    </button>
                  );
                })}
              </div>
            </div>
            <CycleSelector
              total={maxCyclesInSelected}
              value={commonVq === "base" ? "" : commonVq}
              onChange={(expr) => setCommonVq(expr || "1")}
              compact
              placeholder={commonVq === "base" ? "正式首圈（各自基准圈）" : "默认 1 · 如 1,50,100"}
              ariaLabel="对比比容量选圈器"
            />
            <div className="flex items-center justify-between gap-2">
              <select
                aria-label="充放电方向"
                className="cex-input h-7 text-[11px]"
                value={vqDirection}
                onChange={(event) => setVqDirection(event.target.value as CexDirectionFilter)}
              >
                <option value="both">充放电</option>
                <option value="charge">仅充电</option>
                <option value="discharge">仅放电</option>
              </select>
              <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                <input type="checkbox" checked={ignoreRest} onChange={(event) => setIgnoreRest(event.target.checked)} />
                忽略圈末静置
              </label>
            </div>
          </div>
        )}

        {/* 待选电池面板顶部工具条 */}
        <div className="space-y-2 border-t border-[var(--divider)] pt-2">
          <div className="flex items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 py-1">
            <Search size={12} className="shrink-0 text-[var(--text-tertiary)]" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={cmp.searchPlaceholder}
              aria-label={cmp.searchPlaceholder}
              className="w-full bg-transparent text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
            <span className="tabular-nums text-[var(--text-secondary)]">
              {cmp.selectedCount(sources.length, cycleCapableCount)}
            </span>
            <div className="flex items-center gap-2">
              {activeDoc && (
                <button
                  type="button"
                  className="text-[var(--accent)] hover:underline"
                  onClick={() => setCheckedIds((prev) => new Set([...prev, activeDoc.id]))}
                >
                  勾选当前
                </button>
              )}
              <button
                type="button"
                className="text-[var(--accent)] hover:underline"
                onClick={handleSelectAllClick}
              >
                {cmp.selectAll}
              </button>
              <button
                type="button"
                className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
                onClick={() => { setCheckedIds(new Set()); setConfirmSelectAll(false); }}
              >
                {cmp.clear}
              </button>
            </div>
          </div>

          {confirmSelectAll && (
            <div className="rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--warning)_40%,var(--divider))] bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] p-2 text-[11px]">
              <div className="text-[var(--text-primary)]">
                {cmp.selectAllConfirm(filteredDocs.filter((d) => d.counts.cycles > 0).length)}
              </div>
              <div className="mt-1.5 flex justify-end gap-1.5">
                <Button kind="ghost" className="h-6 px-2 text-[11px]" onClick={() => setConfirmSelectAll(false)}>
                  {cmp.cancel}
                </Button>
                <Button kind="primary" className="h-6 px-2 text-[11px]" onClick={confirmSelectAllNow}>
                  {cmp.confirmYes}
                </Button>
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            {filteredDocs.map((doc) => {
              const checked = doc.counts.cycles > 0 && checkedIds.has(doc.id);
              const autoBase = autoBaseMap.get(doc.id);
              const shortName = displayNameOf(doc);
              const isEditing = editingAliasId === doc.id;
              const checkedIdx = docIndexMap.get(doc.id);
              const dotColor = checkedIdx != null
                ? (colorOverrides[doc.id] || sampleCategoricalStyle(plotStyle.categoricalPalette, checkedIdx).color)
                : null;
              return (
                <div
                  key={doc.id}
                  className={`rounded-[var(--radius-input)] border px-2.5 py-2 ${
                    checked
                      ? "border-[color-mix(in_srgb,var(--accent)_40%,var(--divider))] bg-[var(--selected)]/40"
                      : "border-[var(--divider)] bg-[var(--bg-panel)]"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-1.5 text-[12px]" title={doc.path}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!doc.counts.cycles}
                      onChange={(event) => {
                        setCheckedIds((prev) => {
                          const next = new Set(prev);
                          if (event.target.checked) next.add(doc.id);
                          else next.delete(doc.id);
                          return next;
                        });
                      }}
                    />
                    {dotColor && (
                      <Popover.Root>
                        <Popover.Trigger asChild>
                          <button
                            type="button"
                            title={cmp.pickColor}
                            aria-label={cmp.pickColor}
                            className="h-3 w-3 shrink-0 rounded-full border border-[var(--divider)]"
                            style={{ backgroundColor: dotColor }}
                          />
                        </Popover.Trigger>
                        <Popover.Portal>
                          <Popover.Content
                            align="start"
                            sideOffset={4}
                            className="z-50 flex flex-wrap gap-1.5 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-2 shadow-[var(--shadow-dialog)]"
                          >
                            {paletteSwatches.map((swatch) => (
                              <button
                                key={swatch}
                                type="button"
                                aria-label={`选择颜色 ${swatch}`}
                                className="h-4 w-4 rounded-full border border-[var(--divider)] hover:scale-110"
                                style={{ backgroundColor: swatch }}
                                onClick={() => setColorOverrides((prev) => ({ ...prev, [doc.id]: swatch }))}
                              />
                            ))}
                          </Popover.Content>
                        </Popover.Portal>
                      </Popover.Root>
                    )}
                    {isEditing ? (
                      <input
                        autoFocus
                        className="cex-input h-6 min-w-0 flex-1 text-[11px]"
                        aria-label={`修改 ${doc.filename} 图例别名`}
                        value={aliases[doc.id] ?? shortName}
                        onChange={(e) => setAliases((prev) => ({ ...prev, [doc.id]: e.target.value }))}
                        onBlur={() => setEditingAliasId(null)}
                        onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") setEditingAliasId(null); }}
                      />
                    ) : (
                      <span
                        className="min-w-0 flex-1 cursor-text truncate font-medium"
                        onDoubleClick={() => setEditingAliasId(doc.id)}
                      >
                        {shortName}
                      </span>
                    )}
                    <button
                      type="button"
                      title={cmp.editAlias}
                      aria-label={cmp.editAlias}
                      className="shrink-0 rounded p-0.5 text-[var(--text-tertiary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
                      onClick={() => setEditingAliasId(isEditing ? null : doc.id)}
                    >
                      <Pencil size={11} />
                    </button>
                    <span className="shrink-0 text-[11px] tabular-nums text-[var(--text-secondary)]">
                      {doc.counts.cycles} 圈
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-[var(--text-tertiary)]">
                    <span className="min-w-0 truncate">
                      {doc.filename}{doc.channel ? ` · ${doc.channel}` : ""}
                    </span>
                    {doc.massMg == null && doc.counts.cycles > 0 ? (
                      <button
                        type="button"
                        className="shrink-0 rounded bg-[color-mix(in_srgb,var(--warning)_14%,transparent)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--warning-text)] hover:opacity-85"
                        onClick={() => setMassDialogDoc(doc)}
                      >
                        {cmp.fillMass}
                      </button>
                    ) : doc.massMg != null ? (
                      <span className="shrink-0 tabular-nums">{Number(doc.massMg.toFixed(2))} mg</span>
                    ) : null}
                  </div>
                  {checked && (
                    <div className="mt-1.5 flex gap-1.5">
                      <input
                        className="cex-input h-6 min-w-0 flex-1 text-[11px]"
                        aria-label={doc.filename + " 的循环范围"}
                        value={perFile[doc.id] ?? ""}
                        placeholder={compareMode === "cycling" ? (commonCycling || "全部圈") : (commonVq || "1")}
                        onChange={(event) => setPerFile({ ...perFile, [doc.id]: event.target.value })}
                        onKeyDown={(event) => { if (event.key === "Enter") void draw(); }}
                      />
                      {compareMode === "cycling" && (
                        <input
                          type="number"
                          min={1}
                          max={doc.counts.cycles || 1}
                          className="cex-input h-6 w-20 text-[11px] tabular-nums"
                          aria-label={doc.filename + " 的保持率基准圈"}
                          title="保持率与对齐的基准圈（留空自动跳过活化）"
                          value={perBaseCycle[doc.id] ?? ""}
                          placeholder={autoBase != null ? `基准:${autoBase}` : "自动基准"}
                          onChange={(event) => setPerBaseCycle({ ...perBaseCycle, [doc.id]: event.target.value })}
                          onKeyDown={(event) => { if (event.key === "Enter") void draw(); }}
                        />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section aria-label="循环叠图结果" className="flex min-h-0 min-w-0 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--divider)] px-3 py-2 text-[12px]">
          {compareMode === "cycling" && (
            <>
              <div className="flex flex-wrap items-center gap-1">
                {PRIMARY_METRICS.map((item) => {
                  const active = metric === item.value;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => setMetric(item.value)}
                      className={
                        active
                          ? "h-7 rounded-[var(--radius-button)] border border-[var(--accent)] bg-[var(--selected)] px-2.5 text-[11px] font-medium text-[var(--accent)]"
                          : "h-7 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
                      }
                    >
                      {item.label}
                    </button>
                  );
                })}
                <select
                  aria-label="循环性能指标"
                  className="cex-input h-7 text-[11px]"
                  value={EXTRA_METRICS.some((m) => m.value === metric) ? metric : ""}
                  onChange={(e) => {
                    if (e.target.value) setMetric(e.target.value as CexCyclingMetric);
                  }}
                >
                  <option value="">{cmp.moreMetrics}…</option>
                  {EXTRA_METRICS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
              {canOverlayCe && (
                <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={showEfficiency}
                    onChange={(event) => setShowEfficiency(event.target.checked)}
                  />
                  {cmp.rightAxisCe}
                </label>
              )}
            </>
          )}
          <EcChartModeSelect
            value={chartMode}
            onChange={(value) => setChartModes((prev) => ({ ...prev, [compareMode]: value }))}
          />
          {showUnitSelect && (
            <select
              aria-label="对比容量单位"
              className="cex-input h-7 text-[11px]"
              value={base ? "base" : "milli"}
              onChange={(event) => setBase(event.target.value === "base")}
            >
              <option value="milli">mAh</option>
              <option value="base">Ah</option>
            </select>
          )}
          <span className="flex-1" />
          <EcPlotStylePopover
            style={plotStyle}
            onChange={setPlotStyle}
            paletteMode="categorical"
            showChargeDischarge={compareMode === "voltageCapacity"}
            hasY2={compareMode === "cycling" && canOverlayCe && showEfficiency}
          />
          <Button
            kind="secondary"
            disabled={!result || !sources.length}
            onClick={() => void exportOrigin()}
          >
            <FileSpreadsheet size={13} />
            {ep.originCsvBtn}
          </Button>
          <Button
            kind="secondary"
            disabled={!result || !sources.length}
            onClick={() => exportTriggerRef.current?.()}
          >
            <Download size={13} />
            {ep.exportPaperBtn}
          </Button>
        </div>

        <div className="min-h-32 flex-1 p-2">
          {!hasAnyChecked ? (
            <div className="flex h-full items-center justify-center p-6">
              <div className="max-w-md rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--bg-panel)] p-6 text-center shadow-[var(--shadow-panel)]">
                <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--selected)] text-[var(--accent)]">
                  <Layers size={18} />
                </div>
                <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                  {cmp.emptyTitle}
                </div>
                <p className="mt-1.5 text-[12px] text-[var(--text-secondary)]">
                  {cmp.emptySub(docs.length)}
                </p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  {activeDoc && (
                    <Button
                      kind="primary"
                      onClick={() => setCheckedIds(new Set([activeDoc.id]))}
                    >
                      <CheckSquare size={13} />
                      {cmp.checkCurrent}
                    </Button>
                  )}
                  <Button
                    kind="secondary"
                    onClick={() => openHubOverview({ entry: "hub" })}
                  >
                    <Table2 size={13} />
                    {cmp.goOverview}
                  </Button>
                </div>
              </div>
            </div>
          ) : result?.mode === "cycling" ? (
            cyclingSeries.length ? (
              <EcLineChart
                series={cyclingSeries}
                mode={chartMode}
                height="100%"
                xName={ecPublicationAxis(result.alignFromBase ? "正式循环序号" : "循环序号", plotStyle.language)}
                y1Name={ecPublicationAxis(described(result.metricLabel, result.metricUnit, base), plotStyle.language)}
                y2Name={result.showEfficiency ? ecPublicationAxis("库仑效率 (%)", plotStyle.language) : undefined}
                xMinInterval={1}
                xRange={axisResolved.xRange}
                y1Range={axisResolved.y1Range}
                y2Range={axisResolved.y2Range}
                xInterval={axisResolved.xInterval}
                y1Interval={axisResolved.y1Interval}
                plotStyle={plotStyle}
                hideFloatingExport
                exportTriggerRef={exportTriggerRef}
                exportName={`蓝电循环性能对比-${result.metric}`}
              />
            ) : (
              <div role="status" className="flex h-full items-center justify-center p-6 text-center text-[13px] text-[var(--text-secondary)]">
                {error || (busy ? "正在读取循环性能曲线…" : "所选文件缺少该指标数据（比容量需先设置活性物质质量）")}
              </div>
            )
          ) : result?.mode === "voltageCapacity" && result.series.length ? (
            <CexPlot
              result={result.series}
              kind="voltageCapacity"
              base={base}
              mode={chartMode}
              plotStyle={plotStyle}
              exportTriggerRef={exportTriggerRef}
              isMultiSample
              aliasByDocId={aliasByDocId}
              colorOverrides={colorOverrides}
              exportName="蓝电比容量电压对比"
            />
          ) : (
            <div role="status" className="flex h-full items-center justify-center p-6 text-center text-[13px] text-[var(--text-secondary)]">
              {error
                || (busy
                  ? "正在读取对比曲线…"
                  : result
                    ? "所选文件未设置活性物质质量，请先点击左侧「补填质量」后绘制比容量–电压曲线"
                    : "选择文件和圈号后叠加曲线")}
            </div>
          )}
        </div>

        {hasAnyChecked && result && (
          <div className="max-h-48 overflow-auto border-t border-[var(--divider)]">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1 text-[12px]">
              <span>
                {result.mode === "cycling" ? (
                  <>
                    共 {cyclingSummaryRows.length} 个文件
                    {cyclingSummaryRows.some((row) => row.massMg == null) && (
                      <span className="ml-2 text-[11px] text-[var(--text-secondary)]">
                        部分文件未设置活性物质质量，比容量列留空
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    {vqSummaryRows.length} 个循环
                    {vqSummaryRows.some((row) => row.sqCharge == null && row.sqDischarge == null) && (
                      <span className="ml-2 text-[11px] text-[var(--text-secondary)]">
                        部分文件未设置活性物质质量，未在比容量–电压图中显示
                      </span>
                    )}
                  </>
                )}
              </span>
              <Button kind="ghost" onClick={() => void copySummary()}>
                {result.mode === "cycling" ? "复制汇总表" : "复制对比表"}
              </Button>
            </div>
            {result.mode === "cycling" ? (
              <CexTable
                columns={CYCLING_SUMMARY_COLUMNS}
                rows={cyclingSummaryRows}
                base={base}
                rowKey={(row) => row.id}
              />
            ) : (
              <CexTable
                columns={VQ_COMPARISON_COLUMNS}
                rows={vqSummaryRows}
                base={base}
                rowKey={(row) => row.id + ":" + row.number}
              />
            )}
          </div>
        )}
      </section>
      {massDialogDoc && <CexMassDialog doc={massDialogDoc} onClose={() => setMassDialogDoc(null)} />}
    </div>
  );
}
