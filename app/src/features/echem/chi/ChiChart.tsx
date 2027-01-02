import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import * as echarts from "echarts";
import { chartInitOptions, chartResizeObserver, useChartTheme } from "../../plot/chartLifecycle";
import { ImageDown, Maximize2 } from "lucide-react";
import { IconButton } from "../../../components/controls";
import { exportEcFigure, exportFigureSvg } from "../../../services/exports";
import { useUiStore } from "../../../stores";
import { t } from "../../../i18n";
import type { FigureFont } from "../../../services/figure";
import {
  buildBodeFigure,
  buildEcFigure,
  renderFigurePng,
  renderFigureSvg,
  type BuiltFigure,
  type FigureSize,
} from "../../plot/publication";
import { PublicationDialog } from "../../plot/PublicationDialog";
import { paddedValueBounds } from "../../plot/axisBounds";
import type { EcChartExportActions } from "../EcLineChart";
import { captureEcView, type EcExportView } from "../ecExportView";
import { numberLabel, type EisFile } from "./model";

export type View = "cv" | "nyquist" | "bode" | "residual";
export type Trace = { name: string; data: [number, number, number?][]; color: string;
  scatter?: boolean; axis?: 0 | 1; faded?: boolean; dashed?: boolean };
export interface AxisRange {
  min?: number;
  max?: number;
}

const CHI_PRINT_COLORS: Record<string, string> = {
  "--chi-raw": "#1b60a2",
  "--chi-fit": "#b7472a",
  "--chi-green": "#20785d",
  "--chi-violet": "#7654a6",
  "--chi-compare": "#9b6618",
};

function theme(name: string) {
  if (!name.startsWith("--")) return name;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function printColor(token: string): string {
  if (!token.startsWith("--")) return token;
  return CHI_PRINT_COLORS[token] ?? theme(token);
}

const plotSideInset = 83;

function visibleYExtent(traces: Trace[], axisIndex: 0 | 1, xRange: AxisRange | undefined, log: boolean) {
  if (xRange?.min == null && xRange?.max == null) return null;
  const loX = xRange?.min ?? -Infinity;
  const hiX = xRange?.max ?? Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const trace of traces) {
    if ((trace.axis ?? 0) !== axisIndex) continue;
    for (const [x, y] of trace.data) {
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < loX || x > hiX) continue;
      if (log && y <= 0) continue;
      yMin = Math.min(yMin, y);
      yMax = Math.max(yMax, y);
    }
  }
  if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) return null;
  if (log) return { min: yMin * 0.85, max: yMax * 1.18 };
  const span = yMax - yMin;
  const pad = span > 0 ? span * 0.06 : Math.max(Math.abs(yMin) * 0.05, 1e-6);
  return { min: yMin - pad, max: yMax + pad };
}

function plotBounds(traces: Trace[], width: number, height: number, xRange?: AxisRange) {
  const hasCustomX = xRange?.min != null || xRange?.max != null;
  let dataXMin = 0, dataXMax = 0;
  for (const { data } of traces) {
    for (const [x] of data) {
      if (!Number.isFinite(x)) continue;
      dataXMin = Math.min(dataXMin, x);
      dataXMax = Math.max(dataXMax, x);
    }
  }
  const xMin = xRange?.min ?? dataXMin;
  const xMax = xRange?.max ?? Math.max(dataXMax, xMin + 1e-9);
  let yMin = 0, yMax = 0, matchedY = false;
  for (const { data } of traces) {
    for (const [x, y] of data) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (hasCustomX && (x < xMin || x > xMax)) continue;
      matchedY = true;
      yMin = Math.min(yMin, y);
      yMax = Math.max(yMax, y);
    }
  }
  if (!matchedY) {
    for (const { data } of traces) {
      for (const [, y] of data) {
        if (!Number.isFinite(y)) continue;
        yMin = Math.min(yMin, y);
        yMax = Math.max(yMax, y);
      }
    }
  }
  const gridWidth = Math.max(1, width - 2 * plotSideInset);
  const gridHeight = Math.max(1, height - 87);
  const padX = hasCustomX ? 1 : 1.13;
  const padY = hasCustomX ? 1.06 : 1.13;
  const rawW = Math.max(xMax - xMin, 1e-9);
  const rawH = Math.max(yMax - yMin, 1e-9);
  const widthNeeded = hasCustomX ? rawW : Math.max(rawW, 0.18 * rawH);
  const heightNeeded = Math.max(rawH, 0.18 * rawW);
  const unitsPerPixel = Math.max((padX * widthNeeded) / gridWidth, (padY * heightNeeded) / gridHeight);
  const usedWidth = Math.min(gridWidth, (padX * widthNeeded) / unitsPerPixel);
  const usedHeight = Math.min(gridHeight, (padY * heightNeeded) / unitsPerPixel);
  const spanX = usedWidth * unitsPerPixel;
  const spanY = usedHeight * unitsPerPixel;
  const minX = xMin === 0 ? 0 : Math.abs(spanX - (xMax - xMin)) < 1e-6 ? xMin : (xMin + xMax - spanX) / 2;
  const minY = yMin === 0 ? 0 : (yMin + yMax - spanY) / 2;
  const sideInset = plotSideInset + (gridWidth - usedWidth) / 2;
  return {
    x: { min: minX, max: minX + spanX },
    y: { min: minY, max: minY + spanY },
    grid: { left: sideInset, right: sideInset,
      top: 34 + (gridHeight - usedHeight) / 2, bottom: 53 + (gridHeight - usedHeight) / 2 },
  };
}

function makeOption(
  view: View,
  traces: Trace[],
  width: number,
  height: number,
  xRange?: AxisRange,
  equalAspect = true,
  paperPreview = false,
): echarts.EChartsOption {
  const bode = view === "bode";
  const nyquist = view === "nyquist";
  const cv = view === "cv";
  const nyquistEqual = nyquist && equalAspect;
  const bounds = nyquistEqual ? plotBounds(traces, width, height, xRange) : null;
  const customXBounds = !nyquistEqual && !cv && xRange && (xRange.min != null || xRange.max != null)
    ? {
        ...(xRange.min != null && (nyquist || xRange.min > 0) ? { min: xRange.min } : {}),
        ...(xRange.max != null && (nyquist || xRange.max > 0) ? { max: xRange.max } : {}),
      }
    : undefined;
  const y0Bounds = !nyquistEqual && !cv ? visibleYExtent(traces, 0, xRange, bode) : null;
  const y1Bounds = bode ? visibleYExtent(traces, 1, xRange, false) : null;
  const xName = cv ? "电位 (V)" : nyquist ? "Z′ (Ω)" : "频率 (Hz)";
  const yName = cv ? "电流 (mA)" : nyquist ? "−Z″ (Ω)" : bode ? "|Z| (Ω)" : "残差 (Ω)";
  const paperInk = theme("--paper-ink") || "#111111";
  const paperBg = theme("--paper-bg") || "#ffffff";
  const textCol = paperPreview ? paperInk : theme("--text-secondary");
  const label = { color: textCol, fontSize: 11, formatter: (n: number) => numberLabel(n, 3) };
  const nameTextStyle = { color: textCol, fontSize: 12 };
  const splitLine = { show: !paperPreview, lineStyle: { color: theme("--plot-grid") } };
  const commonAxis = {
    triggerEvent: true,
    axisLabel: label,
    nameTextStyle,
    splitLine,
    axisLine: { onZero: false, lineStyle: paperPreview ? { color: paperInk, width: 1.2 } : undefined },
    axisTick: paperPreview ? { show: true, inside: true, lineStyle: { color: paperInk } } : undefined,
  };
  const xAxis = {
    ...commonAxis, type: cv || nyquist ? "value" as const : "log" as const, scale: !nyquistEqual,
    name: xName, nameLocation: "middle" as const, nameGap: 28,
    ...(cv
      ? { ...paddedValueBounds(), axisLabel: { ...label, showMinLabel: false, showMaxLabel: false } }
      : bounds?.x ?? customXBounds),
  };
  const yAxis = {
    ...commonAxis, type: bode ? "log" as const : "value" as const, scale: !nyquistEqual,
    name: yName, nameLocation: "middle" as const, nameGap: 48,
    ...(bounds?.y ?? y0Bounds ?? {}),
  };
  const sides = { left: plotSideInset, right: plotSideInset };
  const xZoom = { type: "inside" as const, xAxisIndex: bode ? [0, 1] : [0], filterMode: "none" as const };
  const frameStyle = paperPreview ? { show: true, borderColor: paperInk, borderWidth: 1.2 } : {};
  return {
    animation: false,
    backgroundColor: paperPreview ? paperBg : theme("--plot-bg"),
    grid: bode
      ? [{ top: 34, height: "32%", ...sides, ...frameStyle }, { top: "51%", bottom: 53, ...sides, ...frameStyle }]
      : { ...(bounds?.grid ?? { top: 34, bottom: 53, ...sides }), ...frameStyle },
    xAxis: bode ? [{ ...xAxis, name: "", axisLabel: { show: false } }, { ...xAxis, gridIndex: 1 }] : xAxis,
    yAxis: bode ? [yAxis, { ...yAxis, type: "value", name: "相位 (°)", gridIndex: 1, ...(y1Bounds ?? {}) }] : yAxis,
    dataZoom: nyquist ? [{ ...xZoom, yAxisIndex: [0] }] : bode ? [xZoom, { type: "inside" as const, yAxisIndex: [0, 1], filterMode: "none" as const }] : [xZoom],
    tooltip: {
      trigger: "item", renderMode: "richText", confine: true,
      backgroundColor: theme("--bg-panel"), borderColor: theme("--divider"),
      textStyle: { color: theme("--text-primary") },
      formatter: (item) => {
        const point = Array.isArray(item) ? item[0] : item;
        const [x, y, frequency] = point.value as [number, number, number?];
        const ordinate = bode && point.seriesIndex != null && traces[point.seriesIndex]?.axis === 1 ? "相位 (°)" : yName;
        return [point.seriesName, `${xName}   ${numberLabel(x)}`, `${ordinate}   ${numberLabel(y)}`,
          frequency == null ? "" : `频率 (Hz)   ${numberLabel(frequency)}`].filter(Boolean).join("\n");
      },
    },
    series: traces.map((trace): echarts.LineSeriesOption | echarts.ScatterSeriesOption => {
      const style = { color: theme(trace.color), opacity: trace.faded ? 0.38 : 1 };
      const series = {
        name: trace.name, data: trace.data, xAxisIndex: trace.axis ?? 0, yAxisIndex: trace.axis ?? 0,
        itemStyle: style, encode: { x: 0, y: 1 }, clip: true,
      };
      return trace.scatter
        ? { ...series, type: "scatter", symbolSize: 6, z: 3 }
        : { ...series, type: "line", showSymbol: false, lineStyle: { ...style, width: 2, type: trace.dashed ? "dashed" : "solid" }, z: 4 };
    }),
  };
}

export function eisTraces(file: EisFile, view: View, rawVisible: boolean, fitVisible: boolean): Trace[] {
  const { fit } = file;
  if (view === "residual") {
    const component = (imaginary: boolean): Trace["data"] => (fit?.matched ?? [])
      .map(([index, real, imag]): [number, number] => {
        const [frequency, observedReal, observedImag] = file.points[index];
        return [frequency, imaginary ? imag - observedImag : real - observedReal];
      }).sort((a, b) => a[0] - b[0]);
    return [
      { name: "实部残差 ΔZ′", data: component(false), color: "--chi-raw", scatter: true },
      { name: "虚部残差 ΔZ″", data: component(true), color: "--chi-fit", scatter: true },
    ];
  }
  const traces: Trace[] = [];
  const included = fit && fitVisible ? new Set(fit.matched.map(([index]) => index)) : null;
  const measurements = file.points.map(([f, real, imag, magnitude, phase]) => ({
    f, xy: [real, -imag, f] as [number, number, number], magnitude, phase,
  }));
  if (rawVisible) {
    for (const faded of included ? [false, true] : [false]) {
      const group = measurements.filter((_, index) => !included || included.has(index) !== faded);
      if (!group.length) continue;
      const common = { name: faded ? "原始点 · 拟合频段外" : "原始点", color: "--chi-raw", scatter: true, faded };
      if (view === "nyquist") traces.push({ ...common, data: group.map(({ xy }) => xy) });
      else traces.push(
        { ...common, data: group.filter(({ magnitude }) => magnitude > 0).map(({ f, magnitude }) => [f, magnitude]) },
        { ...common, data: group.map(({ f, phase }) => [f, phase]), axis: 1 },
      );
    }
  }
  if (fit && fitVisible) {
    const common = { name: "拟合曲线", color: "--chi-fit" };
    if (view === "nyquist") traces.push({ ...common, data: fit.curve.map(([f, r, i]) => [r, -i, f]) });
    else traces.push(
      { ...common, data: fit.curve.map(([f, r, i]) => [f, Math.hypot(r, i)]) },
      { ...common, data: fit.curve.map(([f, r, i]) => [f, Math.atan2(i, r) * 180 / Math.PI]), axis: 1 },
    );
  }
  return traces;
}

/** 电化学出版图:统一接入白底黑框出版规格，同步界面当前范围、显隐与线条配色。 */
function publicationFigure(
  view: View,
  traces: Trace[],
  exportView: EcExportView,
  equalAspect: boolean,
  title: string,
  size: FigureSize,
  font: FigureFont,
): BuiltFigure | null {
  const pubSeries = traces.map((trace) => ({
    name: trace.name,
    data: trace.data.map(([px, py]) => [px, py] as [number, number]),
    color: printColor(trace.color),
    opacity: trace.faded ? 0.38 : undefined,
    scatter: trace.scatter,
    showSymbol: false,
    yAxisIndex: trace.axis,
  }));
  if (view === "bode") {
    return buildBodeFigure({
      title,
      view: exportView,
      series: pubSeries,
      x: { name: "频率 (Hz)", type: "log" },
      y: { name: "|Z| (Ω)", type: "log" },
      y2: { name: "相位 (°)" },
      size,
      font,
    });
  }
  const x =
    view === "cv"
      ? { name: "电位 (V)" }
      : view === "nyquist"
        ? { name: "Z′ (Ω)" }
        : { name: "频率 (Hz)", type: "log" as const };
  const y =
    view === "cv"
      ? { name: "电流 (mA)" }
      : view === "nyquist"
        ? { name: "−Z″ (Ω)" }
        : { name: "残差 (Ω)" };
  return buildEcFigure({
    title,
    view: exportView,
    series: pubSeries,
    x,
    y,
    equalAspect: view === "nyquist" && equalAspect,
    size,
    font,
  });
}

export function ChiChart({
  view,
  traces,
  filename,
  xRange,
  equalAspect = true,
  paperPreview = false,
  hideFloatingButtons = false,
  onAxisTitleClick,
  exportActionsRef,
}: {
  view: View;
  traces: Trace[];
  filename: string;
  xRange?: AxisRange;
  equalAspect?: boolean;
  paperPreview?: boolean;
  hideFloatingButtons?: boolean;
  onAxisTitleClick?: (axis: "x" | "y1" | "y2") => void;
  exportActionsRef?: MutableRefObject<EcChartExportActions | null>;
}) {
  const element = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts>(null);
  const [size, setSize] = useState<[number, number]>([1, 1]);
  const theme = useChartTheme();
  const axisClickRef = useRef(onAxisTitleClick);
  axisClickRef.current = onAxisTitleClick;
  const [exportSnapshot, setExportSnapshot] = useState<{
    view: View;
    traces: Trace[];
    exportView: EcExportView;
    equalAspect: boolean;
  } | null>(null);
  const reset = () => chart.current?.dispatchAction({ type: "dataZoom", start: 0, end: 100 });

  useEffect(() => {
    if (!element.current) return;
    const instance = echarts.init(element.current, undefined, chartInitOptions(element.current));
    chart.current = instance;
    const observer = chartResizeObserver((width, height) => {
      instance.resize({ width, height });
      setSize([width, height]);
    });
    observer.observe(element.current);
    instance.getZr().on("dblclick", () => instance.dispatchAction({ type: "dataZoom", start: 0, end: 100 }));
    instance.on("click", (params: { componentType?: string; targetType?: string; yAxisIndex?: number }) => {
      const cb = axisClickRef.current;
      if (!cb || params.targetType !== "axisName") return;
      if (params.componentType === "xAxis") cb("x");
      else if (params.componentType === "yAxis") cb(params.yAxisIndex === 1 ? "y2" : "y1");
    });
    return () => {
      observer.disconnect();
      instance.dispose();
      chart.current = null;
    };
  }, []);

  const xRangeMin = xRange?.min;
  const xRangeMax = xRange?.max;

  const config = useMemo(() => ({
    view, traces, equalAspect,
    range: xRangeMin != null || xRangeMax != null ? { min: xRangeMin, max: xRangeMax } : undefined,
  }), [view, traces, equalAspect, xRangeMin, xRangeMax]);
  const previousConfig = useRef<typeof config | null>(null);
  useEffect(() => {
    // 尺寸、主题和论文预览变化只重算布局，数据、坐标范围或分析视图变化才复位缩放。
    const option = makeOption(config.view, config.traces, ...size, config.range, config.equalAspect, paperPreview);
    chart.current?.setOption(option, { notMerge: previousConfig.current !== config });
    previousConfig.current = config;
  }, [config, size, theme, paperPreview]);

  useEffect(() => {
    if (!exportActionsRef) return;
    const capture = () => {
      const instance = chart.current;
      if (!instance) return null;
      return {
        view,
        traces,
        exportView: captureEcView(instance, view === "bode" ? 2 : 1),
        equalAspect,
      };
    };
    exportActionsRef.current = {
      openPublication: () => {
        const snap = capture();
        if (snap) setExportSnapshot(snap);
      },
      quickPng: async () => {
        const snap = capture();
        if (!snap) return;
        const fig = publicationFigure(snap.view, snap.traces, snap.exportView, snap.equalAspect, "", "single", "arial");
        if (!fig) return;
        const dataUrl = renderFigurePng(fig.option, fig.width, fig.height, 300 / 96);
        const res = await exportEcFigure(filename, dataUrl);
        if (!res.cancelled) {
          useUiStore.getState().showToast(res.ok ? "success" : "error", res.ok ? "已保存高清 PNG" : (res.error ?? "导出失败"));
        }
      },
      quickSvg: async () => {
        const snap = capture();
        if (!snap) return;
        const fig = publicationFigure(snap.view, snap.traces, snap.exportView, snap.equalAspect, "", "single", "arial");
        if (!fig) return;
        const svg = renderFigureSvg(fig.option, fig.width, fig.height);
        const res = await exportFigureSvg(filename, svg);
        if (!res.cancelled) {
          useUiStore.getState().showToast(res.ok ? "success" : "error", res.ok ? "已保存矢量 SVG" : (res.error ?? "导出失败"));
        }
      },
    };
    return () => {
      exportActionsRef.current = null;
    };
  }, [exportActionsRef, view, traces, equalAspect, filename]);

  return (
    <div
      className="chi-chart h-full w-full"
      style={paperPreview ? { backgroundColor: "var(--paper-bg)", borderRadius: "var(--radius-input)", border: "1px solid var(--paper-border)" } : undefined}
    >
      <div ref={element} className="chi-chart-canvas" role="img" aria-label={`${view.toUpperCase()} 曲线图`} />
      {!hideFloatingButtons && (
        <div className="chi-chart-buttons">
          <IconButton title="复位缩放" onClick={reset}><Maximize2 size={15} /></IconButton>
          <IconButton
            title={t.plot.exportFigure}
            onClick={() => {
              const instance = chart.current;
              if (!instance) return;
              setExportSnapshot({
                view,
                traces,
                exportView: captureEcView(instance, view === "bode" ? 2 : 1),
                equalAspect,
              });
            }}
          >
            <ImageDown size={16} />
          </IconButton>
        </div>
      )}
      {exportSnapshot && (
        <PublicationDialog
          open
          onClose={() => setExportSnapshot(null)}
          title={t.plot.exportEcTitle}
          name={filename}
          hint={t.plot.exportEcHint}
          build={(figureSize, font, figureTitle) =>
            publicationFigure(
              exportSnapshot.view,
              exportSnapshot.traces,
              exportSnapshot.exportView,
              exportSnapshot.equalAspect,
              figureTitle,
              figureSize,
              font,
            )
          }
          savePng={(dataUrl) => exportEcFigure(filename, dataUrl)}
          saveSvg={(svg) => exportFigureSvg(filename, svg)}
        />
      )}
    </div>
  );
}
