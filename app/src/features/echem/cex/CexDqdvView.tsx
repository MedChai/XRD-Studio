import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Crosshair, Download, FileSpreadsheet, Pencil, Sparkles, X } from "lucide-react";
import { Button, Segmented } from "../../../components/controls";
import { exportCexDqdvCurves, exportCexOriginCsv, exportDqdvTable } from "../../../services/exports";
import { useUiStore } from "../../../stores";
import { useHubStore } from "../../hub/store";
import { beginLoadingToast, withLoadingToast } from "../../../stores/loadingToast";
import { t } from "../../../i18n";
import { ecPublicationAxis } from "../../plot/publicationLabels";
import { EcChartModeSelect, EcLineChart, type EcChartMode, type EcSeries } from "../EcLineChart";
import { EcPlotStylePopover } from "../EcPlotStylePopover";
import {
  createDefaultPlotStyle,
  resolvePlotAxisRanges,
  type EcMarkLine,
  type EcPlotStyle,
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
  MATERIAL_PEAK_PRESETS,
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

type View = "curves" | "evolution" | "peaks";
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

export function CexDqdvView({ primary, docs }: { primary: CexDocument; docs: CexDocument[] }) {
  const [checked, setChecked] = useState<string[]>([primary.id]);
  const [expressions, setExpressions] = useState<Record<string, string>>({});
  const [unifiedExpr, setUnifiedExpr] = useState("");
  const [aliases, setAliases] = useState<Record<string, string>>({});
  const [editingAliasId, setEditingAliasId] = useState<string | null>(null);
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
  const [plotStyle, setPlotStyle] = useState<EcPlotStyle>(() =>
    createDefaultPlotStyle({ zeroLine: true, mergeCycleLegend: true }),
  );
  const [peakPreset, setPeakPreset] = useState<PeakPresetId>("highNi");
  const [annotatePeaks, setAnnotatePeaks] = useState(false);
  const [run, setRun] = useState<DqdvRun>();
  const [progress, setProgress] = useState("");
  const task = useRef<AbortController | null>(null);
  const runningIds = useRef<string[]>([]);
  const exportTriggerRef = useRef<(() => void) | null>(null);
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

  useEffect(() => {
    const open = new Set(byId.keys());
    if (runningIds.current.some((id) => !open.has(id))) {
      task.current?.abort();
      task.current = null;
      runningIds.current = [];
      setProgress("");
    }
    sourceRequest.current++;
    setChecked((prev) => prev.every((id) => open.has(id)) ? prev : prev.filter((id) => open.has(id)));
    setExpressions((prev) => keepOpen(prev, open));
    setAliases((prev) => keepOpen(prev, open));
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

  const selected = useMemo(
    () => docs.filter((doc) => checked.includes(doc.id) && doc.counts.cycles > 0),
    [docs, checked],
  );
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
  const { series, sourceByIndex } = useMemo(() => {
    const traces: EcSeries[] = [];
    const byIdx: (TraceRef | null)[] = [];
    const docOrder = new Map<string, number>();
    const cycleOrder = new Map<number, number>();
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
        color = style.color;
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
        values.map((y, i) => [voltageAt(trace, i, settings.gridMv), y * factor]);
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
    return { series: traces, sourceByIndex: byIdx };
  }, [visible, rawOverlay, absolute, scale, settings.gridMv, plotStyle, isMultiFile, displayNameOf]);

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

  // 初次进入 dQ/dV 自动计算一次（默认 2 mV 步长 + 10 mV 平滑）
  const initializedRef = useRef(false);
  useEffect(() => {
    initializedRef.current = false;
    if (primary.counts.cycles) {
      void start([{ doc: primary, expression: "" }], DQDV_DEFAULT_SETTINGS);
      initializedRef.current = true;
    }
    return () => { task.current?.abort(); task.current = null; sourceRequest.current++; };
  }, [primary.id, primary.counts.cycles, start]);

  // 小圈数（<= 8）参数或选圈变更时短防抖自动重算；大圈数高亮「计算」按钮提示手动点击。
  const estimatedCycleCount = useMemo(
    () => estimateSelectedCycleCount(selected.map((doc) => ({ total: doc.counts.cycles, expression: expressions[doc.id] ?? "" }))),
    [selected, expressions],
  );
  const autoRecomputeKey = useMemo(
    () => `${proposed.gridMv}:${proposed.smoothingMv}:${selected.map((d) => `${d.id}=${expressions[d.id] ?? ""}`).join("|")}`,
    [proposed.gridMv, proposed.smoothingMv, selected, expressions],
  );
  const lastAutoKeyRef = useRef(autoRecomputeKey);
  const needsManualRun = canRun && autoRecomputeKey !== lastAutoKeyRef.current && estimatedCycleCount > AUTO_RECOMPUTE_CYCLE_LIMIT;

  useEffect(() => {
    if (!initializedRef.current || !canRun) return;
    if (autoRecomputeKey === lastAutoKeyRef.current) return;
    if (estimatedCycleCount > AUTO_RECOMPUTE_CYCLE_LIMIT) return;
    const timer = globalThis.setTimeout(() => {
      lastAutoKeyRef.current = autoRecomputeKey;
      void start(
        selected.map((doc) => ({ doc, expression: expressions[doc.id] ?? "" })),
        proposed,
      );
    }, 360);
    return () => globalThis.clearTimeout(timer);
  }, [autoRecomputeKey, canRun, estimatedCycleCount, selected, expressions, proposed, start]);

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

  async function saveTable(kind: "peaks" | "curves" | "origin") {
    setExporting(true);
    try {
      if (kind === "origin") {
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
  }

  const showCycle = useCallback((cycle: number) => {
    if (!heatSource) return;
    setFocus({ id: heatSource.doc.id, cycle });
    setDirection(heatDirection);
    setView("curves");
  }, [heatSource, heatDirection]);

  const axisResolved = useMemo(() => resolvePlotAxisRanges(plotStyle), [plotStyle]);
  const xAxisTitle = ecPublicationAxis("电压 (V)", plotStyle.language);
  const yAxisTitle = ecPublicationAxis(`dQ/dV (${unit})`, plotStyle.language, plotStyle.dqdvUnitStyle);
  const primaryCycles = run?.sources.find((s) => s.doc.id === primary.id)?.cycles;
  const autoCycleNumber = !(expressions[primary.id] ?? "").trim() && primaryCycles?.length === 1
    ? primaryCycles[0].cycle
    : null;
  const dq = t.ecPlot.dqdv;
  const ep = t.ecPlot;
  const cycleCapableDocs = docs.filter((d) => d.counts.cycles > 0);
  const selectedMaxTotal = selected.reduce((m, d) => Math.max(m, d.counts.cycles), primary.counts.cycles || 1);

  function syncUnifiedCycles(expr: string) {
    setUnifiedExpr(expr);
    setExpressions((prev) => {
      const next = { ...prev };
      for (const doc of selected) next[doc.id] = expr;
      return next;
    });
  }

  return (
    <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] min-[1010px]:grid-cols-[276px_minmax(0,1fr)] min-[1010px]:grid-rows-1">
      <aside aria-label="dQ/dV 数据选择" className="max-h-56 overflow-auto border-b border-[var(--divider)] p-3 min-[1010px]:max-h-none min-[1010px]:border-r min-[1010px]:border-b-0">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[13px] font-semibold">选择文件和圈号</h2>
          {progress ? (
            <Button kind="secondary" onClick={() => {
              task.current?.abort(); setProgress("正在结束当前批次…");
            }}>取消</Button>
          ) : (
            <Button
              kind="primary"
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

        {/* 全选 / 清空 + 统一圈号总控 */}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] text-[var(--text-secondary)]">
          <span>已选 {selected.length} / {cycleCapableDocs.length}</span>
          <div className="flex gap-1.5">
            <button
              type="button"
              className="text-[var(--accent)] hover:underline"
              onClick={() => setChecked(cycleCapableDocs.map((d) => d.id))}
            >
              {dq.selectAll}
            </button>
            <button
              type="button"
              className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
              onClick={() => setChecked([])}
            >
              {dq.clearAll}
            </button>
          </div>
        </div>

        {selected.length > 1 && (
          <div className="mt-2 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-sidebar)]/60 p-2">
            <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-[var(--text-secondary)]">
              <span>{dq.unifiedCycles}</span>
              <button
                type="button"
                className="text-[var(--accent)] hover:underline"
                onClick={() => syncUnifiedCycles(unifiedExpr)}
              >
                {dq.applyUnified}
              </button>
            </div>
            <CycleSelector
              total={selectedMaxTotal}
              value={unifiedExpr}
              onChange={syncUnifiedCycles}
              compact
              allowEmpty
              placeholder="同步圈号如 1,50"
              ariaLabel="dQ/dV 统一圈号"
            />
          </div>
        )}

        <div className="mt-2 space-y-2">
          {docs.map((doc) => {
            const isChecked = checked.includes(doc.id) && doc.counts.cycles > 0;
            const aliasText = displayNameOf(doc);
            const isEditing = editingAliasId === doc.id;
            return (
              <div key={doc.id} className="rounded-[var(--radius-input)] border border-[var(--divider)] p-2">
                <div className="flex min-w-0 items-center gap-1.5 text-[12px]" title={doc.path}>
                  <input
                    type="checkbox"
                    disabled={!doc.counts.cycles}
                    checked={isChecked}
                    onChange={(event) =>
                      setChecked(event.target.checked ? [...checked, doc.id] : checked.filter((id) => id !== doc.id))
                    }
                  />
                  {isEditing ? (
                    <input
                      autoFocus
                      className="cex-input h-6 min-w-0 flex-1 text-[11px]"
                      aria-label={`编辑 ${doc.filename} 简称`}
                      value={aliases[doc.id] ?? aliasText}
                      onChange={(e) => setAliases((prev) => ({ ...prev, [doc.id]: e.target.value }))}
                      onBlur={() => setEditingAliasId(null)}
                      onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") setEditingAliasId(null); }}
                    />
                  ) : (
                    <span
                      className="min-w-0 flex-1 cursor-text truncate font-medium"
                      onDoubleClick={() => setEditingAliasId(doc.id)}
                    >
                      {aliasText}
                    </span>
                  )}
                  <button
                    type="button"
                    title={ep.compare.editAlias}
                    aria-label={ep.compare.editAlias}
                    className="shrink-0 rounded p-0.5 text-[var(--text-tertiary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
                    onClick={() => setEditingAliasId(isEditing ? null : doc.id)}
                  >
                    <Pencil size={11} />
                  </button>
                  <span className="shrink-0 text-[11px] tabular-nums text-[var(--text-secondary)]">
                    {doc.counts.cycles} 圈
                  </span>
                </div>
                <div className="mt-0.5 truncate text-[11px] text-[var(--text-tertiary)]">
                  {doc.filename}{doc.channel ? ` · 通道 ${doc.channel}` : ""}
                </div>
                <input
                  className="cex-input mt-1.5 w-full text-[11px]"
                  aria-label={`${doc.name} 的循环范围`}
                  value={expressions[doc.id] ?? ""}
                  placeholder="自动首圈 · 如 1,10,50 或 1-50s10"
                  disabled={!isChecked}
                  onChange={(event) => setExpressions({ ...expressions, [doc.id]: event.target.value })}
                />
                <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
                  <span>{doc.massMg ? `${displayNumber(doc.massMg)} mg` : "质量未记录"}</span>
                  {doc.massMg == null && (
                    <button
                      type="button"
                      className="rounded bg-[color-mix(in_srgb,var(--warning)_14%,transparent)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--warning-text)] hover:opacity-85"
                      onClick={() => setMassDialogDoc(doc)}
                    >
                      {dq.fillMass}
                    </button>
                  )}
                </div>
                {normalized && isChecked && (
                  <label className="mt-1.5 flex items-center justify-between gap-1 text-[11px]">
                    临时质量 (mg)
                    <input
                      type="number"
                      step="any"
                      min="0"
                      className="cex-input h-6 w-20 text-[11px] tabular-nums"
                      value={masses[doc.id] ?? ""}
                      placeholder={doc.massMg ? displayNumber(doc.massMg) : "输入质量"}
                      aria-label={`${doc.name} 的归一化质量 (mg)`}
                      onChange={(event) => setMasses({ ...masses, [doc.id]: event.target.value })}
                    />
                  </label>
                )}
              </div>
            );
          })}
        </div>

        {/* 平滑档位胶囊 + 步长/平滑微调 */}
        <div className="mt-3 space-y-1.5 border-t border-[var(--divider)] pt-2.5 text-[11px]">
          <div className="font-medium text-[var(--text-secondary)]">高斯平滑档位</div>
          <div className="grid grid-cols-2 gap-1">
            {SMOOTHING_PRESETS.map((preset) => {
              const active = Number(smooth) === preset.mv;
              return (
                <button
                  key={preset.key}
                  type="button"
                  onClick={() => setSmooth(String(preset.mv))}
                  className={
                    active
                      ? "h-6 rounded-[var(--radius-control)] border border-[var(--accent)] bg-[var(--selected)] px-1.5 text-[11px] font-medium text-[var(--accent)]"
                      : "h-6 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-panel)] px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                  }
                >
                  {dq.smoothPresets[preset.key]}
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-2 gap-2 pt-1 text-[12px]">
            <label className="grid gap-1 text-[11px] text-[var(--text-secondary)]">步长 (mV)
              <input className="cex-input h-7 min-w-0 text-[11px] tabular-nums" type="number" min="0.5" max="50" step="0.5" value={grid} onChange={(event) => setGrid(event.target.value)} />
            </label>
            <label className="grid gap-1 text-[11px] text-[var(--text-secondary)]" title="差分前对电压网格上的累计容量进行高斯平滑，0 表示关闭">平滑宽度 (mV)
              <input className="cex-input h-7 min-w-0 text-[11px] tabular-nums" type="number" min="0" max="100" step="1" value={smooth} onChange={(event) => setSmooth(event.target.value)} />
            </label>
          </div>
          {!progress && run && (
            <div className="text-[11px] text-[var(--text-secondary)]">
              当前 {settings.gridMv} mV 步长 · {settings.smoothingMv} mV 平滑
              {(stale || needsManualRun) && (
                <span className="ml-1 font-medium text-[var(--warning-text)]">· {dq.pendingRecompute}</span>
              )}
            </div>
          )}
        </div>

        <label className="mt-3 flex items-center justify-between gap-2 text-[12px]">容量单位
          <select
            className="cex-input h-7 text-[11px]"
            aria-label="容量单位"
            value={normalized ? "specific" : "absolute"}
            onChange={(event) => setNormalized(event.target.value === "specific")}
          >
            <option value="specific">mAh/g/V</option>
            <option value="absolute">mAh/V</option>
          </select>
        </label>
        <label className="mt-2 flex items-center gap-2 text-[12px]">
          <input type="checkbox" checked={absolute} onChange={(event) => setAbsolute(event.target.checked)} />
          放电显示绝对值
        </label>
        {normalized && (run?.sources ?? []).some((item) => !massOf(item.doc).massMg) && (
          <div className="mt-1.5 text-[11px] text-[var(--warning-text)]">
            部分文件未设质量，已暂不显示；点击上方「{dq.fillMass}」可立即补填。
          </div>
        )}
      </aside>

      <section aria-label="dQ/dV 结果" className="flex min-h-0 min-w-0 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--divider)] px-3 py-2 text-[12px]">
          <Segmented value={view} onChange={(value) => { setView(value as View); setPicking(false); }} options={[
            { value: "curves", label: "曲线" }, { value: "evolution", label: "演变" }, { value: "peaks", label: "峰分析" },
          ]} />
          {view !== "evolution" && (
            <select className="cex-input h-7 text-[11px]" aria-label="充放电方向" value={direction}
              onChange={(event) => { setDirection(event.target.value as typeof direction); setFocus(null); setPage(0); }}>
              <option value="both">充放电</option><option value="charge">充电</option><option value="discharge">放电</option>
            </select>
          )}
          {view === "curves" && <EcChartModeSelect value={mode} onChange={setMode} />}
          {view === "curves" && (
            <>
              <button
                type="button"
                aria-pressed={plotStyle.symmetricY}
                onClick={() => setPlotStyle((s) => ({ ...s, symmetricY: !s.symmetricY }))}
                className={
                  plotStyle.symmetricY
                    ? "h-7 rounded-[var(--radius-button)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
                    : "h-7 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                }
              >
                {ep.symmetricY}
              </button>
              <button
                type="button"
                aria-pressed={annotatePeaks}
                onClick={() => setAnnotatePeaks((v) => !v)}
                className={
                  annotatePeaks
                    ? "inline-flex h-7 items-center gap-1 rounded-[var(--radius-button)] border border-[var(--accent)] bg-[var(--selected)] px-2 text-[11px] font-medium text-[var(--accent)]"
                    : "inline-flex h-7 items-center gap-1 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                }
              >
                <Sparkles size={12} />
                {dq.annotatePeaks}
              </button>
              {annotatePeaks && (
                <select
                  aria-label={dq.peakPreset}
                  className="cex-input h-7 text-[11px]"
                  value={peakPreset}
                  onChange={(e) => setPeakPreset(e.target.value as PeakPresetId)}
                >
                  <option value="highNi">{dq.peakPresets.highNi}</option>
                  <option value="lfp">{dq.peakPresets.lfp}</option>
                  <option value="custom">{dq.peakPresets.custom}</option>
                </select>
              )}
              {!!settings.smoothingMv && (
                <label className="flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                  <input type="checkbox" checked={rawOverlay} onChange={(event) => setRawOverlay(event.target.checked)} />
                  叠加未平滑
                </label>
              )}
            </>
          )}
          <span className="flex-1" />
          {view === "curves" && (
            <>
              <EcPlotStylePopover
                style={plotStyle}
                onChange={setPlotStyle}
                paletteMode={isMultiFile ? "categorical" : "sequential"}
                showChargeDischarge
                showDqdvOptions
              />
              <Button
                kind="secondary"
                onClick={() => void saveTable("origin")}
                disabled={!eligible.length || exporting}
                title="导出公共电压轴对齐的 Origin 3 行表头宽表 CSV"
              >
                <FileSpreadsheet size={13} />
                {ep.originCsvBtn}
              </Button>
              <Button
                kind="secondary"
                onClick={() => exportTriggerRef.current?.()}
                disabled={!series.length}
              >
                <Download size={13} />
                {ep.exportPaperBtn}
              </Button>
            </>
          )}
          <Button kind="ghost" onClick={() => void saveTable("curves")} disabled={!eligible.length || exporting}>
            {ep.fullTraceCsvBtn}
          </Button>
        </div>

        {/* 单文件快捷科研选圈器（无需手敲表达式） */}
        {selected.length === 1 && (
          <div className="border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/40 px-3 py-1.5">
            <CycleSelector
              total={selected[0].counts.cycles}
              value={expressions[selected[0].id] ?? ""}
              onChange={(expr) => setExpressions((prev) => ({ ...prev, [selected[0].id]: expr }))}
              allowEmpty
              autoHint={autoCycleNumber != null ? dq.autoCycleBadge(autoCycleNumber) : null}
              ariaLabel="dQ/dV 选圈器"
            />
          </div>
        )}

        {progress && <div role="status" className="border-b border-[var(--divider)] px-3 py-2 text-[12px]">{progress}</div>}
        {run && (run.cancelled || run.errors.length > 0) && (
          <div role="status" className="max-h-24 overflow-auto whitespace-pre-wrap border-b border-[var(--divider)] px-3 py-2 text-[12px]">
            {[run.cancelled ? "已停止。可以查看已完成的循环。" : "", ...run.errors].filter(Boolean).join("\n")}
          </div>
        )}
        {!progress && comparisonWarnings.length > 0 && (
          <div className="border-b border-[var(--divider)] px-3 py-1.5 text-[11px] text-[var(--text-secondary)]">
            {comparisonWarnings.join(" · ")}
          </div>
        )}
        {view === "curves" && <>
          {(focus || lastPage > 0 || picking !== false) && <div className="flex min-h-8 flex-wrap items-center gap-2 px-3 text-[12px]">
            {focus && <Button kind="ghost" onClick={() => setFocus(null)}>显示已选各圈</Button>}
            {lastPage > 0 && <>
              <Button kind="ghost" disabled={activePage === 0} onClick={() => setPage(activePage - 1)}>上一组</Button>
              <span>曲线 {activePage * seriesPerPage + 1}–{Math.min(displayed.length, (activePage + 1) * seriesPerPage)} / {displayed.length}</span>
              <Button kind="ghost" disabled={activePage === lastPage} onClick={() => setPage(activePage + 1)}>下一组</Button>
            </>}
            {picking !== false && <><Crosshair size={14} /><span>{picking === "first" ? "选择电压窗口的第一条边界" : "选择另一条边界"}</span>
              <Button kind="ghost" onClick={() => setPicking(false)}>取消选窗</Button></>}
          </div>}
          <div className="min-h-32 flex-1 px-2 py-1">
            {series.length ? (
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
                hideFloatingExport
                exportTriggerRef={exportTriggerRef}
                onRecord={(record, _name, seriesIndex) => {
                  const ref = sourceByIndex[seriesIndex];
                  if (ref) void locate(ref, record);
                }}
                onX={picking !== false ? pickVoltage : undefined}
                selectedRange={window}
                exportName={`${displayNameOf(primary)}-dQdV`}
                figureMetadata={{
                  ...metadata,
                  visibleTraces: visible.map((ref) =>
                    traceMetadata(ref, settings, unit, massOf(ref.source.doc), displayNameOf(ref.source.doc)),
                  ),
                }}
              />
            ) : (
              <div className="grid h-full place-items-center text-sm text-[var(--text-secondary)]" role="status">
                {progress ? "正在计算 dQ/dV…" : run ? "所选方向和圈段没有可绘制的曲线" : "选择 CEX 文件和圈号开始计算"}
              </div>
            )}
          </div>
          {source && <div className="flex h-42 shrink-0 flex-col border-t border-[var(--divider)]">
            <div className="flex min-w-0 items-center gap-2 px-3 py-1 text-[11px] tabular-nums">
              <span className="min-w-0 flex-1 truncate">{traceName(source.ref)} · {source.data.step?.mode}
                {` · 记录 ${source.data.record.number} · ${displayNumber(source.data.record.current, 5)} mA`}</span>
              <button className="p-1 hover:bg-[var(--hover)]" aria-label="关闭原始工步" onClick={() => setSource(undefined)}><X size={14} /></button>
            </div>
            <div className="min-h-0 flex-1 px-2">
              <EcLineChart series={[{ name: "原始记录", data: source.data.points.map(([q, v]) => [q, v]) }]}
                xName="记录容量 (mAh)" y1Name="电压 (V)" height="100%"
                focusedPoint={source.data.record.capacity == null ? null : { x: source.data.record.capacity, y: [source.data.record.voltage] }} />
            </div>
          </div>}
        </>}
        {view === "evolution" && (heatSource ? <>
          <div className="flex flex-wrap gap-2 px-3 py-2 text-[12px]">
            <select className="cex-input" aria-label="热图文件" value={heatSource.doc.id} onChange={(event) => setSourceId(event.target.value)}>
              {heatSources.map(({ doc }) => <option key={doc.id} value={doc.id}>{displayNameOf(doc)}</option>)}
            </select>
            <select className="cex-input" aria-label="热图方向" value={heatDirection}
              onChange={(event) => setHeatDirection(event.target.value as Direction)}>
              <option value="charge">充电</option><option value="discharge">放电</option>
            </select>
            <span className="self-center text-[var(--text-secondary)]">{heatSource.cycles.length} 圈 · {unit}</span>
          </div>
          <DqdvHeatmap source={heatSource} direction={heatDirection} unit={unit} gridMv={settings.gridMv}
            scale={normalized && heatMass ? 1000 / heatMass : 1} absolute={absolute}
            metadata={{ ...metadata, selectedFile: heatSource.doc.filename, direction: heatDirection }} onCycle={showCycle} />
        </> : <div role="status" className="m-auto p-4 text-sm text-[var(--text-secondary)]">计算所需循环后查看热图</div>)}
        {view === "peaks" && <DqdvPeaks rows={peaks} sources={run?.sources ?? []} unit={unit} areaUnit={areaUnit} metadata={metadata} label={peakLabel}
          from={from} to={to} baseline={baseline} onFrom={setFrom} onTo={setTo} onLabel={setPeakLabel} onBaseline={setBaseline}
          onPick={() => { setFocus(null); setView("curves"); setPicking("first"); }} onExport={() => void saveTable("peaks")} exporting={exporting} />}
        {run && <details className="max-h-32 shrink-0 overflow-auto border-t border-[var(--divider)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
          <summary className="cursor-pointer select-none">工步与采样 · {allRefs.length} 条曲线
            {diagnostics.length > 0 && ` · ${diagnostics.length} 条数据提示`}</summary>
          {visible.map((ref) => <div className="mt-1.5" key={ref.key}>{traceName(ref)} · {displayNumber(ref.trace.currentMa)} mA
            {` · ${ref.trace.count} 点 · 采样电压间隔中位数 ${displayNumber(ref.trace.sampleMv)} mV`}
            {` · 恒压容量 ${displayNumber(ref.cycle.cvCapacityMah)} mAh`}
            {ref.trace.capacitySource === "integrated" && " · 电流积分"}
            {!!ref.trace.warnings.length && ` · ${ref.trace.warnings.join("，")}`}
            {view === "curves" && <button className="ml-2 text-[var(--accent)] hover:underline" type="button"
              onClick={() => void locate(ref, ref.trace.records[Math.floor(ref.trace.records.length / 2)])}>查看工步</button>}</div>)}
          {diagnostics.map((issue, i) => <div className="mt-1" key={i}>{issue}</div>)}
        </details>}
      </section>
      {massDialogDoc && <CexMassDialog doc={massDialogDoc} onClose={() => setMassDialogDoc(null)} />}
    </div>
  );
}
