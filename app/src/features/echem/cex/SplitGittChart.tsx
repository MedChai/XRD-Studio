/** GITT 左右双联图（左充电 / 右放电），与出版导出共用同一套双面板坐标轴语义。 */

import { useEffect, useRef, useState, type MutableRefObject } from "react";
import * as echarts from "echarts";
import { chartInitOptions, chartResizeObserver, useChartTheme } from "../../plot/chartLifecycle";
import { Download } from "lucide-react";
import { t } from "../../../i18n";
import { exportEcFigure, exportFigureSvg } from "../../../services/exports";
import { useUiStore } from "../../../stores";
import { paddedValueBounds, resolveXBounds, visibleYBounds, type AxisRange } from "../../plot/axisBounds";
import { buildSplitEcFigure, renderFigurePng, renderFigureSvg } from "../../plot/publication";
import { PublicationDialog } from "../../plot/PublicationDialog";
import { legendSelection } from "../ecExportView";
import type { EcChartExportActions, EcChartMode, EcSeries } from "../EcLineChart";

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

interface SplitViewSnapshot {
  left: { x: [number, number]; y: [number, number] };
  right: { x: [number, number]; y: [number, number] };
  selected: Record<string, boolean>;
}

interface AxesModel {
  getComponent(type: "xAxis" | "yAxis", index: number): { axis: { scale: { getExtent(): [number, number] } } };
}

function captureSplitView(chart: echarts.ECharts): SplitViewSnapshot {
  const model = (chart as unknown as { getModel(): AxesModel }).getModel();
  const extent = (type: "xAxis" | "yAxis", index: number): [number, number] => {
    const [lo, hi] = model.getComponent(type, index).axis.scale.getExtent();
    return [lo, hi];
  };
  return {
    left: { x: extent("xAxis", 0), y: extent("yAxis", 0) },
    right: { x: extent("xAxis", 1), y: extent("yAxis", 1) },
    selected: { ...legendSelection(chart) },
  };
}

export function SplitGittChart({
  chargeSeries,
  dischargeSeries,
  mode,
  xName,
  yName,
  yScale = "value",
  formatY,
  inverseDischargeX = false,
  xRange,
  exportName,
  figureMetadata,
  paperPreview = false,
  hideFloatingExport = false,
  exportActionsRef,
  onRecord,
}: {
  chargeSeries: EcSeries[];
  dischargeSeries: EcSeries[];
  mode: EcChartMode;
  xName: string;
  yName: string;
  yScale?: "value" | "log";
  formatY?: (value: number) => string;
  inverseDischargeX?: boolean;
  xRange?: AxisRange;
  exportName?: string;
  figureMetadata?: Record<string, unknown>;
  paperPreview?: boolean;
  hideFloatingExport?: boolean;
  exportActionsRef?: MutableRefObject<EcChartExportActions | null>;
  onRecord?: (step: number, seriesName: string, side: "charge" | "discharge") => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const [exportSnapshot, setExportSnapshot] = useState<{
    view: SplitViewSnapshot;
    chargeSeries: EcSeries[];
    dischargeSeries: EcSeries[];
    accent: string;
    mode: EcChartMode;
    xName: string;
    yName: string;
    yScale: "value" | "log";
    formatY?: (value: number) => string;
    inverseDischargeX: boolean;
    metadata?: Record<string, unknown>;
  } | null>(null);

  const interaction = useRef({ chargeSeries, dischargeSeries, onRecord });
  useEffect(() => {
    interaction.current = { chargeSeries, dischargeSeries, onRecord };
  }, [chargeSeries, dischargeSeries, onRecord]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, chartInitOptions(el));
    chartRef.current = chart;

    chart.getZr().on("dblclick", () => {
      chart.dispatchAction({ type: "dataZoom", start: 0, end: 100 });
    });

    chart.getZr().on("click", (event) => {
      const { chargeSeries: leftList, dischargeSeries: rightList, onRecord: cb } = interaction.current;
      if (!cb) return;
      const mouse: [number, number] = [event.offsetX, event.offsetY];
      const gridIndex = chart.containPixel({ gridIndex: 0 }, mouse)
        ? 0
        : chart.containPixel({ gridIndex: 1 }, mouse)
          ? 1
          : -1;
      if (gridIndex < 0) return;

      const list = gridIndex === 0 ? leftList : rightList;
      const side: "charge" | "discharge" = gridIndex === 0 ? "charge" : "discharge";
      const selected = legendSelection(chart);
      const axes = { xAxisIndex: gridIndex, yAxisIndex: gridIndex };
      const [x, y] = chart.convertFromPixel(axes, mouse);
      const [x2, y2] = chart.convertFromPixel(axes, [mouse[0] + 1, mouse[1] + 1]);
      const dx = Math.abs(x2 - x);
      const dy = Math.abs(y2 - y);
      if (!dx || !dy) return;

      let best = 24 ** 2;
      let nearest: { step: number; name: string } | undefined;
      for (const item of list) {
        if (!item.recordNumbers || selected[item.name] === false) continue;
        for (const [idx, [px, py]] of item.data.entries()) {
          const step = item.recordNumbers[idx];
          if (py == null || step == null) continue;
          const dist = ((px - x) / dx) ** 2 + ((py - y) / dy) ** 2;
          if (dist < best) {
            best = dist;
            nearest = { step, name: item.name };
          }
        }
      }
      if (nearest) cb(nearest.step, nearest.name, side);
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
    const accent = cssVar("--accent");
    const paperInk = cssVar("--paper-ink") || "#111111";
    const paperBg = cssVar("--paper-bg") || "#ffffff";
    const axisLineColor = paperPreview ? paperInk : cssVar("--plot-axis");
    const textSecondary = paperPreview ? paperInk : cssVar("--text-secondary");
    const textTertiary = paperPreview ? paperInk : cssVar("--text-tertiary");
    const textPrimary = paperPreview ? paperInk : cssVar("--text-primary");
    const divider = cssVar("--divider");
    const isLog = yScale === "log";
    const activeRange = xRangeMin != null || xRangeMax != null ? { min: xRangeMin, max: xRangeMax } : undefined;
    const xBounds = resolveXBounds(paddedValueBounds(), activeRange);

    const uniqueNames = [...new Set([...chargeSeries, ...dischargeSeries].map((s) => s.name))];
    const showLegend = uniqueNames.length > 1;
    const top = showLegend ? 46 : 26;

    const buildSeries = (list: EcSeries[], gridIndex: 0 | 1): (echarts.LineSeriesOption | echarts.ScatterSeriesOption)[] =>
      list.map((item) => {
        const scatter = mode === "scatter";
        const showSymbol = mode !== "line" || !!item.hollow || item.data.length === 1;
        const color = item.color ?? accent;
        const common = {
          name: item.name,
          xAxisIndex: gridIndex,
          yAxisIndex: gridIndex,
          clip: true,
          data: item.data,
          symbol: item.hollow ? "emptyCircle" : item.symbol ?? "circle",
          symbolSize: item.hollow || item.data.length === 1 ? 7 : 5,
          itemStyle: {
            color: item.hollow ? "transparent" : color,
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
          lineStyle: { color, width: item.dashed ? 1.2 : 1.6, type: item.dashed ? "dashed" : "solid" },
        };
      });

    const makeXAxis = (gridIndex: 0 | 1, inverse: boolean): echarts.XAXisComponentOption => ({
      type: "value",
      scale: true,
      gridIndex,
      inverse,
      ...xBounds,
      name: xName,
      nameLocation: "middle",
      nameGap: 26,
      nameTextStyle: { color: textTertiary, fontSize: 11 },
      axisLine: { onZero: false, lineStyle: { color: axisLineColor, width: paperPreview ? 1.2 : 1 } },
      axisTick: { show: paperPreview, inside: true, lineStyle: { color: axisLineColor } },
      axisLabel: {
        color: textSecondary,
        fontSize: 11,
        showMinLabel: xRangeMin != null ? undefined : false,
        showMaxLabel: xRangeMax != null ? undefined : false,
      },
      splitLine: { show: false },
    });

    const makeYAxis = (gridIndex: 0 | 1, list: EcSeries[]): echarts.YAXisComponentOption => {
      const yBounds = visibleYBounds(list, activeRange, { log: isLog });
      return {
        type: yScale,
        scale: true,
        gridIndex,
        ...(yBounds ?? {}),
        name: yName,
        nameLocation: "middle",
        nameGap: isLog ? 50 : 44,
        nameTextStyle: { color: textTertiary, fontSize: 11 },
        axisLine: { show: paperPreview, lineStyle: { color: axisLineColor, width: 1.2 } },
        axisTick: { show: paperPreview, inside: true, lineStyle: { color: axisLineColor } },
        splitLine: { show: !paperPreview, lineStyle: { color: divider } },
        axisLabel: {
          color: textSecondary,
          fontSize: 11,
          ...(formatY ? { formatter: formatY } : {}),
        },
      };
    };

    chart.setOption(
      {
        animation: false,
        backgroundColor: paperPreview ? paperBg : "transparent",
        grid: [
          {
            top,
            bottom: 42,
            left: isLog ? 68 : 60,
            right: "53%",
            show: true,
            borderColor: axisLineColor,
            borderWidth: 1,
          },
          {
            top,
            bottom: 42,
            left: "55%",
            right: 22,
            show: true,
            borderColor: axisLineColor,
            borderWidth: 1,
          },
        ],
        title: [
          {
            text: "充电 Charge",
            right: "54%",
            top: top + 6,
            textStyle: { color: textPrimary, fontSize: 12, fontWeight: 600 },
          },
          {
            text: "放电 Discharge",
            right: 30,
            top: top + 6,
            textStyle: { color: textPrimary, fontSize: 12, fontWeight: 600 },
          },
        ],
        legend: {
          show: showLegend,
          type: "scroll",
          left: "center",
          width: "88%",
          top: 0,
          itemWidth: 14,
          itemHeight: 8,
          data: uniqueNames,
          textStyle: { color: textSecondary, fontSize: 11 },
        },
        tooltip: {
          trigger: "axis",
          backgroundColor: cssVar("--bg-elevated"),
          borderColor: divider,
          textStyle: { color: textPrimary, fontSize: 11 },
          valueFormatter: (v: unknown) => {
            if (typeof v !== "number" || !Number.isFinite(v)) return "—";
            if (v !== 0 && (Math.abs(v) < 1e-3 || Math.abs(v) >= 1e5)) return v.toExponential(2);
            return Math.abs(v) >= 100 ? v.toFixed(1) : v.toPrecision(4);
          },
        },
        dataZoom: [
          { type: "inside", xAxisIndex: 0, filterMode: "none" },
          { type: "inside", yAxisIndex: 0, filterMode: "none" },
          { type: "inside", xAxisIndex: 1, filterMode: "none" },
          { type: "inside", yAxisIndex: 1, filterMode: "none" },
        ],
        xAxis: [makeXAxis(0, false), makeXAxis(1, inverseDischargeX)],
        yAxis: [makeYAxis(0, chargeSeries), makeYAxis(1, dischargeSeries)],
        series: [...buildSeries(chargeSeries, 0), ...buildSeries(dischargeSeries, 1)],
      },
      // 换色时合并配置，保留当前缩放和图例选择。
      { notMerge: previousTheme.current === theme },
    );
    previousTheme.current = theme;
  }, [chargeSeries, dischargeSeries, mode, xName, yName, yScale, formatY, inverseDischargeX, xRangeMin, xRangeMax, theme, paperPreview]);

  const buildCurrentFigure = (snap: NonNullable<typeof exportSnapshot>) =>
    buildSplitEcFigure({
      title: "",
      selected: snap.view.selected,
      left: {
        label: "Charge",
        view: snap.view.left,
        x: { name: snap.xName },
        y: {
          name: snap.yName,
          type: snap.yScale,
          formatter: snap.yScale === "log" ? undefined : snap.formatY,
        },
        series: snap.chargeSeries.map((item) => ({
          name: item.name,
          data: item.data,
          color: item.color ?? snap.accent,
          dashed: item.dashed,
          hollow: item.hollow,
          symbol: item.symbol,
          showSymbol: snap.mode === "lineAndPoints",
          scatter: snap.mode === "scatter",
        })),
      },
      right: {
        label: "Discharge",
        view: snap.view.right,
        x: { name: snap.xName, inverse: snap.inverseDischargeX },
        y: {
          name: snap.yName,
          type: snap.yScale,
          formatter: snap.yScale === "log" ? undefined : snap.formatY,
        },
        series: snap.dischargeSeries.map((item) => ({
          name: item.name,
          data: item.data,
          color: item.color ?? snap.accent,
          dashed: item.dashed,
          hollow: item.hollow,
          symbol: item.symbol,
          showSymbol: snap.mode === "lineAndPoints",
          scatter: snap.mode === "scatter",
        })),
      },
      size: "double",
      font: "arial",
    });

  useEffect(() => {
    if (!exportActionsRef) return;
    const capture = () => {
      const chart = chartRef.current;
      if (!chart) return null;
      return {
        view: captureSplitView(chart),
        chargeSeries,
        dischargeSeries,
        accent: cssVar("--accent"),
        mode,
        xName,
        yName,
        yScale,
        formatY,
        inverseDischargeX,
        metadata: figureMetadata,
      };
    };
    exportActionsRef.current = {
      openPublication: () => {
        const snap = capture();
        if (snap) setExportSnapshot(snap);
      },
      quickPng: async () => {
        const snap = capture();
        if (!snap || !exportName) return;
        const fig = buildCurrentFigure(snap);
        if (!fig) return;
        const dataUrl = renderFigurePng(fig.option, fig.width, fig.height, 300 / 96);
        const res = await exportEcFigure(exportName, dataUrl, snap.metadata);
        if (!res.cancelled) {
          useUiStore.getState().showToast(res.ok ? "success" : "error", res.ok ? "已保存高清 PNG" : (res.error ?? "导出失败"));
        }
      },
      quickSvg: async () => {
        const snap = capture();
        if (!snap || !exportName) return;
        const fig = buildCurrentFigure(snap);
        if (!fig) return;
        const svg = renderFigureSvg(fig.option, fig.width, fig.height);
        const res = await exportFigureSvg(exportName, svg);
        if (!res.cancelled) {
          useUiStore.getState().showToast(res.ok ? "success" : "error", res.ok ? "已保存矢量 SVG" : (res.error ?? "导出失败"));
        }
      },
    };
    return () => {
      exportActionsRef.current = null;
    };
  }, [exportActionsRef, chargeSeries, dischargeSeries, mode, xName, yName, yScale, formatY, inverseDischargeX, figureMetadata, exportName]);

  return (
    <div className="relative h-full w-full">
      <div
        ref={containerRef}
        className="h-full w-full"
        style={paperPreview ? { backgroundColor: "var(--paper-bg)", borderRadius: "var(--radius-input)", border: "1px solid var(--paper-border)" } : undefined}
      />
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
            if (!chart) return;
            setExportSnapshot({
              view: captureSplitView(chart),
              chargeSeries,
              dischargeSeries,
              accent: cssVar("--accent"),
              mode,
              xName,
              yName,
              yScale,
              formatY,
              inverseDischargeX,
              metadata: figureMetadata,
            });
          }}
          className="absolute top-1 right-1 z-10 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)]/90 px-1.5 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
        >
          <Download size={13} />
        </button>
      )}
      {exportSnapshot && exportName && (
        <PublicationDialog
          open
          onClose={() => setExportSnapshot(null)}
          title={t.plot.exportEcTitle}
          name={exportName}
          hint={t.plot.exportEcHint}
          build={(size, font, figureTitle) =>
            buildSplitEcFigure({
              title: figureTitle,
              selected: exportSnapshot.view.selected,
              left: {
                label: "Charge",
                view: exportSnapshot.view.left,
                x: { name: exportSnapshot.xName },
                y: {
                  name: exportSnapshot.yName,
                  type: exportSnapshot.yScale,
                  formatter: exportSnapshot.yScale === "log" ? undefined : exportSnapshot.formatY,
                },
                series: exportSnapshot.chargeSeries.map((item) => ({
                  name: item.name,
                  data: item.data,
                  color: item.color ?? exportSnapshot.accent,
                  dashed: item.dashed,
                  hollow: item.hollow,
                  symbol: item.symbol,
                  showSymbol: exportSnapshot.mode === "lineAndPoints",
                  scatter: exportSnapshot.mode === "scatter",
                })),
              },
              right: {
                label: "Discharge",
                view: exportSnapshot.view.right,
                x: { name: exportSnapshot.xName, inverse: exportSnapshot.inverseDischargeX },
                y: {
                  name: exportSnapshot.yName,
                  type: exportSnapshot.yScale,
                  formatter: exportSnapshot.yScale === "log" ? undefined : exportSnapshot.formatY,
                },
                series: exportSnapshot.dischargeSeries.map((item) => ({
                  name: item.name,
                  data: item.data,
                  color: item.color ?? exportSnapshot.accent,
                  dashed: item.dashed,
                  hollow: item.hollow,
                  symbol: item.symbol,
                  showSymbol: exportSnapshot.mode === "lineAndPoints",
                  scatter: exportSnapshot.mode === "scatter",
                })),
              },
              size,
              font,
            })
          }
          savePng={(dataUrl) => exportEcFigure(exportName, dataUrl, exportSnapshot.metadata)}
          saveSvg={(svg) => exportFigureSvg(exportName, svg)}
        />
      )}
    </div>
  );
}
