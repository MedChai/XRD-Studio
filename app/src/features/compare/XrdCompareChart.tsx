/** XRD 叠加/堆叠对比主图与出版图导出对话框。 */

import { useEffect, useMemo, useRef, useState } from "react";
import * as echarts from "echarts";
import { Crosshair, ImageDown, Maximize2 } from "lucide-react";
import { Button, IconButton, Segmented } from "../../components/controls";
import {
  axisLabel,
  formatAxisReadout,
  formatAxisValue,
  orderedRange,
  toDisplayX,
  type XDisplay,
  type XView,
} from "../../services/coords";
import { exportEcFigure, exportFigureSvg } from "../../services/exports";
import { useAppStore } from "../../stores";
import { t } from "../../i18n";
import { parseAxisRange } from "../plot/axisBounds";
import { chartInitOptions, chartResizeObserver } from "../plot/chartLifecycle";
import {
  buildXrdCompareFigure,
  type FigureSize,
  type XrdCompareCurveInput,
} from "../plot/publication";
import { PublicationSheet } from "../plot/PublicationDialog";
import { useXrdCompareStore } from "./xrdCompareStore";

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

interface AxesModel {
  getComponent(type: "xAxis" | "yAxis", index: number): {
    axis: { scale: { getExtent(): [number, number] } };
  };
}

function captureCurrentXExtent(chart: echarts.ECharts | null): [number, number] | null {
  if (!chart) return null;
  try {
    const model = (chart as unknown as { getModel(): AxesModel }).getModel();
    const [lo, hi] = model.getComponent("xAxis", 0).axis.scale.getExtent();
    if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) return [lo, hi];
  } catch {
    // ignore
  }
  return null;
}

export function XrdCompareChart() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  const items = useXrdCompareStore((s) => s.items);
  const mode = useXrdCompareStore((s) => s.mode);
  const setMode = useXrdCompareStore((s) => s.setMode);
  const normalizeMode = useXrdCompareStore((s) => s.normalizeMode);
  const stackSpacing = useXrdCompareStore((s) => s.stackSpacing);
  const lineWidth = useXrdCompareStore((s) => s.lineWidth);
  const hideYTicks = useXrdCompareStore((s) => s.hideYTicks);
  const xView = useXrdCompareStore((s) => s.xView);
  const setXView = useXrdCompareStore((s) => s.setXView);
  const axisDrafts = useXrdCompareStore((s) => s.axisDrafts);
  const setAxisDraft = useXrdCompareStore((s) => s.setAxisDraft);
  const resetAxisDraft = useXrdCompareStore((s) => s.resetAxisDraft);
  const peakSource = useXrdCompareStore((s) => s.peakSource);
  const peaksHklOnly = useXrdCompareStore((s) => s.peaksHklOnly);
  const showGuideLines = useXrdCompareStore((s) => s.showGuideLines);
  const processingMode = useXrdCompareStore((s) => s.processingMode);
  const theme = useAppStore((s) => s.theme);
  const font = useAppStore((s) => s.figureFont);

  const [crosshair, setCrosshair] = useState(true);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportSize, setExportSize] = useState<FigureSize>("single");
  const [exportTitle, setExportTitle] = useState("");
  const [exportShowPeaks, setExportShowPeaks] = useState(true);
  const [exportGuideLines, setExportGuideLines] = useState(false);
  const [exportUseViewport, setExportUseViewport] = useState(true);
  const [exportLegendPlacement, setExportLegendPlacement] = useState<"top" | "inside">("top");
  const [capturedViewportX, setCapturedViewportX] = useState<[number, number] | null>(null);

  const visibleItems = useMemo(
    () => items.filter((item) => item.visible && item.curve && item.curve.x.length > 0),
    [items],
  );

  const allGeneric = useMemo(
    () => visibleItems.length > 0 && visibleItems.every((item) => item.curve?.xAxisType === "generic"),
    [visibleItems],
  );
  const displayView: XDisplay = allGeneric ? "generic" : xView;

  const currentDraft = axisDrafts[xView];
  const { range: xRange, invalid: xRangeError } = useMemo(
    () => parseAxisRange(currentDraft.min, currentDraft.max),
    [currentDraft.min, currentDraft.max],
  );

  // 计算实测数据在当前坐标视图下的完整 X 范围（用于范围提示和 Fit All）
  const dataXExtent = useMemo<[number, number] | null>(() => {
    let min = Infinity;
    let max = -Infinity;
    for (const item of visibleItems) {
      const c = item.curve!;
      const span = orderedRange(
        toDisplayX(c.x[0], displayView, c.xAxisType, c.wavelength),
        toDisplayX(c.x[c.x.length - 1], displayView, c.xAxisType, c.wavelength),
      );
      if (!span) continue;
      min = Math.min(min, span[0]);
      max = Math.max(max, span[1]);
    }
    return Number.isFinite(min) && Number.isFinite(max) && max > min ? [min, max] : null;
  }, [visibleItems, displayView]);

  // d 视图的显示坐标是 -d（使大 d 在左），用户输入正 d 值时转为 [-max, -min]
  const resolvedDisplayXRange = useMemo<[number, number] | null>(() => {
    if (!xRange || (xRange.min == null && xRange.max == null)) return null;
    if (displayView === "d") {
      const loD = xRange.min ?? (dataXExtent ? Math.abs(dataXExtent[1]) : undefined);
      const hiD = xRange.max ?? (dataXExtent ? Math.abs(dataXExtent[0]) : undefined);
      if (loD == null || hiD == null || loD <= 0 || hiD <= 0) return null;
      return orderedRange(-hiD, -loD);
    }
    const lo = xRange.min ?? dataXExtent?.[0];
    const hi = xRange.max ?? dataXExtent?.[1];
    if (lo == null || hi == null || hi <= lo) return null;
    return [lo, hi];
  }, [xRange, displayView, dataXExtent]);

  const resolvedPeakItem = useMemo(() => {
    if (peakSource === "none" || visibleItems.length === 0) return null;
    if (peakSource === "top") return visibleItems[0];
    return visibleItems.find((item) => item.datasetId === peakSource) ?? null;
  }, [peakSource, visibleItems]);

  const preparedCurves = useMemo(() => {
    let globalMax = 0;
    if (normalizeMode === "raw") {
      for (const item of visibleItems) {
        const y = item.curve!.y;
        for (let i = 0; i < y.length; i += 1) {
          if (y[i] > globalMax) globalMax = y[i];
        }
      }
    }
    if (!(globalMax > 0)) globalMax = 1;

    const lane = mode === "stacked" ? Math.max(20, stackSpacing) : 0;
    const xLo = resolvedDisplayXRange?.[0] ?? -Infinity;
    const xHi = resolvedDisplayXRange?.[1] ?? Infinity;

    let yMin = 0;
    let yMax = 0;

    const mapped = visibleItems.map((item, idx) => {
      const c = item.curve!;
      let ownMin = Infinity;
      let ownMax = -Infinity;
      for (let i = 0; i < c.y.length; i += 1) {
        if (c.y[i] < ownMin) ownMin = c.y[i];
        if (c.y[i] > ownMax) ownMax = c.y[i];
      }
      if (!Number.isFinite(ownMin)) ownMin = 0;
      if (!Number.isFinite(ownMax)) ownMax = 1;

      const shift = (visibleItems.length - 1 - idx) * lane;
      const scale = item.scale > 0 && Number.isFinite(item.scale) ? item.scale : 1;
      const mapY = (rawY: number) => {
        if (normalizeMode === "zero100") {
          const span = ownMax - ownMin || 1;
          return ((rawY - ownMin) / span) * 100 * scale + shift;
        }
        if (normalizeMode === "raw") {
          return (rawY / globalMax) * 100 * scale + shift;
        }
        const denom = ownMax > 0 ? ownMax : 1;
        return (rawY / denom) * 100 * scale + shift;
      };

      const data: [number, number][] = new Array(c.x.length);
      for (let i = 0; i < c.x.length; i += 1) {
        const dx = toDisplayX(c.x[i], displayView, c.xAxisType, c.wavelength);
        const dy = mapY(c.y[i]);
        data[i] = [dx, dy];
        if (dx >= xLo && dx <= xHi) {
          if (dy < yMin) yMin = dy;
          if (dy > yMax) yMax = dy;
        }
      }
      return {
        key: `cmp-${item.datasetId}`,
        item,
        shift,
        mapY,
        data,
      };
    });

    if (yMax <= yMin) {
      yMin = 0;
      yMax = Math.max(100, (visibleItems.length - 1) * lane + 100);
    }

    return { mapped, yMin, yMax };
  }, [visibleItems, mode, normalizeMode, stackSpacing, displayView, resolvedDisplayXRange]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, chartInitOptions(el));
    chartRef.current = chart;

    chart.getZr().on("dblclick", () => {
      chart.dispatchAction({ type: "dataZoom", start: 0, end: 100 });
    });

    const ro = chartResizeObserver((width, height) => chart.resize({ width, height }));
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

    const textPrimary = cssVar("--text-primary");
    const textSecondary = cssVar("--text-secondary");
    const textTertiary = cssVar("--text-tertiary");
    const plotAxis = cssVar("--plot-axis");
    const divider = cssVar("--divider");
    const bgElevated = cssVar("--bg-elevated");
    const warning = cssVar("--warning");

    const { mapped, yMin, yMax } = preparedCurves;
    const xMin = resolvedDisplayXRange?.[0] ?? dataXExtent?.[0];
    const xMax = resolvedDisplayXRange?.[1] ?? dataXExtent?.[1];

    const labelByKey = new Map(mapped.map((m) => [m.key, m.item.label.trim() || m.item.datasetName]));

    const peakHostKey = resolvedPeakItem ? `cmp-${resolvedPeakItem.datasetId}` : null;
    const peakHost = peakHostKey ? mapped.find((m) => m.key === peakHostKey) : null;
    const activePeaks = peakHost
      ? peakHost.item.peaks
          .filter((p) => !peaksHklOnly || Boolean(p.hkl))
          .map((p) => {
            const dx = toDisplayX(p.position, displayView, peakHost.item.curve!.xAxisType, peakHost.item.curve!.wavelength);
            const fallback = formatAxisValue(dx, displayView);
            return {
              peak: p,
              dx,
              dy: peakHost.mapY(p.intensity),
              text: p.hkl ?? fallback,
            };
          })
          .filter((p) => (xMin == null || p.dx >= xMin) && (xMax == null || p.dx <= xMax))
      : [];

    const topHeadroom = activePeaks.length
      ? Math.max((yMax - yMin) * 0.14, 22)
      : Math.max((yMax - yMin) * 0.08, 12);

    const series: echarts.LineSeriesOption[] = mapped.map((m) => {
      const isHost = m.key === peakHostKey;
      return {
        type: "line",
        name: m.key,
        data: m.data,
        clip: true,
        showSymbol: false,
        sampling: "lttb",
        large: true,
        largeThreshold: 2500,
        itemStyle: { color: m.item.color },
        lineStyle: { color: m.item.color, width: lineWidth },
        ...(isHost && activePeaks.length
          ? {
              markPoint: {
                symbol: "circle",
                symbolSize: 3,
                silent: true,
                itemStyle: { color: "transparent" },
                data: activePeaks.map((p) => ({
                  name: String(p.peak.index),
                  coord: [p.dx, p.dy],
                  value: p.text,
                  label: {
                    show: true,
                    position: "top" as const,
                    distance: 5,
                    fontSize: 10,
                    color:
                      p.peak.hkl_confidence === "ambiguous"
                        ? warning
                        : p.peak.hkl
                          ? textSecondary
                          : textTertiary,
                    fontStyle: p.peak.hkl_confidence === "ambiguous" ? ("italic" as const) : ("normal" as const),
                    formatter: () => p.text,
                  },
                })),
              },
            }
          : {}),
        ...(isHost && showGuideLines && activePeaks.length
          ? {
              markLine: {
                silent: true,
                symbol: ["none", "none"],
                label: { show: false },
                lineStyle: { color: textTertiary, width: 1, type: "dashed" as const, opacity: 0.55 },
                data: activePeaks.map((p) => ({ xAxis: p.dx })),
              },
            }
          : {}),
      };
    });

    const showLegend = mapped.length > 0;
    chart.setOption(
      {
        animation: false,
        backgroundColor: "transparent",
        grid: {
          top: showLegend ? 44 : 26,
          bottom: 40,
          left: hideYTicks ? 42 : 56,
          right: 26,
          show: true,
          borderColor: plotAxis,
          borderWidth: 1,
        },
        legend: {
          show: showLegend,
          type: "scroll",
          top: 4,
          left: "center",
          width: "92%",
          itemWidth: 14,
          itemHeight: 8,
          textStyle: { color: textSecondary, fontSize: 11 },
          data: mapped.map((m) => m.key),
          formatter: (name: string) => labelByKey.get(name) ?? name,
        },
        tooltip: {
          show: crosshair,
          trigger: "axis",
          backgroundColor: bgElevated,
          borderColor: divider,
          textStyle: { color: textPrimary, fontSize: 11 },
          axisPointer: {
            type: "cross",
            lineStyle: { color: textTertiary, width: 1, type: "dashed" },
            label: {
              backgroundColor: bgElevated,
              color: textPrimary,
              borderColor: divider,
              borderWidth: 1,
              formatter: (p: { value: number | number[] }) => {
                const v = Array.isArray(p.value) ? p.value[0] : p.value;
                return typeof v === "number" ? formatAxisValue(v, displayView) : String(v);
              },
            },
          },
          formatter: (params: unknown) => {
            const list = Array.isArray(params) ? params : [params];
            const first = list[0] as { value?: [number, number] } | undefined;
            const xVal = first?.value?.[0];
            if (typeof xVal !== "number") return "";
            const rows = list
              .map((entry) => {
                const e = entry as { seriesName?: string; color?: string; value?: [number, number] };
                const name = labelByKey.get(e.seriesName ?? "") ?? e.seriesName ?? "";
                const yVal = e.value?.[1];
                return `<div style="display:flex;align-items:center;gap:6px;justify-content:space-between">` +
                  `<span style="display:inline-flex;align-items:center;gap:4px">` +
                  `<span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${e.color ?? textPrimary}"></span>` +
                  `${name}</span>` +
                  `<span class="tabular">${typeof yVal === "number" ? yVal.toFixed(1) : "—"}</span></div>`;
              })
              .join("");
            return `<div style="font-weight:600;margin-bottom:3px" class="tabular">${formatAxisReadout(xVal, displayView)}</div>${rows}`;
          },
        },
        dataZoom: [
          { type: "inside", xAxisIndex: 0, filterMode: "none", zoomOnMouseWheel: true, moveOnMouseMove: true },
        ],
        xAxis: {
          type: "value",
          min: xMin,
          max: xMax,
          axisLine: { show: false, onZero: false },
          axisTick: { show: true, inside: true, length: 4, lineStyle: { color: plotAxis } },
          splitLine: { show: false },
          axisLabel: {
            color: textSecondary,
            fontSize: 10,
            formatter: displayView === "d" ? (value: number) => Math.abs(value).toFixed(2) : undefined,
          },
          name: axisLabel(displayView),
          nameLocation: "middle",
          nameGap: 25,
          nameTextStyle: { color: textTertiary, fontSize: 11 },
        },
        yAxis: {
          type: "value",
          min: yMin < 0 ? yMin - (yMax - yMin) * 0.04 : 0,
          max: yMax + topHeadroom,
          axisLine: { show: false, onZero: false },
          axisTick: { show: !hideYTicks },
          splitLine: { show: false },
          axisLabel: { show: !hideYTicks, color: textSecondary, fontSize: 10 },
          name: "Intensity (a.u.)",
          nameLocation: "middle",
          nameGap: hideYTicks ? 24 : 40,
          nameTextStyle: { color: textTertiary, fontSize: 11 },
        },
        series,
      },
      { notMerge: true },
    );
  }, [
    preparedCurves,
    resolvedDisplayXRange,
    dataXExtent,
    displayView,
    lineWidth,
    hideYTicks,
    crosshair,
    resolvedPeakItem,
    peaksHklOnly,
    showGuideLines,
    theme,
  ]);

  const exportFigure = useMemo(() => {
    if (!exportOpen || visibleItems.length === 0) return null;
    const curves: XrdCompareCurveInput[] = visibleItems.map((item) => ({
      id: String(item.datasetId),
      name: item.label.trim() || item.datasetName,
      color: item.color,
      curve: item.curve!,
      peaks: item.peaks,
      scale: item.scale,
    }));
    const exportRange = exportUseViewport
      ? capturedViewportX ?? resolvedDisplayXRange
      : resolvedDisplayXRange;
    try {
      return buildXrdCompareFigure({
        curves,
        mode,
        normalizeMode,
        stackSpacing,
        lineWidthPt: Math.max(0.6, Math.min(2.2, lineWidth * 0.72)),
        view: displayView,
        font,
        size: exportSize,
        range: exportRange,
        title: exportTitle,
        peakSourceId: exportShowPeaks && resolvedPeakItem ? String(resolvedPeakItem.datasetId) : null,
        peaksHklOnly,
        showGuideLines: exportShowPeaks && exportGuideLines,
        legendPlacement: exportLegendPlacement,
      });
    } catch {
      return null;
    }
  }, [
    exportOpen,
    visibleItems,
    mode,
    normalizeMode,
    stackSpacing,
    lineWidth,
    displayView,
    font,
    exportSize,
    exportTitle,
    exportShowPeaks,
    exportGuideLines,
    exportUseViewport,
    capturedViewportX,
    resolvedDisplayXRange,
    resolvedPeakItem,
    peaksHklOnly,
    exportLegendPlacement,
  ]);

  function openExportDialog() {
    setCapturedViewportX(captureCurrentXExtent(chartRef.current));
    setExportShowPeaks(resolvedPeakItem != null);
    setExportGuideLines(showGuideLines);
    setExportOpen(true);
  }

  function fitAll() {
    chartRef.current?.dispatchAction({ type: "dataZoom", start: 0, end: 100 });
  }

  const exportName =
    visibleItems.length === 1
      ? `${visibleItems[0].label || "XRD"}_compare`
      : `XRD_${mode === "stacked" ? "stacked" : "overlay"}_${visibleItems.length}`;

  const extentHint = useMemo(() => {
    if (!dataXExtent) return null;
    if (displayView === "d") {
      return `${Math.abs(dataXExtent[1]).toFixed(2)}–${Math.abs(dataXExtent[0]).toFixed(2)} Å`;
    }
    if (displayView === "q") {
      return `${dataXExtent[0].toFixed(2)}–${dataXExtent[1].toFixed(2)} Å⁻¹`;
    }
    return `${dataXExtent[0].toFixed(1)}–${dataXExtent[1].toFixed(1)}°`;
  }, [dataXExtent, displayView]);

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* Top chart toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--divider)] px-3 py-2 text-[12px]">
        <Segmented
          value={mode}
          onChange={setMode}
          options={[
            { value: "stacked", label: "堆叠" },
            { value: "overlay", label: "叠加" },
          ]}
        />
        {!allGeneric && (
          <Segmented<XView>
            value={xView}
            onChange={setXView}
            options={[
              { value: "two_theta", label: "2θ" },
              { value: "d", label: "d" },
              { value: "q", label: "Q" },
            ]}
          />
        )}
        <span className="text-[11px] text-[var(--text-secondary)]">
          已显示 {visibleItems.length}/{items.length} 条 · {processingMode === "unified" ? "统一前处理" : "独立前处理"}
          {mode === "stacked" ? ` · 间距 ${stackSpacing}%` : ""}
        </span>
        <span className="flex-1" />
        <IconButton title="适应全部（双击图表复位）" onClick={fitAll}>
          <Maximize2 size={15} />
        </IconButton>
        <IconButton title={t.plot.crosshair} active={crosshair} onClick={() => setCrosshair((v) => !v)}>
          <Crosshair size={15} />
        </IconButton>
        <Button kind="primary" disabled={visibleItems.length === 0} onClick={openExportDialog}>
          <ImageDown size={14} /> 导出出版图
        </Button>
      </div>

      {/* Main plot canvas */}
      <div className="relative min-h-0 flex-1 p-2">
        {visibleItems.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-[13px] text-[var(--text-secondary)]">
            <span>{items.length === 0 ? "请在左侧勾选要对比的 XRD 谱图" : "所有对比曲线均已隐藏或正在加载…"}</span>
            <span className="text-[11px] text-[var(--text-tertiary)]">
              支持对所有材料统一或独立设置背景扣除与平滑，自定义堆叠间距、顺序、颜色和图例名称。
            </span>
          </div>
        ) : (
          <div ref={containerRef} className="h-full w-full" />
        )}
      </div>

      {/* Bottom custom X-axis range bar (EIS / GITT style) */}
      <div
        className="flex flex-wrap items-center gap-2 border-t border-[var(--divider)] bg-[var(--bg-sidebar)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)]"
        role="group"
        aria-label="下轴范围设置"
      >
        <span>下轴 {axisLabel(displayView)}</span>
        <input
          type="number"
          step="any"
          min={displayView === "d" ? "0" : undefined}
          aria-label="下轴最小值"
          placeholder="自动"
          className="cex-input h-6 w-20 text-[12px] tabular-nums"
          value={currentDraft.min}
          onChange={(e) => setAxisDraft(xView, "min", e.target.value)}
        />
        <span>–</span>
        <input
          type="number"
          step="any"
          min={displayView === "d" ? "0" : undefined}
          aria-label="下轴最大值"
          placeholder="自动"
          className="cex-input h-6 w-20 text-[12px] tabular-nums"
          value={currentDraft.max}
          onChange={(e) => setAxisDraft(xView, "max", e.target.value)}
        />
        {(currentDraft.min !== "" || currentDraft.max !== "") && (
          <button
            type="button"
            className="text-[11px] font-medium text-[var(--accent)] hover:underline"
            onClick={() => resetAxisDraft(xView)}
          >
            全范围
          </button>
        )}
        {xRangeError && (
          <span className="text-[11px] text-red-600 dark:text-red-400" role="alert">
            {xRangeError}
          </span>
        )}
        {extentHint && (
          <span className="ml-auto text-[11px] tabular-nums text-[var(--text-tertiary)]">
            实测 {extentHint}
          </span>
        )}
      </div>

      {/* Publication export dialog */}
      {exportOpen && (
        <PublicationSheet
          open={exportOpen}
          onClose={() => setExportOpen(false)}
          title="导出 XRD 叠加对比图"
          hint="下方图例条可直接修改任意曲线的图例名称或逐项删除，预览区可拖动图例与峰标位置；导出为 600 dpi 白底黑框出版图或矢量 SVG。"
          size={exportSize}
          onSizeChange={setExportSize}
          figure={exportFigure}
          figureTitle={exportTitle}
          onFigureTitleChange={setExportTitle}
          saveSvg={(svg) => exportFigureSvg(exportName, svg)}
          savePng={(url) =>
            exportEcFigure(exportName, url, {
              kind: "xrd_compare",
              mode,
              normalizeMode,
              stackSpacing,
              processingMode,
              curves: visibleItems.map((it) => ({
                datasetId: it.datasetId,
                label: it.label,
                color: it.color,
                scale: it.scale,
              })),
            })
          }
        >
          <span className="flex items-center gap-2">
            图例位置
            <Segmented
              value={exportLegendPlacement}
              onChange={setExportLegendPlacement}
              options={[
                { value: "top", label: "顶部外置" },
                { value: "inside", label: "图内角落" },
              ]}
            />
          </span>
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={exportUseViewport}
              onChange={(e) => setExportUseViewport(e.target.checked)}
            />
            按当前视口范围
          </label>
          {resolvedPeakItem && (
            <>
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={exportShowPeaks}
                  onChange={(e) => setExportShowPeaks(e.target.checked)}
                />
                峰标签
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={exportGuideLines}
                  disabled={!exportShowPeaks}
                  onChange={(e) => setExportGuideLines(e.target.checked)}
                />
                峰位参考虚线
              </label>
            </>
          )}
        </PublicationSheet>
      )}
    </section>
  );
}
