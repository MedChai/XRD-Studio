/** 电化学性能总览底部 ECharts 对比图：支持横向条形图（默认）/纵向柱状图/散点图、dataZoom 防拥挤滚动、子目录分组着色与排序聚焦。 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as echarts from "echarts";
import { chartInitOptions, chartResizeObserver, useChartTheme } from "../../plot/chartLifecycle";
import { COMPARE_COLORS } from "../../../services/engine";
import { ChevronDown } from "lucide-react";
import { Button, Segmented } from "../../../components/controls";
import { t } from "../../../i18n";
import { MenuSection, OverviewMenu, menuInput, menuRow } from "./Controls";
import { useOverviewStore } from "./store";
import { overviewItem17Copy as copy } from "./copy";
import { columnHeader, defaultChartMetrics, type OverviewColumnDef } from "./columns";
import { ReplicateChart } from "./ReplicateChart";
import {
  REPLICATE_TABLE_METRICS,
  type ReplicateBucket,
  type ReplicateMetricKey,
  type ReplicateViewMode,
} from "./replicates";
import {
  barCategories,
  buildBarHighlightIndex,
  buildFolderColorMap,
  buildScatterHoverOverlaySeries,
  createRafCoalescer,
  escapeHtml,
  shortLegendNames,
  horizontalVisibleCount,
  chartCycleNote,
  prepareScatterPoints,
  scatterRankAxis,
  updateScatterAxisState,
  type BarHighlightLocation,
  type ScatterAxis,
  type ScatterPoint,
  chartRowsForPlot,
  chartViewKey,
  computeDataZoomWindow,
  formatBarTooltip,
  formatCompactNum,
  formatScatterTooltip,
  prepareChartPoints,
  type ChartRangeMode,
  type ChartSortMode,
  type OverviewKind,
  type OverviewRow,
} from "./model";

const text = t.ecOverview;
type ChartMode = keyof typeof text.chartModes;

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export const OverviewChart = memo(function OverviewChart({
  kind,
  visibleRows,
  colorRows,
  rateControl,
  onCollapse,
  collapsed,
  selectedIds,
  columns,
  highlightedId: _highlightedId,
  onHover,
  onSelect,
  replicateBuckets,
  includeExcluded = false,
  cutoffCycle = null,
  viewMode = "cell",
  onSelectGroup,
}: {
  kind: OverviewKind;
  visibleRows: OverviewRow[];
  colorRows: OverviewRow[];
  rateControl: React.ReactNode;
  onCollapse: () => void;
  collapsed: boolean;
  selectedIds: ReadonlySet<number>;
  columns: OverviewColumnDef[];
  /** 已改为直接订阅 store 的 rAF 轻量高亮通道；保留可选 prop 仅作兼容。 */
  highlightedId?: number | null;
  onHover: (fileId: number | null) => void;
  onSelect: (fileId: number) => void;
  replicateBuckets?: ReplicateBucket[];
  includeExcluded?: boolean;
  cutoffCycle?: number | null;
  viewMode?: ReplicateViewMode;
  onSelectGroup?: (bucketId: string) => void;
}) {
  const numericCols = useMemo(() => columns.filter((col) => col.chartable), [columns]);
  const defaults = useMemo(() => defaultChartMetrics(kind), [kind]);
  const storedChartMode = useOverviewStore((s) => s.chartMode);
  const setStoredChartMode = useOverviewStore((s) => s.setChartMode);
  const storedRepMetric = useOverviewStore((s) => s.repMetric);
  const setStoredRepMetric = useOverviewStore((s) => s.setRepMetric);
  const storedBarMetric = useOverviewStore((s) => s.chartBarMetric);
  const storedXMetric = useOverviewStore((s) => s.chartXMetric);
  const storedYMetric = useOverviewStore((s) => s.chartYMetric);
  const setStoredChartMetrics = useOverviewStore((s) => s.setChartMetrics);

  const mode: ChartMode = kind !== "cex" && storedChartMode === "replicate" ? "hbar" : storedChartMode;
  const setMode = setStoredChartMode;
  const repMetric = (REPLICATE_TABLE_METRICS.some((m) => m.key === storedRepMetric)
    ? storedRepMetric
    : "endSqDischarge") as ReplicateMetricKey;
  const setRepMetric = (m: ReplicateMetricKey) => setStoredRepMetric(m);
  const [barMetric, setBarMetric] = useState<string>(storedBarMetric ?? defaults.bar);
  const [xMetric, setXMetric] = useState<string>(storedXMetric ?? defaults.x);
  const [yMetric, setYMetric] = useState<string>(storedYMetric ?? defaults.y);
  useEffect(() => {
    const patch: { barMetric?: string; xMetric?: string; yMetric?: string } = {};
    if (barMetric !== storedBarMetric) patch.barMetric = barMetric;
    if (xMetric !== storedXMetric) patch.xMetric = xMetric;
    if (yMetric !== storedYMetric) patch.yMetric = yMetric;
    if (patch.barMetric !== undefined || patch.xMetric !== undefined || patch.yMetric !== undefined) {
      setStoredChartMetrics(patch);
    }
  }, [barMetric, xMetric, yMetric, storedBarMetric, storedXMetric, storedYMetric, setStoredChartMetrics]);
  const [preferredMetric, setPreferredMetric] = useState<string | null>(null);
  const [pinnedAxis, setPinnedAxis] = useState<ScatterAxis | null>(null);
  const autoAxis = scatterRankAxis(xMetric, yMetric, preferredMetric);
  const axis = pinnedAxis ?? autoAxis;
  const prevViewModeRef = useRef<ReplicateViewMode>(viewMode);
  useEffect(() => {
    setPreferredMetric(null);
    setPinnedAxis(null);
    if (kind !== "cex" && storedChartMode === "replicate") setStoredChartMode("hbar");
  }, [kind, storedChartMode, setStoredChartMode]);
  useEffect(() => {
    if (prevViewModeRef.current !== viewMode) {
      prevViewModeRef.current = viewMode;
      if (kind === "cex") {
        setStoredChartMode(viewMode === "replicate" ? "replicate" : "hbar");
      }
    }
  }, [viewMode, kind, setStoredChartMode]);
  const [sortMode, setSortMode] = useState<ChartSortMode>("desc");
  const [rangeMode, setRangeMode] = useState<ChartRangeMode>("auto");
  const [legendEnabled, setLegendEnabled] = useState(true);
  const [height, setHeight] = useState(0);
  const legendRef = useRef<{ selected?: Record<string, boolean>; scrollDataIndex?: number }>({});
  const independent = useOverviewStore(s => kind === "cex" && !s.syncRates);
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const theme = useChartTheme();
  const themeColors = useMemo(() => ({
    textSecondary: cssVar("--text-secondary") || "#666",
    textPrimary: cssVar("--text-primary") || "#111",
    gridColor: cssVar("--plot-grid") || "#e5e7eb",
    panelBg: cssVar("--bg-panel") || "#fff",
    divider: cssVar("--divider") || "#e5e7eb",
    plotBg: cssVar("--plot-bg") || "transparent",
  }), [theme]);
  const zoomWindowRef = useRef<{ initialEnd?: number; startValue?: number; endValue?: number }>({});
  const modeRef = useRef<ChartMode>(mode);
  modeRef.current = mode;
  const barIndexRef = useRef<Map<number, BarHighlightLocation>>(new Map());
  const scatterPointMapRef = useRef<Map<number, ScatterPoint>>(new Map());
  const prevBarHighlightRef = useRef<BarHighlightLocation | null>(null);
  const prevScatterHitRef = useRef<number | null>(null);
  const lastChartHoverIdRef = useRef<number | null>(null);
  const hoverCoalescerRef = useRef<ReturnType<typeof createRafCoalescer<number | null>> | null>(null);

  // 零重建高亮更新：柱图走原生 dispatchAction，散点图仅增量更新独立顶层 hover-overlay series（1 个点）。
  const applyHover = useCallback((fileId: number | null) => {
    const chart = chartRef.current;
    if (!chart) return;
    if (modeRef.current === "scatter") {
      const hitPoint = fileId != null ? scatterPointMapRef.current.get(fileId) : undefined;
      const visiblePoint = hitPoint && legendRef.current.selected?.[hitPoint.folderKey] !== false
        ? hitPoint
        : undefined;
      const nextId = visiblePoint ? visiblePoint.row.fileId : null;
      if (nextId === prevScatterHitRef.current) return;
      prevScatterHitRef.current = nextId;
      chart.setOption(
        { series: [buildScatterHoverOverlaySeries(visiblePoint)] },
        { lazyUpdate: true },
      );
      return;
    }

    const prev = prevBarHighlightRef.current;
    const isFromChartSelf = fileId != null && lastChartHoverIdRef.current === fileId;
    const next = fileId != null && !isFromChartSelf ? (barIndexRef.current.get(fileId) ?? null) : null;
    if (prev && (!next || prev.seriesIndex !== next.seriesIndex || prev.dataIndex !== next.dataIndex)) {
      chart.dispatchAction({
        type: "downplay",
        seriesIndex: prev.seriesIndex,
        dataIndex: prev.dataIndex,
      });
      prevBarHighlightRef.current = null;
    }
    if (next && (!prev || prev.seriesIndex !== next.seriesIndex || prev.dataIndex !== next.dataIndex)) {
      chart.dispatchAction({
        type: "highlight",
        seriesIndex: next.seriesIndex,
        dataIndex: next.dataIndex,
      });
      prevBarHighlightRef.current = next;
    }
  }, []);

  useEffect(() => {
    const coalescer = createRafCoalescer<number | null>(applyHover);
    hoverCoalescerRef.current = coalescer;
    const unsubscribe = useOverviewStore.subscribe((state, prev) => {
      if (state.highlightedId !== prev.highlightedId) {
        coalescer.schedule(state.highlightedId);
      }
    });
    return () => {
      unsubscribe();
      coalescer.cancel();
      hoverCoalescerRef.current = null;
    };
  }, [applyHover]);

  // 切换 Tab 时恢复该类数据的默认指标（若当前选中的指标不在新列集合里）
  useEffect(() => {
    setBarMetric((prev) => numericCols.some((c) => c.id === prev) ? prev : defaults.bar);
    setXMetric((prev) => numericCols.some((c) => c.id === prev) ? prev : defaults.x);
    setYMetric((prev) => numericCols.some((c) => c.id === prev) ? prev : defaults.y);
  }, [kind, defaults, numericCols]);

  const barCol = numericCols.find((c) => c.id === barMetric) ?? numericCols[0];
  const xCol = numericCols.find((c) => c.id === xMetric) ?? numericCols[0];
  const yCol = numericCols.find((c) => c.id === yMetric) ?? numericCols[Math.min(1, numericCols.length - 1)];

  const plotRows = useMemo(
    () => chartRowsForPlot(visibleRows, selectedIds, rangeMode),
    [visibleRows, selectedIds, rangeMode],
  );
  const folderColorMap = useMemo(
    () => buildFolderColorMap(colorRows.filter((r) => r.kind === kind), COMPARE_COLORS),
    [colorRows, kind],
  );

  // 只在用户主动选择柱图指标时同步。切回散点图不覆盖已配置的双轴。
  function changeBarMetric(id: string) {
    setBarMetric(id);
    setPreferredMetric(id);
    setPinnedAxis(null);
    if (id !== yMetric) setXMetric(id);
  }

  function changeScatterMetric(changed: ScatterAxis, id: string) {
    const next = updateScatterAxisState({ xMetric, yMetric, preferredMetric, pinnedAxis }, changed, id);
    setXMetric(next.xMetric);
    setYMetric(next.yMetric);
    setPreferredMetric(next.preferredMetric);
    setPinnedAxis(next.pinnedAxis);
  }

  const scatter = useMemo(() => mode === "scatter" && xCol && yCol
    ? prepareScatterPoints(plotRows, xCol.getSortValue, yCol.getSortValue, axis, { sortMode, rangeMode })
    : null, [plotRows, mode, xCol, yCol, axis, sortMode, rangeMode]);
  const prepared = useMemo(() => scatter ?? (barCol
    ? prepareChartPoints(plotRows, barCol.getSortValue, { sortMode, rangeMode })
    : { points: [], totalValid: 0 }), [scatter, plotRows, barCol, sortMode, rangeMode]);
  const rankCol = axis === "x" ? xCol : yCol;
  const otherCol = axis === "x" ? yCol : xCol;

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const instance = echarts.init(el, undefined, chartInitOptions(el));
    chartRef.current = instance;
    setHeight(el.clientHeight);
    const observer = chartResizeObserver((width, height) => {
      instance.resize({ width, height });
      setHeight(height);
    });
    observer.observe(el);
    instance.on("click", (params) => {
      const datum = params.data as { fileId?: number } | undefined;
      if (typeof datum?.fileId === "number") onSelect(datum.fileId);
    });
    instance.on("mouseover", (params) => {
      const datum = params.data as { fileId?: number } | undefined;
      if (typeof datum?.fileId === "number") {
        lastChartHoverIdRef.current = datum.fileId;
        onHover(datum.fileId);
        // 散点重合时即使鼠标已在图表上，也立即将顶层 z=10 高亮点更新到当前样品。
        if (modeRef.current === "scatter") {
          hoverCoalescerRef.current?.schedule(datum.fileId);
        }
      }
    });
    instance.on("globalout", () => {
      lastChartHoverIdRef.current = null;
      onHover(null);
    });
    // 保留图例翻页与按目录显隐状态；若隐藏的目录包含当前散点高亮点则同步清除叠加点。
    instance.on("legendselectchanged", event => {
      legendRef.current.selected = (event as { selected: Record<string, boolean> }).selected;
      if (modeRef.current === "scatter") {
        hoverCoalescerRef.current?.schedule(useOverviewStore.getState().highlightedId);
      }
    });
    instance.on("legendscroll", event => {
      legendRef.current.scrollDataIndex = (event as { scrollDataIndex: number }).scrollDataIndex;
    });
    instance.on("datazoom", () => {
      const opt = instance.getOption() as { dataZoom?: { startValue?: number; endValue?: number }[] };
      const dz = opt.dataZoom?.[0];
      if (typeof dz?.startValue === "number" && typeof dz?.endValue === "number") {
        zoomWindowRef.current = {
          ...zoomWindowRef.current,
          startValue: Math.round(dz.startValue),
          endValue: Math.round(dz.endValue),
        };
      }
    });
    return () => {
      observer.disconnect();
      instance.dispose();
      chartRef.current = null;
    };
  }, [onHover, onSelect]);

  // ECharts 默认按窗口跨度的百分比平移。只剩一两行时百分比会被类目轴舍入为零。
  useEffect(() => {
    const node = containerRef.current;
    const chart = chartRef.current;
    if (!node || !chart || mode !== "hbar" || collapsed) return;
    let delta = 0;
    function scrollRows(event: WheelEvent) {
      if (event.ctrlKey || !event.deltaY) return;
      const { startValue, endValue } = zoomWindowRef.current;
      const total = prepared.points.length;
      if (startValue == null || endValue == null || endValue - startValue + 1 >= total) return;
      event.preventDefault();
      // 高精度触摸板累积小位移，滚轮每格移动一行。
      if (Math.sign(delta) !== Math.sign(event.deltaY)) delta = 0;
      delta += event.deltaMode ? Math.sign(event.deltaY) * 28 : Math.max(-28, Math.min(28, event.deltaY));
      if (Math.abs(delta) < 28) return;
      const shift = Math.max(-startValue, Math.min(total - 1 - endValue, Math.sign(delta)));
      delta -= Math.sign(delta) * 28;
      if (shift) chart?.dispatchAction({
        type: "dataZoom", dataZoomIndex: 0, startValue: startValue + shift, endValue: endValue + shift,
      });
    }
    node.addEventListener("wheel", scrollRows, { passive: false });
    return () => node.removeEventListener("wheel", scrollRows);
  }, [mode, collapsed, prepared.points.length]);

  const categories = useMemo(() => mode === "scatter" ? null : barCategories(prepared.points, mode === "hbar"),
    [mode, prepared.points]);
  const viewKey = useMemo(() => chartViewKey(prepared.points, {
    kind, mode, metrics: mode === "scatter" ? [xMetric, yMetric, axis] : [barMetric], sortMode, rangeMode, legendEnabled,
  }), [prepared.points, kind, mode, barMetric, xMetric, yMetric, axis, sortMode, rangeMode, legendEnabled]);
  useLayoutEffect(() => {
    legendRef.current = {};
    zoomWindowRef.current = {};
  }, [viewKey]);

  useLayoutEffect(() => {
    const instance = chartRef.current;
    if (!instance || !height || mode === "replicate") return;
    const { textSecondary, textPrimary, gridColor, panelBg, divider, plotBg } = themeColors;

    const { points } = prepared;
    const folderKeys = [...new Set(points.map(p => p.folderKey))].sort((a, b) => {
      if (a === "(根目录)" && b !== "(根目录)") return -1;
      if (b === "(根目录)" && a !== "(根目录)") return 1;
      return a.localeCompare(b, "zh-CN", { numeric: true });
    });
    const showLegend = legendEnabled && folderKeys.length > 1;
    const names = shortLegendNames(folderKeys);
    const legendOption = showLegend ? {
      selected: legendRef.current.selected,
      scrollDataIndex: Math.min(legendRef.current.scrollDataIndex ?? 0, folderKeys.length - 1),
      type: "scroll" as const,
      top: 2, left: 12, right: 12, itemWidth: 10, itemHeight: 10,
      formatter: (key: string) => names.get(key) ?? key,
      tooltip: { show: true, confine: true, formatter: ({ name }: { name: string }) => escapeHtml(name) },
      textStyle: { color: textSecondary, fontSize: 11, width: 210, overflow: "truncate" as const },
      pageTextStyle: { color: textSecondary, fontSize: 10 },
      pageIconColor: textSecondary, pageIconInactiveColor: gridColor,
    } : undefined;

    if (categories && barCol) {
      const compactVertical = mode === "bar" && height < 180;
      const gridTop = showLegend ? 32 : 12;
      const gridBottom = 42;
      const visibleCount = horizontalVisibleCount(height - gridTop - gridBottom);
      const baseZoom = mode === "hbar"
        ? computeDataZoomWindow(points.length, visibleCount, visibleCount)
        : computeDataZoomWindow(points.length);
      if (zoomWindowRef.current.initialEnd !== baseZoom.endValue) {
        zoomWindowRef.current = { initialEnd: baseZoom.endValue, ...baseZoom };
      }
      const { startValue, endValue } = zoomWindowRef.current;

      // 每个子目录一个 series 并共享 stack，使每根柱子居中满宽且支持图例一键筛选目录
      barIndexRef.current = buildBarHighlightIndex(points, folderKeys);
      scatterPointMapRef.current = new Map();
      const series = folderKeys.map((folderKey) => {
        const baseColor = folderColorMap.get(folderKey) ?? COMPARE_COLORS[0];
        const data = points.map((point) => {
          if (point.folderKey !== folderKey) return null;
          return {
            value: point.value,
            fileId: point.row.fileId,
            label: point.row.relativePath,
            folder: point.folderKey,
            note: chartCycleNote(point.row),
            itemStyle: {
              color: baseColor,
              borderRadius: mode === "hbar" ? [0, 3, 3, 0] : [3, 3, 0, 0],
            },
          };
        });
        return {
          name: folderKey,
          type: "bar" as const,
          stack: "folder",
          itemStyle: { color: baseColor },
          barMaxWidth: mode === "hbar" ? 26 : 40,
          emphasis: {
            focus: "self" as const,
            itemStyle: {
              color: "#ea580c",
              opacity: 1,
            },
          },
          blur: {
            itemStyle: {
              opacity: 0.32,
            },
          },
          data,
        };
      });

      const tooltipOption = {
        trigger: "item" as const,
        confine: true,
        backgroundColor: panelBg,
        borderColor: divider,
        textStyle: { color: textPrimary, fontSize: 12 },
        formatter: (params: unknown) => {
          const d = (params as { data?: { label: string; folder: string; note: string; value: number } })?.data;
          if (!d) return "";
          return formatBarTooltip(d.label, columnHeader(barCol), d.value, d.folder) + d.note;
        },
      };

      const dataZoomOption = baseZoom.enabled
        ? mode === "hbar"
          ? [
              {
                type: "inside" as const,
                yAxisIndex: 0,
                startValue,
                endValue,
                zoomOnMouseWheel: "ctrl" as const,
                maxValueSpan: visibleCount - 1,
                moveOnMouseWheel: false,
                moveOnMouseMove: true,
              },
              {
                type: "slider" as const,
                yAxisIndex: 0,
                maxValueSpan: visibleCount - 1,
                right: 6,
                width: 14,
                top: gridTop,
                bottom: gridBottom,
                startValue,
                endValue,
                brushSelect: false,
                showDetail: false,
                borderColor: divider,
                fillerColor: "rgba(59, 130, 246, 0.22)",
                backgroundColor: "rgba(148, 163, 184, 0.12)",
                handleStyle: { color: "#3b82f6", borderColor: "#3b82f6" },
              },
            ]
          : [
              {
                type: "inside" as const,
                xAxisIndex: 0,
                startValue,
                endValue,
                zoomOnMouseWheel: "ctrl" as const,
                moveOnMouseWheel: true,
                moveOnMouseMove: true,
              },
              {
                type: "slider" as const,
                xAxisIndex: 0,
                left: 68,
                right: 22,
                bottom: 8,
                height: 14,
                startValue,
                endValue,
                brushSelect: false,
                showDetail: false,
                borderColor: divider,
                fillerColor: "rgba(59, 130, 246, 0.22)",
                backgroundColor: "rgba(148, 163, 184, 0.12)",
                handleStyle: { color: "#3b82f6", borderColor: "#3b82f6" },
              },
            ]
        : [];

      const option = mode === "hbar"
        ? {
            animation: false,
            animationDurationUpdate: 0,
            backgroundColor: plotBg,
            legend: legendOption,
            grid: {
              left: 184,
              right: baseZoom.enabled ? 36 : 24,
              top: gridTop,
              bottom: gridBottom,
            },
            tooltip: tooltipOption,
            xAxis: {
              type: "value" as const,
              name: columnHeader(barCol),
              nameLocation: "middle" as const,
              nameGap: 25,
              nameTextStyle: { color: textSecondary, fontSize: 11 },
              axisLabel: { color: textSecondary, fontSize: 11, formatter: (v: number) => formatCompactNum(v, 5) },
              splitLine: { lineStyle: { color: gridColor } },
              scale: false,
            },
            yAxis: {
              type: "category" as const,
              inverse: categories.inverse,
              data: categories.data,
              axisLabel: { formatter: categories.formatter, color: textSecondary, fontSize: 11, width: 170, overflow: "truncate" as const, interval: 0 },
              axisLine: { lineStyle: { color: gridColor } },
            },
            dataZoom: dataZoomOption,
            series,
          }
        : {
            animation: false,
            animationDurationUpdate: 0,
            backgroundColor: plotBg,
            legend: legendOption,
            grid: {
              left: 68,
              right: 20,
              top: gridTop,
              bottom: compactVertical ? (baseZoom.enabled ? 50 : 28)
                : baseZoom.enabled ? 92 : (points.length > 6 ? 68 : 44),
            },
            tooltip: tooltipOption,
            xAxis: {
              type: "category" as const,
              data: categories.data,
              axisLabel: {
                formatter: categories.formatter,
                color: textSecondary,
                fontSize: 11,
                rotate: !compactVertical && points.length > 6 ? 30 : 0,
                interval: compactVertical ? "auto" as const : 0,
                width: compactVertical ? 64 : undefined,
                overflow: "truncate" as const,
              },
              axisLine: { lineStyle: { color: gridColor } },
            },
            yAxis: {
              type: "value" as const,
              name: columnHeader(barCol),
              nameLocation: "middle" as const, nameGap: 48,
              nameTruncate: { maxWidth: compactVertical ? height - 12 : undefined },
              splitNumber: compactVertical ? 2 : 5,
              nameTextStyle: { color: textSecondary, fontSize: 11 },
              axisLabel: { color: textSecondary, fontSize: 11, formatter: (v: number) => formatCompactNum(v, 5) },
              splitLine: { lineStyle: { color: gridColor } },
              scale: false,
            },
            dataZoom: dataZoomOption,
            series,
          };

      instance.setOption(option, true);
      prevBarHighlightRef.current = null;
      prevScatterHitRef.current = null;
      const currentHover = useOverviewStore.getState().highlightedId;
      if (currentHover != null) applyHover(currentHover);
    } else if (scatter && xCol && yCol) {
      barIndexRef.current = new Map();
      const pointMap = new Map<number, ScatterPoint>();
      const folderBuckets = new Map<string, Extract<echarts.ScatterSeriesOption["data"], unknown[]>>();
      scatter.points.forEach((point) => {
        const { row, xy, folderKey } = point;
        pointMap.set(row.fileId, point);
        const baseColor = folderColorMap.get(folderKey) ?? COMPARE_COLORS[0];
        const list = folderBuckets.get(folderKey) ?? [];
        const group = scatter.locations.get(xy.join(",")) ?? [];
        const datum = {
          value: xy,
          fileId: row.fileId,
          name: row.relativePath,
          label: group.length > 1 && group[0].row.fileId === row.fileId
            ? { show: true, position: "top" as const, color: textSecondary, formatter: `×${group.length}`, fontSize: 10 }
            : undefined,
          symbolSize: 10,
          itemStyle: {
            color: baseColor,
            opacity: 0.92,
            borderColor: "transparent",
            borderWidth: 0,
          },
        };
        list.push(datum);
        folderBuckets.set(folderKey, list);
      });
      scatterPointMapRef.current = pointMap;
      instance.setOption({
        animation: false,
        animationDurationUpdate: 0,
        backgroundColor: plotBg,
        legend: legendOption,
        grid: { left: 68, right: 24, top: showLegend ? 36 : 28, bottom: 48 },
        tooltip: {
          trigger: "item",
          confine: true,
          backgroundColor: panelBg,
          borderColor: divider,
          textStyle: { color: textPrimary, fontSize: 12 },
          formatter: (params: unknown) => {
            const d = (params as { data?: { value: [number, number] } })?.data;
            if (!d) return "";
            const group = scatter.locations.get(d.value.join(",")) ?? [];
            if (group.length > 1) {
              const header = formatScatterTooltip(text.scatterShared(group.length), columnHeader(xCol), d.value[0], columnHeader(yCol), d.value[1]);
              return [header, ...group.map(({ row }) => escapeHtml(row.relativePath) + chartCycleNote(row))].join("<br/>");
            }
            const point = group[0];
            return point ? formatScatterTooltip(point.row.relativePath, columnHeader(xCol), d.value[0], columnHeader(yCol), d.value[1], point.folderKey)
              + chartCycleNote(point.row) : "";
          },
        },
        xAxis: {
          type: "value",
          name: columnHeader(xCol),
          nameLocation: "middle",
          nameGap: 28,
          nameTextStyle: { color: textSecondary, fontSize: 11 },
          axisLabel: { color: textSecondary, fontSize: 11, formatter: (v: number) => formatCompactNum(v, 5) },
          splitLine: { lineStyle: { color: gridColor } },
          scale: true,
          boundaryGap: ["8%", "8%"],
        },
        yAxis: {
          type: "value",
          name: columnHeader(yCol),
          splitNumber: height < 180 ? 2 : 5,
          nameLocation: "middle", nameGap: 48,
          nameTextStyle: { color: textSecondary, fontSize: 11 },
          axisLabel: { color: textSecondary, fontSize: 11, formatter: (v: number) => formatCompactNum(v, 5) },
          splitLine: { lineStyle: { color: gridColor } },
          scale: true,
          boundaryGap: ["8%", "8%"],
        },
        series: [
          ...folderKeys.map((folderKey) => ({
            name: folderKey,
            type: "scatter" as const,
            clip: false,
            itemStyle: { color: folderColorMap.get(folderKey) },
            emphasis: {
              scale: 1.4,
              itemStyle: { color: "#ea580c", borderColor: "#fff", borderWidth: 2, opacity: 1 },
            },
            data: folderBuckets.get(folderKey) ?? [],
          })),
          buildScatterHoverOverlaySeries(),
        ],
      }, true);
      prevBarHighlightRef.current = null;
      prevScatterHitRef.current = null;
      const currentHover = useOverviewStore.getState().highlightedId;
      if (currentHover != null) applyHover(currentHover);
    }
  }, [viewKey, mode, barCol, xCol, yCol, prepared, categories, folderColorMap, themeColors, height, legendEnabled, applyHover]);

  function metricSelect(label: string, col: OverviewColumnDef | undefined, change: (id: string) => void) {
    return (
      <label className="flex min-w-24 items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
        {label}
        <select className="cex-input max-w-64" value={col?.id ?? ""} onChange={event => change(event.target.value)}>
          {numericCols.map(item => <option key={item.id} value={item.id}>{columnHeader(item)}</option>)}
        </select>
      </label>
    );
  }

  return (
    <div className={collapsed ? "hidden" : "flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-panel)]"}>
      <div className="flex shrink-0 items-center gap-2 overflow-x-auto whitespace-nowrap border-b border-[var(--divider)] bg-[var(--bg-sidebar)] px-3 py-1 text-[12px]">
        <Segmented<ChartMode> value={mode} onChange={setMode}
          options={Object.entries(text.chartModes)
            .filter(([value]) => kind === "cex" || value !== "replicate")
            .map(([value, label]) => ({ value: value as ChartMode, label }))} />
        {mode === "replicate" ? (
          <>
            <label className="flex min-w-24 items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
              {text.chartMetric}
              <select
                className="cex-input max-w-64"
                value={repMetric}
                onChange={(event) => setRepMetric(event.target.value as ReplicateMetricKey)}
              >
                {REPLICATE_TABLE_METRICS.map((m) => (
                  <option key={m.key} value={m.key}>{m.label}{m.unit ? ` (${m.unit})` : ""}</option>
                ))}
              </select>
            </label>
            <span className="shrink-0 text-[11px] text-[var(--text-tertiary)]">
              {copy.replicateChartHint}
            </span>
          </>
        ) : mode === "scatter" ? <>
          {metricSelect(text.scatterX, xCol, id => changeScatterMetric("x", id))}
          {metricSelect(text.scatterY, yCol, id => changeScatterMetric("y", id))}
          {scatter && rangeMode === "top15" && (
            <div role="group" aria-label={text.scatterRank} className="flex shrink-0 items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
              <span>{text.scatterRankShort}</span>
              <Segmented<ScatterAxis>
                value={axis}
                onChange={nextAxis => setPinnedAxis(nextAxis)}
                options={[
                  { value: "x", label: text.scatterX },
                  { value: "y", label: text.scatterY },
                ]}
              />
            </div>
          )}
        </> : metricSelect(text.chartMetric, barCol, changeBarMetric)}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <OverviewMenu align="end" label={text.chartSettings} badge={independent ? 1 : 0}>
            {rateControl}
            <MenuSection title={text.chartOrderGroup}>
              <label className={menuRow}>{text.chartSort}
                <select className={menuInput} value={sortMode} onChange={e => setSortMode(e.target.value as ChartSortMode)}>
                  {Object.entries(text.chartSorts).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className={menuRow}>{text.chartRange}
                <select className={menuInput} value={rangeMode} onChange={e => setRangeMode(e.target.value as ChartRangeMode)}>
                  {Object.entries(text.chartRanges).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              {scatter && rangeMode === "top15" && <label className={menuRow}>{text.scatterRank}
                <select className={menuInput} value={pinnedAxis ?? "autoAxis"}
                  onChange={e => setPinnedAxis(e.target.value === "autoAxis" ? null : e.target.value as ScatterAxis)}>
                  <option value="autoAxis">{text.scatterAuto} · {autoAxis === "x" ? text.scatterX : text.scatterY}</option>
                  <option value="x">{text.scatterX} · {xCol.label}</option>
                  <option value="y">{text.scatterY} · {yCol.label}</option>
                </select>
              </label>}
              <label className={menuRow}>{text.chartLegend}
                <input type="checkbox" checked={legendEnabled} onChange={e => setLegendEnabled(e.target.checked)} />
              </label>
            </MenuSection>
            <p className="py-2 text-[11px] text-[var(--text-secondary)]">
              {text.plotted(prepared.points.length, prepared.totalValid)} {mode !== "scatter" && text.zoomHint}
            </p>
          </OverviewMenu>
          <Button kind="ghost" className="px-2 text-[12px]" onClick={onCollapse}>
            <ChevronDown size={14} /> {text.collapseChart}
          </Button>
        </div>
      </div>
      {scatter && <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-3 px-3 py-0.5 text-[11px] text-[var(--text-secondary)]">
        {rangeMode === "top15" && <strong className="font-medium text-[var(--text-primary)]">
          {text.scatterTop(axis === "x" ? text.scatterX : text.scatterY, rankCol.label)}
        </strong>}
        <span>{text.scatterCount(scatter.points.length, scatter.totalValid, scatter.locations.size)}</span>
        {scatter.missingOther > 0 && (
          <span
            className={scatter.skippedTopCount > 0 ? "font-medium text-[var(--warning)]" : undefined}
            title={scatter.skippedTopCount > 0
              ? text.scatterMissingTip(
                  otherCol.label,
                  scatter.skippedTop.slice(0, 8).map(item => `${item.fileName} (${formatCompactNum(item.value, 5)})`).join("\n"),
                )
              : undefined}
          >
            {scatter.skippedTopCount > 0 && scatter.skippedTopMax != null
              ? text.scatterMissingTop(scatter.missingOther, otherCol.label, scatter.skippedTopCount, formatCompactNum(scatter.skippedTopMax, 5))
              : text.scatterMissing(scatter.missingOther, otherCol.label)}
          </span>
        )}
        {scatter.missingRank > 0 && <span>{text.scatterMissing(scatter.missingRank, rankCol.label)}</span>}
      </div>}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div ref={containerRef} className={mode === "replicate" ? "hidden h-full w-full" : "h-full w-full"} />
        {mode === "replicate" ? (
          <ReplicateChart
            buckets={replicateBuckets ?? []}
            metricKey={repMetric}
            includeExcluded={includeExcluded}
            cutoffCycle={cutoffCycle}
            collapsed={collapsed}
            onSelectGroup={(bucketId) => onSelectGroup?.(bucketId)}
            onSelectCell={onSelect}
          />
        ) : prepared.points.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[12px] text-[var(--text-secondary)]">
            {text.noPlot}
          </div>
        )}
      </div>
    </div>
  );
});
