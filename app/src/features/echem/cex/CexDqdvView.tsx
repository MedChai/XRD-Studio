/** 蓝电 dQ/dV 微分容量分析视图（Item 38：零第二侧栏、L2 一键 H2→H3 高压聚焦与双图对照、L3 Inspector 收纳全部专业参数）。 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  ChevronDown,
  Columns2,
  Crosshair,
  SlidersHorizontal,
  Sparkles,
  X,
  ZoomIn,
} from "lucide-react";
import { Button, Segmented } from "../../../components/controls";
import { exportCexDqdvCurves, exportCexOriginCsv, exportDqdvTable } from "../../../services/exports";
import { useUiStore } from "../../../stores";
import { useHubStore } from "../../hub/store";
import { beginLoadingToast, withLoadingToast } from "../../../stores/loadingToast";
import { t } from "../../../i18n";
import { ecPublicationAxis } from "../../plot/publicationLabels";
import {
  EcLineChart,
  type EcChartExportActions,
  type EcChartMode,
  type EcSeries,
} from "../EcLineChart";
import { EcInspectorDrawer } from "../EcInspectorDrawer";
import type { EcExportCapabilities } from "../EcUnifiedExportMenu";
import {
  resolvePlotAxisRanges,
  type EcMarkLine,
} from "../plotStyle";
import { keepOpen, refreshSources, samePath } from "../tabs";
import { CexMassDialog } from "./CexDialogs";
import { CycleSelector } from "./CycleSelector";
import { estimateSelectedCycleCount, formatOrdinalCycle } from "./cycleSelection";
import { DqdvHeatmap } from "./DqdvHeatmap";
import { displayNumber, DqdvPeaks, peakRows } from "./DqdvPeaks";
import {
  calculateDqdv,
  detectPresetPhasePeaks,
  H2H3_DEFAULT_RANGE,
  MATERIAL_PEAK_PRESETS,
  resolveH2h3FocusRange,
  traceName,
  traceRefs,
  voltageAt,
  type Direction,
  type DqdvRun,
  type DqdvSettings,
  type MaterialPeakWindow,
  type PeakPresetId,
  type TraceRef,
} from "./dqdv";
import { cexCommand, errorText, type CexDocument, type CexLocation } from "./model";
import { sampleCategoricalStyle, sampleSequentialColor } from "./palettes";
import { buildOriginWideCsv, suggestShortSampleName, type OriginColumnSpec } from "./vqMetrics";
import { useEcWorkspaceStore, useViewPlotStyle } from "./workspaceStore";

type View = "curves" | "peaks" | "evolution";
type SourceDetail = CexLocation & { points: [number, number | null, number][] };

export const DQDV_DEFAULT_SETTINGS: DqdvSettings = { gridMv: 2, smoothingMv: 10 };
const AUTO_RECOMPUTE_CYCLE_LIMIT = 8;
const SMOOTHING_PRESETS = [
  { key: "raw", mv: 0 },
  { key: "light", mv: 6 },
  { key: "standard", mv: 10 },
  { key: "strong", mv: 20 },
] as const;

const seriesPerPage = 24;
const traceColumns = [
  "sample", "filename", "source_sha256", "channel", "cycle", "direction", "step", "segment",
  "record_first", "record_last", "current_mA", "sample_interval_mV", "charge_CV_mAh",
  "capacity_source", "mass_mg", "mass_source", "has_both_directions", "algorithm", "voltage_grid_mV", "smoothing_FWHM_mV", "unit",
];

function capacityBasis(doc: CexDocument, draft: string | undefined) {
  if (!draft?.trim()) return { massMg: doc.massMg, massSource: doc.massMg ? "cex" : "missing" };
  const value = Number(draft);
  return Number.isFinite(value) && value > 0
    ? { massMg: value, massSource: "manual" }
    : { massMg: null, massSource: "missing" };
}

function traceMetadata(
  { source, trace, cycle }: TraceRef,
  settings: DqdvSettings,
  unit: string,
  basis: ReturnType<typeof capacityBasis>,
  displayName?: string,
) {
  return [
    displayName || source.doc.name, source.doc.filename, source.sha256, source.doc.channel, cycle.cycle,
    trace.direction, trace.step, trace.part, trace.firstRecord, trace.lastRecord, trace.currentMa,
    trace.sampleMv, cycle.cvCapacityMah, trace.capacitySource, basis.massMg, basis.massSource,
    Number(cycle.paired), source.algorithm, settings.gridMv, settings.smoothingMv, unit,
  ];
}

export function CexDqdvView({
  primary,
  docs,
  active = true,
  onExportCapabilities,
  onEditMass,
  onOpenWorkInfo,
}: {
  primary: CexDocument;
  docs: CexDocument[];
  active?: boolean;
  onExportCapabilities?: (caps: EcExportCapabilities) => void;
  onEditMass?: (doc: CexDocument) => void;
  onOpenWorkInfo?: (doc: CexDocument) => void;
}) {
  const checkedIds = useEcWorkspaceStore((s) => s.checkedIds);
  const aliases = useEcWorkspaceStore((s) => s.aliases);
  const colorOverrides = useEcWorkspaceStore((s) => s.colorOverrides);
  const [plotStyle] = useViewPlotStyle("dqdv");
  const patchViewAxisStyle = useEcWorkspaceStore((s) => s.patchViewAxisStyle);
  const paperViewMode = useEcWorkspaceStore((s) => s.paperViewMode);
  const toggleInspector = useEcWorkspaceStore((s) => s.toggleInspector);
  const openInspectorForAxis = useEcWorkspaceStore((s) => s.openInspectorForAxis);
  const setRenameTargetId = useEcWorkspaceStore((s) => s.setRenameTargetId);
  const setSidebarTab = useEcWorkspaceStore((s) => s.setSidebarTab);

  const [expressions, setExpressions] = useState<Record<string, string>>({});
  const [unifiedExpr, setUnifiedExpr] = useState("");
  const [grid, setGrid] = useState(String(DQDV_DEFAULT_SETTINGS.gridMv));
  const [smooth, setSmooth] = useState(String(DQDV_DEFAULT_SETTINGS.smoothingMv));
  const [view, setView] = useState<View>("curves");
  const [mode, setMode] = useState<EcChartMode>("line");
  const [direction, setDirection] = useState<Direction | "both">("both");
  const [normalized, setNormalized] = useState<boolean>(() => primary.massMg != null);
  const [masses, setMasses] = useState<Record<string, string>>({});
  const [massDialogDoc, setMassDialogDoc] = useState<CexDocument | null>(null);
  const [absolute, setAbsolute] = useState(false);
  const [rawOverlay, setRawOverlay] = useState(false);
  const [peakPreset, setPeakPreset] = useState<PeakPresetId>("highNi");
  const [annotatePeaks, setAnnotatePeaks] = useState(false);
  // 主人拍板定案 #2：默认看整谱，一键聚焦 H2→H3 高压区，旁侧「双图对照」开关支持左全谱 + 右高压放大。
  const [h2h3Zoom, setH2h3Zoom] = useState(false);
  const [splitH2h3, setSplitH2h3] = useState(false);

  const [run, setRun] = useState<DqdvRun>();
  const [progress, setProgress] = useState("");
  const task = useRef<AbortController | null>(null);
  const runningIds = useRef<string[]>([]);
  const exportActionsRef = useRef<EcChartExportActions | null>(null);
  const [sourceId, setSourceId] = useState(primary.id);
  const [heatDirection, setHeatDirection] = useState<Direction>("charge");
  const [page, setPage] = useState(0);
  const [focus, setFocus] = useState<{ id: string; cycle: number } | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [peakLabel, setPeakLabel] = useState("");
  const [baseline, setBaseline] = useState("");
  const [picking, setPicking] = useState<false | "first" | number>(false);
  const [source, setSource] = useState<{ ref: TraceRef; data: SourceDetail }>();
  const sourceRequest = useRef(0);
  const [exporting, setExporting] = useState(false);
  const notify = useUiStore((s) => s.showToast);
  const hubSamples = useHubStore((s) => s.samples);
  const hubEcLinks = useHubStore((s) => s.ecLinks);

  const byId = useMemo(() => new Map(docs.map((doc) => [doc.id, doc])), [docs]);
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

  // 共享对比集有勾选时同步多电池；否则自动对当前聚焦电池做单电池分析。
  const selected = useMemo(() => {
    const checkedSet = new Set(checkedIds);
    const fromChecked = docs.filter((doc) => checkedSet.has(doc.id) && doc.counts.cycles > 0);
    if (fromChecked.length > 0) return fromChecked;
    return primary.counts.cycles > 0 ? [primary] : [];
  }, [docs, checkedIds, primary]);

  useEffect(() => {
    const open = new Set(byId.keys());
    if (runningIds.current.some((id) => !open.has(id))) {
      task.current?.abort();
      task.current = null;
      runningIds.current = [];
      setProgress("");
    }
    sourceRequest.current++;
    setExpressions((prev) => keepOpen(prev, open));
    setMasses((prev) => keepOpen(prev, open));
    setFocus((prev) => prev && open.has(prev.id) ? prev : null);
    setSourceId((prev) => open.has(prev) ? prev : primary.id);
    setSource((prev) => prev && open.has(prev.ref.source.doc.id) ? prev : undefined);
  }, [byId, primary.id]);

  if (run) {
    const sources = refreshSources(run.sources, byId);
    if (sources !== run.sources) {
      setRun({ ...run, sources: sources.map((item) => ({ ...item, sha256: item.doc.sha256 ?? item.sha256 })) });
    }
  }

  const proposed = useMemo(() => ({ gridMv: Number(grid), smoothingMv: Number(smooth) }), [grid, smooth]);
  const canRun = selected.length > 0 && proposed.gridMv >= 0.5 && proposed.gridMv <= 50
    && proposed.smoothingMv >= 0 && proposed.smoothingMv <= 100;
  const settings = run?.settings ?? DQDV_DEFAULT_SETTINGS;
  const unit = normalized ? "mAh/g/V" : "mAh/V";
  const areaUnit = normalized ? "mAh/g" : "mAh";
  const stale = settings.gridMv !== proposed.gridMv || settings.smoothingMv !== proposed.smoothingMv;
  const massOf = useCallback((doc: CexDocument) => capacityBasis(doc, masses[doc.id]), [masses]);
  const allRefs = useMemo(() => traceRefs(run?.sources ?? []), [run]);
  const eligible = useMemo(() => allRefs.filter((ref) => (direction === "both" || ref.trace.direction === direction)
    && (!normalized || massOf(ref.source.doc).massMg)), [allRefs, direction, normalized, massOf]);
  const scale = useCallback((ref: TraceRef) => {
    const mass = massOf(ref.source.doc).massMg;
    return normalized && mass ? 1000 / mass : 1;
  }, [normalized, massOf]);
  const displayed = useMemo(() => focus
    ? eligible.filter((ref) => ref.source.doc.id === focus.id && ref.cycle.cycle === focus.cycle)
    : eligible, [eligible, focus]);
  const lastPage = Math.max(0, Math.ceil(displayed.length / seriesPerPage) - 1);
  const activePage = Math.min(page, lastPage);
  const visible = useMemo(() => displayed.slice(activePage * seriesPerPage, (activePage + 1) * seriesPerPage), [displayed, activePage]);
  const window = useMemo<[number, number] | undefined>(() => {
    const lo = Number(from), hi = Number(to);
    return from.trim() && to.trim() && Number.isFinite(lo) && Number.isFinite(hi) && hi > lo ? [lo, hi] : undefined;
  }, [from, to]);
  const peaks = useMemo(() => window ? peakRows(eligible, settings.gridMv, window, baseline, scale) : [],
    [eligible, settings.gridMv, window, baseline, scale]);
  const metadata = useMemo(() => ({
    settings, unit, dischargeSign: absolute ? "absolute" : "signed", windowV: window, peakLabel, baselineCycle: baseline || null,
    sources: run?.sources.map((item) => ({
      name: displayNameOf(item.doc), filename: item.doc.filename, sha256: item.sha256, algorithm: item.algorithm,
      ...massOf(item.doc), cycles: item.cycles.map((cycle) => cycle.cycle),
    })),
  }), [run, settings, unit, absolute, window, peakLabel, baseline, massOf, displayNameOf]);
  const heatSources = run?.sources.filter(({ doc }) => !normalized || massOf(doc).massMg) ?? [];
  const heatSource = heatSources.find(({ doc }) => doc.id === sourceId) ?? heatSources[0];
  const heatMass = heatSource ? massOf(heatSource.doc).massMg : null;

  const isMultiFile = (run?.sources.length ?? 0) > 1;
  const { series, sourceByIndex, voltageBounds } = useMemo(() => {
    const traces: EcSeries[] = [];
    const byIdx: (TraceRef | null)[] = [];
    const docOrder = new Map<string, number>();
    const cycleOrder = new Map<number, number>();
    let minV = Infinity;
    let maxV = -Infinity;
    for (const ref of visible) {
      if (!docOrder.has(ref.source.doc.id)) docOrder.set(ref.source.doc.id, docOrder.size);
      if (!cycleOrder.has(ref.cycle.cycle)) cycleOrder.set(ref.cycle.cycle, cycleOrder.size);
    }
    const sortedCycles = [...cycleOrder.keys()].sort((a, b) => a - b);
    const cycleRank = new Map(sortedCycles.map((c, i) => [c, i]));
    const totalCycles = Math.max(1, sortedCycles.length);
    const dischargeDashed = plotStyle.chargeDischargeStyle === "dischargeDashed";

    visible.forEach((ref) => {
      const { trace, cycle, source: src } = ref;
      const factor = scale(ref) * (absolute && trace.direction === "discharge" ? -1 : 1);
      const cycleTag = formatOrdinalCycle(cycle.cycle, plotStyle.language);
      const sampleLabel = displayNameOf(src.doc);
      const dirText = plotStyle.language === "en"
        ? (trace.direction === "charge" ? "Charge" : "Discharge")
        : (trace.direction === "charge" ? "充电" : "放电");
      const baseLabel = isMultiFile ? `${sampleLabel} (${cycleTag})` : cycleTag;
      const name = plotStyle.mergeCycleLegend ? baseLabel : `${baseLabel} · ${dirText}`;

      let color: string;
      let lineType: EcSeries["lineType"] = "solid";
      let symbol: EcSeries["symbol"] = "circle";
      if (isMultiFile) {
        const style = sampleCategoricalStyle(plotStyle.categoricalPalette, docOrder.get(src.doc.id) ?? 0);
        color = colorOverrides[src.doc.id] || style.color;
        lineType = style.lineType;
        symbol = style.symbol;
      } else {
        color = sampleSequentialColor(
          plotStyle.sequentialPalette,
          cycleRank.get(cycle.cycle) ?? 0,
          totalCycles,
        );
      }
      const isDischargeDashed = dischargeDashed && trace.direction === "discharge";
      const points = (values: number[]): EcSeries["data"] =>
        values.map((y, i) => {
          const v = voltageAt(trace, i, settings.gridMv);
          if (Number.isFinite(v)) {
            if (v < minV) minV = v;
            if (v > maxV) maxV = v;
          }
          return [v, y * factor];
        });
      traces.push({
        key: ref.key,
        name,
        color,
        lineType: isDischargeDashed ? "dashed" : lineType,
        dashed: isDischargeDashed,
        symbol,
        data: points(trace.values),
        recordNumbers: trace.records,
      });
      byIdx.push(ref);
      if (rawOverlay && trace.rawValues) {
        const rawSuffix = plotStyle.language === "en" ? "Unsmoothed" : "未平滑";
        traces.push({
          key: `${ref.key}:raw`,
          name: `${name} · ${rawSuffix}`,
          color,
          dashed: true,
          lineType: "dashed",
          data: points(trace.rawValues),
        });
        byIdx.push(null);
      }
    });
    return {
      series: traces,
      sourceByIndex: byIdx,
      voltageBounds: Number.isFinite(minV) && Number.isFinite(maxV) ? ([minV, maxV] as [number, number]) : null,
    };
  }, [visible, rawOverlay, absolute, scale, settings.gridMv, plotStyle, isMultiFile, displayNameOf, colorOverrides]);

  // 计算 H2→H3 高压聚焦区：[4.00, 4.35] 与真实数据电压范围求交集（无交集如 LFP 返回 outOfRange: true 并给出提示，不拉成空白）。
  const h2h3Focus = useMemo(() => resolveH2h3FocusRange(voltageBounds), [voltageBounds]);
  const h2h3Range = h2h3Focus.range;
  const h2h3OutOfRange = h2h3Focus.outOfRange;

  const activePeakWindows = useMemo<readonly MaterialPeakWindow[]>(() => {
    if (peakPreset === "none") return [];
    if (peakPreset === "custom") {
      return window ? [{ key: "CUSTOM", label: peakLabel.trim() || "Peak", from: window[0], to: window[1] }] : [];
    }
    return MATERIAL_PEAK_PRESETS[peakPreset];
  }, [peakPreset, window, peakLabel]);

  const peakMarkLines = useMemo<EcMarkLine[]>(() => {
    if (!annotatePeaks || !activePeakWindows.length || !visible.length) return [];
    const detected = detectPresetPhasePeaks(visible, settings.gridMv, activePeakWindows);
    return detected.map((pk) => ({
      x: pk.voltage,
      label: `${pk.label} ${pk.voltage.toFixed(2)}V`,
      dashed: true,
    }));
  }, [annotatePeaks, activePeakWindows, visible, settings.gridMv]);

  const diagnostics = useMemo(() => run?.sources.flatMap((item) => item.cycles.flatMap((cycle) => {
    const examples = [...cycle.issues];
    if (!cycle.paired) examples.push("该圈只有单向恒流工步或记录未齐");
    if (!item.doc.endTime && cycle.cycle === item.doc.counts.cycles) examples.push("末圈结束状态待确认");
    if (cycle.cvCapacityMah == null) examples.push("恒压段容量缺失");
    return examples.map((issue) => `${displayNameOf(item.doc)} · 圈 ${cycle.cycle} · ${issue}`);
  })) ?? [], [run, displayNameOf]);

  const comparisonWarnings = useMemo(() => {
    const warnings: string[] = [];
    for (const dir of ["charge", "discharge"] as const) {
      const sameDirection = eligible.filter((ref) => ref.trace.direction === dir);
      if (sameDirection.length < 2) continue;
      let lowCurrent = Infinity, highCurrent = 0, lowerVoltage = -Infinity, upperVoltage = Infinity;
      for (const ref of sameDirection) {
        const magnitude = Math.abs(ref.trace.currentMa) * scale(ref);
        lowCurrent = Math.min(lowCurrent, magnitude);
        highCurrent = Math.max(highCurrent, magnitude);
        lowerVoltage = Math.max(lowerVoltage, ref.trace.startBin * settings.gridMv / 1000);
        upperVoltage = Math.min(upperVoltage, (ref.trace.startBin + ref.trace.values.length) * settings.gridMv / 1000);
      }
      const label = dir === "charge" ? "充电" : "放电";
      if (highCurrent > 1.12 * lowCurrent) warnings.push(`${label}曲线的实测${normalized ? "比电流" : "电流"}不同`);
      if (upperVoltage <= lowerVoltage) warnings.push(`${label}曲线无共同覆盖电压区间`);
    }
    return warnings;
  }, [eligible, normalized, scale, settings.gridMv]);

  const start = useCallback(async (selections: { doc: CexDocument; expression: string }[], applied: DqdvSettings) => {
    task.current?.abort();
    const controller = new AbortController();
    task.current = controller;
    runningIds.current = selections.map(({ doc }) => doc.id);
    setFocus(null);
    setPage(0);
    setSource(undefined);
    sourceRequest.current++;
    setProgress("正在读取原始工步…");
    const loading = beginLoadingToast(
      "正在计算 dQ/dV 曲线…",
      selections.length > 1 ? `${selections.length} 个文件` : selections[0]?.doc.filename,
    );
    try {
      const result = await calculateDqdv(selections, applied, controller.signal, (text) => {
        if (task.current === controller && !controller.signal.aborted) {
          setProgress(text);
          loading.update({ subtitle: text });
        }
      });
      if (task.current === controller) {
        task.current = null;
        runningIds.current = [];
        setRun(result);
        setProgress("");
      }
    } finally {
      loading.finish();
    }
  }, []);

  // 小圈数（<= 8）选集或参数变更时短防抖自动计算，首入立即计算。
  const estimatedCycleCount = useMemo(
    () => estimateSelectedCycleCount(selected.map((doc) => ({ total: doc.counts.cycles, expression: expressions[doc.id] ?? "" }))),
    [selected, expressions],
  );
  const autoRecomputeKey = useMemo(
    () => `${proposed.gridMv}:${proposed.smoothingMv}:${selected.map((d) => `${d.id}=${expressions[d.id] ?? ""}`).join("|")}`,
    [proposed.gridMv, proposed.smoothingMv, selected, expressions],
  );
  const lastAutoKeyRef = useRef("");
  const needsManualRun = canRun && autoRecomputeKey !== lastAutoKeyRef.current && estimatedCycleCount > AUTO_RECOMPUTE_CYCLE_LIMIT;

  useEffect(() => {
    if (!active || !canRun) return;
    if (autoRecomputeKey === lastAutoKeyRef.current) return;
    if (lastAutoKeyRef.current && estimatedCycleCount > AUTO_RECOMPUTE_CYCLE_LIMIT) return;
    const delay = lastAutoKeyRef.current ? 320 : 0;
    const timer = globalThis.setTimeout(() => {
      lastAutoKeyRef.current = autoRecomputeKey;
      void start(
        selected.map((doc) => ({ doc, expression: expressions[doc.id] ?? "" })),
        proposed,
      );
    }, delay);
    return () => globalThis.clearTimeout(timer);
  }, [active, autoRecomputeKey, canRun, estimatedCycleCount, selected, expressions, proposed, start]);

  useEffect(() => () => { task.current?.abort(); task.current = null; sourceRequest.current++; }, []);

  async function locate(ref: TraceRef, record: number) {
    const request = ++sourceRequest.current;
    try {
      const data = await withLoadingToast(
        "正在定位 dQ/dV 原始记录…",
        ref.source.doc.filename,
        () => cexCommand<SourceDetail>("dqdv_source", { id: ref.source.doc.id, record }),
      );
      if (request === sourceRequest.current) setSource({ ref, data });
    } catch (error) {
      if (request === sourceRequest.current) notify("error", errorText(error));
    }
  }

  function pickVoltage(value: number) {
    if (picking === "first") setPicking(value);
    else if (typeof picking === "number" && Math.abs(value - picking) >= 0.0001) {
      setFrom(Math.min(picking, value).toFixed(4));
      setTo(Math.max(picking, value).toFixed(4));
      setPicking(false);
      setView("peaks");
    }
  }

  const saveTable = useCallback(async (kind: "peaks" | "curves" | "origin") => {
    if (!eligible.length) {
      notify("error", "当前没有可导出的 dQ/dV 曲线（若启用 mAh/g/V 请先补填质量）");
      return;
    }
    setExporting(true);
    try {
      if (kind === "origin") {
        const missingMassDocs = (run?.sources ?? []).filter((item) => normalized && !massOf(item.doc).massMg);
        if (missingMassDocs.length > 0 && missingMassDocs.length < (run?.sources.length ?? 0)) {
          notify("success", `已跳过 ${missingMassDocs.length} 颗缺少质量的电池，其余正常导出 Origin 宽表`);
        }
        const originPayload = {
          settings,
          direction,
          normalized,
          absolute,
          sources: run?.sources
            .filter(({ doc }) => !normalized || massOf(doc).massMg)
            .map((item) => {
              const basis = massOf(item.doc);
              return {
                id: item.doc.id,
                sha256: item.sha256,
                displayName: displayNameOf(item.doc),
                cycles: item.cycles.map((cycle) => cycle.cycle),
                massOverrideMg: basis.massSource === "manual" ? basis.massMg : null,
              };
            }),
        };
        const buildClientOriginCsv = () => {
          const validRefs = eligible;
          if (!validRefs.length) return "";
          let minBin = Infinity;
          let maxBin = -Infinity;
          for (const ref of validRefs) {
            minBin = Math.min(minBin, ref.trace.startBin);
            maxBin = Math.max(maxBin, ref.trace.startBin + ref.trace.values.length);
          }
          const len = Math.max(0, maxBin - minBin);
          const voltages = Array.from({ length: len }, (_, i) =>
            Number((((minBin + i + 0.5) * settings.gridMv) / 1000).toFixed(5)),
          );
          const cols: OriginColumnSpec[] = [
            {
              longName: "Voltage",
              unit: "V",
              comment: `grid=${settings.gridMv}mV smooth=${settings.smoothingMv}mV`,
              values: voltages,
            },
          ];
          for (const ref of validRefs) {
            const factor = scale(ref) * (absolute && ref.trace.direction === "discharge" ? -1 : 1);
            const arr: (number | null)[] = new Array(len).fill(null);
            ref.trace.values.forEach((v, idx) => {
              const pos = ref.trace.startBin + idx - minBin;
              if (pos >= 0 && pos < len) arr[pos] = Number((v * factor).toPrecision(6));
            });
            const dirShort = ref.trace.direction === "charge" ? "Chg" : "Dis";
            cols.push({
              longName: `${displayNameOf(ref.source.doc)}_C${ref.cycle.cycle}_${dirShort}`,
              unit,
              comment: `${ref.source.doc.filename} · Cycle ${ref.cycle.cycle} · ${ref.trace.direction}`,
              values: arr,
            });
          }
          return buildOriginWideCsv(cols);
        };
        const result = await exportCexOriginCsv(
          "cex.dqdv_export_origin",
          `${displayNameOf(primary)}-dQdV-Origin.csv`,
          originPayload,
          buildClientOriginCsv,
        );
        if (!result.cancelled) {
          notify(result.ok ? "success" : "error", result.ok ? t.ecPlot.dqdv.originExported : (result.error ?? "导出失败"));
        }
        return;
      }

      const columns = [...traceColumns, "peak_name", "window_min_V", "window_max_V", "baseline_cycle",
        "peak_V", "height_above_baseline", "FWHM_mV", "window_integral", "integral_unit", "coverage", "shift_mV", "delta_V_mV"];
      const result = kind === "peaks"
        ? await exportDqdvTable(
            "CEX-dQdV-峰表",
            columns,
            peaks.map((row) => [
              ...traceMetadata(row.ref, settings, unit, massOf(row.ref.source.doc), displayNameOf(row.ref.source.doc)),
              peakLabel, window?.[0] ?? null, window?.[1] ?? null, baseline || null, row.voltage, row.height,
              row.width == null ? null : 1000 * row.width, row.area, areaUnit, row.coverage, row.shift, row.polarizationMv,
            ]),
          )
        : await exportCexDqdvCurves({
            settings, direction, normalized, absolute,
            sources: run?.sources.filter(({ doc }) => !normalized || massOf(doc).massMg).map((item) => {
              const basis = massOf(item.doc);
              return {
                id: item.doc.id, sha256: item.sha256, displayName: displayNameOf(item.doc),
                cycles: item.cycles.map((cycle) => cycle.cycle),
                massOverrideMg: basis.massSource === "manual" ? basis.massMg : null,
              };
            }),
          });
      if (!result.cancelled) notify(result.ok ? "success" : "error", result.ok ? "已导出 CSV" : (result.error ?? "导出失败"));
    } catch (error) {
      notify("error", errorText(error));
    } finally {
      setExporting(false);
    }
  }, [eligible, run, normalized, massOf, settings, direction, absolute, displayNameOf, primary, scale, unit, peaks, peakLabel, window, baseline, areaUnit, notify]);

  const canPlot = view === "curves" && series.length > 0;
  useEffect(() => {
    if (!active || !onExportCapabilities) return;
    onExportCapabilities({
      canQuickImage: canPlot,
      onQuickPng: () => void exportActionsRef.current?.quickPng(),
      onQuickSvg: () => void exportActionsRef.current?.quickSvg(),
      canOriginCsv: eligible.length > 0 && !exporting,
      originLabel: "导出 dQ/dV Origin 宽表 CSV",
      onOriginCsv: () => void saveTable("origin"),
      canPublication: canPlot,
      onPublication: () => exportActionsRef.current?.openPublication(),
      canTraceCsv: eligible.length > 0 && !exporting,
      traceLabel: "导出 dQ/dV 完整溯源 CSV",
      onTraceCsv: () => void saveTable("curves"),
      canExtraTable: peaks.length > 0 && !exporting,
      extraTableLabel: "导出 dQ/dV 峰分析表 CSV",
      onExtraTable: () => void saveTable("peaks"),
    });
  }, [active, onExportCapabilities, canPlot, eligible.length, exporting, peaks.length, saveTable]);

  const showCycle = useCallback((cycle: number) => {
    if (!heatSource) return;
    setFocus({ id: heatSource.doc.id, cycle });
    setDirection(heatDirection);
    setView("curves");
  }, [heatSource, heatDirection]);

  const handleLegendClickRename = useCallback(
    (seriesName: string) => {
      const cleaned = seriesName.replace(/\s*\([^)]+\).*$/, "").trim();
      const matched = selected.find((d) => displayNameOf(d) === cleaned || seriesName.startsWith(displayNameOf(d)));
      if (!matched) return;
      setSidebarTab("workset");
      setRenameTargetId(matched.id);
    },
    [selected, displayNameOf, setSidebarTab, setRenameTargetId],
  );

  const axisResolved = useMemo(() => resolvePlotAxisRanges(plotStyle), [plotStyle]);
  const xAxisTitle = ecPublicationAxis("电压 (V)", plotStyle.language);
  const yAxisTitle = ecPublicationAxis(`dQ/dV (${unit})`, plotStyle.language, plotStyle.dqdvUnitStyle);
  const primaryCycles = run?.sources.find((s) => s.doc.id === primary.id)?.cycles;
  const autoCycleNumber = !(expressions[primary.id] ?? "").trim() && primaryCycles?.length === 1
    ? primaryCycles[0].cycle
    : null;
  const dq = t.ecPlot.dqdv;
  const ep = t.ecPlot;
  const selectedMaxTotal = selected.reduce((m, d) => Math.max(m, d.counts.cycles), primary.counts.cycles || 1);
  const missingMassDocs = useMemo(
    () => selected.filter((doc) => !massOf(doc).massMg),
    [selected, massOf],
  );

  function syncUnifiedCycles(expr: string) {
    setUnifiedExpr(expr);
    setExpressions((prev) => {
      const next = { ...prev };
      for (const doc of selected) next[doc.id] = expr;
      return next;
    });
  }

  const cycleChipLabel = useMemo(() => {
    if (selected.length === 1) {
      const expr = (expressions[selected[0].id] ?? "").trim();
      if (expr) return `圈 ${expr}`;
      return autoCycleNumber != null ? `自动 C${autoCycleNumber}` : "自动首圈";
    }
    return unifiedExpr.trim() ? `同步圈 ${unifiedExpr.trim()}` : `多电池 (${selected.length})`;
  }, [selected, expressions, autoCycleNumber, unifiedExpr]);

  const effectiveSingleXRange = h2h3Zoom && !splitH2h3 && !h2h3OutOfRange
    ? { min: h2h3Range[0], max: h2h3Range[1] }
    : axisResolved.xRange;

  const figureMetadata = useMemo(() => ({
    ...metadata,
    visibleTraces: visible.map((ref) =>
      traceMetadata(ref, settings, unit, massOf(ref.source.doc), displayNameOf(ref.source.doc)),
    ),
  }), [metadata, visible, settings, unit, massOf, displayNameOf]);

  const analysisContent = (
    <div className="space-y-3">
      {/* 平滑与步长 */}
      <div className="space-y-2 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold text-[var(--text-secondary)]">高斯平滑与网格步长</span>
          {progress ? (
            <Button kind="ghost" className="h-6 px-2 text-[11px]" onClick={() => { task.current?.abort(); setProgress("正在取消…"); }}>
              取消
            </Button>
          ) : (
            <Button
              kind="primary"
              className="h-6 px-2 text-[11px]"
              disabled={!canRun}
              onClick={() => {
                lastAutoKeyRef.current = autoRecomputeKey;
                void start(selected.map((doc) => ({ doc, expression: expressions[doc.id] ?? "" })), proposed);
              }}
            >
              计算
            </Button>
          )}
        </div>
        <div className="grid grid-cols-2 gap-1">
          {SMOOTHING_PRESETS.map((preset) => {
            const isOn = Number(smooth) === preset.mv;
            return (
              <button
                key={preset.key}
                type="button"
                onClick={() => setSmooth(String(preset.mv))}
                className={
                  isOn
                    ? "h-6 rounded-[var(--radius-control)] border border-[var(--accent)] bg-[var(--selected)] px-1.5 text-[11px] font-medium text-[var(--accent)]"
                    : "h-6 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-sidebar)]/40 px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                }
              >
                {dq.smoothPresets[preset.key]}
              </button>
            );
          })}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="grid gap-1 text-[11px] text-[var(--text-secondary)]">
            步长 (mV)
            <input
              className="cex-input h-7 text-[11px] tabular-nums"
              type="number"
              min="0.5"
              max="50"
              step="0.5"
              value={grid}
              onChange={(event) => setGrid(event.target.value)}
            />
          </label>
          <label className="grid gap-1 text-[11px] text-[var(--text-secondary)]">
            平滑宽度 (mV)
            <input
              className="cex-input h-7 text-[11px] tabular-nums"
              type="number"
              min="0"
              max="100"
              step="1"
              value={smooth}
              onChange={(event) => setSmooth(event.target.value)}
            />
          </label>
        </div>
        {(stale || needsManualRun) && (
          <div className="text-[11px] font-medium text-[var(--warning-text)]">{dq.pendingRecompute}</div>
        )}
      </div>

      {/* 曲线显示与方向 */}
      <div className="space-y-2 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5">
        <div className="text-[11px] font-semibold text-[var(--text-secondary)]">曲线与坐标轴增强</div>
        <div className="grid grid-cols-2 gap-2">
          <label className="grid gap-1 text-[11px] text-[var(--text-secondary)]">
            充放电方向
            <select
              className="cex-input h-7 text-[11px]"
              aria-label="充放电方向"
              value={direction}
              onChange={(event) => { setDirection(event.target.value as typeof direction); setFocus(null); setPage(0); }}
            >
              <option value="both">充放电</option>
              <option value="charge">充电</option>
              <option value="discharge">放电</option>
            </select>
          </label>
          <label className="grid gap-1 text-[11px] text-[var(--text-secondary)]">
            线型
            <select
              className="cex-input h-7 text-[11px]"
              aria-label="绘图样式"
              value={mode}
              onChange={(event) => setMode(event.target.value as EcChartMode)}
            >
              <option value="line">折线</option>
              <option value="lineAndPoints">点线</option>
              <option value="scatter">散点</option>
            </select>
          </label>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-pressed={plotStyle.zeroLine}
            onClick={() => patchViewAxisStyle("dqdv", { zeroLine: !plotStyle.zeroLine })}
            className={
              plotStyle.zeroLine
                ? "h-6 rounded-[var(--radius-control)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
                : "h-6 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-sidebar)]/40 px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
            }
          >
            y = 0 参考线
          </button>
          <button
            type="button"
            aria-pressed={plotStyle.symmetricY}
            onClick={() => patchViewAxisStyle("dqdv", { symmetricY: !plotStyle.symmetricY })}
            className={
              plotStyle.symmetricY
                ? "h-6 rounded-[var(--radius-control)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
                : "h-6 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-sidebar)]/40 px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
            }
          >
            {ep.symmetricY}
          </button>
        </div>
        <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
          <input type="checkbox" checked={absolute} onChange={(event) => setAbsolute(event.target.checked)} />
          <span>放电显示绝对值</span>
        </label>
        {!!settings.smoothingMv && (
          <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
            <input type="checkbox" checked={rawOverlay} onChange={(event) => setRawOverlay(event.target.checked)} />
            <span>叠加未平滑原始微分曲线</span>
          </label>
        )}
      </div>

      {/* 特征相变峰标线与图上选窗 */}
      <div className="space-y-2 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold text-[var(--text-secondary)]">特征相变峰与选窗</span>
          <button
            type="button"
            aria-pressed={annotatePeaks}
            onClick={() => setAnnotatePeaks((v) => !v)}
            className={
              annotatePeaks
                ? "inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
                : "inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-sidebar)]/40 px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
            }
          >
            <Sparkles size={11} />
            {dq.annotatePeaks}
          </button>
        </div>
        <label className="grid gap-1 text-[11px] text-[var(--text-secondary)]">
          材料峰位预设
          <select
            aria-label={dq.peakPreset}
            className="cex-input h-7 text-[11px]"
            value={peakPreset}
            onChange={(e) => setPeakPreset(e.target.value as PeakPresetId)}
          >
            <option value="highNi">{dq.peakPresets.highNi}</option>
            <option value="lfp">{dq.peakPresets.lfp}</option>
            <option value="custom">{dq.peakPresets.custom}</option>
            <option value="none">不标峰</option>
          </select>
        </label>
        <Button
          kind="secondary"
          className="w-full justify-center text-[11px]"
          onClick={() => { setFocus(null); setView("curves"); setPicking("first"); }}
        >
          <Crosshair size={12} /> 图上两点选峰分析窗
        </Button>
      </div>

      {/* 临时质量覆写（支持无质量文件临时对比） */}
      {normalized && selected.length > 0 && (
        <div className="space-y-1.5 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5">
          <div className="text-[11px] font-semibold text-[var(--text-secondary)]">归一化质量 (mg)</div>
          {selected.map((doc) => (
            <div key={doc.id} className="flex items-center gap-1.5 text-[11px]">
              <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">{displayNameOf(doc)}</span>
              <input
                type="number"
                step="any"
                min="0"
                className="cex-input h-6 w-20 text-[11px] tabular-nums"
                value={masses[doc.id] ?? ""}
                placeholder={doc.massMg ? displayNumber(doc.massMg) : "缺质量"}
                aria-label={`${doc.name} 的归一化质量 (mg)`}
                onChange={(event) => setMasses({ ...masses, [doc.id]: event.target.value })}
              />
            </div>
          ))}
        </div>
      )}

      {/* 工步与采样诊断 */}
      {run && (
        <details className="rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2 text-[11px] text-[var(--text-secondary)]">
          <summary className="cursor-pointer select-none font-medium text-[var(--text-primary)]">
            工步与采样诊断 · {allRefs.length} 条{diagnostics.length > 0 ? ` · ${diagnostics.length} 提示` : ""}
          </summary>
          <div className="mt-1.5 max-h-40 space-y-1 overflow-auto">
            {visible.map((ref) => (
              <div key={ref.key} className="leading-snug">
                {traceName(ref)} · {displayNumber(ref.trace.currentMa)} mA · {displayNumber(ref.trace.sampleMv)} mV
                {view === "curves" && (
                  <button
                    type="button"
                    className="ml-1.5 text-[var(--accent)] hover:underline"
                    onClick={() => void locate(ref, ref.trace.records[Math.floor(ref.trace.records.length / 2)])}
                  >
                    定位工步
                  </button>
                )}
              </div>
            ))}
            {diagnostics.map((issue, i) => (
              <div key={i} className="text-[var(--warning-text)]">{issue}</div>
            ))}
          </div>
        </details>
      )}
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* L2 轻量单行语境条（38px，0 换行） */}
        <div
          data-ec-l2-strip="dqdv"
          className="flex h-[38px] shrink-0 items-center gap-2 overflow-x-auto border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/55 px-3 text-[12px]"
        >
          <Segmented<View>
            value={view}
            onChange={(value) => { setView(value); setPicking(false); }}
            options={[
              { value: "curves", label: "曲线" },
              { value: "peaks", label: "峰分析" },
              { value: "evolution", label: "热图" },
            ]}
          />

          {/* 圈号弹出胶囊 */}
          <Popover.Root>
            <Popover.Trigger asChild>
              <button
                type="button"
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--hover)]"
              >
                <span className="max-w-28 truncate tabular-nums">{cycleChipLabel}</span>
                <ChevronDown size={11} className="text-[var(--text-secondary)]" />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content align="start" sideOffset={6} className="capsule-popover z-50 w-[420px] max-w-[92vw] space-y-2.5 p-3">
                {selected.length === 1 ? (
                  <CycleSelector
                    total={selected[0].counts.cycles}
                    value={expressions[selected[0].id] ?? ""}
                    onChange={(expr) => setExpressions((prev) => ({ ...prev, [selected[0].id]: expr }))}
                    allowEmpty
                    autoHint={autoCycleNumber != null ? dq.autoCycleBadge(autoCycleNumber) : null}
                    ariaLabel="dQ/dV 选圈器"
                  />
                ) : (
                  <div className="space-y-2">
                    <div className="text-[11px] font-medium text-[var(--text-secondary)]">{dq.unifiedCycles}</div>
                    <CycleSelector
                      total={selectedMaxTotal}
                      value={unifiedExpr}
                      onChange={syncUnifiedCycles}
                      compact
                      allowEmpty
                      placeholder="同步圈号如 1,50"
                      ariaLabel="dQ/dV 统一圈号"
                    />
                    <div className="max-h-40 space-y-1 overflow-auto border-t border-[var(--divider)] pt-2">
                      {selected.map((doc) => (
                        <div key={doc.id} className="flex items-center gap-2 text-[11px]">
                          <span className="min-w-0 flex-1 truncate">{displayNameOf(doc)}</span>
                          <input
                            className="cex-input h-6 w-28 text-[11px]"
                            placeholder="自动首圈"
                            value={expressions[doc.id] ?? ""}
                            onChange={(e) => setExpressions((prev) => ({ ...prev, [doc.id]: e.target.value }))}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>

          {/* 主人拍板定案 #2：一键 H2→H3 高压聚焦 + 双图对照开关 */}
          {view === "curves" && (
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-ec-h2h3-zoom="true"
                aria-pressed={h2h3Zoom && !h2h3OutOfRange}
                title={
                  h2h3OutOfRange
                    ? `当前实测电压（${h2h3Range[0].toFixed(2)}–${h2h3Range[1].toFixed(2)} V）与 H2→H3 区间（${H2H3_DEFAULT_RANGE[0].toFixed(2)}–${H2H3_DEFAULT_RANGE[1].toFixed(2)} V）无交集`
                    : `一键放大高镍 H2→H3 高压相变区（${h2h3Range[0].toFixed(2)}–${h2h3Range[1].toFixed(2)} V），再点恢复全谱`
                }
                onClick={() => {
                  if (h2h3OutOfRange) {
                    notify(
                      "error",
                      `当前数据电压区间（${h2h3Range[0].toFixed(2)}–${h2h3Range[1].toFixed(2)} V）与 H2→H3 高压区（4.00–4.35 V）无交集，已保持全谱显示`,
                    );
                    setH2h3Zoom(true);
                    return;
                  }
                  setH2h3Zoom((v) => !v);
                }}
                className={
                  h2h3Zoom && !h2h3OutOfRange
                    ? "inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--radius-button)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
                    : "inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                }
              >
                <ZoomIn size={12} />
                <span>H2→H3</span>
              </button>
              <button
                type="button"
                data-ec-h2h3-split="true"
                aria-pressed={splitH2h3 && !h2h3OutOfRange}
                title="双图对照：左侧全谱高亮框 + 右侧 H2→H3 高压放大 ECharts"
                onClick={() => {
                  if (h2h3OutOfRange) {
                    notify(
                      "error",
                      `当前数据电压区间（${h2h3Range[0].toFixed(2)}–${h2h3Range[1].toFixed(2)} V）与 H2→H3 高压区（4.00–4.35 V）无交集，无法拆分高压放大图`,
                    );
                    setH2h3Zoom(true);
                    return;
                  }
                  setSplitH2h3((v) => {
                    const next = !v;
                    if (next) setH2h3Zoom(true);
                    return next;
                  });
                }}
                className={
                  splitH2h3 && !h2h3OutOfRange
                    ? "inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--radius-button)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
                    : "inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                }
              >
                <Columns2 size={12} />
                <span>双图对照</span>
              </button>
            </div>
          )}

          {/* 单位一键切换 */}
          <button
            type="button"
            title="点击切换质量归一化单位 mAh/g/V 与绝对容量单位 mAh/V"
            onClick={() => setNormalized((v) => !v)}
            className="h-7 shrink-0 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] font-medium tabular-nums text-[var(--text-primary)] hover:bg-[var(--hover)]"
          >
            {unit}
          </button>

          {normalized && missingMassDocs.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const target = missingMassDocs[0];
                if (onEditMass) onEditMass(target);
                else setMassDialogDoc(target);
              }}
              className="h-7 shrink-0 rounded-[var(--radius-button)] bg-[color-mix(in_srgb,var(--warning)_14%,transparent)] px-2 text-[11px] font-medium text-[var(--warning-text)] hover:opacity-85"
            >
              缺质量 · 补填
            </button>
          )}

          <span className="flex-1" />

          {/* 平滑状态徽标（点击直达 Inspector 分析） */}
          <button
            type="button"
            onClick={() => toggleInspector("analysis")}
            title="打开右侧分析抽屉调整平滑、步长、标峰与零线"
            className="hidden h-7 shrink-0 items-center gap-1 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] tabular-nums text-[var(--text-secondary)] hover:bg-[var(--hover)] lg:inline-flex"
          >
            <SlidersHorizontal size={11} />
            <span>平滑 {settings.smoothingMv}mV</span>
          </button>

          {(stale || needsManualRun) && !progress && (
            <Button
              kind="primary"
              className="h-7 shrink-0 px-2.5 text-[11px]"
              disabled={!canRun}
              onClick={() => {
                lastAutoKeyRef.current = autoRecomputeKey;
                void start(selected.map((doc) => ({ doc, expression: expressions[doc.id] ?? "" })), proposed);
              }}
            >
              重新计算
            </Button>
          )}
        </div>

        {progress && (
          <div role="status" className="shrink-0 border-b border-[var(--divider)] px-3 py-1.5 text-[11px] text-[var(--text-secondary)]">
            {progress}
          </div>
        )}
        {run && (run.cancelled || run.errors.length > 0) && (
          <div role="status" className="max-h-20 shrink-0 overflow-auto whitespace-pre-wrap border-b border-[var(--divider)] px-3 py-1.5 text-[11px] text-[var(--warning-text)]">
            {[run.cancelled ? "已停止。可以查看已完成的循环。" : "", ...run.errors].filter(Boolean).join("\n")}
          </div>
        )}
        {!progress && comparisonWarnings.length > 0 && (
          <div className="shrink-0 border-b border-[var(--divider)] px-3 py-1 text-[11px] text-[var(--text-secondary)]">
            {comparisonWarnings.join(" · ")}
          </div>
        )}
        {view === "curves" && h2h3OutOfRange && (h2h3Zoom || splitH2h3) && (
          <div
            role="status"
            data-ec-h2h3-out-of-range="true"
            className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--divider)] bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] px-3 py-1 text-[11px] text-[var(--warning-text)]"
          >
            <span>
              当前实测电压范围（{h2h3Range[0].toFixed(2)}–{h2h3Range[1].toFixed(2)} V）与高镍 H2→H3 区间（4.00–4.35 V）无交集，已保持全谱范围显示（避免空白画布）。
            </span>
            <button
              type="button"
              onClick={() => {
                setH2h3Zoom(false);
                setSplitH2h3(false);
              }}
              className="shrink-0 font-medium text-[var(--accent)] hover:underline"
            >
              关闭提示
            </button>
          </div>
        )}

        {view === "curves" && (
          <>
            {(focus || lastPage > 0 || picking !== false) && (
              <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-2 border-b border-[var(--divider)] px-3 text-[11px]">
                {focus && <Button kind="ghost" className="h-6 px-2 text-[11px]" onClick={() => setFocus(null)}>显示已选各圈</Button>}
                {lastPage > 0 && (
                  <>
                    <Button kind="ghost" className="h-6 px-2 text-[11px]" disabled={activePage === 0} onClick={() => setPage(activePage - 1)}>上一组</Button>
                    <span>曲线 {activePage * seriesPerPage + 1}–{Math.min(displayed.length, (activePage + 1) * seriesPerPage)} / {displayed.length}</span>
                    <Button kind="ghost" className="h-6 px-2 text-[11px]" disabled={activePage === lastPage} onClick={() => setPage(activePage + 1)}>下一组</Button>
                  </>
                )}
                {picking !== false && (
                  <>
                    <Crosshair size={13} className="text-[var(--accent)]" />
                    <span>{picking === "first" ? "点击图上选择峰窗口第一条边界" : "点击选择另一条边界"}</span>
                    <Button kind="ghost" className="h-6 px-2 text-[11px]" onClick={() => setPicking(false)}>取消选窗</Button>
                  </>
                )}
              </div>
            )}

            <div className="min-h-32 flex-1 p-2">
              {series.length ? (
                splitH2h3 && !h2h3OutOfRange ? (
                  <div data-ec-dqdv-dual="true" className="grid h-full min-h-0 grid-cols-1 gap-2 min-[900px]:grid-cols-2">
                    <div className="flex min-h-0 flex-col rounded-[var(--radius-input)] border border-[var(--divider)] p-1.5">
                      <div className="mb-1.5 flex items-center justify-between border-b border-[var(--divider)]/60 px-2 pb-1 text-[11px] font-medium text-[var(--text-secondary)]">
                        <span>全谱视图</span>
                        <span className="tabular-nums text-[var(--accent)]">
                          高亮区 {h2h3Range[0].toFixed(2)}–{h2h3Range[1].toFixed(2)} V
                        </span>
                      </div>
                      <div className="min-h-0 flex-1">
                        <EcLineChart
                          series={series}
                          xName={xAxisTitle}
                          y1Name={yAxisTitle}
                          mode={mode}
                          height="100%"
                          xRange={axisResolved.xRange}
                          y1Range={axisResolved.y1Range}
                          xInterval={axisResolved.xInterval}
                          y1Interval={axisResolved.y1Interval}
                          zeroLine={plotStyle.zeroLine}
                          symmetricY={plotStyle.symmetricY}
                          markLines={peakMarkLines}
                          plotStyle={plotStyle}
                          paperPreview={paperViewMode}
                          onAxisTitleClick={openInspectorForAxis}
                          onLegendClickRename={handleLegendClickRename}
                          hideFloatingExport
                          exportActionsRef={exportActionsRef}
                          onRecord={(record, _name, seriesIndex) => {
                            const ref = sourceByIndex[seriesIndex];
                            if (ref) void locate(ref, record);
                          }}
                          onX={picking !== false ? pickVoltage : undefined}
                          selectedRange={window ?? h2h3Range}
                          exportName={`${displayNameOf(primary)}-dQdV`}
                          figureMetadata={figureMetadata}
                        />
                      </div>
                    </div>
                    <div className="flex min-h-0 flex-col rounded-[var(--radius-input)] border border-[var(--divider)] p-1.5">
                      <div className="mb-1.5 flex items-center justify-between border-b border-[var(--divider)]/60 px-2 pb-1 text-[11px] font-medium text-[var(--text-secondary)]">
                        <span>H2→H3 高压相变区放大</span>
                        <span className="tabular-nums">{h2h3Range[0].toFixed(2)}–{h2h3Range[1].toFixed(2)} V</span>
                      </div>
                      <div className="min-h-0 flex-1">
                        <EcLineChart
                          series={series}
                          xName={xAxisTitle}
                          y1Name={yAxisTitle}
                          mode={mode}
                          height="100%"
                          xRange={{ min: h2h3Range[0], max: h2h3Range[1] }}
                          y1Range={axisResolved.y1Range}
                          zeroLine={plotStyle.zeroLine}
                          symmetricY={plotStyle.symmetricY}
                          markLines={peakMarkLines}
                          plotStyle={plotStyle}
                          paperPreview={paperViewMode}
                          onAxisTitleClick={openInspectorForAxis}
                          onLegendClickRename={handleLegendClickRename}
                          hideFloatingExport
                          onRecord={(record, _name, seriesIndex) => {
                            const ref = sourceByIndex[seriesIndex];
                            if (ref) void locate(ref, record);
                          }}
                          onX={picking !== false ? pickVoltage : undefined}
                          selectedRange={window}
                          exportName={`${displayNameOf(primary)}-dQdV-H2H3`}
                          figureMetadata={figureMetadata}
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <EcLineChart
                    series={series}
                    xName={xAxisTitle}
                    y1Name={yAxisTitle}
                    mode={mode}
                    height="100%"
                    xRange={effectiveSingleXRange}
                    y1Range={axisResolved.y1Range}
                    xInterval={h2h3Zoom ? undefined : axisResolved.xInterval}
                    y1Interval={axisResolved.y1Interval}
                    zeroLine={plotStyle.zeroLine}
                    symmetricY={plotStyle.symmetricY}
                    markLines={peakMarkLines}
                    plotStyle={plotStyle}
                    paperPreview={paperViewMode}
                    onAxisTitleClick={openInspectorForAxis}
                    onLegendClickRename={handleLegendClickRename}
                    hideFloatingExport
                    exportActionsRef={exportActionsRef}
                    onRecord={(record, _name, seriesIndex) => {
                      const ref = sourceByIndex[seriesIndex];
                      if (ref) void locate(ref, record);
                    }}
                    onX={picking !== false ? pickVoltage : undefined}
                    selectedRange={window}
                    exportName={`${displayNameOf(primary)}-dQdV`}
                    figureMetadata={figureMetadata}
                  />
                )
              ) : (
                <div className="grid h-full place-items-center text-[13px] text-[var(--text-secondary)]" role="status">
                  {progress
                    ? "正在计算 dQ/dV…"
                    : normalized && missingMassDocs.length === selected.length
                      ? "当前文件未设置活性物质质量，请点击上方「缺质量 · 补填」或切换 mAh/V"
                      : run
                        ? "所选方向和圈段没有可绘制的曲线"
                        : "准备计算 dQ/dV…"}
                </div>
              )}
            </div>

            {source && (
              <div className="flex h-42 shrink-0 flex-col border-t border-[var(--divider)]">
                <div className="flex min-w-0 items-center gap-2 px-3 py-1 text-[11px] tabular-nums">
                  <span className="min-w-0 flex-1 truncate">
                    {traceName(source.ref)} · {source.data.step?.mode}
                    {` · 记录 ${source.data.record.number} · ${displayNumber(source.data.record.current, 5)} mA`}
                  </span>
                  <button
                    type="button"
                    className="rounded p-1 hover:bg-[var(--hover)]"
                    aria-label="关闭原始工步"
                    onClick={() => setSource(undefined)}
                  >
                    <X size={13} />
                  </button>
                </div>
                <div className="min-h-0 flex-1 px-2">
                  <EcLineChart
                    series={[{ name: "原始记录", data: source.data.points.map(([q, v]) => [q, v]) }]}
                    xName="记录容量 (mAh)"
                    y1Name="电压 (V)"
                    height="100%"
                    paperPreview={paperViewMode}
                    focusedPoint={source.data.record.capacity == null ? null : { x: source.data.record.capacity, y: [source.data.record.voltage] }}
                  />
                </div>
              </div>
            )}
          </>
        )}

        {view === "evolution" && (heatSource ? (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--divider)] px-3 py-1.5 text-[12px]">
              <select className="cex-input h-7 text-[11px]" aria-label="热图文件" value={heatSource.doc.id} onChange={(event) => setSourceId(event.target.value)}>
                {heatSources.map(({ doc }) => <option key={doc.id} value={doc.id}>{displayNameOf(doc)}</option>)}
              </select>
              <select className="cex-input h-7 text-[11px]" aria-label="热图方向" value={heatDirection} onChange={(event) => setHeatDirection(event.target.value as Direction)}>
                <option value="charge">充电</option>
                <option value="discharge">放电</option>
              </select>
              <span className="text-[11px] text-[var(--text-secondary)]">{heatSource.cycles.length} 圈 · {unit}</span>
            </div>
            <DqdvHeatmap
              source={heatSource}
              direction={heatDirection}
              unit={unit}
              gridMv={settings.gridMv}
              scale={normalized && heatMass ? 1000 / heatMass : 1}
              absolute={absolute}
              metadata={{ ...metadata, selectedFile: heatSource.doc.filename, direction: heatDirection }}
              onCycle={showCycle}
            />
          </>
        ) : (
          <div role="status" className="m-auto p-4 text-[13px] text-[var(--text-secondary)]">计算所需循环后查看热图</div>
        ))}

        {view === "peaks" && (
          <DqdvPeaks
            rows={peaks}
            sources={run?.sources ?? []}
            unit={unit}
            areaUnit={areaUnit}
            metadata={metadata}
            label={peakLabel}
            from={from}
            to={to}
            baseline={baseline}
            onFrom={setFrom}
            onTo={setTo}
            onLabel={setPeakLabel}
            onBaseline={setBaseline}
            onPick={() => { setFocus(null); setView("curves"); setPicking("first"); }}
            onExport={() => void saveTable("peaks")}
            exporting={exporting}
          />
        )}
      </div>

      <EcInspectorDrawer
        viewKey="dqdv"
        styleConfig={{
          paletteMode: isMultiFile ? "categorical" : "sequential",
          showChargeDischarge: true,
          showDqdvOptions: true,
        }}
        analysisContent={analysisContent}
        focusedCex={primary}
        onEditMass={onEditMass ?? ((d) => setMassDialogDoc(d))}
        onOpenWorkInfo={onOpenWorkInfo}
      />

      {massDialogDoc && <CexMassDialog doc={massDialogDoc} onClose={() => setMassDialogDoc(null)} />}
    </div>
  );
}
