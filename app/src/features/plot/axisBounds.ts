type Extent = { min: number; max: number };

export interface AxisRange {
  min?: number;
  max?: number;
}

type AxisBoundValue = number | ((extent: Extent) => number | undefined) | undefined;

export function parseAxisRange(
  minText: string,
  maxText: string,
  options?: { positiveOnly?: boolean; positiveMessage?: string },
): { range: AxisRange | undefined; invalid: string } {
  const minTrim = minText.trim();
  const maxTrim = maxText.trim();
  if (!minTrim && !maxTrim) return { range: undefined, invalid: "" };
  const minVal = minTrim ? Number(minTrim) : undefined;
  const maxVal = maxTrim ? Number(maxTrim) : undefined;
  if (
    (minVal !== undefined && !Number.isFinite(minVal))
    || (maxVal !== undefined && !Number.isFinite(maxVal))
  ) {
    return { range: undefined, invalid: "下轴范围需为有效数值" };
  }
  if (
    options?.positiveOnly
    && ((minVal !== undefined && minVal <= 0) || (maxVal !== undefined && maxVal <= 0))
  ) {
    return { range: undefined, invalid: options.positiveMessage ?? "下轴对数范围须大于 0" };
  }
  if (minVal !== undefined && maxVal !== undefined && maxVal <= minVal) {
    return { range: undefined, invalid: "下轴最小值应小于最大值" };
  }
  return { range: { min: minVal, max: maxVal }, invalid: "" };
}

export function resolveXBounds(
  base: { min: AxisBoundValue; max: AxisBoundValue },
  xRange?: AxisRange,
): { min: AxisBoundValue; max: AxisBoundValue } {
  if (!xRange || (xRange.min == null && xRange.max == null)) return base;
  const resolveBound = (bound: AxisBoundValue, extent: Extent) =>
    typeof bound === "function" ? bound(extent) : bound;

  const min: AxisBoundValue = xRange.min != null
    ? xRange.min
    : xRange.max != null
      ? (extent: Extent) => {
          const val = resolveBound(base.min, extent);
          if (val == null || !Number.isFinite(val)) return undefined;
          return val < xRange.max! ? val : xRange.max! - Math.max(Math.abs(xRange.max!) * 0.05, 1e-3);
        }
      : base.min;

  const max: AxisBoundValue = xRange.max != null
    ? xRange.max
    : xRange.min != null
      ? (extent: Extent) => {
          const val = resolveBound(base.max, extent);
          if (val == null || !Number.isFinite(val)) return undefined;
          return val > xRange.min! ? val : xRange.min! + Math.max(Math.abs(xRange.min!) * 0.05, 1e-3);
        }
      : base.max;

  return { min, max };
}

export function filterSeriesByXRange<T extends { data: [number, number | null][] }>(
  series: T[],
  xRange?: AxisRange,
): T[] {
  if (!xRange || (xRange.min == null && xRange.max == null)) return series;
  const loX = xRange.min ?? -Infinity;
  const hiX = xRange.max ?? Infinity;
  return series.map((item) => ({
    ...item,
    data: item.data.filter(([x]) => Number.isFinite(x) && x >= loX && x <= hiX),
  }));
}

export function visibleYBounds(
  series: { data: [number, number | null][]; yAxisIndex?: 0 | 1 }[],
  xRange: AxisRange | undefined,
  options?: { axisIndex?: 0 | 1; log?: boolean },
): Extent | null {
  if (!xRange || (xRange.min == null && xRange.max == null)) return null;
  const loX = xRange.min ?? -Infinity;
  const hiX = xRange.max ?? Infinity;
  const axisIndex = options?.axisIndex ?? 0;
  const log = !!options?.log;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const item of series) {
    if ((item.yAxisIndex ?? 0) !== axisIndex) continue;
    for (const [x, y] of item.data) {
      if (!Number.isFinite(x) || y == null || !Number.isFinite(y) || x < loX || x > hiX) continue;
      if (log && y <= 0) continue;
      yMin = Math.min(yMin, y);
      yMax = Math.max(yMax, y);
    }
  }
  if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) return null;
  if (log) {
    const minExp = Math.floor(Math.log10(yMin));
    const maxExp = Math.ceil(Math.log10(yMax));
    if (minExp === maxExp) return { min: 10 ** (minExp - 1), max: 10 ** (maxExp + 1) };
    return { min: 10 ** minExp, max: 10 ** maxExp };
  }
  const span = yMax - yMin;
  const pad = span > 0 ? span * 0.06 : Math.max(Math.abs(yMin) * 0.05, 1e-6);
  return { min: yMin - pad, max: yMax + pad };
}

/** 同一绘图区内分配纵向位置，不平移数据、不裁掉末圈异常点。按当前圈段
 *  的实际跨度反推左右轴界，使主轴数据占图高 5%–45%，副轴占 55%–95%。 */
export function dualBandBounds(series: { data: [number, number | null][]; yAxisIndex?: 0 | 1 }[]): [Extent, Extent] {
  const extents: [Extent, Extent] = [{ min: Infinity, max: -Infinity }, { min: Infinity, max: -Infinity }];
  for (const item of series) {
    const e = extents[item.yAxisIndex ?? 0];
    for (const [x, y] of item.data) {
      if (!Number.isFinite(x) || y == null || !Number.isFinite(y)) continue;
      e.min = Math.min(e.min, y);
      e.max = Math.max(e.max, y);
    }
  }
  function band({ min, max }: Extent, center: number) {
    if (!Number.isFinite(min)) return { min: 0, max: 1 };
    const span = max > min ? max - min : Math.max(Math.abs(min) * 0.05, 1e-6);
    const height = span / 0.4;
    const mid = min + (max - min) / 2;
    return { min: mid - center * height, max: mid + (1 - center) * height };
  }
  return [band(extents[0], 0.25), band(extents[1], 0.75)];
}

/** 横轴包含所有系列，包括只有一侧有读数的圈。 */
export function sharedXBounds(series: { data: [number, number | null][] }[], minInterval?: number) {
  let min = Infinity;
  let max = -Infinity;
  for (const item of series) {
    for (const [x] of item.data) {
      if (!Number.isFinite(x)) continue;
      min = Math.min(min, x);
      max = Math.max(max, x);
    }
  }
  const bounds = paddedValueBounds(minInterval);
  return { min: bounds.min({ min, max }), max: bounds.max({ min, max }) };
}

/** 固定带余量的横轴两端，避免 ECharts 为了对齐刻度扩展绘图区。 */
export function paddedValueBounds(minInterval = 0) {
  function padding({ min, max }: Extent) {
    const span = max - min;
    return span > 0
      ? Math.max(span * 0.025, minInterval / 2)
      : Math.max(Math.abs(min) * 0.025, minInterval / 2, 1e-9);
  }

  return {
    min: (extent: Extent) => Number.isFinite(extent.min) ? extent.min - padding(extent) : undefined,
    max: (extent: Extent) => Number.isFinite(extent.max) ? extent.max + padding(extent) : undefined,
  };
}
