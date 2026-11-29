type Extent = { min: number; max: number };

/** 两个绘图区共用全部系列的横轴范围，包括只有一侧有读数的圈。 */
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
