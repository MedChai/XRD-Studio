/** 电化学科研作图色板（三图共用：dQ/dV、循环对比、比容量–电压）。
 *
 *  分类色板用于多样品对比，顺序渐变色板用于单电池跳圈演化。
 *  这里定义的是 ECharts 数据曲线的科学色值序列（供屏幕交互图与白底出版图共享），
 *  界面容器与文本配色仍统一走 CSS Token。
 */

export type CategoricalPaletteId = "npg" | "okabe" | "default" | "mono";
export type SequentialPaletteId = "oceanAmber" | "viridis" | "ocean" | "grayscale";
export type PlotLineType = "solid" | "dashed" | "dotted";
export type PlotSymbol = "circle" | "diamond" | "triangle" | "rect";

export interface CategoricalPaletteDef {
  id: CategoricalPaletteId;
  colors: readonly string[];
  monochrome?: boolean;
}

export interface SequentialPaletteDef {
  id: SequentialPaletteId;
  stops: readonly [number, number, number][];
}

export const CATEGORICAL_PALETTES: readonly CategoricalPaletteDef[] = [
  {
    id: "npg",
    colors: [
      "#E64B35", "#4DBBD5", "#00A087", "#3C5488", "#F39B7F",
      "#8491B4", "#91D1C2", "#DC0000", "#7E6148", "#B09C85",
    ],
  },
  {
    id: "okabe",
    colors: [
      "#0072B2", "#D55E00", "#009E73", "#CC79A7", "#E69F00", "#56B4E9", "#000000",
    ],
  },
  {
    id: "default",
    colors: [
      "#e8833a", "#3aa76d", "#a855c7", "#c74b6a", "#4a90d9", "#8a8f3a",
    ],
  },
  {
    id: "mono",
    colors: ["#111111", "#333333", "#555555", "#222222", "#444444", "#666666"],
    monochrome: true,
  },
];

export const SEQUENTIAL_PALETTES: readonly SequentialPaletteDef[] = [
  {
    id: "oceanAmber",
    stops: [
      [29, 78, 216],   // 深海蓝
      [13, 148, 136],  // 青绿
      [217, 119, 6],   // 琥珀
      [220, 38, 38],   // 砖红
    ],
  },
  {
    id: "viridis",
    stops: [
      [68, 1, 84],
      [59, 82, 139],
      [33, 145, 140],
      [94, 201, 98],
      [202, 178, 16],
    ],
  },
  {
    id: "ocean",
    stops: [
      [11, 37, 69],
      [19, 64, 116],
      [29, 111, 165],
      [88, 164, 176],
      [141, 169, 196],
    ],
  },
  {
    id: "grayscale",
    stops: [
      [17, 24, 39],
      [75, 85, 99],
      [156, 163, 175],
    ],
  },
];

const MONO_LINE_TYPES: readonly PlotLineType[] = ["solid", "dashed", "dotted"];
const MONO_SYMBOLS: readonly PlotSymbol[] = ["circle", "rect", "triangle", "diamond"];

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    "#" +
    clamp(r).toString(16).padStart(2, "0") +
    clamp(g).toString(16).padStart(2, "0") +
    clamp(b).toString(16).padStart(2, "0")
  );
}

export function getCategoricalPalette(id: CategoricalPaletteId): CategoricalPaletteDef {
  return CATEGORICAL_PALETTES.find((item) => item.id === id) ?? CATEGORICAL_PALETTES[0];
}

export function getSequentialPalette(id: SequentialPaletteId): SequentialPaletteDef {
  return SEQUENTIAL_PALETTES.find((item) => item.id === id) ?? SEQUENTIAL_PALETTES[0];
}

export function sampleCategoricalStyle(
  paletteId: CategoricalPaletteId,
  index: number,
): { color: string; lineType: PlotLineType; symbol: PlotSymbol } {
  const palette = getCategoricalPalette(paletteId);
  const safeIdx = Math.max(0, Math.floor(index));
  const color = palette.colors[safeIdx % palette.colors.length];
  if (palette.monochrome) {
    return {
      color,
      lineType: MONO_LINE_TYPES[safeIdx % MONO_LINE_TYPES.length],
      symbol: MONO_SYMBOLS[safeIdx % MONO_SYMBOLS.length],
    };
  }
  return {
    color,
    lineType: "solid",
    symbol: MONO_SYMBOLS[safeIdx % MONO_SYMBOLS.length],
  };
}

/** 连续科研渐变色阶映射：始终按顺序渐变插值，单圈取首色，多圈平滑过渡。 */
export function sampleSequentialColor(
  paletteId: SequentialPaletteId,
  index: number,
  total: number,
): string {
  const { stops } = getSequentialPalette(paletteId);
  if (stops.length === 0) return "#1d4ed8";
  if (total <= 1 || stops.length === 1) {
    const [r, g, b] = stops[0];
    return rgbToHex(r, g, b);
  }
  const t = Math.max(0, Math.min(1, index / (total - 1)));
  const scaled = t * (stops.length - 1);
  const lo = Math.min(stops.length - 2, Math.floor(scaled));
  const frac = scaled - lo;
  const a = stops[lo];
  const b = stops[lo + 1];
  return rgbToHex(
    a[0] + (b[0] - a[0]) * frac,
    a[1] + (b[1] - a[1]) * frac,
    a[2] + (b[2] - a[2]) * frac,
  );
}

/** 生成色板预览色带（4–6 个代表色点，供样式浮层展示）。 */
export function palettePreviewSwatches(
  kind: "categorical" | "sequential",
  id: CategoricalPaletteId | SequentialPaletteId,
): string[] {
  if (kind === "categorical") {
    const pal = getCategoricalPalette(id as CategoricalPaletteId);
    return pal.colors.slice(0, 5);
  }
  return Array.from({ length: 5 }, (_, i) =>
    sampleSequentialColor(id as SequentialPaletteId, i, 5),
  );
}
