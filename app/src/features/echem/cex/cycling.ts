import type { CexCyclingMetric, CexDocument } from "./model";

/** 聚焦单颗只影响绘图，绝不回写工作集。多选始终以已打开且有循环记录的白名单为准。 */
export function cyclingSources(docs: CexDocument[], checked: ReadonlySet<string>, focus: string | null, clearedFor: string | null) {
  const selected = docs.filter((d) => d.counts.cycles > 0 && checked.has(d.id));
  if (selected.length >= 2) return selected;
  if (!selected.length && clearedFor === focus) return [];
  const current = docs.find((d) => d.id === focus && d.counts.cycles > 0);
  return current ? [current] : selected;
}

export const DEFAULT_CYCLING = {
  metric: "specificDischarge",
  mode: "scatter",
  showEfficiency: true,
  showRetention: false,
} as const;

/** 混合质量时整组切到同一量纲，避免把 mAh 与 mAh/g 画在同一根轴上。 */
export function cyclingOptions(
  sources: CexDocument[], requested: CexCyclingMetric, charge: boolean | undefined,
  efficiency: boolean, retention: boolean,
) {
  const missing = sources.find((d) => d.massMg == null || d.massMg <= 0);
  let metric = requested;
  if (missing && metric === "specificDischarge") metric = "discharge";
  if (missing && metric === "specificCharge") metric = "charge";
  const capacity = metric !== "retention" && metric !== "efficiency";
  const pair = metric === "specificDischarge" || metric === "discharge";
  return {
    metric, missing, capacity, pair,
    showCharge: pair && (charge ?? sources.length === 1),
    showEfficiency: capacity && efficiency,
    showRetention: capacity && retention,
  };
}
