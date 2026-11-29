type Extent = { min: number; max: number };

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
