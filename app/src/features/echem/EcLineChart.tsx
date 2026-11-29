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
import { Download } from "lucide-react";
import { exportEcFigure, exportFigureSvg } from "../../services/exports";
import { useUiStore } from "../../stores";
import { t } from "../../i18n";
import { ecSnapshotOption, renderFigurePng, renderFigureSvg } from "../plot/publication";
import { paddedValueBounds, sharedXBounds } from "../plot/axisBounds";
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
  symbol?: "circle" | "diamond" | "triangle";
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
}: {
  series: EcSeries[];
  mode?: EcChartMode;
  xName: string;
  y1Name: string;
  y2Name?: string;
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
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  /** 当前 echarts 实例 —— 导出按钮要拿它 getDataURL(effect 局部变量拿不到)。 */
  const chartRef = useRef<echarts.ECharts | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const interaction = useRef({ series, onRecord, onX });

  useEffect(() => {
    interaction.current = { series, onRecord, onX };
  }, [series, onRecord, onX]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    chartRef.current = chart;

    chart.getZr().on("dblclick", () => {
      chart.dispatchAction({ type: "dataZoom", start: 0, end: 100 });
    });
    chart.getZr().on("click", (event) => {
      const { series, onRecord, onX } = interaction.current;
      const mouse: [number, number] = [event.offsetX, event.offsetY];
      const gridIndex = chart.containPixel({ gridIndex: 0 }, mouse) ? 0
        : series.some((item) => item.yAxisIndex === 1) && chart.containPixel({ gridIndex: 1 }, mouse) ? 1 : null;
      if (gridIndex == null) return;
      const axes = { xAxisIndex: gridIndex, yAxisIndex: gridIndex };
      if (onX) {
        const [x] = chart.convertFromPixel(axes, mouse);
        if (Number.isFinite(x)) onX(x);
        return;
      }
      if (!onRecord) return;
      let nearest: { record: number; name: string } | undefined;
      let best = 24 ** 2;
      for (const item of series) {
        if (!item.recordNumbers || (item.yAxisIndex ?? 0) !== gridIndex) continue;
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
    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(el);
    return () => {
      ro.disconnect();
      chartRef.current = null;
      chart.dispose();
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const xAxis: echarts.XAXisComponentOption = {
      type: "value", scale: true,
      ...(y2Name ? sharedXBounds(series, xMinInterval) : paddedValueBounds(xMinInterval)),
      minInterval: xMinInterval, name: xName, nameLocation: "middle", nameGap: 26,
      nameTextStyle: { color: cssVar("--text-tertiary"), fontSize: 10 },
      axisLine: { onZero: false, lineStyle: { color: cssVar("--plot-axis") } },
      axisTick: { show: false },
      axisLabel: {
        color: cssVar("--text-secondary"), fontSize: 10, showMinLabel: false, showMaxLabel: false,
        ...(formatX ? { formatter: formatX } : {}),
      },
      splitLine: { show: false },
    };
    const top = series.length > 1 ? 48 : 28;
    const sides = { left: 64, right: 64, outerBoundsMode: "none" as const };
    chart.setOption(
      {
        animation: false,
        backgroundColor: "transparent",
        grid: y2Name ? [
          { ...sides, top: "54%", bottom: 40 },
          { ...sides, top, bottom: "52%" },
        ] : { top, bottom: 40, left: 64, right: 64 },
        axisPointer: y2Name ? { link: [{ xAxisIndex: [0, 1] }] } : undefined,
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
          valueFormatter: (v: unknown) =>
            typeof v === "number" ? (Math.abs(v) >= 100 ? v.toFixed(1) : v.toPrecision(4)) : "—",
        },
        // 两个 inside dataZoom(x/y 各一)共享一个 RoamController:滚轮在
        // 光标处缩放两轴(区域缩放)、拖拽按各自轴向平移,双击复位
        // (见下方 zr dblclick)。filterMode none —— 缩放一条轴不引起
        // 另一条轴按可见数据重算范围,横纵都保持手调值。
        dataZoom: [
          { type: "inside", xAxisIndex: y2Name ? [0, 1] : 0, filterMode: "none" },
          { type: "inside", yAxisIndex: 0, filterMode: "none" },
          ...(y2Name ? [{ type: "inside", yAxisIndex: 1, filterMode: "none" }] : []),
        ],
        xAxis: y2Name ? [xAxis, { ...xAxis, gridIndex: 1, show: false }] : xAxis,
        yAxis: [
          {
            type: "value",
            scale: true,
            name: y1Name,
            ...(y2Name ? { nameLocation: "middle", nameGap: 40, splitNumber: 3 } : {}),
            nameTextStyle: { color: cssVar("--text-tertiary"), fontSize: 10 },
            axisLine: { show: false },
            axisTick: { show: false },
            splitLine: { lineStyle: { color: cssVar("--divider") } },
            axisLabel: {
              color: cssVar("--text-secondary"),
              fontSize: 10,
              formatter: (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : String(v)),
            },
          },
          ...(y2Name
            ? [
                {
                  type: "value" as const,
                  scale: true,
                  gridIndex: 1, name: y2Name, nameLocation: "middle", nameGap: 40, splitNumber: 3,
                  nameTextStyle: { color: cssVar("--text-tertiary"), fontSize: 10 },
                  axisLine: { show: false },
                  axisTick: { show: false },
                  splitLine: { lineStyle: { color: cssVar("--divider") } },
                  axisLabel: {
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
      { notMerge: true },
    );
  }, [series, xName, y1Name, y2Name, y2Percent, formatX, selectedRange, xMinInterval]);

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
          xAxisIndex: item.yAxisIndex ?? 0,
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
  }, [series, mode, xName, y1Name, y2Name, y2Percent, formatX, selectedRange, xMinInterval]);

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
  }, [series, mode, focusedPoint, xName, y1Name, y2Name, y2Percent, formatX, selectedRange, xMinInterval]);

  return (
    // 外层只做定位(按钮要压在图上);echarts.init 独占内层 ref div,
    // 不和 React 管理的按钮节点混在同一个容器里。
    <div className="relative w-full" style={{ height }}>
      <div ref={ref} className="h-full w-full" />
      {exportName && (
        <button
          type="button"
          title={t.plot.exportFigure}
          onClick={() => setExportOpen(true)}
          className={`absolute right-1 z-10 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)]/90 px-1.5 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)] ${series.length > 1 ? "top-6" : "top-1"}`}
        >
          <Download size={13} />
        </button>
      )}
      {exportOpen && exportName && (
        <EcExportDialog
          open
          onClose={() => setExportOpen(false)}
          name={exportName}
          series={series}
          mode={mode}
          xName={xName}
          y1Name={y1Name}
          y2Name={y2Name}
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
