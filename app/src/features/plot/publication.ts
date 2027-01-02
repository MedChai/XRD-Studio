/** 出版图(XRD)的渲染规格。
 *
 *  与界面上的交互图完全分开:**白底、黑字、四边黑框、Times New Roman、
 *  无网格、纵轴不标数字**。界面主题(深/浅色)不参与 —— 导出图是要放进
 *  论文里的,不是截图。
 *
 *  这里只做"正常的 XRD 图":单条谱线(或叠加的对比谱线)+ 可选 hkl 峰标。
 *  精修图里的 Calculated / Difference / Background / Bragg 棒是另一套东西,
 *  不要混进来。
 */

import * as echarts from "echarts";
import type { CurvePayload, PeakResult } from "../../types/engine";
import { axisLabel, orderedRange, toDisplayX, type XDisplay } from "../../services/coords";
import { FIGURE_FONT_STACKS, type FigureFont } from "../../services/figure";
import { ecPublicationAxis, ecPublicationNames, xrdPublicationName } from "./publicationLabels";
import type { EcExportView } from "../echem/ecExportView";
import type {
  DqdvUnitStyle,
  EcMarkLine,
  PlotLanguage,
  PlotLegendPosition,
} from "../echem/plotStyle";
import type { PlotLineType } from "../echem/cex/palettes";
import { dualBandBounds, paddedValueBounds, sharedXBounds } from "./axisBounds";

export type FigureSize = "single" | "double";
export type FigureFormat = "png" | "svg";

/** 96 dpi 下的画布像素尺寸;PNG 导出再乘 pixelRatio 到 600 dpi。 */
export const FIGURE_SIZES: Record<
  FigureSize,
  { width: number; height: number; widthMm: number; heightMm: number }
> = {
  single: { width: 321, height: 246, widthMm: 85, heightMm: 65 },
  double: { width: 643, height: 416, widthMm: 170, heightMm: 110 },
};

/** 期刊里常见的色盲安全序列(Okabe–Ito)。 */
const PRINT_SERIES_COLORS = [
  "#0072B2", "#D55E00", "#009E73", "#CC79A7", "#E69F00", "#56B4E9",
];

const INK = "#111111";
const LANE = 115;

/** pt → 96 dpi 下的 px。ECharts 的所有字号都按 px 接收。 */
const pt = (value: number) => (value * 96) / 72;
const PAGE_MARGIN = pt(6);
const FRAME_LAYER = -10;
const XRD_INTENSITY_AXIS = "xrd-intensity";
const AXIS_TITLE_STYLE = { fontSize: pt(8.5), fontWeight: "bold" as const };
const EC_AXIS_TITLE_LAYOUT = { nameGap: pt(2), nameMoveOverlap: true };
// 刻度存在时 ECharts 用 textMargin 做避让，nameGap 只决定标题的起始位置。
const EC_AXIS_TITLE_MARGIN = pt(1);

function figureTypography(fontFamily: string) {
  return {
    nameGap: pt(3),
    nameMoveOverlap: true,
    nameTextStyle: { ...AXIS_TITLE_STYLE, fontFamily, color: INK },
    axisLabel: {
      fontFamily,
      fontSize: pt(7.5),
      fontWeight: "bold" as const,
      color: INK,
      margin: pt(2.5),
      hideOverlap: true,
    },
  };
}

function figurePage(text: string, fontFamily: string, width: number) {
  const titleWidth = width - PAGE_MARGIN * 2;
  const titleSize = pt(9.5);
  const lineHeight = pt(11.5);
  let title: echarts.TitleComponentOption | undefined;
  let top = PAGE_MARGIN;
  const titleText = text.replace(/\s+/g, " ").trim();
  if (titleText) {
    const font = `bold ${titleSize}px ${fontFamily}`;
    const measure = (line: string) =>
      new echarts.graphic.Text({ style: { text: line, font } }).getBoundingRect().width;
    const characters = Array.from(titleText);
    let breakAt = characters.length;
    if (measure(characters.join("")) > titleWidth) {
      let firstLine = "";
      breakAt = characters.findIndex((character) => {
        firstLine += character;
        return measure(firstLine) > titleWidth;
      });
    }
    const lines = [characters.slice(0, breakAt).join("").trimEnd()];
    if (breakAt < characters.length) lines.push(characters.slice(breakAt).join("").trimStart());
    top += lines.length * lineHeight + pt(4);
    title = {
      text: lines.join("\n"),
      left: "center",
      top: PAGE_MARGIN,
      padding: 0,
      textStyle: {
        fontFamily,
        fontSize: titleSize,
        fontWeight: "bold",
        color: INK,
        lineHeight,
        width: titleWidth,
        overflow: "truncate",
        ellipsis: "…",
      },
    };
  }
  const grid: echarts.GridComponentOption = {
    z: FRAME_LAYER,
    left: PAGE_MARGIN,
    right: PAGE_MARGIN,
    top,
    bottom: PAGE_MARGIN,
    // ECharts 按实际刻度和轴标题的包围盒收缩边框。轴名只在与刻度重叠时外移。
    outerBoundsMode: "same",
    show: true,
    borderColor: INK,
    borderWidth: pt(1.4),
  };
  return { grid, title, top };
}

function figureLegend(names: string[], fontFamily: string, showSingle = false): echarts.LegendComponentOption | undefined {
  const data = [...new Set(names)];
  if (!data.length || (data.length === 1 && !showSingle)) return undefined;
  return {
    data,
    orient: "vertical",
    align: "left",
    selectedMode: false,
    padding: 0,
    itemWidth: pt(10),
    itemHeight: pt(5),
    itemGap: pt(2),
    textStyle: { fontFamily, fontSize: pt(7), fontWeight: "bold", color: INK },
  };
}

/** 电化学出版图的图例独占标题与外框之间的空间，不与双轴曲线争用四角。 */
function ecLegendBand(names: string[], family: string, showSingle: boolean, width: number, top: number) {
  const legend = figureLegend(names, family, showSingle);
  if (!legend) return { legend, height: 0 };
  const available = width - 2 * PAGE_MARGIN;
  const gap = pt(5);
  const symbolWidth = Number(legend.itemWidth) + 5; // ECharts 图标与文字间距
  const fontSize = pt(7);
  const text = new echarts.graphic.Text({ style: { text: "", font: `bold ${fontSize}px ${family}` } });
  let rows = 1, used = 0, rowHeight = Number(legend.itemHeight);
  const data = names.map(name => {
    text.setStyle({ text: name });
    const rect = text.getBoundingRect();
    rowHeight = Math.max(rowHeight, rect.height);
    const item = Math.min(available, symbolWidth + Math.ceil(rect.width) + 2);
    if (used && used + gap + item > available) { rows++; used = 0; }
    used += (used ? gap : 0) + item;
    return rect.width > available - symbolWidth
      ? { name, textStyle: { width: available - symbolWidth, overflow: "truncate" as const } } : name;
  });
  return {
    legend: { ...legend, data, orient: "horizontal" as const, left: "center", top, width: available, itemGap: gap },
    height: rows * Math.ceil(rowHeight) + (rows - 1) * gap + pt(5),
  };
}

export interface FigureCompare {
  name: string;
  curve: CurvePayload;
  color?: string;
}

export interface XrdFigureInput {
  curve: CurvePayload;
  peaks: PeakResult[];
  compare: FigureCompare[];
  mode: "overlay" | "stacked";
  view: XDisplay;
  font: FigureFont;
  size: FigureSize;
  showPeaks: boolean;
  /** 采集轴(2θ)窗口;null = 全部数据。 */
  range: [number, number] | null;
  title: string;
  stackSpacing?: number;
}

export interface XrdCompareCurveInput {
  id: string;
  name: string;
  color: string;
  curve: CurvePayload;
  peaks?: PeakResult[];
  scale?: number;
}

export interface XrdCompareFigureInput {
  /** 从上到下排列的曲线列表（堆叠模式下索引 0 位于最上方）。 */
  curves: XrdCompareCurveInput[];
  mode: "stacked" | "overlay";
  normalizeMode: "zero100" | "max100" | "raw";
  stackSpacing: number;
  lineWidthPt?: number;
  view: XDisplay;
  font: FigureFont;
  size: FigureSize;
  /** 显示坐标窗口（与当前 view 一致）; null = 全部数据。 */
  range: [number, number] | null;
  title: string;
  peakSourceId?: string | null;
  peaksHklOnly?: boolean;
  showGuideLines?: boolean;
  legendPlacement?: "inside" | "top";
}

/** 布局使用出版画布的逻辑像素，与预览缩放、设备 DPI 和 PNG 输出倍率无关。 */
export interface FigureLayout {
  legend?: { x: number; y: number; scale: number; width?: number };
  legendHidden?: boolean;
  legendExcluded?: string[];
  /** 按图例项 id 覆盖显示名称（所有出版图通用）。 */
  legendLabels?: Record<string, string>;
  peaks?: Record<string, { x: number; y: number }>;
}

export interface FigureLegendItem {
  id: string;
  label: string;
}

export interface FigureTarget {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  canWrap?: boolean;
}

export interface BuiltFigure {
  option: echarts.EChartsOption;
  width: number;
  height: number;
  widthMm: number;
  heightMm: number;
}

function displayXOf(x: number, curve: CurvePayload, view: XDisplay): number {
  return toDisplayX(x, view, curve.xAxisType ?? "two_theta", curve.wavelength ?? 1.5418);
}

/** 横轴刻度的"整齐"步长(目标 5–8 个区间)。
 *
 *  直接给 ECharts min=5、max=100 时,它会把 5 当作额外一个刻度插进来,
 *  于是 5→20 比 20→40 短一截 —— 打印出来一眼就能看出刻度不匀。
 *  步长用于判断 min 是否落在刻度网格上:不在网格上就隐藏 min 标签,
 *  保留数据起点(不为了刻度把 0–5° 的空白画进去)。 */
function niceStep(span: number): number {
  if (!Number.isFinite(span) || span <= 0) return 0;
  const rough = span / 8;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const normalized = rough / magnitude;
  return (
    (normalized <= 1
      ? 1
      : normalized <= 2
        ? 2
        : normalized <= 2.5
          ? 2.5
          : normalized <= 5
            ? 5
            : 10) * magnitude
  );
}

export function buildXrdFigure(input: XrdFigureInput): BuiltFigure {
  const { curve, peaks, compare, mode, view, font, size, showPeaks, range, title, stackSpacing } = input;
  const { width, height, widthMm, heightMm } = FIGURE_SIZES[size];
  const family = FIGURE_FONT_STACKS[font];
  const page = figurePage(title, family, width);
  const typography = figureTypography(family);
  const mainName = xrdPublicationName(title, "Main Pattern");
  // 用独立的系列键区分同名谱，图例仍显示用户原来的名称。
  const compareNames = compare.map((_, index) => `compare-${index}`);
  const legendOrder = mode === "stacked" ? ["spectrum", ...[...compareNames].reverse()] : ["spectrum", ...compareNames];
  const legend = figureLegend(legendOrder, family);
  if (legend) {
    const displayNames = new Map(compareNames.map((name, index) => [
      name, xrdPublicationName(compare[index].name, `Reference ${index + 1}`),
    ]));
    displayNames.set("spectrum", mainName);
    legend.formatter = (name) => displayNames.get(name) ?? name;
  }
  const lane = mode === "stacked" ? (stackSpacing ?? LANE) : 0;
  const mainShift = compare.length * lane;

  // 横轴范围:默认取所有曲线的并集,保证对比曲线不会被裁掉。
  let xMin = Infinity;
  let xMax = -Infinity;
  for (const source of [curve, ...compare.map((item) => item.curve)]) {
    if (!source.x.length) continue;
    const span = orderedRange(
      displayXOf(source.x[0], source, view),
      displayXOf(source.x[source.x.length - 1], source, view),
    );
    if (!span) continue;
    xMin = Math.min(xMin, span[0]);
    xMax = Math.max(xMax, span[1]);
  }
  if (range) {
    const span = orderedRange(
      toDisplayX(range[0], view, curve.xAxisType ?? "two_theta", curve.wavelength ?? 1.5418),
      toDisplayX(range[1], view, curve.xAxisType ?? "two_theta", curve.wavelength ?? 1.5418),
    );
    if (span) {
      xMin = span[0];
      xMax = span[1];
    }
  }
  if (!Number.isFinite(xMin) || !Number.isFinite(xMax) || xMin === xMax) {
    xMin = 0;
    xMax = 1;
  }
  const tickStep = niceStep(xMax - xMin);
  // min 落在刻度网格外时(如 5°/20° 步长),不显示 min 标签;刻度线本身
  // 留在边框角上,不额外占用一段空白。
  const showMinLabel =
    tickStep <= 0 || Math.abs(xMin / tickStep - Math.round(xMin / tickStep)) < 1e-9;

  // 主曲线按自身最大值归一到 100(与界面一致);纵轴不标数字,
  // 所以绝对强度是多少并不影响读图。
  const maxY = curve.y.reduce((max, value) => (value > max ? value : max), 0) || 1;
  const mainData: [number, number][] = new Array(curve.x.length);
  let yTop = 0;
  for (let i = 0; i < curve.x.length; i += 1) {
    const y = (curve.y[i] / maxY) * 100 + mainShift;
    mainData[i] = [displayXOf(curve.x[i], curve, view), y];
    if (y > yTop) yTop = y;
  }

  const compareSeries = compare.map((item, index) => {
    const ownMax = item.curve.y.reduce((max, value) => (value > max ? value : max), 0) || 1;
    const shift = index * lane;
    const data: [number, number][] = new Array(item.curve.x.length);
    for (let i = 0; i < item.curve.x.length; i += 1) {
      const y = (item.curve.y[i] / ownMax) * 100 + shift;
      data[i] = [displayXOf(item.curve.x[i], item.curve, view), y];
      if (y > yTop) yTop = y;
    }
    const color = isLiteralColor(item.color) ? item.color : PRINT_SERIES_COLORS[index % PRINT_SERIES_COLORS.length];
    return {
      type: "line" as const,
      name: compareNames[index],
      data,
      symbol: "none",
      showSymbol: false,
      silent: true,
      itemStyle: { color },
      lineStyle: { color, width: pt(1) },
    };
  });

  // 峰标只标有晶面归属的峰。ambiguous 用斜体 —— 与界面三态一致,
  // 但出版图里不用彩色问号(黑白打印会失真)。
  //
  // 高镍谱里 (006)/(102)、(108)/(110) 天然挨得很近,两个标签会叠在一起。
  // 这里按估算的文本宽度做两级避让:后一个标签升一层,不动峰位置。
  const PEAK_LABEL_PX = pt(7.5);
  // 用略窄于绘图区的宽度估算峰标间距，给自适应边距留出余量。
  const plotWidth = width - pt(54);
  const peakLabels = showPeaks
    ? (() => {
        const items = peaks
          .filter((peak) => peak.hkl)
          .map((peak) => {
            const text = peak.hkl ?? "";
            const displayX = displayXOf(peak.position, curve, view);
            const px =
              xMax > xMin
                ? ((displayX - xMin) / (xMax - xMin)) * plotWidth
                : plotWidth / 2;
            // 为加粗后的 Times 数字/括号留一点额外余量。
            const half = (text.length * PEAK_LABEL_PX * 0.55) / 2;
            return { peak, text, px, half };
          });
        const lastRight = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
        const lift = new Map<number, number>();
        for (const item of [...items].sort((a, b) => a.px - b.px)) {
          const left = item.px - item.half;
          const right = item.px + item.half;
          let level = left < lastRight[0] + 1 ? 1 : 0;
          if (level === 1 && left < lastRight[1] + 1) level = 0; // 两层都挤,只能接受
          lastRight[level] = right;
          lift.set(item.peak.index, -level * PEAK_LABEL_PX * 1.35);
        }
        return items.map(({ peak, text }) => ({
          name: String(peak.index),
          coord: [
            displayXOf(peak.position, curve, view),
            (peak.intensity / maxY) * 100 + mainShift,
          ],
          value: text,
          label: {
            fontStyle:
              peak.hkl_confidence === "ambiguous" ? ("italic" as const) : ("normal" as const),
            offset: [0, lift.get(peak.index) ?? 0],
          },
        }));
      })()
    : [];

  const axisTick = {
    show: true,
    inside: true,
    length: pt(3.5),
    lineStyle: { color: INK, width: pt(1.1) },
  };

  const option: echarts.EChartsOption = {
    animation: false,
    backgroundColor: "#ffffff",
    textStyle: { fontFamily: family },
    grid: page.grid,
    title: page.title,
    legend,
    xAxis: {
      ...typography,
      type: "value",
      min: xMin,
      max: xMax,
      name: axisLabel(view),
      nameLocation: "middle",
      axisLine: { show: false, onZero: false },
      axisTick,
      axisLabel: {
        ...typography.axisLabel,
        showMinLabel,
        formatter: view === "d" ? (value: number) => Math.abs(value).toFixed(2) : undefined,
      },
      splitLine: { show: false },
    },
    yAxis: {
      ...typography,
      id: XRD_INTENSITY_AXIS,
      type: "value",
      min: 0,
      max: yTop > 0 ? yTop * 1.12 : 100,
      name: "Intensity (a.u.)",
      nameLocation: "middle",
      axisLine: { show: false, onZero: false },
      // a.u. 轴不标数值,刻度线也就没有意义 —— 只留边框和轴标题,
      // 避免一排"没有数字的刻度"看起来像渲染坏了。
      axisTick: { show: false },
      axisLabel: { show: false },
      splitLine: { show: false },
    },
    series: [
      ...compareSeries,
      {
        type: "line",
        name: "spectrum",
        data: mainData,
        symbol: "none",
        showSymbol: false,
        itemStyle: { color: INK },
        lineStyle: { color: INK, width: pt(1) },
        markPoint: peakLabels.length
          ? {
              symbol: "circle",
              symbolSize: 1,
              itemStyle: { color: "transparent" },
              label: {
                show: true,
                position: "top",
                distance: pt(3),
                color: INK,
                fontFamily: family,
                fontSize: PEAK_LABEL_PX,
                fontWeight: "bold",
                formatter: (params: { value?: unknown }) => String(params.value ?? ""),
              },
              data: peakLabels,
            }
          : undefined,
      },
    ],
  };

  return { option, width, height, widthMm, heightMm };
}

/** 专业 XRD 叠加/堆叠对比出版图：保留各曲线自定义顺序、颜色、归一化与堆叠间距，
 *  并支持指定参考曲线峰标、垂直移位参考虚线与顶部/图内图例排版。 */
export function buildXrdCompareFigure(input: XrdCompareFigureInput): BuiltFigure {
  const {
    curves,
    mode,
    normalizeMode,
    stackSpacing,
    lineWidthPt = 1,
    view,
    font,
    size,
    range,
    title,
    peakSourceId = null,
    peaksHklOnly = false,
    showGuideLines = false,
    legendPlacement = "top",
  } = input;
  const paper = FIGURE_SIZES[size];
  const { width, widthMm } = paper;
  const family = FIGURE_FONT_STACKS[font];
  const page = figurePage(title, family, width);
  const typography = figureTypography(family);

  const seriesKeys = curves.map((_, index) => `xrd-cmp-${index}`);
  const displayNames = new Map(
    seriesKeys.map((key, index) => {
      const trimmed = curves[index].name.trim();
      return [key, trimmed || `Pattern ${index + 1}`];
    }),
  );

  const useTopLegend = legendPlacement === "top" && curves.length > 1;
  const topBand = useTopLegend
    ? ecLegendBand(
        seriesKeys.map((k) => displayNames.get(k) ?? k),
        family,
        false,
        width,
        page.top,
      )
    : { legend: undefined, height: 0 };

  let legend: echarts.LegendComponentOption | undefined;
  if (useTopLegend && topBand.legend) {
    const keyByLabel = new Map<string, string>();
    // Map back to unique series keys so duplicate display names remain independent.
    legend = {
      ...topBand.legend,
      data: seriesKeys.map((key, index) => {
        const rawItem = topBand.legend?.data?.[index];
        if (rawItem && typeof rawItem === "object") {
          return { ...rawItem, name: key };
        }
        return key;
      }),
      formatter: (name: string) => displayNames.get(name) ?? keyByLabel.get(name) ?? name,
    };
  } else {
    legend = figureLegend(seriesKeys, family);
    if (legend) {
      legend.formatter = (name: string) => displayNames.get(name) ?? name;
    }
  }

  const stackExtra =
    mode === "stacked" && curves.length > 2
      ? (curves.length - 2) * (size === "single" ? 34 : 46)
      : 0;
  const legendExtra = Math.max(0, Math.ceil(topBand.height - paper.height / 4));
  const height = paper.height + stackExtra + legendExtra;
  const heightMm = (height * 25.4) / 96;
  const plotTop = page.top + topBand.height;

  // 横轴范围：默认取全部曲线显示坐标的并集。
  let xMin = Infinity;
  let xMax = -Infinity;
  for (const item of curves) {
    if (!item.curve.x.length) continue;
    const span = orderedRange(
      displayXOf(item.curve.x[0], item.curve, view),
      displayXOf(item.curve.x[item.curve.x.length - 1], item.curve, view),
    );
    if (!span) continue;
    xMin = Math.min(xMin, span[0]);
    xMax = Math.max(xMax, span[1]);
  }
  if (range) {
    const span = orderedRange(range[0], range[1]);
    if (span) {
      xMin = span[0];
      xMax = span[1];
    }
  }
  if (!Number.isFinite(xMin) || !Number.isFinite(xMax) || xMin === xMax) {
    xMin = 0;
    xMax = 1;
  }
  const tickStep = niceStep(xMax - xMin);
  const showMinLabel =
    tickStep <= 0 || Math.abs(xMin / tickStep - Math.round(xMin / tickStep)) < 1e-9;

  // 原始比例模式下先求全局最大值，保证曲线相对强度真实且堆叠间距仍按 0–100 尺度生效。
  let globalMax = 0;
  if (normalizeMode === "raw") {
    for (const item of curves) {
      for (let i = 0; i < item.curve.y.length; i += 1) {
        if (item.curve.y[i] > globalMax) globalMax = item.curve.y[i];
      }
    }
  }
  if (!(globalMax > 0)) globalMax = 1;

  const lane = mode === "stacked" ? Math.max(20, stackSpacing) : 0;
  let yMin = 0;
  let yTop = 0;

  // 计算每条曲线的归一化参数与堆叠偏移（curves[0] 在最上方，curves[N-1] 在最下方）。
  const curveNorms = curves.map((item, index) => {
    const { y } = item.curve;
    let ownMin = Infinity;
    let ownMax = -Infinity;
    for (let i = 0; i < y.length; i += 1) {
      if (y[i] < ownMin) ownMin = y[i];
      if (y[i] > ownMax) ownMax = y[i];
    }
    if (!Number.isFinite(ownMin)) ownMin = 0;
    if (!Number.isFinite(ownMax)) ownMax = 1;
    const shift = (curves.length - 1 - index) * lane;
    const scale = item.scale != null && Number.isFinite(item.scale) && item.scale > 0 ? item.scale : 1;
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
    return { shift, mapY };
  });

  const PEAK_LABEL_PX = pt(7.5);
  const plotWidth = width - pt(54);
  const peakCurveIdx = peakSourceId ? curves.findIndex((c) => c.id === peakSourceId) : -1;
  let guideXList: number[] = [];

  const peakLabels =
    peakCurveIdx >= 0 && (curves[peakCurveIdx].peaks?.length ?? 0) > 0
      ? (() => {
          const source = curves[peakCurveIdx];
          const norm = curveNorms[peakCurveIdx];
          const rawPeaks = (source.peaks ?? []).filter((peak) => !peaksHklOnly || Boolean(peak.hkl));
          const items = rawPeaks
            .map((peak) => {
              const displayX = displayXOf(peak.position, source.curve, view);
              if (displayX < xMin || displayX > xMax) return null;
              const text = peak.hkl || (view === "two_theta" ? `${peak.position.toFixed(2)}°` : `${Math.abs(displayX).toFixed(2)}`);
              const px = xMax > xMin ? ((displayX - xMin) / (xMax - xMin)) * plotWidth : plotWidth / 2;
              const half = (text.length * PEAK_LABEL_PX * 0.55) / 2;
              return { peak, text, displayX, px, half };
            })
            .filter((item): item is NonNullable<typeof item> => item !== null);
          guideXList = items.map((item) => item.displayX);
          const lastRight = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
          const lift = new Map<number, number>();
          for (const item of [...items].sort((a, b) => a.px - b.px)) {
            const left = item.px - item.half;
            const right = item.px + item.half;
            let level = left < lastRight[0] + 1 ? 1 : 0;
            if (level === 1 && left < lastRight[1] + 1) level = 0;
            lastRight[level] = right;
            lift.set(item.peak.index, -level * PEAK_LABEL_PX * 1.35);
          }
          return items.map(({ peak, text, displayX }) => ({
            name: String(peak.index),
            coord: [displayX, norm.mapY(peak.intensity)],
            value: text,
            label: {
              fontStyle: peak.hkl_confidence === "ambiguous" ? ("italic" as const) : ("normal" as const),
              offset: [0, lift.get(peak.index) ?? 0],
            },
          }));
        })()
      : [];

  const printSeries: echarts.LineSeriesOption[] = curves.map((item, index) => {
    const norm = curveNorms[index];
    const data: [number, number][] = new Array(item.curve.x.length);
    for (let i = 0; i < item.curve.x.length; i += 1) {
      const dx = displayXOf(item.curve.x[i], item.curve, view);
      const dy = norm.mapY(item.curve.y[i]);
      data[i] = [dx, dy];
      if (dx >= xMin && dx <= xMax) {
        if (dy < yMin) yMin = dy;
        if (dy > yTop) yTop = dy;
      }
    }
    const color = isLiteralColor(item.color)
      ? item.color
      : index === 0
        ? INK
        : PRINT_SERIES_COLORS[(index - 1) % PRINT_SERIES_COLORS.length];
    const isPeakHost = index === peakCurveIdx;
    return {
      type: "line",
      name: seriesKeys[index],
      data,
      clip: true,
      symbol: "none",
      showSymbol: false,
      silent: true,
      itemStyle: { color },
      lineStyle: { color, width: pt(lineWidthPt) },
      ...(isPeakHost && peakLabels.length
        ? {
            markPoint: {
              symbol: "circle",
              symbolSize: 1,
              itemStyle: { color: "transparent" },
              label: {
                show: true,
                position: "top",
                distance: pt(3),
                color: INK,
                fontFamily: family,
                fontSize: PEAK_LABEL_PX,
                fontWeight: "bold",
                formatter: (params: { value?: unknown }) => String(params.value ?? ""),
              },
              data: peakLabels,
            },
          }
        : {}),
      ...(isPeakHost && showGuideLines && guideXList.length
        ? {
            markLine: {
              silent: true,
              symbol: ["none", "none"],
              label: { show: false },
              lineStyle: { color: "#888888", width: pt(0.55), type: "dashed" as const },
              data: guideXList.map((x) => ({ xAxis: x })),
            },
          }
        : {}),
    };
  });

  if (yTop <= yMin) {
    yMin = 0;
    yTop = Math.max(100, (curves.length - 1) * lane + 100);
  }
  const topHeadroom = peakLabels.length ? Math.max((yTop - yMin) * 0.14, 24) : Math.max((yTop - yMin) * 0.08, 12);
  const bottomPad = yMin < 0 ? yMin - (yTop - yMin) * 0.04 : 0;

  const axisTick = {
    show: true,
    inside: true,
    length: pt(3.5),
    lineStyle: { color: INK, width: pt(1.1) },
  };

  const option: echarts.EChartsOption = {
    animation: false,
    backgroundColor: "#ffffff",
    textStyle: { fontFamily: family },
    grid: { ...page.grid, top: plotTop },
    title: page.title,
    legend,
    xAxis: {
      ...typography,
      type: "value",
      min: xMin,
      max: xMax,
      name: axisLabel(view),
      nameLocation: "middle",
      axisLine: { show: false, onZero: false },
      axisTick,
      axisLabel: {
        ...typography.axisLabel,
        showMinLabel,
        formatter: view === "d" ? (value: number) => Math.abs(value).toFixed(2) : undefined,
      },
      splitLine: { show: false },
    },
    yAxis: {
      ...typography,
      id: XRD_INTENSITY_AXIS,
      type: "value",
      min: bottomPad,
      max: yTop + topHeadroom,
      name: "Intensity (a.u.)",
      nameLocation: "middle",
      axisLine: { show: false, onZero: false },
      axisTick: { show: false },
      axisLabel: { show: false },
      splitLine: { show: false },
    },
    series: printSeries,
  };

  return { option, width, height, widthMm, heightMm };
}

/** 电化学出版图:与 XRD 版共用同一套白底/黑框/字号/加粗刻度,但纵轴
 *  是真实量纲,必须带数字;支持右轴(库伦效率/相位)与对数轴(EIS)。
 *
 *  数据由调用方给成 [x, y][] 点列,null 表示缺失(不连线、不补 0)。 */
export interface EcPubSeries {
  name: string;
  data: [number, number | null][];
  /** 仅接受字面颜色;CSS 变量名(--xxx / var(...))会回落到出版调色板。 */
  color?: string;
  opacity?: number;
  dashed?: boolean;
  lineType?: PlotLineType;
  /** 空心点:不完整末圈等异常标记,出版图里保留这个语义。 */
  hollow?: boolean;
  /** 点线模式:在折线上画实心小圆点。 */
  showSymbol?: boolean;
  symbol?: "circle" | "diamond" | "triangle" | "rect";
  scatter?: boolean;
  yAxisIndex?: 0 | 1;
  kind?: "line" | "area";
}

export interface EcPubAxis {
  name: string;
  type?: "value" | "log";
  min?: number;
  max?: number;
  interval?: number;
  minInterval?: number;
  inverse?: boolean;
  formatter?: (value: number) => string;
}

export interface EcSplitPanelInput {
  label: string;
  series: EcPubSeries[];
  x: EcPubAxis;
  y: EcPubAxis;
  view?: { x: [number, number]; y: [number, number] };
}

export interface EcSplitFigureInput {
  title: string;
  left: EcSplitPanelInput;
  right: EcSplitPanelInput;
  selected?: Record<string, boolean>;
  size: FigureSize;
  font: FigureFont;
}

export interface EcFigureInput {
  title: string;
  series: EcPubSeries[];
  x: EcPubAxis;
  y: EcPubAxis;
  y2?: EcPubAxis;
  view?: EcExportView;
  /** Nyquist 图:两轴同一比例尺(1 Ω 在横纵方向等长),否则半圆会被压扁。 */
  equalAspect?: boolean;
  size: FigureSize;
  font: FigureFont;
  language?: PlotLanguage;
  dqdvUnitStyle?: DqdvUnitStyle;
  lineWidthPx?: number;
  symbolSizePx?: number;
  legendPosition?: PlotLegendPosition;
  zeroLine?: boolean;
  markLines?: EcMarkLine[];
}

function isLiteralColor(color: string | undefined): color is string {
  return !!color && !color.startsWith("--") && !color.startsWith("var(");
}

function equalAspectViewBounds(
  vx0: number,
  vx1: number,
  vy0: number,
  vy1: number,
  plotWidth: number,
  plotHeight: number,
) {
  const perPx = Math.max((vx1 - vx0) / plotWidth, (vy1 - vy0) / plotHeight, 1e-9);
  const spanX = perPx * plotWidth;
  const spanY = perPx * plotHeight;
  const xMin = vx0 === 0 ? 0 : (vx0 + vx1 - spanX) / 2;
  const yMin = vy0 === 0 ? 0 : (vy0 + vy1 - spanY) / 2;
  return { xMin, xMax: xMin + spanX, yMin, yMax: yMin + spanY };
}

function formatLogRichTick(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "";
  const exp = Math.log10(value);
  const rounded = Math.round(exp);
  if (Math.abs(exp - rounded) < 1e-4) {
    return `10{sup|${rounded}}`;
  }
  return value.toExponential(0);
}

function formatCleanTick(value: number): string {
  if (!Number.isFinite(value)) return "";
  if (Math.abs(value) < 1e-12) return "0";
  return String(Number(value.toPrecision(10)));
}

function ecAxisOptions(
  axis: EcPubAxis,
  min = axis.min,
  max = axis.max,
  pad = false,
  family = "sans-serif",
  language: PlotLanguage = "en",
  dqdvUnitStyle: DqdvUnitStyle = "slash",
) {
  const typography = figureTypography(family);
  const tick = {
    show: true,
    inside: true,
    length: pt(3.5),
    lineStyle: { color: INK, width: pt(1.1) },
  };
  const bounds = pad && axis.type !== "log" ? paddedValueBounds(axis.minInterval) : undefined;
  const safeMin = axis.type === "log" && min != null && min <= 0 ? undefined : min;
  const safeMax = axis.type === "log" && max != null && max <= 0 ? undefined : max;
  // A fitted or zoomed boundary is a clipping limit, not necessarily a tick.
  // Keep the exact domain, but don't measure/print fractional step numbers or
  // full-precision boundary labels in the narrow publication margins.
  const hideLimit = (value: number | undefined) => {
    if (value == null) return !!bounds;
    if (axis.type === "log" || axis.formatter) return false;
    return (axis.minInterval === 1 && !Number.isInteger(value)) || formatCleanTick(value).length > 8;
  };
  const useRichLog = axis.type === "log" && !axis.formatter;
  return {
    ...typography,
    ...EC_AXIS_TITLE_LAYOUT,
    nameTextStyle: { ...typography.nameTextStyle, textMargin: EC_AXIS_TITLE_MARGIN },
    type: axis.type ?? "value",
    inverse: axis.inverse,
    name: ecPublicationAxis(axis.name, language, dqdvUnitStyle),
    nameLocation: "middle" as const,
    min: safeMin ?? bounds?.min,
    max: safeMax ?? bounds?.max,
    ...(axis.interval != null && axis.interval > 0 ? { interval: axis.interval } : {}),
    minInterval: axis.minInterval,
    axisLine: { show: false, onZero: false },
    axisTick: tick,
    axisLabel: {
      ...typography.axisLabel,
      formatter: useRichLog ? formatLogRichTick : (axis.formatter ?? formatCleanTick),
      ...(useRichLog ? {
        rich: {
          sup: {
            fontFamily: family,
            fontSize: pt(5.5),
            fontWeight: "bold" as const,
            color: INK,
            verticalAlign: "top" as const,
            lineHeight: pt(7.5),
          },
        },
      } : {}),
      showMinLabel: hideLimit(safeMin) ? false : undefined,
      showMaxLabel: hideLimit(safeMax) ? false : undefined,
    },
    splitLine: { show: false },
    ...(axis.type !== "log" && { scale: true }),
  };
}

function buildPrintMarkLine(
  family: string,
  zeroLine?: boolean,
  markLines?: EcMarkLine[],
): echarts.MarkLineComponentOption | undefined {
  const data: Record<string, unknown>[] = [];
  if (zeroLine) {
    data.push({
      yAxis: 0,
      lineStyle: { color: "#666666", width: pt(0.7), type: "dashed" },
      label: { show: false },
    });
  }
  for (const line of markLines ?? []) {
    if (line.x == null && line.y == null) continue;
    data.push({
      ...(line.x != null ? { xAxis: line.x } : { yAxis: line.y }),
      lineStyle: {
        color: isLiteralColor(line.color) ? line.color : "#444444",
        width: pt(0.7),
        type: line.dashed === false ? "solid" : "dashed",
      },
      label: line.label
        ? {
            show: true,
            formatter: line.label,
            position: line.x != null ? "insideEndTop" : "insideEndTop",
            fontFamily: family,
            fontSize: pt(6.5),
            fontWeight: "bold",
            color: INK,
          }
        : { show: false },
    });
  }
  if (!data.length) return undefined;
  return {
    silent: true,
    symbol: ["none", "none"],
    animation: false,
    data: data as echarts.MarkLineComponentOption["data"],
  };
}

function resolvePrintLineWidthPt(px: number | undefined): number {
  if (px == null || !Number.isFinite(px)) return 1.0;
  if (px <= 1.05) return 0.75;
  if (px <= 1.65) return 1.0;
  if (px <= 2.15) return 1.35;
  return 1.75;
}

function resolvePrintSymbolSizePt(px: number | undefined): number {
  if (px == null || !Number.isFinite(px)) return 2.4;
  if (px <= 3.5) return 1.8;
  if (px <= 5.5) return 2.5;
  return 3.4;
}

function buildEcPrintSeries(
  visible: { item: EcPubSeries; index: number }[],
  names: string[],
  totalSeriesCount: number,
  hasView: boolean,
  opts?: {
    lineWidthPx?: number;
    symbolSizePx?: number;
    markLine?: echarts.MarkLineComponentOption;
  },
): echarts.SeriesOption[] {
  const single = totalSeriesCount === 1;
  const lineWidthPt = pt(resolvePrintLineWidthPt(opts?.lineWidthPx));
  const scatterSymbolPt = pt(resolvePrintSymbolSizePt(opts?.symbolSizePx));
  const lineSymbolPt = pt(Math.max(1.6, resolvePrintSymbolSizePt(opts?.symbolSizePx) * 0.88));
  const built: echarts.SeriesOption[] = visible.map(({ item, index }): echarts.SeriesOption => {
    const color = isLiteralColor(item.color)
      ? item.color
      : single
        ? INK
        : PRINT_SERIES_COLORS[index % PRINT_SERIES_COLORS.length];
    const opacity = item.opacity;
    const base = {
      name: names[index],
      xAxisIndex: 0,
      yAxisIndex: item.yAxisIndex ?? 0,
      data: item.data,
      clip: true,
      silent: true,
      symbol: item.hollow ? "emptyCircle" : item.symbol ?? "circle",
      itemStyle: { color, ...(opacity != null ? { opacity } : {}) },
    };
    const area = item.kind === "area";
    if (item.scatter && !area) {
      return {
        ...base,
        type: "scatter",
        symbolSize: scatterSymbolPt,
      };
    }
    const lineType = item.lineType ?? (item.dashed ? "dashed" : "solid");
    return {
      ...base,
      type: "line",
      showSymbol: !!(item.hollow || (!area && item.showSymbol) || item.data.length === 1),
      symbolSize: item.hollow ? pt(3.2) : lineSymbolPt,
      connectNulls: false,
      ...(area && { stack: "total", areaStyle: { color, opacity: hasView ? 0.55 : 0.35 } }),
      lineStyle: {
        color,
        width: lineWidthPt,
        type: lineType,
        ...(opacity != null ? { opacity } : {}),
      },
    };
  });
  if (opts?.markLine) {
    built.push({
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
      markLine: opts.markLine,
    });
  }
  return built;
}

export function buildEcFigure(input: EcFigureInput): BuiltFigure {
  const {
    title, series, x, y, y2, view, equalAspect, size, font,
    language = "en", dqdvUnitStyle = "slash", lineWidthPx, symbolSizePx,
    legendPosition = "top", zeroLine, markLines,
  } = input;
  const paper = FIGURE_SIZES[size];
  const { width, widthMm } = paper;
  const family = FIGURE_FONT_STACKS[font];
  const page = figurePage(title, family, width);
  const names = ecPublicationNames(series.map((item) => item.name), language);
  const visible = series.map((item, index) => ({ item, index }))
    .filter(({ item }) => view?.selected[item.name] !== false);
  const legendNames = [...new Set(visible.map(({ index }) => names[index]))];
  let legend: echarts.LegendComponentOption | undefined;
  let legendBandHeight = 0;
  if (legendPosition === "hidden") {
    legend = undefined;
    legendBandHeight = 0;
  } else if (legendPosition === "insideTopRight" || legendPosition === "insideBottomLeft") {
    const inside = figureLegend(legendNames, family, new Set(names).size > 1);
    legend = inside
      ? {
          ...inside,
          ...(legendPosition === "insideTopRight"
            ? { right: PAGE_MARGIN + pt(6), top: page.top + pt(6) }
            : { left: PAGE_MARGIN + pt(36), bottom: PAGE_MARGIN + pt(26) }),
          backgroundColor: "rgba(255,255,255,0.88)",
          padding: [pt(2), pt(4)],
        }
      : undefined;
    legendBandHeight = 0;
  } else {
    const band = ecLegendBand(legendNames, family, new Set(names).size > 1, width, page.top);
    legend = band.legend;
    legendBandHeight = band.height;
  }
  const plotTop = page.top + legendBandHeight;
  // For exceptionally large comparisons keep the selected column width and add
  // only the height needed for overflow rows, rather than covering or collapsing the plot.
  const extra = Math.max(0, Math.ceil(legendBandHeight - paper.height / 3));
  const height = paper.height + extra;
  const heightMm = paper.heightMm + extra * 25.4 / 96;
  // Nyquist 用固定的居中绘图区来确定阻抗比例尺，刻度布局不能再修改其宽高。
  const impedanceInset = pt(48);
  const grid: echarts.GridComponentOption = equalAspect
    ? { ...page.grid, top: plotTop, left: impedanceInset, right: impedanceInset, bottom: pt(28), outerBoundsMode: "none" }
    : { ...page.grid, top: plotTop };

  // Nyquist:先按数据范围求"每像素多少 Ω",再让两轴用同一个比例尺。
  // 起点保留 0(阻抗图惯例),上限按较大的跨度补足,留 6% 边距。
  const sharedX = y2 && !view ? sharedXBounds(series, x.minInterval) : undefined;
  const bands = y2 && !view ? dualBandBounds(series) : undefined;
  let xMin = view?.x[0] ?? x.min ?? sharedX?.min;
  let xMax = view?.x[1] ?? x.max ?? sharedX?.max;
  let yMin = view?.y[0]?.[0] ?? y.min ?? bands?.[0].min;
  let yMax = view?.y[0]?.[1] ?? y.max ?? bands?.[0].max;
  if (equalAspect) {
    const plotWidth = width - 2 * impedanceInset;
    const plotHeight = height - plotTop - pt(28);
    if (view) {
      const adjusted = equalAspectViewBounds(
        xMin ?? 0, xMax ?? 1, yMin ?? 0, yMax ?? 1, plotWidth, plotHeight,
      );
      xMin = adjusted.xMin;
      xMax = adjusted.xMax;
      yMin = adjusted.yMin;
      yMax = adjusted.yMax;
    } else {
      let dataXMin = 0;
      let dataXMax = 0;
      let dataYMin = 0;
      let dataYMax = 0;
      for (const item of series) {
        for (const [px, py] of item.data) {
          if (py == null || !Number.isFinite(px) || !Number.isFinite(py)) continue;
          if (px < dataXMin) dataXMin = px;
          if (px > dataXMax) dataXMax = px;
          if (py < dataYMin) dataYMin = py;
          if (py > dataYMax) dataYMax = py;
        }
      }
      xMin = dataXMin;
      yMin = dataYMin;
      const perPx =
        Math.max((dataXMax - dataXMin) / plotWidth, (dataYMax - dataYMin) / plotHeight, 1e-9) * 1.06;
      xMax = xMin + perPx * plotWidth;
      yMax = yMin + perPx * plotHeight;
    }
  }

  const axisOptions = (axis: EcPubAxis, min = axis.min, max = axis.max, pad = false) =>
    ecAxisOptions(axis, min, max, pad, family, language, dqdvUnitStyle);
  const markLine = buildPrintMarkLine(family, zeroLine, markLines);
  const printSeries = buildEcPrintSeries(visible, names, series.length, !!view, {
    lineWidthPx,
    symbolSizePx,
    markLine,
  });

  const leftAxis = axisOptions(y, yMin, yMax);
  const option: echarts.EChartsOption = {
    animation: false,
    backgroundColor: "#ffffff",
    textStyle: { fontFamily: family },
    grid,
    title: page.title,
    legend,
    xAxis: axisOptions(x, xMin, xMax, !equalAspect),
    yAxis: y2 ? [
      { ...leftAxis, position: "left" },
      { ...axisOptions(y2, view?.y[1]?.[0] ?? y2.min ?? bands?.[1].min,
        view?.y[1]?.[1] ?? y2.max ?? bands?.[1].max), position: "right", nameRotate: -90 },
    ] : leftAxis,
    series: printSeries,
  };

  return { option, width, height, widthMm, heightMm };
}


const BODE_GAP = pt(8);
const BODE_X_RESERVE = pt(24);

function bodeGridRects(top: number, height: number) {
  const usable = Math.max(80, height - top - PAGE_MARGIN - BODE_X_RESERVE);
  const panelH = Math.max(36, (usable - BODE_GAP) / 2);
  return [
    { top, bottom: height - (top + panelH) },
    { top: top + panelH + BODE_GAP, bottom: PAGE_MARGIN },
  ];
}

/** Bode 双面板出版图:上幅 |Z| 对数坐标,下幅相位角度,共享频率横轴与顶部图例带。 */
export function buildBodeFigure(input: EcFigureInput): BuiltFigure {
  const { title, series, x, y, y2, view, size, font } = input;
  const paper = FIGURE_SIZES[size];
  const { width, widthMm } = paper;
  const family = FIGURE_FONT_STACKS[font];
  const page = figurePage(title, family, width);
  const uniqueRawNames = [...new Set(series.map((item) => item.name))];
  const uniquePubNames = ecPublicationNames(uniqueRawNames);
  const nameMap = new Map(uniqueRawNames.map((raw, idx) => [raw, uniquePubNames[idx]]));
  const names = series.map((item) => nameMap.get(item.name) ?? item.name);
  const visible = series.map((item, index) => ({ item, index }))
    .filter(({ item }) => view?.selected[item.name] !== false);
  const legendNames = [...new Set(visible.map(({ index }) => names[index]))];
  const band = ecLegendBand(legendNames, family, new Set(names).size > 1, width, page.top);
  const plotTop = page.top + band.height;
  const baseHeight = size === "single" ? Math.max(paper.height, 276) : paper.height;
  const extra = Math.max(0, Math.ceil(band.height - paper.height / 3));
  const height = baseHeight + extra;
  const heightMm = height * 25.4 / 96;
  const rects = bodeGridRects(plotTop, height);
  const grids: echarts.GridComponentOption[] = rects.map((rect) => ({
    ...page.grid,
    ...rect,
  }));

  const xMin = view?.x[0] ?? x.min;
  const xMax = view?.x[1] ?? x.max;
  const y1Min = view?.y[0]?.[0] ?? y.min;
  const y1Max = view?.y[0]?.[1] ?? y.max;
  const y2Min = view?.y[1]?.[0] ?? y2?.min;
  const y2Max = view?.y[1]?.[1] ?? y2?.max;
  const bottomX = ecAxisOptions(x, xMin, xMax, false, family);
  const topX = {
    ...bottomX,
    gridIndex: 0,
    name: "",
    axisLabel: { show: false },
  };
  const topY = { ...ecAxisOptions(y, y1Min, y1Max, false, family), gridIndex: 0 };
  const bottomY = { ...ecAxisOptions(y2 ?? { name: "相位 (°)" }, y2Min, y2Max, false, family), gridIndex: 1 };
  const printSeries = buildEcPrintSeries(visible, names, legendNames.length, !!view).map((item, index) => {
    const axisIndex = visible[index].item.yAxisIndex ?? 0;
    return { ...item, xAxisIndex: axisIndex, yAxisIndex: axisIndex };
  });

  const option: echarts.EChartsOption = {
    animation: false,
    backgroundColor: "#ffffff",
    textStyle: { fontFamily: family },
    grid: grids,
    title: page.title,
    legend: band.legend,
    xAxis: [topX, { ...bottomX, gridIndex: 1 }],
    yAxis: [topY, bottomY],
    series: printSeries,
  };

  return { option, width, height, widthMm, heightMm };
}


/** 左右双面板出版图（如 GITT 左充电 / 右放电），共享顶部图例并各自保留独立黑框与坐标轴。 */
export function buildSplitEcFigure(input: EcSplitFigureInput): BuiltFigure {
  const { title, left, right, selected, size, font } = input;
  const paper = FIGURE_SIZES[size];
  // 双联图在单栏下也保证足够宽，避免两幅图被压扁。
  const width = size === "single" ? Math.max(paper.width, FIGURE_SIZES.double.width) : paper.width;
  const widthMm = size === "single" ? Math.max(paper.widthMm, FIGURE_SIZES.double.widthMm) : paper.widthMm;
  const family = FIGURE_FONT_STACKS[font];
  const page = figurePage(title, family, width);

  const allSeries = [...left.series, ...right.series];
  const uniqueRawNames = [...new Set(allSeries.map((item) => item.name))];
  const uniquePubNames = ecPublicationNames(uniqueRawNames);
  const nameMap = new Map(uniqueRawNames.map((raw, idx) => [raw, uniquePubNames[idx]]));

  const leftVisible = left.series
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => selected?.[item.name] !== false);
  const rightVisible = right.series
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => selected?.[item.name] !== false);

  const visibleLegendNames = [
    ...new Set([
      ...leftVisible.map(({ item }) => nameMap.get(item.name) ?? item.name),
      ...rightVisible.map(({ item }) => nameMap.get(item.name) ?? item.name),
    ]),
  ];
  const band = ecLegendBand(visibleLegendNames, family, uniquePubNames.length > 1, width, page.top);
  const plotTop = page.top + band.height;
  const extra = Math.max(0, Math.ceil(band.height - paper.height / 3));
  const baseHeight = size === "single" ? Math.max(paper.height, 260) : Math.max(paper.height, 290);
  const height = baseHeight + extra;
  const heightMm = height * 25.4 / 96;

  const leftInset = pt(38);
  const rightInset = pt(10);
  const midGap = pt(42);
  const bottomInset = pt(30);
  const panelW = Math.max(80, (width - leftInset - rightInset - midGap) / 2);
  const rightLeft = leftInset + panelW + midGap;

  const baseFrame = {
    show: true,
    borderColor: INK,
    borderWidth: page.grid.borderWidth,
    z: FRAME_LAYER,
    top: plotTop,
    bottom: bottomInset,
    outerBoundsMode: "none" as const,
  };
  const grids: echarts.GridComponentOption[] = [
    { ...baseFrame, left: leftInset, width: panelW },
    { ...baseFrame, left: rightLeft, width: panelW },
  ];

  const leftNames = left.series.map((item) => nameMap.get(item.name) ?? item.name);
  const rightNames = right.series.map((item) => nameMap.get(item.name) ?? item.name);
  const leftPrint = buildEcPrintSeries(leftVisible, leftNames, visibleLegendNames.length, !!left.view).map((s) => ({
    ...s,
    xAxisIndex: 0,
    yAxisIndex: 0,
  }));
  const rightPrint = buildEcPrintSeries(rightVisible, rightNames, visibleLegendNames.length, !!right.view).map((s) => ({
    ...s,
    xAxisIndex: 1,
    yAxisIndex: 1,
  }));

  const leftX = {
    ...ecAxisOptions(left.x, left.view?.x[0] ?? left.x.min, left.view?.x[1] ?? left.x.max, !left.view, family),
    gridIndex: 0,
  };
  const rightX = {
    ...ecAxisOptions(right.x, right.view?.x[0] ?? right.x.min, right.view?.x[1] ?? right.x.max, !right.view, family),
    gridIndex: 1,
  };
  const leftY = {
    ...ecAxisOptions(left.y, left.view?.y[0] ?? left.y.min, left.view?.y[1] ?? left.y.max, false, family),
    gridIndex: 0,
  };
  const rightY = {
    ...ecAxisOptions(right.y, right.view?.y[0] ?? right.y.min, right.view?.y[1] ?? right.y.max, false, family),
    gridIndex: 1,
  };

  const panelTagStyle = {
    fill: INK,
    fontFamily: family,
    fontSize: pt(9),
    fontWeight: "bold" as const,
    textAlign: "right" as const,
    textVerticalAlign: "top" as const,
  };
  const option: echarts.EChartsOption = {
    animation: false,
    backgroundColor: "#ffffff",
    textStyle: { fontFamily: family },
    grid: grids,
    title: page.title,
    legend: band.legend,
    xAxis: [leftX, rightX],
    yAxis: [leftY, rightY],
    series: [...leftPrint, ...rightPrint],
    graphic: [
      {
        type: "text",
        silent: true,
        z: 100,
        x: leftInset + panelW - pt(6),
        y: plotTop + pt(6),
        style: { text: left.label, ...panelTagStyle },
      },
      {
        type: "text",
        silent: true,
        z: 100,
        x: rightLeft + panelW - pt(6),
        y: plotTop + pt(6),
        style: { text: right.label, ...panelTagStyle },
      },
    ],
  };

  return { option, width, height, widthMm, heightMm };
}


/** Bode 和热图按工作区布局导出，在副本上统一轴标题的文案、字号和间距。 */
export function ecSnapshotOption(snapshot: ReturnType<echarts.ECharts["getOption"]>): echarts.EChartsOption {
  // getOption 的类型只有组件基类，但这里的快照来自两种已知的 ECharts 图。
  const option = snapshot as echarts.EChartsOption;
  function styleAxis<T extends echarts.XAXisComponentOption | echarts.YAXisComponentOption>(axis: T): T {
    return {
      ...axis,
      ...EC_AXIS_TITLE_LAYOUT,
      name: axis.name == null ? undefined : ecPublicationAxis(axis.name),
      nameTextStyle: { ...axis.nameTextStyle, ...AXIS_TITLE_STYLE, textMargin: EC_AXIS_TITLE_MARGIN },
      axisLabel: { ...axis.axisLabel, fontWeight: "bold" },
    };
  }
  const { xAxis, yAxis, visualMap } = option;
  return {
    ...option,
    xAxis: Array.isArray(xAxis) ? xAxis.map(styleAxis) : xAxis && styleAxis(xAxis),
    yAxis: Array.isArray(yAxis) ? yAxis.map(styleAxis) : yAxis && styleAxis(yAxis),
    visualMap: visualMap && (Array.isArray(visualMap) ? visualMap : [visualMap]).map((scale) => ({
      ...scale, textStyle: { ...scale.textStyle, fontWeight: "bold" },
    })),
  };
}

type LegendEdit = NonNullable<FigureLayout["legend"]>;
const bounded = (value: number, low: number, high: number) => Math.min(Math.max(low, value), Math.max(low, high));

// ECharts exposes the scene graph but not a public component-view getter. Its root
// component tag is used only here; labels themselves are addressed by data ID, never
// by matching SVG strings (identical hkl names and cropped peaks are both possible).
function componentGroup(chart: echarts.ECharts, mainType: string) {
  return chart.getZr().storage.getRoots().find((root) => {
    const info = (root as { __ecComponentInfo?: { mainType: string; index: number } }).__ecComponentInfo;
    return info?.mainType === mainType && info.index === 0;
  });
}

function legendGeometry(chart: echarts.ECharts, edit?: LegendEdit, canWrap = false) {
  const group = componentGroup(chart, "legend");
  if (!(group instanceof echarts.graphic.Group)) return;
  // The native legend's background rect includes padding and, for scroll legends,
  // measures the visible viewport rather than offscreen (clipped) items.
  const bg = group.childrenRef().find(el => el instanceof echarts.graphic.Rect);
  if (!bg) return;
  const rect = bg.getBoundingRect();
  if (!(rect.width > 0 && rect.height > 0)) return;
  const scale = Math.min(edit?.scale ?? 1, chart.getWidth() / rect.width, chart.getHeight() / rect.height);
  const width = Math.min(chart.getWidth(), Math.max(rect.width * scale, canWrap ? edit?.width ?? 0 : 0));
  const height = rect.height * scale;
  const x = bounded(edit?.x ?? group.x + rect.x, 0, chart.getWidth() - width);
  const y = bounded(edit?.y ?? group.y + rect.y, 0, chart.getHeight() - height);
  return { group, rect, x, y, width, height, scale };
}

/** Reflow before scaling the whole group so icons, font, padding and line weights
 * remain proportional. Let long individual names truncate; do not truncate all
 * short entries to a common width (that would force one entry per row). */
function wrappingLegend(legend: echarts.LegendComponentOption, edit: LegendEdit, canvasWidth: number) {
  if (legend.orient === "vertical" || edit.width == null) return legend;
  const width = bounded(edit.width, 1, canvasWidth) / edit.scale;
  const padding = legend.padding ?? 5;
  const horizontalPadding = Array.isArray(padding) ? (padding[1] ?? 0) + (padding[3] ?? padding[1] ?? 0) : 2 * padding;
  const contentWidth = Math.max(1, width - horizontalPadding);
  const labelWidth = Math.max(1, contentWidth - (legend.itemWidth ?? 25) - 7);
  const text = new echarts.graphic.Text();
  const data = legend.data?.map(item => {
    const name = typeof item === "string" ? item : item.name ?? "";
    const entry = typeof item === "string" ? { name } : item;
    const style = { ...legend.textStyle, ...entry.textStyle };
    const formatted = typeof legend.formatter === "function" ? legend.formatter(name) :
      legend.formatter?.replace("{name}", name) ?? name;
    text.setStyle({ text: formatted, font: `${style.fontWeight ?? "normal"} ${style.fontSize ?? 12}px ${style.fontFamily ?? "sans-serif"}` });
    return { ...entry, textStyle: { ...entry.textStyle, width: text.getBoundingRect().width > labelWidth ? labelWidth : undefined, overflow: "truncate" as const } };
  });
  return { ...legend, type: "plain" as const, left: 0, right: undefined, width: contentWidth, data };
}

function legendEntryName(item: NonNullable<echarts.LegendComponentOption["data"]>[number]): string {
  return typeof item === "string" ? item : item.name ?? "";
}

function legendEntryLabel(legend: echarts.LegendComponentOption, name: string): string {
  return typeof legend.formatter === "function"
    ? legend.formatter(name)
    : legend.formatter?.replace("{name}", name) ?? name;
}

function collectLegendItems(legend: echarts.LegendComponentOption | undefined): FigureLegendItem[] {
  if (!legend || legend.show === false) return [];
  return (legend.data ?? []).map((item) => {
    const id = legendEntryName(item);
    return { id, label: legendEntryLabel(legend, id) };
  });
}

function applyHorizontalTop(
  chart: echarts.ECharts,
  option: echarts.EChartsOption,
  grids: echarts.GridComponentOption[],
  top: number,
) {
  const firstGrid = grids[0];
  if (typeof firstGrid.top === "number" && Math.abs(top - firstGrid.top) <= 0.1) return;
  if (grids.length === 2) {
    const isSideBySide = grids[0].top === grids[1].top;
    chart.setOption({
      grid: isSideBySide ? [{ top }, { top }] : bodeGridRects(top, chart.getHeight()),
    });
    return;
  }
  const patch: echarts.EChartsOption = { grid: { top } };
  const xa = Array.isArray(option.xAxis) ? option.xAxis[0] : option.xAxis;
  const ya = Array.isArray(option.yAxis) ? option.yAxis[0] : option.yAxis;
  if (firstGrid.outerBoundsMode === "none" && typeof xa?.min === "number" && typeof xa.max === "number" &&
      typeof ya?.min === "number" && typeof ya.max === "number") {
    // Nyquist: keep both original domains visible AND one Ω per equal length.
    const w = chart.getWidth() - Number(firstGrid.left) - Number(firstGrid.right);
    const h = chart.getHeight() - top - Number(firstGrid.bottom);
    const units = Math.max((xa.max - xa.min) / w, (ya.max - ya.min) / h);
    patch.xAxis = { max: xa.min + units * w };
    patch.yAxis = { max: ya.min + units * h };
  }
  chart.setOption(patch);
}

function setFigureOption(chart: echarts.ECharts, option: echarts.EChartsOption, layout: FigureLayout): {
  legendVisible: boolean;
  allLegendItems: FigureLegendItem[];
} {
  const grids = Array.isArray(option.grid) ? option.grid : option.grid ? [option.grid] : [];
  const grid = grids[0];
  const rawLegend = Array.isArray(option.legend) ? option.legend[0] : option.legend;
  const allLegendItems = collectLegendItems(rawLegend);
  const excluded = new Set(layout.legendExcluded ?? []);
  const customLabels = layout.legendLabels;
  const hasCustomLabels =
    !!customLabels && Object.values(customLabels).some((value) => typeof value === "string" && value.trim() !== "");
  const formatLegendName = (name: string) => {
    const edited = customLabels?.[name];
    if (edited !== undefined && edited.trim() !== "") return edited;
    return rawLegend ? legendEntryLabel(rawLegend, name) : name;
  };
  let filteredData = rawLegend?.data?.filter((item) => !excluded.has(legendEntryName(item)));
  if (rawLegend?.orient === "horizontal" && hasCustomLabels && filteredData) {
    const available = typeof rawLegend.width === "number" ? rawLegend.width : chart.getWidth() - 2 * PAGE_MARGIN;
    const symbolWidth = Number(rawLegend.itemWidth ?? pt(10)) + 5;
    const labelLimit = Math.max(1, available - symbolWidth);
    const style = rawLegend.textStyle;
    const measure = new echarts.graphic.Text({
      style: {
        text: "",
        font: `${style?.fontWeight ?? "bold"} ${style?.fontSize ?? pt(7)}px ${style?.fontFamily ?? "sans-serif"}`,
      },
    });
    filteredData = filteredData.map((item) => {
      const name = legendEntryName(item);
      measure.setStyle({ text: formatLegendName(name) });
      const exceeds = measure.getBoundingRect().width > labelLimit;
      if (typeof item === "string") {
        return exceeds ? { name, textStyle: { width: labelLimit, overflow: "truncate" as const } } : name;
      }
      const { width: _w, overflow: _o, ...restTextStyle } = item.textStyle ?? {};
      return {
        ...item,
        textStyle: exceeds ? { ...restTextStyle, width: labelLimit, overflow: "truncate" as const } : restTextStyle,
      };
    });
  }
  const legendVisible = !!rawLegend && rawLegend.show !== false && !layout.legendHidden && (filteredData?.length ?? 0) > 0;
  let legend: echarts.LegendComponentOption | undefined = rawLegend
    ? {
        ...rawLegend,
        ...(filteredData ? { data: filteredData } : {}),
        ...(hasCustomLabels ? { formatter: formatLegendName } : {}),
        show: legendVisible,
      }
    : undefined;
  const edit = layout.legend;
  if (legend && legendVisible && edit && edit.width != null) {
    legend = wrappingLegend(legend, edit, chart.getWidth());
  }
  if (legend) {
    option = { ...option, legend: Array.isArray(option.legend) ? [legend, ...option.legend.slice(1)] : legend };
  }
  if (grid?.z !== FRAME_LAYER) {
    // 热图等快照沿用界面布局；没有出版图外框，不能套用图内图例规则。
    chart.setOption(option);
    return { legendVisible, allLegendItems };
  }
  // Only XRD's in-frame legend needs corner placement. The horizontal EC legend
  // already has its own band above the frame in both canvas and SVG renderers.
  const inFrame = legend && legendVisible && legend.orient !== "horizontal";
  chart.setOption(inFrame ? { ...option, legend: { ...legend, show: false } } : option);
  if (rawLegend?.orient === "horizontal" && typeof rawLegend.top === "number" && typeof grid.top === "number") {
    if (!legendVisible) {
      applyHorizontalTop(chart, option, grids, rawLegend.top);
    } else if (edit || excluded.size > 0 || hasCustomLabels) {
      const box = legendGeometry(chart, edit, true);
      if (box) {
        // Once the top-left crosses the *original* frame, return the legend band to
        // the graph. Never test against the resized frame (would oscillate on drag).
        const top = edit && box.y >= grid.top
          ? rawLegend.top
          : bounded(box.y + box.height + pt(5), rawLegend.top, Math.max(grid.top, chart.getHeight() * 0.55));
        applyHorizontalTop(chart, option, grids, top);
      }
    }
  }
  const displayList = () => chart.getZr().storage.getDisplayList(true);
  const frames = displayList().filter((el): el is echarts.graphic.Rect =>
    el.z === FRAME_LAYER && el instanceof echarts.graphic.Rect);
  const frame = frames[0];
  if (!frame) {
    if (legend && legendVisible) chart.setOption({ legend });
    return { legendVisible, allLegendItems };
  }
  if (grids.length > 1 && frames.length >= grids.length) {
    const sideBySide = frames.length >= 2 && Math.abs(frames[0].shape.y - frames[1].shape.y) < 1;
    if (sideBySide) {
      return { legendVisible, allLegendItems };
    }
    const maxLeft = Math.max(...frames.map((item) => item.shape.x));
    const maxRight = Math.max(...frames.map((item) => chart.getWidth() - item.shape.x - item.shape.width));
    const sideInset = Math.min(Math.max(maxLeft, maxRight), chart.getWidth() / 3);
    if (Math.abs(maxLeft - maxRight) > 0.5 || frames.some((item) => Math.abs(item.shape.x - sideInset) > 0.5)) {
      chart.setOption({
        grid: frames.map((item) => ({
          left: sideInset,
          right: sideInset,
          top: item.shape.y,
          bottom: chart.getHeight() - item.shape.y - item.shape.height,
          outerBoundsMode: "none",
        })),
      });
    }
    return { legendVisible, allLegendItems };
  }
  let { x, width } = frame.shape;
  const { y, height } = frame.shape;
  // 首遍量出轴名和刻度所需空间。第二遍以较大的一侧为基准左右等分，
  // 避免单纵轴、两侧数字宽度不同等情况把图框挤向一边。
  const rightInset = chart.getWidth() - x - width;
  const sideInset = Math.min(Math.max(x, rightInset), chart.getWidth() / 3);
  if (grid.outerBoundsMode !== "none" && Math.abs(x - rightInset) > 0.5) {
    x = sideInset;
    width = chart.getWidth() - 2 * sideInset;
    chart.setOption({ grid: {
      left: sideInset, right: sideInset, top: y, bottom: chart.getHeight() - y - height,
      outerBoundsMode: "none",
    } });
  }
  if (!inFrame || !legend) return { legendVisible, allLegendItems };
  const display = displayList();
  const inset = pt(5);
  const itemWidth = legend.itemWidth ?? 0;
  const itemHeight = legend.itemHeight ?? 0;
  const itemGap = legend.itemGap ?? 0;
  const names = legend.data ?? [];
  const font = `${legend.textStyle?.fontWeight ?? "normal"} ${legend.textStyle?.fontSize}px ${legend.textStyle?.fontFamily}`;
  const label = new echarts.graphic.Text({ style: { font, text: "" } });
  let textWidth = 0;
  let textHeight = 0;
  for (const item of names) {
    const name = typeof item === "string" ? item : item.name ?? "";
    label.setStyle({ text: typeof legend.formatter === "function" ? legend.formatter(name) : name });
    const rect = label.getBoundingRect();
    textWidth = Math.max(textWidth, rect.width);
    textHeight = Math.max(textHeight, rect.height);
  }
  // 给加粗的英文量名（如 Coulombic Efficiency）留足空间；5px 是图标与文字的内置间距。
  const textLimit = Math.max(1, width * 0.62 - itemWidth - 5);
  const legendWidth = Math.min(textWidth + 2, textLimit) + itemWidth + 5;
  const legendHeight = names.length * Math.max(itemHeight, textHeight) + (names.length - 1) * itemGap;
  const left = x + inset;
  const right = Math.max(left, x + width - inset - legendWidth);
  const top = y + inset;
  const bottom = Math.max(top, y + height - inset - legendHeight);
  const corners = [[right, top], [left, top], [right, bottom], [left, bottom]].map(([cx, cy]) => ({
    x: cx,
    y: cy,
    score: 0,
    bounds: new echarts.graphic.BoundingRect(cx - 2, cy - 2, legendWidth + 4, legendHeight + 4),
  }));
  // XRD 峰标位于峰顶上方，单看曲线本身会漏掉与图例的重叠。
  for (const element of display) {
    if (element.type !== "tspan") continue;
    const bounds = element.getBoundingRect().clone();
    if (element.transform) bounds.applyTransform(element.transform);
    for (const corner of corners) {
      if (corner.bounds.intersect(bounds)) corner.score += 1;
    }
  }
  // 用各系列自己的坐标轴投影到像素，双纵轴、对数轴和反向视图均可参与避让。
  const series = Array.isArray(option.series) ? option.series : [];
  series.forEach((item, seriesIndex) => {
    if ((item.type !== "line" && item.type !== "scatter") || !item.data) return;
    const step = Math.max(1, Math.ceil(item.data.length / 800));
    let previous: number[] | undefined;
    for (let index = 0; index < item.data.length; index += step) {
      const datum = item.data[index];
      if (!Array.isArray(datum) || typeof datum[0] !== "number" || typeof datum[1] !== "number") {
        previous = undefined;
        continue;
      }
      const point = chart.convertToPixel({ seriesIndex }, [datum[0], datum[1]]);
      if (!point.every(Number.isFinite)) {
        previous = undefined;
        continue;
      }
      const [px, py] = point;
      const [ax, ay] = previous ?? point;
      for (const corner of corners) {
        const rect = corner.bounds;
        if (Math.max(ax, px) >= rect.x && Math.min(ax, px) <= rect.x + rect.width &&
            Math.max(ay, py) >= rect.y && Math.min(ay, py) <= rect.y + rect.height) {
          corner.score += 1;
        }
      }
      previous = item.type === "line" ? point : undefined;
    }
  });
  const position = corners.reduce((best, corner) => corner.score < best.score ? corner : best);
  const yAxis = Array.isArray(option.yAxis) ? option.yAxis[0] : option.yAxis;
  const intensityMax = yAxis?.id === XRD_INTENSITY_AXIS && typeof yAxis.max === "number" ? yAxis.max : 0;
  const needsHeadroom = position.score > 0 && intensityMax > 0;
  // 强度是任意单位，只在四角都放不下时留出图内空白，并给两层峰标留余量。
  const dataHeight = Math.max(height * 0.3, height - legendHeight - inset - pt(19));
  chart.setOption({
    ...(needsHeadroom && { yAxis: { id: XRD_INTENSITY_AXIS, max: intensityMax * height / dataHeight } }),
    legend: {
      ...legend,
      show: true,
      left: needsHeadroom ? right : position.x,
      top: needsHeadroom ? top : position.y,
      textStyle: textWidth > textLimit
        ? { ...legend.textStyle, width: textLimit, overflow: "truncate" }
        : legend.textStyle,
    },
  });
  return { legendVisible, allLegendItems };
}

function applyLayout(chart: echarts.ECharts, option: echarts.EChartsOption, layout: FigureLayout): {
  targets: FigureTarget[];
  legendItems: FigureLegendItem[];
} {
  const { legendVisible, allLegendItems } = setFigureOption(chart, option, layout);
  const targets: FigureTarget[] = [];
  const legend = Array.isArray(option.legend) ? option.legend[0] : option.legend;
  if (legend && legendVisible) {
    const canWrap = legend.orient !== "vertical";
    const box = legendGeometry(chart, layout.legend, canWrap);
    if (box) {
      const { group, rect, x, y, width, height, scale } = box;
      group.attr({ scaleX: scale, scaleY: scale, x: x - scale * rect.x, y: y - scale * rect.y });
      const labels: string[] = [];
      group.traverse(el => { if (el instanceof echarts.graphic.Text && el.style.text) labels.push(String(el.style.text)); });
      targets.push({ id: "legend", text: labels.join(", "), x, y, width, height, canWrap });
    }
  }
  const axis = Array.isArray(option.yAxis) ? option.yAxis[0] : option.yAxis;
  const markers = axis?.id === XRD_INTENSITY_AXIS && componentGroup(chart, "markPoint");
  if (!(markers instanceof echarts.graphic.Group)) return { targets, legendItems: allLegendItems };
  // Materialize zrender's attached text transforms: a label's style.x/y are local
  // (often both zero). Its own measured bounds + world transform give the same
  // hit box in SVG SSR, WebView and the hi-DPI canvas export.
  chart.getZr().storage.getDisplayList(true);
  markers.traverse(host => {
    const label = host.getTextContent();
    if (!label || label.ignore || !label.style.text) return;
    const { dataIndex, dataModel } = echarts.helper.getECData(host);
    if (dataIndex == null || !dataModel) return;
    const data = dataModel.getData();
    const id = data.getName(dataIndex);
    const anchor = data.getItemLayout(dataIndex) as [number, number];
    if (!anchor || !anchor.every(Number.isFinite)) return;
    const rect = label.getBoundingRect().clone();
    if (label.transform) rect.applyTransform(label.transform);
    const position = layout.peaks?.[id];
    const x = bounded(position?.x ?? rect.x, 0, chart.getWidth() - rect.width);
    const y = bounded(position?.y ?? rect.y, 0, chart.getHeight() - rect.height);
    if (x !== rect.x || y !== rect.y) {
      const offset = host.textConfig?.offset ?? [0, 0];
      host.setTextConfig({ offset: [offset[0] + x - rect.x, offset[1] + y - rect.y] });
    }
    if (position) {
      // Join the nearest edge, not the text centre; a leader never crosses its label.
      const x2 = bounded(anchor[0], x, x + rect.width);
      const y2 = bounded(anchor[1], y, y + rect.height);
      if (Math.hypot(x2 - anchor[0], y2 - anchor[1]) > 1) chart.getZr().add(new echarts.graphic.Line({
        shape: { x1: anchor[0], y1: anchor[1], x2, y2 },
        style: { stroke: INK, lineWidth: pt(0.5) }, z: 4, silent: true,
      }));
    }
    targets.push({ id, text: String(label.style.text), x, y, width: rect.width, height: rect.height });
  });
  return { targets, legendItems: allLegendItems };
}

function renderSvg(option: echarts.EChartsOption, width: number, height: number, layout: FigureLayout) {
  const chart = echarts.init(null, undefined, {
    renderer: "svg",
    ssr: true,
    width,
    height,
  });
  try {
    const { targets, legendItems } = applyLayout(chart, option, layout);
    return { svg: chart.renderToSVGString(), targets, legendItems };
  } finally {
    chart.dispose();
  }
}

export function renderEditablePreview(figure: BuiltFigure, layout: FigureLayout): {
  svg: string;
  targets: FigureTarget[];
  legendItems: FigureLegendItem[];
} {
  return renderSvg(figure.option, figure.width, figure.height, layout);
}

/** 矢量预览/导出:离屏 SVG 渲染器,不依赖 DOM。 */
export function renderFigureSvg(option: echarts.EChartsOption, width: number, height: number): string {
  return renderSvg(option, width, height, {}).svg;
}

/** 位图导出:按 600 dpi 输出(96 dpi 画布 × 6.25)。 */
export function renderFigurePng(
  option: echarts.EChartsOption, width: number, height: number, pixelRatio = 600 / 96, layout: FigureLayout = {},
): string {
  const host = document.createElement("div");
  host.style.cssText = `position:fixed;left:-100000px;top:0;width:${width}px;height:${height}px;`;
  document.body.appendChild(host);
  const chart = echarts.init(host, undefined, { renderer: "canvas", width, height });
  try {
    applyLayout(chart, option, layout);
    return chart.getDataURL({
      type: "png",
      pixelRatio,
      backgroundColor: typeof option.backgroundColor === "string" ? option.backgroundColor : "#ffffff",
    });
  } finally {
    chart.dispose();
    host.remove();
  }
}

/** 把 SVG 的像素宽高换成毫米(期刊按物理尺寸排版),保留 viewBox 缩放。 */
export function withPhysicalSize(
  svg: string,
  widthMm: number,
  heightMm: number,
  widthPx: number,
  heightPx: number,
): string {
  return svg.replace(/<svg([^>]*)>/, (_match, attrs: string) => {
    const cleaned = attrs
      .replace(/\swidth="[^"]*"/, "")
      .replace(/\sheight="[^"]*"/, "")
      .replace(/\sviewBox="[^"]*"/, "");
    return `<svg${cleaned} width="${widthMm}mm" height="${heightMm}mm" viewBox="0 0 ${widthPx} ${heightPx}">`;
  });
}
