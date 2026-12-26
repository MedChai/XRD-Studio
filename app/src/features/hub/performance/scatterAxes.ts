import { t } from "../../../i18n";
import type { CexOverviewSummary } from "../../echem/overview/model";
import type { HubEcSummarySnapshot } from "../../../types/hub";

const ds = t.archivePerformance.dualScatter;
export type ArchiveMetricKey = {
  [K in keyof CexOverviewSummary]-?: NonNullable<CexOverviewSummary[K]> extends number ? K : never;
}[keyof CexOverviewSummary];

const metrics = ds.axes satisfies Record<ArchiveMetricKey, readonly [string, string, string]>;
export const METRIC_KEYS = Object.keys(metrics) as ArchiveMetricKey[];
export type ArchiveMetrics = Record<ArchiveMetricKey, number | null>;
export type ScatterSide = "left" | "right";
export interface ScatterAxes {
  xKey: ArchiveMetricKey;
  yKey: ArchiveMetricKey;
}

function preset(id: string, xKey: ArchiveMetricKey, yKey: ArchiveMetricKey) {
  return { id, xKey, yKey };
}
export const LEFT_SCATTER_PRESETS = [
  preset("left_first_ice", "firstSqDischarge", "ice"),
  preset("left_charge_discharge", "firstSqCharge", "firstSqDischarge"),
  preset("left_mass_first", "massMg", "firstSqDischarge"),
];
export const RIGHT_SCATTER_PRESETS = [
  preset("right_base_ret", "baseSqDischarge", "retention"),
  preset("right_cycles_ret", "endCycle", "retention"),
  preset("right_end_ret", "endSqDischarge", "retention"),
  preset("right_base_vdecay", "baseSqDischarge", "voltageDecayMv"),
];
export const COMMON_PAIRS = [
  ...LEFT_SCATTER_PRESETS, ...RIGHT_SCATTER_PRESETS,
  preset("ice_ret", "ice", "retention"),
  preset("mass_ret", "massMg", "retention"),
  preset("cycles_end", "endCycle", "endSqDischarge"),
];

export function axisTitle(key: ArchiveMetricKey) {
  const [, name, unit] = metrics[key];
  return `${name} (${unit})`;
}
export function pairLabel({ xKey, yKey }: ScatterAxes) {
  return ds.pair(metrics[xKey][0], metrics[yKey][0]);
}
export function sameAxes(a: ScatterAxes, b: ScatterAxes) {
  return a.xKey === b.xKey && a.yKey === b.yKey;
}
export function swapAxes({ xKey, yKey }: ScatterAxes): ScatterAxes {
  return { xKey: yKey, yKey: xKey };
}
export function defaultAxes(side: ScatterSide): ScatterAxes {
  const { xKey, yKey } = side === "left" ? LEFT_SCATTER_PRESETS[0] : RIGHT_SCATTER_PRESETS[0];
  return { xKey, yKey };
}

const storageKey = (side: ScatterSide) => `xrd.archive.scatter.v1.${side}`;
export function loadAxes(side: ScatterSide): ScatterAxes {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey(side)) ?? "null");
    if (stored && METRIC_KEYS.includes(stored.xKey) && METRIC_KEYS.includes(stored.yKey)) {
      return { xKey: stored.xKey, yKey: stored.yKey };
    }
  } catch { /* Corrupt data or storage disabled. */ }
  return defaultAxes(side);
}
export function saveAxes(side: ScatterSide, { xKey, yKey }: ScatterAxes) {
  try {
    localStorage.setItem(storageKey(side), JSON.stringify({ xKey, yKey }));
  } catch { /* The current session can still use the axes. */ }
}

export function requiresMass(key: ArchiveMetricKey) {
  return key === "massMg" || metrics[key][2] === "mAh/g";
}

export function scatterMetrics(live: CexOverviewSummary | null, snapshot: HubEcSummarySnapshot): ArchiveMetrics {
  // An explicit null in a live result supersedes the older archive snapshot.
  const source: Partial<ArchiveMetrics> = live ?? snapshot;
  const hasMass = Number.isFinite(source.massMg) && (source.massMg ?? 0) > 0;
  const result = {} as ArchiveMetrics;
  for (const key of METRIC_KEYS) {
    const value = source[key];
    result[key] = typeof value === "number" && Number.isFinite(value) && (hasMass || !requiresMass(key)) ? value : null;
  }
  if (!live && snapshot.v === 1 && snapshot.endCycle === undefined) result.endCycle = result.totalCycles;
  return result;
}

export function readMetricValue(point: ArchiveMetrics, key: ArchiveMetricKey) {
  return Number.isFinite(point[key]) ? point[key] : null;
}
