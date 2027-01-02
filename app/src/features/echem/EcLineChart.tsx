/** 电化学曲线、散点和堆叠面积图(ECharts + cssVar 主题)。
 *
 *  这里不复用 XRDChart —— 那是谱图专用(x/y 信封、缩放、十字光标全绑
 *  在 XRD 数据模型上);电化学需要的是"几条趋势线 + 双 y 轴 + 堆叠面积",
 *  一个受控的轻量封装更直接。主题色仍走设计 token(cssVar),不硬编码。
 *
 *  交互(与 XRDChart 手感对齐):滚轮在光标处缩放横纵轴,拖拽平移
 *  (横向拖动平移 x、纵向拖动平移 y),双击复位到全范围(= Fit All)。
 */

import { useEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import * as echarts from "echarts";
import { chartInitOptions, chartResizeObserver, useChartTheme } from "../plot/chartLifecycle";
import { Download } from "lucide-react";
import { exportEcFigure, exportFigureSvg } from "../../services/exports";
import { useUiStore } from "../../stores";
import { t } from "../../i18n";
import { ecSnapshotOption, renderFigurePng, renderFigureSvg } from "../plot/publication";
import {
  dualBandBounds,
  filterSeriesByXRange,
  paddedValueBounds,
  resolveXBounds,
  sharedXBounds,
  visibleYBounds,
  type AxisRange,
} from "../plot/axisBounds";
import { captureEcView, legendSelection, type EcExportView } from "./ecExportView";
import { EcExportDialog } from "./EcExportDialog";
import type { PlotLineType } from "./cex/palettes";
import { safeAxisInterval, type EcMarkLine, type EcPlotStyle, type PlotLegendPosition } from "./plotStyle";

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function formatCleanTick(value: number): string {
  if (!Number.isFinite(value)) return "";
  if (Math.abs(value) < 1e-12) return "0";
  return String(Number(value.toPrecision(10)));
}

export interface EcChartExportActions {
  openPublication: () => void;
  quickPng: () => Promise<void>;
  quickSvg: () => Promise<void>;
}

export interface EcRateBandLabel {
  x: number;
  label: string;
}

export type EcChartMode = "line" | "lineAndPoints" | "scatter";

export function EcChartModeSelect({ value, onChange }: {
  value: EcChartMode;
  onChange: (value: EcChartMode) => void;
}) {
  return (
    <label className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
      线型
      <select aria-label="绘图样式" className="cex-input" value={value}
        onChange={(event) => onChange(event.target.value as EcChartMode)}>
        <option value="line">折线</option>
        <option value="lineAndPoints">点线</option>
        <option value="scatter">散点</option>
      </select>
    </label>
  );
}

export interface EcSeries {
  key?: string;
  name: string;
  /** [x, y] 点列;y 为 null 的点不连线(缺失 ≠ 0)。 */
  data: [number, number | null][];
  color?: string;
  yAxisIndex?: 0 | 1;
  /** 已按百分数存储的循环库仑效率，论文预览时单独分栏。 */
  ce?: boolean;
  /** area = 堆叠面积(归因三分量用);line = 普通折线。 */
  kind?: "line" | "area";
  dashed?: boolean;
  lineType?: PlotLineType;
  symbol?: "circle" | "diamond" | "triangle" | "rect";
  /** 空心点(不完整末圈等异常标记)。 */
  hollow?: boolean;
  recordNumbers?: (number | null)[];
}

function mergeAxisRange(
  computed: { min?: number; max?: number } | null | undefined,
  override: AxisRange | undefined,
  log = false,
): { min?: number; max?: number } {
  const minVal = override?.min != null && (!log || override.min > 0) ? override.min : computed?.min;
  const maxVal = override?.max != null && (!log || override.max > 0) ? override.max : computed?.max;
  const out: { min?: number; max?: number } = {};
  if (minVal != null) out.min = minVal;
  if (maxVal != null) out.max = maxVal;
  return out;
}

function niceStep(rawStep: number): number {
  if (!Number.isFinite(rawStep) || rawStep <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / pow;
  const mult = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return Number((mult * pow).toPrecision(10));
}

function niceAxisBounds(bounds: { min: number; max: number } | null): { min: number; max: number } | null {
  if (!bounds || !Number.isFinite(bounds.min) || !Number.isFinite(bounds.max)) return bounds;
  const span = bounds.max - bounds.min;
  if (span <= 0) return bounds;
  const step = niceStep(span / 5);
  const min = Number((Math.floor(bounds.min / step) * step).toPrecision(10));
  const max = Number((Math.ceil(bounds.max / step) * step).toPrecision(10));
  return { min: Math.abs(min) < 1e-12 ? 0 : min, max: Math.abs(max) < 1e-12 ? 0 : max };
}

/** 论文百分比轴向外留白，刻度围绕 100% 对齐。CE 和保持率各按自身范围计算。 */
function paperPercentBounds(series: EcSeries[], ce: boolean) {
  let min = Infinity;
  let max = -Infinity;
  for (const line of series) {
    if (line.yAxisIndex !== 1 || Boolean(line.ce) !== ce) continue;
    for (const [, value] of line.data) {
      if (value == null || !Number.isFinite(value)) continue;
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  if (min > max) return undefined;
  const span = max - min;
  const pad = Math.max(0.5, span * 0.08);
  const interval = niceStep(Math.max(1, span) / (ce ? 3 : 5));
  const tick = (index: number) => Number((100 + index * interval).toPrecision(10));
  return {
    min: tick(Math.floor((min - pad - 100) / interval)),
    max: tick(Math.ceil((max + pad - 100) / interval)),
    interval,
  };
}

function computeSymmetricY1(series: EcSeries[], xRange?: AxisRange): { min: number; max: number } | null {
  const filtered = xRange ? filterSeriesByXRange(series, xRange) : series;
  let maxAbs = 0;
  for (const s of filtered) {
    if ((s.yAxisIndex ?? 0) !== 0) continue;
    for (const [, y] of s.data) {
      if (y != null && Number.isFinite(y)) {
        const abs = Math.abs(y);
        if (abs > maxAbs) maxAbs = abs;
      }
    }
  }
  if (maxAbs <= 0) return null;
  const padded = maxAbs * 1.08;
  const step = niceStep(padded / 3);
  const bound = Number((Math.ceil(padded / step) * step).toPrecision(10));
  return { min: -bound, max: bound };
}

function computeRateHeadroomY1(series: EcSeries[], xRange?: AxisRange): { min: number; max: number } | null {
  const filtered = xRange ? filterSeriesByXRange(series, xRange) : series;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const s of filtered) {
    if ((s.yAxisIndex ?? 0) !== 0) continue;
    for (const [, y] of s.data) {
      if (y != null && Number.isFinite(y)) {
        if (y < yMin) yMin = y;
        if (y > yMax) yMax = y;
      }
    }
  }
  if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) return null;
  const span = Math.max(yMax - yMin, Math.abs(yMax) * 0.1, 1e-6);
  return niceAxisBounds({ min: yMin - span * 0.06, max: yMax + span * 0.18 });
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function EcLineChart({
  series,
  mode = "line",
  xName,
  y1Name,
  y2Name,
  y1Scale = "value",
  formatY1,
  height = 240,
  y2Percent,
  exportName,
  formatX,
  onRecord,
  focusedPoint,
  onX,
  selectedRange,
  figureMetadata,
  xMinInterval,
  xRange,
  y1Range,
  y2Range,
  xInterval,
  y1Interval,
  zeroLine,
  symmetricY,
  markLines,
  lineWidth,
  symbolSize,
  legendPosition = "top",
  plotStyle,
  paperPreview = false,
  paperTopCeBand = false,
  rateBandLabels,
  onAxisTitleClick,
  onLegendClickRename,
  hideFloatingExport = false,
  exportTriggerRef,
  exportActionsRef,
}: {
  series: EcSeries[];
  mode?: EcChartMode;
  xName: string;
  y1Name: string;
  y2Name?: string;
  y1Scale?: "value" | "log";
  formatY1?: (value: number) => string;
  height?: number | string;
  /** 第二轴是 0–1 比例(CE)时按百分比格式化。 */
  y2Percent?: boolean;
  /** 给了就在图右上角渲染 PNG 导出按钮,值为文件名片段(不含扩展名)。 */
  exportName?: string;
  formatX?: (value: number) => string;
  onRecord?: (number: number, seriesName: string, seriesIndex: number) => void;
  focusedPoint?: { x: number; y: [number | null, (number | null)?] } | null;
  onX?: (x: number) => void;
  selectedRange?: [number, number];
  figureMetadata?: Record<string, unknown>;
  xMinInterval?: number;
  xRange?: AxisRange;
  y1Range?: AxisRange;
  y2Range?: AxisRange;
  xInterval?: number;
  y1Interval?: number;
  zeroLine?: boolean;
  symmetricY?: boolean;
  markLines?: EcMarkLine[];
  lineWidth?: number;
  symbolSize?: number;
  legendPosition?: PlotLegendPosition;
  plotStyle?: Partial<EcPlotStyle>;
  /** 一键 SCI 论文白纸预览（白底闭框内刻度、保留完整 ECharts 悬浮与缩放交互）。 */
  paperPreview?: boolean;
  /** 循环视图在论文视图下启用顶部独立 CE 窄带防压线。 */
  paperTopCeBand?: boolean;
  /** 倍率阶梯顶部居中 C 倍率标注。 */
  rateBandLabels?: EcRateBandLabel[];
  /** 点击 X/Y/Y2 坐标轴标题触发回调（自动打开右侧 Inspector 并聚焦范围输入）。 */
  onAxisTitleClick?: (axis: "x" | "y1" | "y2") => void;
  /** 点击图例项触发内联改名回调。 */
  onLegendClickRename?: (seriesName: string) => void;
  hideFloatingExport?: boolean;
  exportTriggerRef?: MutableRefObject<(() => void) | null>;
  exportActionsRef?: MutableRefObject<EcChartExportActions | null>;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  /** 当前 echarts 实例 —— 导出按钮要拿它 getDataURL(effect 局部变量拿不到)。 */
  const chartRef = useRef<echarts.ECharts | null>(null);
  const ceBand = paperPreview && paperTopCeBand && series.some((s) => s.ce);
  const retentionAxis = ceBand && series.some((s) => s.yAxisIndex === 1 && !s.ce);
  const [exportView, setExportView] = useState<EcExportView | null>(null);
  const interaction = useRef({ series, onRecord, onX, onAxisTitleClick, onLegendClickRename });

  useEffect(() => {
    interaction.current = { series, onRecord, onX, onAxisTitleClick, onLegendClickRename };
  }, [series, onRecord, onX, onAxisTitleClick, onLegendClickRename]);

  useEffect(() => {
    const openPublication = () => {
      const chart = chartRef.current;
      if (!chart) return;
      const view = captureEcView(chart, retentionAxis ? 3 : y2Name ? 2 : 1);
      // 出版对话框共用百分比轴，合并两栏可见范围以免裁掉低于 CE 的保持率。
      if (retentionAxis) {
        const [left, right, ce] = view.y;
        view.y = [left, [Math.min(right[0], ce[0]), Math.max(right[1], ce[1])]];
      }
      setExportView(view);
    };
    const quickSave = async (format: "png" | "svg") => {
      const chart = chartRef.current;
      if (!chart) return;
      const notify = useUiStore.getState().showToast;
      const fileBase = exportName || "echem-figure";
      try {
        const bg = paperPreview ? "#ffffff" : cssVar("--plot-bg") || "#ffffff";
        const option = ecSnapshotOption({ ...chart.getOption(), backgroundColor: bg });
        const width = chart.getWidth();
        const height = chart.getHeight();
        const result = format === "svg"
          ? await exportFigureSvg(fileBase, renderFigureSvg(option, width, height))
          : await exportEcFigure(fileBase, renderFigurePng(option, width, height, 3), figureMetadata);
        if (!result.cancelled) {
          notify(result.ok ? "success" : "error", result.ok ? t.command.exportSuccess : (result.error ?? "导出失败"));
        }
      } catch (error) {
        notify("error", error instanceof Error ? error.message : String(error));
      }
    };
    if (exportTriggerRef) {
      exportTriggerRef.current = openPublication;
    }
    if (exportActionsRef) {
      exportActionsRef.current = {
        openPublication,
        quickPng: () => quickSave("png"),
        quickSvg: () => quickSave("svg"),
      };
    }
    return () => {
      if (exportTriggerRef) exportTriggerRef.current = null;
      if (exportActionsRef) exportActionsRef.current = null;
    };
  }, [exportTriggerRef, exportActionsRef, y2Name, exportName, figureMetadata, paperPreview, retentionAxis]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, chartInitOptions(el));
    chartRef.current = chart;

    chart.getZr().on("dblclick", () => {
      chart.dispatchAction({ type: "dataZoom", start: 0, end: 100 });
    });
    chart.on("click", (params) => {
      const handler = interaction.current.onAxisTitleClick;
      if (!handler) return;
      if (params.targetType === "axisName") {
        if (params.componentType === "xAxis") handler("x");
        else if (params.componentType === "yAxis") {
          handler((params.componentIndex ?? 0) === 1 ? "y2" : "y1");
        }
      }
    });
    chart.getZr().on("click", (event) => {
      const { series, onRecord, onX, onLegendClickRename } = interaction.current;
      // 常规左键单击图例由 ECharts 原生切换曲线显隐；仅 Alt+点击图例标签触发内联改名。
      if (event.target) {
        let node: { parent?: unknown; __ecComponentInfo?: { mainType?: string }; style?: { text?: string } } | null =
          event.target as unknown as { parent?: unknown; __ecComponentInfo?: { mainType?: string }; style?: { text?: string } };
        let insideLegend = false;
        const clickedText = typeof node?.style?.text === "string" ? node.style.text.trim() : "";
        while (node) {
          if (node.__ecComponentInfo?.mainType === "legend") {
            insideLegend = true;
            break;
          }
          node = (node.parent as typeof node) ?? null;
        }
        if (insideLegend) {
          const isAltClick = Boolean((event.event as MouseEvent | undefined)?.altKey);
          if (isAltClick && onLegendClickRename && clickedText && series.some((s) => s.name === clickedText)) {
            queueMicrotask(() => {
              chart.dispatchAction({ type: "legendSelect", name: clickedText });
            });
            onLegendClickRename(clickedText);
          }
          return;
        }
      }
      const mouse: [number, number] = [event.offsetX, event.offsetY];
      if (!chart.containPixel({ gridIndex: 0 }, mouse)) return;
      if (onX) {
        const [x] = chart.convertFromPixel({ xAxisIndex: 0, yAxisIndex: 0 }, mouse);
        if (Number.isFinite(x)) onX(x);
        return;
      }
      if (!onRecord) return;
      let nearest: { record: number; name: string; seriesIndex: number } | undefined;
      let best = 24 ** 2;
      const selected = legendSelection(chart);
      for (const [seriesIndex, item] of series.entries()) {
        if (!item.recordNumbers || selected[item.name] === false) continue;
        const axes = { xAxisIndex: 0, yAxisIndex: item.yAxisIndex ?? 0 };
        const [x, y] = chart.convertFromPixel(axes, mouse);
        const [xAtNextPixel, yAtNextPixel] = chart.convertFromPixel(axes, [mouse[0] + 1, mouse[1] + 1]);
        const dx = Math.abs(xAtNextPixel - x);
        const dy = Math.abs(yAtNextPixel - y);
        if (!dx || !dy) continue;
        for (const [index, [px, py]] of item.data.entries()) {
          const record = item.recordNumbers?.[index];
          if (py == null || record == null) continue;
          const distance = ((px - x) / dx) ** 2 + ((py - y) / dy) ** 2;
          if (distance < best) {
            best = distance;
            nearest = { record, name: item.name, seriesIndex };
          }
        }
      }
      if (nearest) onRecord(nearest.record, nearest.name, nearest.seriesIndex);
    });
    const ro = chartResizeObserver((width, height) => chart.resize({ width, height }));
    ro.observe(el);
    return () => {
      ro.disconnect();
      chartRef.current = null;
      chart.dispose();
    };
  }, []);

  const theme = useChartTheme();
  // ceBand 决定 grid/xAxis 数量，retentionAxis 决定右轴是留在主图还是移入 CE 栏。
  const topologyKey = `${paperPreview}:${ceBand}:${retentionAxis}:${Boolean(y2Name)}:${y1Scale}`;
  const previousLayout = useRef<{ theme: typeof theme; key: string } | null>(null);
  const xRangeMin = xRange?.min;
  const xRangeMax = xRange?.max;
  const y1RangeMin = y1Range?.min;
  const y1RangeMax = y1Range?.max;
  const y2RangeMin = y2Range?.min;
  const y2RangeMax = y2Range?.max;
  const effectiveLegendPos = plotStyle?.legendPosition ?? legendPosition;
  const effectiveLineWidth = lineWidth ?? plotStyle?.lineWidth ?? 1.6;
  const effectiveSymbolSize = symbolSize ?? plotStyle?.symbolSize;
  const effectiveZeroLine = zeroLine ?? plotStyle?.zeroLine ?? false;
  const effectiveSymmetricY = symmetricY ?? plotStyle?.symmetricY ?? false;
  const uniqueLegendNames = [...new Set(series.map((s) => s.name))];
  const showLegend = effectiveLegendPos !== "hidden" && uniqueLegendNames.length > 0 && (series.length > 1 || effectiveLegendPos !== "top");

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const activeRange = xRangeMin != null || xRangeMax != null ? { min: xRangeMin, max: xRangeMax } : undefined;
    const activeY1Range = y1RangeMin != null || y1RangeMax != null ? { min: y1RangeMin, max: y1RangeMax } : undefined;
    const activeY2Range = y2RangeMin != null || y2RangeMax != null ? { min: y2RangeMin, max: y2RangeMax } : undefined;
    const defaultXBounds = y2Name ? sharedXBounds(series, xMinInterval) : paddedValueBounds(xMinInterval);
    const xBounds = resolveXBounds(defaultXBounds, activeRange);
    const paperBg = cssVar("--paper-bg") || "#ffffff";
    const ink = cssVar("--paper-ink") || "#111111";
    const axisStroke = paperPreview ? ink : cssVar("--plot-axis");
    const axisLabelColor = paperPreview ? ink : cssVar("--text-secondary");
    const axisTitleColor = paperPreview ? ink : cssVar("--text-tertiary");
    const paperFont = 'Arial, "Helvetica Neue", "Microsoft YaHei UI", sans-serif';
    const resolvedXInterval = safeAxisInterval(xInterval, xRangeMin, xRangeMax);
    const resolvedY1Interval = safeAxisInterval(y1Interval, y1RangeMin, y1RangeMax);

    const xAxis: echarts.XAXisComponentOption = {
      type: "value", scale: true,
      triggerEvent: Boolean(onAxisTitleClick),
      ...xBounds,
      ...(resolvedXInterval != null ? { interval: resolvedXInterval } : {}),
      minInterval: xMinInterval, name: xName, nameLocation: "middle", nameGap: paperPreview ? 28 : 26,
      nameTextStyle: {
        color: axisTitleColor,
        fontSize: paperPreview ? 12 : 11,
        fontWeight: paperPreview ? "bold" : "normal",
        ...(paperPreview ? { fontFamily: paperFont } : {}),
      },
      axisLine: { onZero: false, lineStyle: { color: axisStroke, width: paperPreview ? 1.4 : 1 } },
      axisTick: paperPreview
        ? { show: true, inside: true, length: 5, lineStyle: { color: ink, width: 1.1 } }
        : { show: false },
      minorTick: paperPreview
        ? { show: true, splitNumber: 2, length: 3, lineStyle: { color: ink, width: 0.8 } }
        : { show: false },
      axisLabel: {
        color: axisLabelColor,
        fontSize: paperPreview ? 11.5 : 11,
        fontWeight: paperPreview ? "bold" : "normal",
        ...(paperPreview ? { fontFamily: paperFont } : {}),
        showMinLabel: xRangeMin != null ? undefined : false,
        showMaxLabel: xRangeMax != null ? undefined : false,
        formatter: formatX ?? formatCleanTick,
      },
      splitLine: { show: false },
    };
    const top = effectiveLegendPos === "top" && uniqueLegendNames.length > 1 ? 50 : 34;
    const isLogY1 = y1Scale === "log";
    const bandSeries = activeRange ? filterSeriesByXRange(series, activeRange) : series;
    const hasBandData =
      !activeRange
      || (
        bandSeries.some((s) => (s.yAxisIndex ?? 0) === 0 && s.data.some(([, y]) => y != null && Number.isFinite(y)))
        && bandSeries.some((s) => s.yAxisIndex === 1 && s.data.some(([, y]) => y != null && Number.isFinite(y)))
      );
    const bands = y2Name && !ceBand && !isLogY1 && !activeY1Range && !activeY2Range
      ? dualBandBounds(hasBandData ? bandSeries : series)
      : undefined;
    // 论文预览为 CE 分配独立网格，共享真实圈号和缩放，不靠改变数值或扩展容量轴留白。
    const grid = {
      top: ceBand ? "33%" : top, bottom: 42,
      left: isLogY1 ? 74 : 66, right: y2Name ? 70 : 64,
      show: paperPreview || !!bands,
      borderColor: paperPreview ? ink : cssVar("--plot-axis"), borderWidth: paperPreview ? 1.4 : 1,
    };
    const paperSeries = hasBandData ? bandSeries : series;
    const ceBounds = ceBand ? paperPercentBounds(paperSeries, true) : undefined;
    const retentionBounds = retentionAxis ? paperPercentBounds(paperSeries, false) : undefined;
    const autoSym = !isLogY1 && effectiveSymmetricY && !activeY1Range
      ? computeSymmetricY1(series, activeRange)
      : null;
    const rawVisibleY1 = visibleYBounds(series, activeRange, { axisIndex: 0, log: isLogY1 });
    const cleanVisibleY1 = !isLogY1 ? niceAxisBounds(rawVisibleY1) : rawVisibleY1;
    const rateHeadroomY1 = !isLogY1 && !activeY1Range && !bands && (rateBandLabels?.length ?? 0) > 0
      ? computeRateHeadroomY1(series, activeRange)
      : null;
    const computedY1 = autoSym ?? (bands ? bands[0] : (rateHeadroomY1 ?? cleanVisibleY1));
    const y1Bounds = mergeAxisRange(computedY1, activeY1Range, isLogY1);
    const computedY2 = y2Name && !ceBand
      ? (bands ? bands[1] : visibleYBounds(series, activeRange, { axisIndex: 1, log: false }))
      : null;
    const y2Bounds = ceBand && !activeY2Range
      ? (retentionAxis ? retentionBounds : ceBounds)
      : mergeAxisRange(computedY2, activeY2Range, false);
    const paperLegendBg = cssVar("--paper-legend-bg") || paperBg;
    const paperLegendBorder = cssVar("--paper-legend-border") || cssVar("--paper-border");
    const legendTooltip = onLegendClickRename
      ? {
          show: true,
          formatter: (params: { name?: string }) =>
            `${escapeHtml(String(params.name ?? ""))}<br/>单击显隐曲线 · Alt+点击重命名`,
        }
      : undefined;

    const legendOption: echarts.LegendComponentOption =
      effectiveLegendPos === "hidden"
        ? { show: false }
        : effectiveLegendPos === "insideTopRight"
          ? {
              show: uniqueLegendNames.length > 0,
              type: "scroll",
              orient: "vertical",
              right: y2Name ? 78 : 74,
              top: ceBand ? "34%" : 28,
              padding: [6, 8],
              backgroundColor: paperPreview ? paperLegendBg : cssVar("--bg-elevated"),
              borderColor: paperPreview ? paperLegendBorder : cssVar("--divider"),
              borderWidth: 1,
              borderRadius: paperPreview ? 2 : 6,
              itemWidth: 14,
              itemHeight: 8,
              tooltip: legendTooltip,
              textStyle: { color: axisLabelColor, fontSize: 11, ...(paperPreview ? { fontFamily: paperFont } : {}) },
            }
          : effectiveLegendPos === "insideBottomLeft"
            ? {
                show: uniqueLegendNames.length > 0,
                type: "scroll",
                orient: "vertical",
                left: isLogY1 ? 82 : 74,
                bottom: 48,
                padding: [6, 8],
                backgroundColor: paperPreview ? paperLegendBg : cssVar("--bg-elevated"),
                borderColor: paperPreview ? paperLegendBorder : cssVar("--divider"),
                borderWidth: 1,
                borderRadius: paperPreview ? 2 : 6,
                itemWidth: 14,
                itemHeight: 8,
                tooltip: legendTooltip,
                textStyle: { color: axisLabelColor, fontSize: 11, ...(paperPreview ? { fontFamily: paperFont } : {}) },
              }
            : {
                show: uniqueLegendNames.length > 1 || series.length > 1,
                type: "scroll",
                left: "center",
                width: "90%",
                top: 0,
                itemWidth: 14,
                itemHeight: 8,
                tooltip: legendTooltip,
                textStyle: { color: axisLabelColor, fontSize: 11, ...(paperPreview ? { fontFamily: paperFont } : {}) },
              };

    // 系列在下一次 setOption 才重绑。仅同拓扑换肤可以合并旧系列以保留缩放。
    const previous = previousLayout.current;
    const preserveZoom = previous?.key === topologyKey && previous.theme !== theme;
    chart.setOption(
      {
        animation: false,
        backgroundColor: paperPreview ? paperBg : "transparent",
        grid: ceBand ? [grid, { ...grid, top: top + 6, bottom: "71%" }] : grid,
        axisPointer: ceBand ? { link: [{ xAxisIndex: [0, 1] }] } : {},
        legend: legendOption,
        tooltip: {
          trigger: "axis",
          backgroundColor: cssVar("--bg-elevated"),
          borderColor: cssVar("--divider"),
          textStyle: { color: cssVar("--text-primary"), fontSize: 11 },
          ...(formatX ? { axisPointer: {
            label: { formatter: ({ value }: { value: unknown }) => formatX(Number(value)) },
          } } : {}),
          valueFormatter: (v: unknown) => {
            if (typeof v !== "number" || !Number.isFinite(v)) return "—";
            if (v !== 0 && (Math.abs(v) < 1e-3 || Math.abs(v) >= 1e5)) return v.toExponential(2);
            return Math.abs(v) >= 100 ? v.toFixed(1) : v.toPrecision(4);
          },
        },
        dataZoom: [
          { type: "inside", xAxisIndex: ceBand ? [0, 1] : 0, filterMode: "none" },
          { type: "inside", yAxisIndex: retentionAxis ? [0, 1, 2] : y2Name ? [0, 1] : 0, filterMode: "none" },
        ],
        xAxis: ceBand ? [xAxis, { ...xAxis, gridIndex: 1, show: false }] : xAxis,
        yAxis: [
          {
            type: y1Scale,
            scale: true,
            triggerEvent: Boolean(onAxisTitleClick),
            name: y1Name,
            ...(resolvedY1Interval != null ? { interval: resolvedY1Interval } : {}),
            ...(bands || ceBand
              ? { ...y1Bounds, position: "left", nameLocation: "middle", nameGap: 44 }
              : {
                  ...y1Bounds,
                  ...(isLogY1
                    ? { position: "left", nameLocation: "middle", nameGap: 52 }
                    : paperPreview
                      ? { position: "left", nameLocation: "middle", nameGap: 44 }
                      : {}),
                }),
            nameTextStyle: {
              color: axisTitleColor,
              fontSize: paperPreview ? 12 : 11,
              fontWeight: paperPreview ? "bold" : "normal",
              ...(paperPreview ? { fontFamily: paperFont } : {}),
            },
            axisLine: { show: paperPreview, onZero: false, lineStyle: { color: axisStroke, width: 1.4 } },
            axisTick: paperPreview
              ? { show: true, inside: true, length: 5, lineStyle: { color: ink, width: 1.1 } }
              : { show: false },
            minorTick: paperPreview
              ? { show: true, splitNumber: 2, length: 3, lineStyle: { color: ink, width: 0.8 } }
              : { show: false },
            splitLine: paperPreview ? { show: false } : { lineStyle: { color: cssVar("--divider") } },
            axisLabel: {
              color: axisLabelColor,
              fontSize: paperPreview ? 11.5 : 11,
              fontWeight: paperPreview ? "bold" : "normal",
              ...(paperPreview ? { fontFamily: paperFont } : {}),
              formatter: formatY1 ?? (isLogY1 ? undefined : formatCleanTick),
              ...(bands || ceBand ? { showMinLabel: false, showMaxLabel: false } : {}),
            },
          },
          ...(y2Name
            ? [
                {
                  type: "value" as const,
                  scale: true,
                  triggerEvent: Boolean(onAxisTitleClick),
                  ...y2Bounds,
                  position: "right",
                  gridIndex: ceBand && !retentionAxis ? 1 : 0,
                  splitNumber: ceBand && !retentionAxis ? 3 : 5,
                  name: retentionAxis ? (plotStyle?.language === "en" ? "Retention (%)" : `${t.ecPlot.compare.metrics.retention} (%)`)
                    : ceBand ? "CE (%)" : y2Name,
                  nameLocation: "middle",
                  nameGap: 44,
                  nameRotate: -90,
                  nameTextStyle: {
                    color: axisTitleColor,
                    fontSize: paperPreview ? 12 : 11,
                    fontWeight: paperPreview ? "bold" : "normal",
                    ...(paperPreview ? { fontFamily: paperFont } : {}),
                  },
                  axisLine: { show: paperPreview, onZero: false, lineStyle: { color: axisStroke, width: 1.4 } },
                  axisTick: paperPreview
                    ? { show: true, inside: true, length: 5, lineStyle: { color: ink, width: 1.1 } }
                    : { show: false },
                  splitLine: { show: false },
                  axisLabel: {
                    showMinLabel: ceBand,
                    showMaxLabel: ceBand,
                    hideOverlap: true,
                    color: axisLabelColor,
                    fontSize: paperPreview ? 11.5 : 11,
                    fontWeight: paperPreview ? "bold" : "normal",
                    ...(paperPreview ? { fontFamily: paperFont } : {}),
                    formatter: y2Percent
                      ? (v: number) => `${(v * 100).toFixed(0)}%`
                      : formatCleanTick,
                  },
                },
              ]
            : []),
          ...(retentionAxis ? [{
            type: "value" as const, scale: true, gridIndex: 1, splitNumber: 3, position: "right" as const, ...ceBounds,
            name: "CE (%)", nameRotate: -90, nameLocation: "middle" as const, nameGap: 44,
            nameTextStyle: { fontFamily: paperFont, color: ink, fontWeight: "bold" as const },
            axisLabel: { color: ink, fontFamily: paperFont, formatter: formatCleanTick, hideOverlap: true },
            axisLine: { show: true, onZero: false, lineStyle: { color: ink } },
            axisTick: { show: true, inside: true }, splitLine: { show: false },
          }] : []),
        ],
      },
      { notMerge: !preserveZoom },
    );
    previousLayout.current = { theme, key: topologyKey };
  }, [
    series, xName, y1Name, y2Name, y1Scale, formatY1, y2Percent, formatX, selectedRange,
    xMinInterval, xRangeMin, xRangeMax, y1RangeMin, y1RangeMax, y2RangeMin, y2RangeMax,
    xInterval, y1Interval, effectiveLegendPos, effectiveSymmetricY, paperPreview, paperTopCeBand,
    rateBandLabels, onAxisTitleClick, onLegendClickRename, theme, ceBand, retentionAxis, plotStyle?.language, topologyKey,
  ]);

  // 单独更新系列样式，切换模式/线宽/参考线时保留当前缩放和图例选择。
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const accent = cssVar("--accent");
    const axisColor = cssVar("--plot-axis");
    const labelColor = cssVar("--text-secondary");

    const markLineItems: Record<string, unknown>[] = [];
    if (effectiveZeroLine) {
      markLineItems.push({
        yAxis: 0,
        lineStyle: { color: axisColor, width: 1, type: "dashed" },
        label: { show: false },
      });
    }
    for (const line of markLines ?? []) {
      if (line.x == null && line.y == null) continue;
      markLineItems.push({
        ...(line.x != null ? { xAxis: line.x } : { yAxis: line.y }),
        lineStyle: {
          color: line.color ?? labelColor,
          width: 1,
          type: line.dashed === false ? "solid" : "dashed",
        },
        label: line.label
          ? {
              show: true,
              formatter: line.label,
              position: "insideEndTop",
              color: line.color ?? labelColor,
              fontSize: 11,
            }
          : { show: false },
      });
    }

    const paperInk = cssVar("--paper-ink") || "#111111";
    const markLineOpt: echarts.MarkLineComponentOption | undefined = markLineItems.length
      ? {
          silent: true,
          symbol: ["none", "none"],
          animation: false,
          data: markLineItems as echarts.MarkLineComponentOption["data"],
        }
      : undefined;

    // 倍率阶梯顶部 C 档标注：使用基于可见 y1 范围的显式数值 Y 坐标（绝不依赖空系列 data 的 "max"），
    // 并挂载在独立 silent 辅助系列上，既不污染 axis tooltip，也不随首曲线隐藏而丢失。
    let rateLabelY: number | null = null;
    if (rateBandLabels?.length) {
      const xRangeActive = xRangeMin != null || xRangeMax != null ? { min: xRangeMin, max: xRangeMax } : undefined;
      const autoBounds = computeRateHeadroomY1(series, xRangeActive);
      const hi = y1RangeMax ?? autoBounds?.max;
      const lo = y1RangeMin ?? autoBounds?.min;
      if (hi != null && lo != null && hi > lo) {
        rateLabelY = hi - (hi - lo) * 0.055;
      } else if (hi != null) {
        rateLabelY = hi;
      }
    }
    const rateMarkPoints = rateLabelY != null
      ? (rateBandLabels ?? []).map((band) => ({
          coord: [band.x, rateLabelY] as [number, number],
          value: band.label,
          symbol: "circle",
          symbolSize: 1,
          itemStyle: { color: "transparent" },
          label: {
            show: true,
            formatter: band.label,
            position: "inside" as const,
            color: paperPreview ? paperInk : labelColor,
            fontSize: 11,
            fontWeight: "bold" as const,
          },
        }))
      : [];

    const dataSeries: (echarts.LineSeriesOption | echarts.ScatterSeriesOption)[] = series.map((item): echarts.LineSeriesOption | echarts.ScatterSeriesOption => {
      const area = item.kind === "area";
      const scatter = !area && mode === "scatter";
      const showSymbol = (!area && mode !== "line") || !!item.hollow || item.data.length === 1;
      const color = item.color ?? accent;
      const baseSymbolSize = effectiveSymbolSize ?? (item.data.length > 1000 ? 3 : 5);
      const resolvedLineType: PlotLineType = item.lineType ?? (item.dashed ? "dashed" : "solid");
      const resolvedLineWidth = item.dashed ? Math.max(1, effectiveLineWidth * 0.85) : effectiveLineWidth;
      const common = {
        name: item.name,
        xAxisIndex: ceBand && item.ce ? 1 : 0,
        yAxisIndex: retentionAxis && item.ce ? 2 : item.yAxisIndex ?? 0,
        clip: true,
        data: item.data,
        symbol: item.hollow ? "emptyCircle" : item.symbol ?? "circle",
        symbolSize: item.hollow || item.data.length === 1 ? Math.max(7, baseSymbolSize) : baseSymbolSize,
        itemStyle: {
          // ECharts 用填充色绘制 emptyCircle 的外圈。透明色会使空心点消失。
          color,
          ...(item.hollow || item.data.length === 1 ? { borderColor: color, borderWidth: 1.5 } : {}),
        },
      };
      if (scatter) return { ...common, type: "scatter" };
      return {
        ...common,
        type: "line",
        symbol: showSymbol ? common.symbol : "none",
        showSymbol,
        connectNulls: false,
        step: false,
        smooth: false,
        lineStyle: { color, width: resolvedLineWidth, type: resolvedLineType },
        ...(area ? { stack: "total", areaStyle: { opacity: 0.55 }, emphasis: { focus: "series" } } : {}),
      };
    });

    // 独立的 silent 不可隐藏参考线/选区/倍率标注辅助系列：隐藏第 1 条曲线时绝不丢失 y=0、相变峰标线与选区！
    const hasHelper = Boolean(markLineOpt || selectedRange || rateMarkPoints.length);
    if (hasHelper) {
      dataSeries.push({
        type: "line",
        name: "__ec_ref_lines__",
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: [],
        silent: true,
        symbol: "none",
        showSymbol: false,
        tooltip: { show: false },
        legendHoverLink: false,
        ...(markLineOpt ? { markLine: markLineOpt } : {}),
        ...(selectedRange
          ? {
              markArea: {
                silent: true,
                itemStyle: { color: accent, opacity: 0.12 },
                data: [[{ xAxis: selectedRange[0] }, { xAxis: selectedRange[1] }]],
              },
            }
          : {}),
        ...(rateMarkPoints.length
          ? {
              markPoint: {
                silent: true,
                animation: false,
                data: rateMarkPoints as unknown as echarts.MarkPointComponentOption["data"],
              },
            }
          : {}),
      });
    }

    chart.setOption({
      legend: { data: uniqueLegendNames },
      series: dataSeries,
    }, { replaceMerge: ["series"] });
  }, [
    series, mode, xName, y1Name, y2Name, y1Scale, formatY1, y2Percent, formatX,
    selectedRange, xMinInterval, xRangeMin, xRangeMax, y1RangeMin, y1RangeMax,
    y2RangeMin, y2RangeMax, xInterval, y1Interval, effectiveLineWidth,
    effectiveSymbolSize, effectiveZeroLine, effectiveSymmetricY, effectiveLegendPos,
    markLines, rateBandLabels, paperPreview, paperTopCeBand, theme, ceBand, retentionAxis,
    onAxisTitleClick, onLegendClickRename, plotStyle?.language,
  ]);

  useEffect(() => {
    if (focusedPoint === undefined) return;
    chartRef.current?.setOption({
      series: series.map((s) => {
        const y = focusedPoint?.y[s.yAxisIndex ?? 0];
        return {
          markPoint: {
            symbol: "circle",
            symbolSize: 10,
            label: { show: false },
            itemStyle: { color: s.color ?? cssVar("--accent"), borderColor: cssVar("--bg-panel"), borderWidth: 2 },
            data: focusedPoint && y != null ? [{ coord: [focusedPoint.x, y] }] : [],
          },
        };
      }),
    });
  }, [
    series, mode, focusedPoint, xName, y1Name, y2Name, y1Scale, formatY1, y2Percent, formatX,
    selectedRange, xMinInterval, xRangeMin, xRangeMax, y1RangeMin, y1RangeMax,
    y2RangeMin, y2RangeMax, xInterval, y1Interval, effectiveLineWidth,
    effectiveSymbolSize, effectiveZeroLine, effectiveSymmetricY, effectiveLegendPos,
    markLines, theme,
  ]);

  return (
    <div
      className={paperPreview ? "relative w-full rounded-[var(--radius-panel)] border border-[var(--paper-border)] bg-[var(--paper-bg)] p-2 shadow-[var(--shadow-panel)]" : "relative w-full"}
      style={{ height }}
    >
      <div ref={ref} className="h-full w-full" />
      {paperPreview && (
        <div className="pointer-events-none absolute bottom-1.5 right-3 z-10 rounded-full border border-[var(--paper-legend-border)] bg-[var(--paper-legend-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--paper-ink)]/75">
          SCI 论文白纸视图 · 闭框内刻度
        </div>
      )}
      {exportName && !hideFloatingExport && (
        <button
          type="button"
          title={t.plot.exportFigure}
          onClick={() => {
            const chart = chartRef.current;
            if (chart) setExportView(captureEcView(chart, y2Name ? 2 : 1));
          }}
          className={`absolute right-1 z-10 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)]/90 px-1.5 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] ${showLegend && effectiveLegendPos === "top" ? "top-6" : "top-1"}`}
        >
          <Download size={13} />
        </button>
      )}
      {exportView && exportName && (
        <EcExportDialog
          open
          view={exportView}
          onClose={() => setExportView(null)}
          name={exportName}
          series={series}
          mode={mode}
          xName={xName}
          y1Name={y1Name}
          y2Name={y2Name}
          y1Scale={y1Scale}
          formatY1={formatY1}
          y2Percent={y2Percent}
          formatX={formatX}
          xMinInterval={xMinInterval}
          xInterval={xInterval}
          y1Interval={y1Interval}
          zeroLine={effectiveZeroLine}
          markLines={markLines}
          plotStyle={plotStyle}
          metadata={figureMetadata}
        />
      )}
    </div>
  );
}

export function EcChartExport({ chartRef, name, metadata, belowLegend }: {
  chartRef: RefObject<echarts.ECharts | null>;
  name: string;
  metadata?: Record<string, unknown>;
  belowLegend?: boolean;
}) {
  async function save(format: "png" | "svg") {
    const chart = chartRef.current;
    if (!chart) return;
    const notify = useUiStore.getState().showToast;
    try {
      const option = ecSnapshotOption({ ...chart.getOption(), backgroundColor: cssVar("--bg-panel") });
      const width = chart.getWidth();
      const height = chart.getHeight();
      let result;
      if (format === "svg") {
        const context = JSON.stringify(metadata ?? {}).replace(/[&<>]/g, (char) => (
          { "&": "&amp;", "<": "&lt;", ">": "&gt;" }[char] ?? char
        ));
        const svg = renderFigureSvg(option, width, height).replace(/<svg[^>]*>/, (tag) => `${tag}\n<metadata>${context}</metadata>`);
        result = await exportFigureSvg(name, svg);
      } else {
        result = await exportEcFigure(name, renderFigurePng(option, width, height, 2), metadata);
      }
      if (!result.cancelled) {
        notify(result.ok ? "success" : "error", result.ok ? t.command.exportSuccess : (result.error ?? "导出失败"));
      }
    } catch (error) {
      notify("error", error instanceof Error ? error.message : String(error));
    }
  }

  const className = "rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)]/90 px-1.5 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]";
  return (
    <div className={`absolute right-1 z-10 flex gap-1 ${belowLegend ? "top-6" : "top-1"}`}>
      <button type="button" className={className} title="导出 PNG" onClick={() => void save("png")}>
        {metadata ? "PNG" : <Download size={13} />}
      </button>
      {metadata && <button type="button" className={className} title="导出 SVG" onClick={() => void save("svg")}>SVG</button>}
    </div>
  );
}
