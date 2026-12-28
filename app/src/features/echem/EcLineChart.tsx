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
import type { EcMarkLine, EcPlotStyle, PlotLegendPosition } from "./plotStyle";

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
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
  const bound = Number((maxAbs * 1.08).toPrecision(4));
  return { min: -bound, max: bound };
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
  hideFloatingExport = false,
  exportTriggerRef,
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
  hideFloatingExport?: boolean;
  exportTriggerRef?: MutableRefObject<(() => void) | null>;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  /** 当前 echarts 实例 —— 导出按钮要拿它 getDataURL(effect 局部变量拿不到)。 */
  const chartRef = useRef<echarts.ECharts | null>(null);
  const [exportView, setExportView] = useState<EcExportView | null>(null);
  const interaction = useRef({ series, onRecord, onX });

  useEffect(() => {
    interaction.current = { series, onRecord, onX };
  }, [series, onRecord, onX]);

  useEffect(() => {
    if (!exportTriggerRef) return;
    exportTriggerRef.current = () => {
      const chart = chartRef.current;
      if (chart) setExportView(captureEcView(chart, y2Name ? 2 : 1));
    };
    return () => {
      exportTriggerRef.current = null;
    };
  }, [exportTriggerRef, y2Name]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, chartInitOptions(el));
    chartRef.current = chart;

    chart.getZr().on("dblclick", () => {
      chart.dispatchAction({ type: "dataZoom", start: 0, end: 100 });
    });
    chart.getZr().on("click", (event) => {
      const { series, onRecord, onX } = interaction.current;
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
  const previousTheme = useRef(theme);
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
    const xAxis: echarts.XAXisComponentOption = {
      type: "value", scale: true,
      ...xBounds,
      ...(xInterval != null && xInterval > 0 ? { interval: xInterval } : {}),
      minInterval: xMinInterval, name: xName, nameLocation: "middle", nameGap: 26,
      nameTextStyle: { color: cssVar("--text-tertiary"), fontSize: 11 },
      axisLine: { onZero: false, lineStyle: { color: cssVar("--plot-axis") } },
      axisTick: { show: false },
      axisLabel: {
        color: cssVar("--text-secondary"),
        fontSize: 11,
        showMinLabel: xRangeMin != null ? undefined : false,
        showMaxLabel: xRangeMax != null ? undefined : false,
        ...(formatX ? { formatter: formatX } : {}),
      },
      splitLine: { show: false },
    };
    const top = effectiveLegendPos === "top" && uniqueLegendNames.length > 1 ? 48 : 26;
    const isLogY1 = y1Scale === "log";
    const bandSeries = activeRange ? filterSeriesByXRange(series, activeRange) : series;
    const hasBandData =
      !activeRange
      || (
        bandSeries.some((s) => (s.yAxisIndex ?? 0) === 0 && s.data.some(([, y]) => y != null && Number.isFinite(y)))
        && bandSeries.some((s) => s.yAxisIndex === 1 && s.data.some(([, y]) => y != null && Number.isFinite(y)))
      );
    const bands = y2Name && !isLogY1 && !activeY1Range && !activeY2Range
      ? dualBandBounds(hasBandData ? bandSeries : series)
      : undefined;
    const autoSym = !isLogY1 && effectiveSymmetricY && !activeY1Range
      ? computeSymmetricY1(series, activeRange)
      : null;
    const computedY1 = autoSym ?? (!bands ? visibleYBounds(series, activeRange, { axisIndex: 0, log: isLogY1 }) : bands[0]);
    const y1Bounds = mergeAxisRange(computedY1, activeY1Range, isLogY1);
    const computedY2 = y2Name
      ? (!bands ? visibleYBounds(series, activeRange, { axisIndex: 1, log: false }) : bands[1])
      : null;
    const y2Bounds = y2Name ? mergeAxisRange(computedY2, activeY2Range, false) : null;

    const legendOption: echarts.LegendComponentOption =
      effectiveLegendPos === "hidden"
        ? { show: false }
        : effectiveLegendPos === "insideTopRight"
          ? {
              show: uniqueLegendNames.length > 0,
              type: "scroll",
              orient: "vertical",
              right: y2Name ? 78 : 74,
              top: 28,
              padding: [6, 8],
              backgroundColor: cssVar("--bg-elevated"),
              borderColor: cssVar("--divider"),
              borderWidth: 1,
              borderRadius: 6,
              itemWidth: 14,
              itemHeight: 8,
              textStyle: { color: cssVar("--text-secondary"), fontSize: 11 },
            }
          : effectiveLegendPos === "insideBottomLeft"
            ? {
                show: uniqueLegendNames.length > 0,
                type: "scroll",
                orient: "vertical",
                left: isLogY1 ? 82 : 74,
                bottom: 48,
                padding: [6, 8],
                backgroundColor: cssVar("--bg-elevated"),
                borderColor: cssVar("--divider"),
                borderWidth: 1,
                borderRadius: 6,
                itemWidth: 14,
                itemHeight: 8,
                textStyle: { color: cssVar("--text-secondary"), fontSize: 11 },
              }
            : {
                show: uniqueLegendNames.length > 1 || series.length > 1,
                type: "scroll",
                left: "center",
                width: "90%",
                top: 0,
                itemWidth: 14,
                itemHeight: 8,
                textStyle: { color: cssVar("--text-secondary"), fontSize: 11 },
              };

    chart.setOption(
      {
        animation: false,
        backgroundColor: "transparent",
        grid: {
          top,
          bottom: 40,
          left: isLogY1 ? 74 : 64,
          right: y2Name ? 68 : 64,
          show: !!bands,
          borderColor: cssVar("--plot-axis"),
          borderWidth: 1,
        },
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
          { type: "inside", xAxisIndex: 0, filterMode: "none" },
          { type: "inside", yAxisIndex: y2Name ? [0, 1] : 0, filterMode: "none" },
        ],
        xAxis,
        yAxis: [
          {
            type: y1Scale,
            scale: true,
            name: y1Name,
            ...(y1Interval != null && y1Interval > 0 ? { interval: y1Interval } : {}),
            ...(bands
              ? { ...y1Bounds, position: "left", nameLocation: "middle", nameGap: 42 }
              : {
                  ...y1Bounds,
                  ...(isLogY1 ? { position: "left", nameLocation: "middle", nameGap: 52 } : {}),
                }),
            nameTextStyle: { color: cssVar("--text-tertiary"), fontSize: 11 },
            axisLine: { show: false },
            axisTick: { show: false },
            splitLine: { lineStyle: { color: cssVar("--divider") } },
            axisLabel: {
              color: cssVar("--text-secondary"),
              fontSize: 11,
              ...(formatY1 ? { formatter: formatY1 } : {}),
              ...(bands ? { showMinLabel: false, showMaxLabel: false } : {}),
            },
          },
          ...(y2Name
            ? [
                {
                  type: "value" as const,
                  scale: true,
                  ...(y2Bounds ?? {}),
                  position: "right",
                  name: y2Name,
                  nameLocation: "middle",
                  nameGap: 42,
                  nameRotate: -90,
                  nameTextStyle: { color: cssVar("--text-tertiary"), fontSize: 11 },
                  axisLine: { show: false },
                  axisTick: { show: false },
                  splitLine: { show: false },
                  axisLabel: {
                    showMinLabel: false,
                    showMaxLabel: false,
                    color: cssVar("--text-secondary"),
                    fontSize: 11,
                    ...(y2Percent
                      ? { formatter: (v: number) => `${(v * 100).toFixed(0)}%` }
                      : {}),
                  },
                },
              ]
            : []),
        ],
      },
      { notMerge: previousTheme.current === theme },
    );
    previousTheme.current = theme;
  }, [
    series, xName, y1Name, y2Name, y1Scale, formatY1, y2Percent, formatX, selectedRange,
    xMinInterval, xRangeMin, xRangeMax, y1RangeMin, y1RangeMax, y2RangeMin, y2RangeMax,
    xInterval, y1Interval, effectiveLegendPos, effectiveSymmetricY, theme,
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

    const markLineOpt: echarts.MarkLineComponentOption | undefined = markLineItems.length
      ? {
          silent: true,
          symbol: ["none", "none"],
          animation: false,
          data: markLineItems as echarts.MarkLineComponentOption["data"],
        }
      : undefined;

    chart.setOption({
      legend: { data: uniqueLegendNames },
      series: series.map((item, index): echarts.LineSeriesOption | echarts.ScatterSeriesOption => {
        const area = item.kind === "area";
        const scatter = !area && mode === "scatter";
        const showSymbol = (!area && mode !== "line") || !!item.hollow || item.data.length === 1;
        const color = item.color ?? accent;
        const markArea: echarts.LineSeriesOption["markArea"] = index === 0 && selectedRange ? {
          silent: true,
          itemStyle: { color: accent, opacity: 0.12 },
          data: [[{ xAxis: selectedRange[0] }, { xAxis: selectedRange[1] }]],
        } : undefined;
        const baseSymbolSize = effectiveSymbolSize ?? (item.data.length > 1000 ? 3 : 5);
        const resolvedLineType: PlotLineType = item.lineType ?? (item.dashed ? "dashed" : "solid");
        const resolvedLineWidth = item.dashed ? Math.max(1, effectiveLineWidth * 0.85) : effectiveLineWidth;
        const common = {
          name: item.name,
          xAxisIndex: 0,
          yAxisIndex: item.yAxisIndex ?? 0,
          clip: true,
          data: item.data,
          symbol: item.hollow ? "emptyCircle" : item.symbol ?? "circle",
          symbolSize: item.hollow || item.data.length === 1 ? Math.max(7, baseSymbolSize) : baseSymbolSize,
          itemStyle: {
            color: item.hollow ? "transparent" : color,
            ...(item.hollow || item.data.length === 1 ? { borderColor: color, borderWidth: 1.5 } : {}),
          },
          markArea,
          ...(index === 0 && markLineOpt ? { markLine: markLineOpt } : {}),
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
      }),
    }, { replaceMerge: ["series"] });
  }, [
    series, mode, xName, y1Name, y2Name, y1Scale, formatY1, y2Percent, formatX,
    selectedRange, xMinInterval, xRangeMin, xRangeMax, y1RangeMin, y1RangeMax,
    y2RangeMin, y2RangeMax, xInterval, y1Interval, effectiveLineWidth,
    effectiveSymbolSize, effectiveZeroLine, effectiveSymmetricY, effectiveLegendPos,
    markLines, theme,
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
    <div className="relative w-full" style={{ height }}>
      <div ref={ref} className="h-full w-full" />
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
