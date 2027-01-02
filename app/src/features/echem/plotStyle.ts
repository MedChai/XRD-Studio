/** 电化学作图统一样式模型（供 EcLineChart、EcPlotStylePopover 与 PublicationDialog 共享）。 */

import type { AxisRange } from "../plot/axisBounds";
import { parseAxisRange } from "../plot/axisBounds";
import type { CategoricalPaletteId, SequentialPaletteId } from "./cex/palettes";

export type PlotLanguage = "zh" | "en";
export type PlotLegendPosition = "top" | "insideTopRight" | "insideBottomLeft" | "hidden";
export type ChargeDischargeLineStyle = "solid" | "dischargeDashed";
export type DqdvUnitStyle = "slash" | "superscript";
export type ExportDpi = 300 | 600;

export interface EcMarkLine {
  x?: number;
  y?: number;
  label?: string;
  color?: string;
  dashed?: boolean;
}

export type EcPlotViewKey = "vq" | "dqdv" | "cycle" | "rate" | "gitt" | "time" | "steps" | "specificCycles" | "cycles" | "chi";

export const EC_PLOT_VIEW_KEYS: readonly EcPlotViewKey[] = [
  "vq", "dqdv", "cycle", "rate", "gitt", "time", "steps", "specificCycles", "cycles", "chi",
];

/** 按视图物理量纲独立存储的坐标轴范围、步长与参考线/纵轴对称开关，绝不跨视图污染。 */
export interface EcViewAxisStyle {
  xMin: string;
  xMax: string;
  y1Min: string;
  y1Max: string;
  y2Min: string;
  y2Max: string;
  xInterval: string;
  y1Interval: string;
  zeroLine: boolean;
  symmetricY: boolean;
}

export interface EcPlotStyle extends EcViewAxisStyle {
  categoricalPalette: CategoricalPaletteId;
  sequentialPalette: SequentialPaletteId;
  lineWidth: number;
  symbolSize: number;
  chargeDischargeStyle: ChargeDischargeLineStyle;
  legendPosition: PlotLegendPosition;
  mergeCycleLegend: boolean;
  language: PlotLanguage;
  dqdvUnitStyle: DqdvUnitStyle;
}

export function createDefaultViewAxisStyle(overrides?: Partial<EcViewAxisStyle>): EcViewAxisStyle {
  return {
    xMin: "",
    xMax: "",
    y1Min: "",
    y1Max: "",
    y2Min: "",
    y2Max: "",
    xInterval: "",
    y1Interval: "",
    zeroLine: false,
    symmetricY: false,
    ...overrides,
  };
}

export function extractViewAxisStyle(style: Pick<EcPlotStyle, keyof EcViewAxisStyle>): EcViewAxisStyle {
  return {
    xMin: style.xMin,
    xMax: style.xMax,
    y1Min: style.y1Min,
    y1Max: style.y1Max,
    y2Min: style.y2Min,
    y2Max: style.y2Max,
    xInterval: style.xInterval,
    y1Interval: style.y1Interval,
    zeroLine: style.zeroLine,
    symmetricY: style.symmetricY,
  };
}

export function stripViewAxisStyle(style: EcPlotStyle): EcPlotStyle {
  return {
    ...style,
    ...createDefaultViewAxisStyle(),
  };
}

export function mergeViewPlotStyle(globalStyle: EcPlotStyle, viewAxis: EcViewAxisStyle): EcPlotStyle {
  return {
    ...globalStyle,
    ...viewAxis,
  };
}

export const LINE_WIDTH_OPTIONS = [1.0, 1.5, 2.0, 2.5] as const;
export const SYMBOL_SIZE_OPTIONS = [3, 5, 7] as const;
export const MAX_AXIS_TICKS = 200;

/** 防止用户输入极小步长导致 ECharts 生成数千刻度线卡死主线程（硬上限 200 格）。 */
export function safeAxisInterval(
  interval: number | undefined,
  min: number | undefined,
  max: number | undefined,
): number | undefined {
  if (interval == null || !Number.isFinite(interval) || interval <= 0) return undefined;
  if (min != null && max != null && Number.isFinite(min) && Number.isFinite(max) && max > min) {
    if ((max - min) / interval > MAX_AXIS_TICKS) return undefined;
  }
  return interval;
}

export function createDefaultPlotStyle(overrides?: Partial<EcPlotStyle>): EcPlotStyle {
  return {
    categoricalPalette: "npg",
    sequentialPalette: "oceanAmber",
    lineWidth: 1.5,
    symbolSize: 5,
    chargeDischargeStyle: "solid",
    legendPosition: "top",
    mergeCycleLegend: true,
    language: "zh",
    dqdvUnitStyle: "slash",
    xMin: "",
    xMax: "",
    y1Min: "",
    y1Max: "",
    y2Min: "",
    y2Max: "",
    xInterval: "",
    y1Interval: "",
    zeroLine: false,
    symmetricY: false,
    ...overrides,
  };
}

export function parsePositiveInterval(text: string): number | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export function resolvePlotAxisRanges(style: EcPlotStyle): {
  xRange?: AxisRange;
  y1Range?: AxisRange;
  y2Range?: AxisRange;
  xInterval?: number;
  y1Interval?: number;
  errors: string[];
} {
  const errors: string[] = [];
  const x = parseAxisRange(style.xMin, style.xMax);
  const y1 = parseAxisRange(style.y1Min, style.y1Max);
  const y2 = parseAxisRange(style.y2Min, style.y2Max);
  if (x.invalid) errors.push(`X 轴：${x.invalid}`);
  if (y1.invalid) errors.push(`Y 轴：${y1.invalid}`);
  if (y2.invalid) errors.push(`右 Y 轴：${y2.invalid}`);
  const rawXInterval = parsePositiveInterval(style.xInterval);
  const rawY1Interval = parsePositiveInterval(style.y1Interval);
  const xInterval = safeAxisInterval(rawXInterval, x.range?.min, x.range?.max);
  const y1Interval = safeAxisInterval(rawY1Interval, y1.range?.min, y1.range?.max);
  if (rawXInterval != null && xInterval == null) {
    errors.push(`X 轴步长过小（刻度数超过 ${MAX_AXIS_TICKS}），已自动忽略以防卡顿`);
  }
  if (rawY1Interval != null && y1Interval == null) {
    errors.push(`Y 轴步长过小（刻度数超过 ${MAX_AXIS_TICKS}），已自动忽略以防卡顿`);
  }
  return {
    xRange: x.range,
    y1Range: y1.range,
    y2Range: y2.range,
    xInterval,
    y1Interval,
    errors,
  };
}

/** 交互图线宽 (px) 映射到出版图线宽 (pt)：1.0→0.75, 1.5→1.0, 2.0→1.35, 2.5→1.75。 */
export function lineWidthPxToPt(px: number | undefined): number {
  if (px == null || !Number.isFinite(px)) return 1.0;
  if (px <= 1.05) return 0.75;
  if (px <= 1.65) return 1.0;
  if (px <= 2.15) return 1.35;
  return 1.75;
}

/** 交互图散点大小 (px) 映射到出版图点径 (pt)。 */
export function symbolSizePxToPt(px: number | undefined): number {
  if (px == null || !Number.isFinite(px)) return 2.4;
  if (px <= 3.5) return 1.8;
  if (px <= 5.5) return 2.5;
  return 3.4;
}
