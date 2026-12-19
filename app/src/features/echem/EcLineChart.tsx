/** 电化学曲线、散点和堆叠面积图(ECharts + cssVar 主题)。
 *
 *  这里不复用 XRDChart —— 那是谱图专用(x/y 信封、缩放、十字光标全绑
 *  在 XRD 数据模型上);电化学需要的是"几条趋势线 + 双 y 轴 + 堆叠面积",
 *  一个受控的轻量封装更直接。主题色仍走设计 token(cssVar),不硬编码。
 *
 *  交互(与 XRDChart 手感对齐):滚轮在光标处缩放横纵轴,拖拽平移
 *  (横向拖动平移 x、纵向拖动平移 y),双击复位到全范围(= Fit All)。
 */

import { useEffect, useRef, useState, type RefObject } from "react";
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
      样式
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
  name: string;
  /** [x, y] 点列;y 为 null 的点不连线(缺失 ≠ 0)。 */
  data: [number, number | null][];
  color?: string;
  yAxisIndex?: 0 | 1;
  /** area = 堆叠面积(归因三分量用);line = 普通折线。 */
  kind?: "line" | "area";
  dashed?: boolean;
  symbol?: "circle" | "diamond" | "triangle" | "rect";
  /** 空心点(不完整末圈等异常标记)。 */
  hollow?: boolean;
  recordNumbers?: (number | null)[];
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
  onRecord?: (number: number, seriesName: string) => void;
  focusedPoint?: { x: number; y: [number | null, (number | null)?] } | null;
  onX?: (x: number) => void;
  selectedRange?: [number, number];
  figureMetadata?: Record<string, unknown>;
  xMinInterval?: number;
  xRange?: AxisRange;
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
      let nearest: { record: number; name: string } | undefined;
      let best = 24 ** 2;
      const selected = legendSelection(chart);
      for (const item of series) {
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
            nearest = { record, name: item.name };
          }
        }
      }
      if (nearest) onRecord(nearest.record, nearest.name);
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

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const activeRange = xRangeMin != null || xRangeMax != null ? { min: xRangeMin, max: xRangeMax } : undefined;
    const defaultXBounds = y2Name ? sharedXBounds(series, xMinInterval) : paddedValueBounds(xMinInterval);
    const xBounds = resolveXBounds(defaultXBounds, activeRange);
    const xAxis: echarts.XAXisComponentOption = {
      type: "value", scale: true,
      ...xBounds,
      minInterval: xMinInterval, name: xName, nameLocation: "middle", nameGap: 26,
      nameTextStyle: { color: cssVar("--text-tertiary"), fontSize: 10 },
      axisLine: { onZero: false, lineStyle: { color: cssVar("--plot-axis") } },
      axisTick: { show: false },
      axisLabel: {
        color: cssVar("--text-secondary"),
        fontSize: 10,
        showMinLabel: xRangeMin != null ? undefined : false,
        showMaxLabel: xRangeMax != null ? undefined : false,
        ...(formatX ? { formatter: formatX } : {}),
      },
      splitLine: { show: false },
    };
    const top = series.length > 1 ? 48 : 28;
    const isLogY1 = y1Scale === "log";
    const bandSeries = activeRange ? filterSeriesByXRange(series, activeRange) : series;
    const hasBandData =
      !activeRange
      || (
        bandSeries.some((s) => (s.yAxisIndex ?? 0) === 0 && s.data.some(([, y]) => y != null && Number.isFinite(y)))
        && bandSeries.some((s) => s.yAxisIndex === 1 && s.data.some(([, y]) => y != null && Number.isFinite(y)))
      );
    const bands = y2Name && !isLogY1 ? dualBandBounds(hasBandData ? bandSeries : series) : undefined;
    const y1Bounds = !bands ? visibleYBounds(series, activeRange, { axisIndex: 0, log: isLogY1 }) : null;
    const y2Bounds = y2Name && !bands ? visibleYBounds(series, activeRange, { axisIndex: 1, log: false }) : null;
    chart.setOption(
      {
        animation: false,
        backgroundColor: "transparent",
        grid: { top, bottom: 40, left: isLogY1 ? 74 : 64, right: y2Name ? 68 : 64, show: !!bands,
          borderColor: cssVar("--plot-axis"), borderWidth: 1 },
        legend: {
          show: series.length > 1,
          type: "scroll" as const,
          left: "center",
          width: "90%",
          top: 0,
          itemWidth: 14,
          itemHeight: 8,
          textStyle: { color: cssVar("--text-secondary"), fontSize: 11 },
        },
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
        // 两个 inside dataZoom(x/y 各一)共享一个 RoamController:滚轮在
        // 光标处缩放两轴(区域缩放)、拖拽按各自轴向平移,双击复位
        // (见下方 zr dblclick)。filterMode none —— 缩放一条轴不引起
        // 另一条轴按可见数据重算范围,横纵都保持手调值。
        dataZoom: [
          { type: "inside", xAxisIndex: 0, filterMode: "none" },
          // 同一绘图区内左右轴按相同比例缩放，保留原有曲线之间的距离关系。
          { type: "inside", yAxisIndex: y2Name ? [0, 1] : 0, filterMode: "none" },
        ],
        xAxis,
        yAxis: [
          {
            type: y1Scale,
            scale: true,
            name: y1Name,
            ...(bands
              ? { ...bands[0], position: "left", nameLocation: "middle", nameGap: 42 }
              : {
                  ...(y1Bounds ?? {}),
                  ...(isLogY1 ? { position: "left", nameLocation: "middle", nameGap: 52 } : {}),
                }),
            nameTextStyle: { color: cssVar("--text-tertiary"), fontSize: 10 },
            axisLine: { show: false },
            axisTick: { show: false },
            splitLine: { lineStyle: { color: cssVar("--divider") } },
            axisLabel: {
              color: cssVar("--text-secondary"),
              fontSize: 10,
              ...(formatY1 ? { formatter: formatY1 } : {}),
              ...(bands ? { showMinLabel: false, showMaxLabel: false } : {}),
            },
          },
          ...(y2Name
            ? [
                {
                  type: "value" as const,
                  scale: true,
                  ...(bands?.[1] ?? y2Bounds ?? {}), position: "right", name: y2Name, nameLocation: "middle", nameGap: 42, nameRotate: -90,
                  nameTextStyle: { color: cssVar("--text-tertiary"), fontSize: 10 },
                  axisLine: { show: false },
                  axisTick: { show: false },
                  splitLine: { show: false },
                  axisLabel: {
                    showMinLabel: false, showMaxLabel: false,
                    color: cssVar("--text-secondary"),
                    fontSize: 10,
                    ...(y2Percent
                      ? { formatter: (v: number) => `${(v * 100).toFixed(0)}%` }
                      : {}),
                  },
                },
              ]
            : []),
        ],
      },
      // 换色时合并配置，保留当前缩放和图例选择。
      { notMerge: previousTheme.current === theme },
    );
    previousTheme.current = theme;
  }, [series, xName, y1Name, y2Name, y1Scale, formatY1, y2Percent, formatX, selectedRange, xMinInterval, xRangeMin, xRangeMax, theme]);

  // 单独更新系列样式，切换模式时保留当前缩放和图例选择。
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const accent = cssVar("--accent");
    chart.setOption({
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
        const common = {
          name: item.name,
          xAxisIndex: 0,
          yAxisIndex: item.yAxisIndex ?? 0,
          clip: true,
          data: item.data,
          symbol: item.hollow ? "emptyCircle" : item.symbol ?? "circle",
          symbolSize: item.hollow || item.data.length === 1 ? 7 : item.data.length > 1000 ? 3 : 5,
          itemStyle: {
            color: item.hollow ? "transparent" : color,
            ...(item.hollow || item.data.length === 1 ? { borderColor: color, borderWidth: 1.5 } : {}),
          },
          markArea,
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
          lineStyle: { color, width: item.dashed ? 1.2 : 1.6, type: item.dashed ? "dashed" : "solid" },
          ...(area ? { stack: "total", areaStyle: { opacity: 0.55 }, emphasis: { focus: "series" } } : {}),
        };
      }),
    }, { replaceMerge: ["series"] });
  }, [series, mode, xName, y1Name, y2Name, y1Scale, formatY1, y2Percent, formatX, selectedRange, xMinInterval, xRangeMin, xRangeMax, theme]);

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
  }, [series, mode, focusedPoint, xName, y1Name, y2Name, y1Scale, formatY1, y2Percent, formatX, selectedRange, xMinInterval, xRangeMin, xRangeMax, theme]);

  return (
    // 外层只做定位(按钮要压在图上);echarts.init 独占内层 ref div,
    // 不和 React 管理的按钮节点混在同一个容器里。
    <div className="relative w-full" style={{ height }}>
      <div ref={ref} className="h-full w-full" />
      {exportName && (
        <button
          type="button"
          title={t.plot.exportFigure}
          onClick={() => {
            const chart = chartRef.current;
            if (chart) setExportView(captureEcView(chart, y2Name ? 2 : 1));
          }}
          className={`absolute right-1 z-10 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)]/90 px-1.5 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] ${series.length > 1 ? "top-6" : "top-1"}`}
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
