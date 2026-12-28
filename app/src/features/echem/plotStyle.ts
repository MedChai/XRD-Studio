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

export interface EcPlotStyle {
  categoricalPalette: CategoricalPaletteId;
  sequentialPalette: SequentialPaletteId;
  lineWidth: number;
  symbolSize: number;
  chargeDischargeStyle: ChargeDischargeLineStyle;
  legendPosition: PlotLegendPosition;
  mergeCycleLegend: boolean;
  language: PlotLanguage;
  dqdvUnitStyle: DqdvUnitStyle;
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

export const LINE_WIDTH_OPTIONS = [1.0, 1.5, 2.0, 2.5] as const;
export const SYMBOL_SIZE_OPTIONS = [3, 5, 7] as const;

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
  return {
    xRange: x.range,
    y1Range: y1.range,
    y2Range: y2.range,
    xInterval: parsePositiveInterval(style.xInterval),
    y1Interval: parsePositiveInterval(style.y1Interval),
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
