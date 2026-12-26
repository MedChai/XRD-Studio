import * as Popover from "@radix-ui/react-popover";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as echarts from "echarts";
import { ArrowLeftRight, ChevronDown, ChevronUp, Eye, EyeOff, RefreshCw, ScatterChart, X } from "lucide-react";
import { t } from "../../../i18n";
import type { HubEcLink } from "../../../types/hub";
import { chartInitOptions, chartResizeObserver, useChartTheme } from "../../plot/chartLifecycle";
import {
  buildScatterHoverOverlaySeries,
  createRafCoalescer,
  escapeHtml,
  formalRate,
  isCexSummary,
  resolveCellHealth,
  type CexOverviewSummary,
  type OverviewRow,
} from "../../echem/overview/model";
import type { LinkChangeKind } from "./buildSamplePerformance";
import {
  COMMON_PAIRS, LEFT_SCATTER_PRESETS, METRIC_KEYS, RIGHT_SCATTER_PRESETS,
  axisTitle, defaultAxes, loadAxes, pairLabel, readMetricValue, requiresMass, sameAxes, saveAxes, scatterMetrics, swapAxes,
  type ArchiveMetricKey, type ArchiveMetrics, type ScatterAxes, type ScatterSide,
} from "./scatterAxes";

const ap = t.archivePerformance;
const ds = ap.dualScatter;

export interface ArchiveScatterPoint extends ArchiveMetrics {
  fileId: number;
  digest: string;
  fileName: string;
  conditionKey: string;
  conditionLabel: string;
  channel: string;
  changeKind: LinkChangeKind;
  isRep: boolean;
  isDead: boolean;
  isNoDischarge: boolean;
  healthReasons: string[];
  hasMass: boolean;
}

export interface DualScatterCollapseInput {
  activeGroup: string;
  totalCyclingCount: number;
  manualCollapsed: boolean | null;
}

export type DualScatterDisplayMode =
  | { mode: "empty"; reason: "no_cycling" }
  | { mode: "collapsed" }
  | { mode: "expanded" };

export function resolveDualScatterDisplayMode(input: DualScatterCollapseInput): DualScatterDisplayMode {
  if (input.totalCyclingCount <= 0) {
    return { mode: "empty", reason: "no_cycling" };
  }
  if (input.manualCollapsed === true) {
    return { mode: "collapsed" };
  }
  if (input.activeGroup !== "cycling" && input.manualCollapsed !== false) {
    return { mode: "collapsed" };
  }
  return { mode: "expanded" };
}

function fmtNum(v: number | null | undefined, digits = 1): string {
  return v != null && Number.isFinite(v) ? v.toFixed(digits) : "—";
}

function normalizeCondition(s: Partial<CexOverviewSummary> | HubEcLink["summary"], fallbackId: number | string) {
  let rate = "";
  if (s.plannedRateC != null && s.plannedRateC > 0) {
    rate = `${Number(s.plannedRateC.toFixed(4))}C`;
  } else if (typeof s.plannedRateLabel === "string" && s.plannedRateLabel.trim()) {
    rate = s.plannedRateLabel.trim();
  } else if ("rateStages" in s && Array.isArray(s.rateStages) && s.rateStages.length > 0) {
    const measured = formalRate(s as CexOverviewSummary);
    if (measured && !measured.multi) rate = `${Number(measured.value.toFixed(4))} ${measured.unit}`;
  }
  const win = (s.voltageWindow || s.measuredVoltageWindow || "").trim();
  const winKey = win.replace(/\s+/g, "").replace(/[–—~～-]/g, "–");
  const label = [rate || ap.unknown, win].filter(Boolean).join(" · ");
  const key = rate && winKey ? `${rate}::${winKey}` : rate ? `${rate}::` : `unknown:${fallbackId}`;
  return { key, label };
}

export function buildArchiveScatterPoints(items: readonly {
  link: HubEcLink;
  row?: OverviewRow;
  isRep: boolean;
  changeKind: LinkChangeKind;
}[]): ArchiveScatterPoint[] {
  const out: ArchiveScatterPoint[] = [];
  for (const { link, row, isRep, changeKind } of items) {
    if (link.currentFileId == null) continue;
    const liveCex = row && row.state === "ok" && !row.stale && isCexSummary(row) ? row.summary : null;
    const snap = link.summary ?? {};
    const metrics = scatterMetrics(liveCex, snap);
    const health = row && row.state === "ok"
      ? resolveCellHealth(row)
      : {
          flag: snap.healthFlag ?? (snap.terminalStatus === "no_discharge" ? "no_discharge" : "ok"),
          reasons: Array.isArray(snap.healthReasons) ? snap.healthReasons : [],
        };
    const isNoDischarge = Boolean(row?.hasNoDischarge) || health.flag === "no_discharge" || snap.terminalStatus === "no_discharge";
    const isDead = isNoDischarge || health.flag === "dead";
    const cond = normalizeCondition(liveCex ?? snap, link.currentFileId);

    out.push({
      fileId: link.currentFileId,
      digest: link.currentDigest || link.digest,
      fileName: link.lastFileName,
      conditionKey: cond.key,
      conditionLabel: cond.label,
      channel: String(liveCex?.channel ?? snap.channel ?? ""),
      changeKind,
      isRep: isRep && !isDead,
      isDead,
      isNoDischarge,
      healthReasons: health.reasons,
      hasMass: metrics.massMg != null,
      ...metrics,
    });
  }
  return out;
}

export function filterArchiveScatterPoints(
  points: readonly ArchiveScatterPoint[],
  opts: { conditionKey: string | null; hideDead: boolean },
): ArchiveScatterPoint[] {
  return points.filter((pt) => {
    if (opts.conditionKey && pt.conditionKey !== opts.conditionKey) return false;
    if (opts.hideDead && pt.isDead) return false;
    return true;
  });
}

function computeMedian(values: number[]): number | null {
  if (values.length < 3) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function cssVar(name: string): string {
  if (typeof document === "undefined") return "";
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

const STAR_SYMBOL = "path://M0,-9 L2.5,-2.8 L9,-2.8 L3.7,1.4 L5.8,8 L0,4 L-5.8,8 L-3.7,1.4 L-9,-2.8 L-2.5,-2.8 Z";
const DEAD_CROSS_SYMBOL = "path://M-5,-3.2 L-3.2,-5 L0,-1.8 L3.2,-5 L5,-3.2 L1.8,0 L5,3.2 L3.2,5 L0,1.8 L-3.2,5 L-5,3.2 L-1.8,0 Z";

interface ClusteredDatum {
  value: [number, number];
  fileId: number;
  points: ArchiveScatterPoint[];
  count: number;
  hasRep: boolean;
  isDead: boolean;
  color: string;
  symbol: string;
}

const CONDITION_SHAPES = ["circle", "rect", "diamond", "triangle", "roundRect"];
function conditionShape(index: number) {
  return CONDITION_SHAPES[index % CONDITION_SHAPES.length];
}

export function clusterScatterPoints(
  points: readonly ArchiveScatterPoint[],
  xKey: ArchiveMetricKey,
  yKey: ArchiveMetricKey,
  colorByCondition: ReadonlyMap<string, string>,
  fallbackColor: string,
): { normal: ClusteredDatum[]; reps: ClusteredDatum[]; dead: ClusteredDatum[]; xyByFileId: Map<number, [number, number]> } {
  const shapes = new Map([...colorByCondition.keys()].map((key, i) => [key, conditionShape(i)]));
  const normalGroups = new Map<string, ArchiveScatterPoint[]>();
  const repGroups = new Map<string, ArchiveScatterPoint[]>();
  const deadGroups = new Map<string, ArchiveScatterPoint[]>();
  const xyByFileId = new Map<number, [number, number]>();

  for (const pt of points) {
    const x = readMetricValue(pt, xKey);
    const y = readMetricValue(pt, yKey);
    if (x == null || y == null) continue;
    xyByFileId.set(pt.fileId, [x, y]);
    const bucketKey = `${pt.conditionKey}|${x}|${y}`;
    const target = pt.isDead ? deadGroups : pt.isRep ? repGroups : normalGroups;
    const arr = target.get(bucketKey);
    if (arr) arr.push(pt);
    else target.set(bucketKey, [pt]);
  }

  const toList = (groups: Map<string, ArchiveScatterPoint[]>, isDead: boolean, hasRep: boolean): ClusteredDatum[] => {
    const res: ClusteredDatum[] = [];
    for (const pts of groups.values()) {
      const lead = pts[0];
      const x = readMetricValue(lead, xKey)!;
      const y = readMetricValue(lead, yKey)!;
      res.push({
        value: [x, y],
        fileId: lead.fileId,
        points: pts,
        count: pts.length,
        hasRep,
        isDead,
        color: colorByCondition.get(lead.conditionKey) ?? fallbackColor,
        symbol: shapes.get(lead.conditionKey) ?? "circle",
      });
    }
    return res;
  };

  return {
    normal: toList(normalGroups, false, false),
    reps: toList(repGroups, false, true),
    dead: toList(deadGroups, true, false),
    xyByFileId,
  };
}

export function buildTooltipHtml(datum: ClusteredDatum, axes: ScatterAxes): string {
  const axisValue = (key: ArchiveMetricKey, value: number) => {
    const [, name, unit] = ds.axes[key];
    return `${name} <b>${Number(value.toPrecision(8))}</b> ${unit}`;
  };
  const lines: string[] = [];
  if (datum.count > 1) {
    lines.push(`<div style="font-weight:600;margin-bottom:4px">${escapeHtml(ds.clusterTitle(datum.count))}</div>`);
  }
  lines.push(`<div>X · ${axisValue(axes.xKey, datum.value[0])}</div>`,
    `<div>Y · ${axisValue(axes.yKey, datum.value[1])}</div>`);
  for (const pt of datum.points.slice(0, 4)) {
    const badges: string[] = [];
    if (pt.isRep) badges.push(`★${ap.representative}`);
    if (pt.isNoDischarge) badges.push(ap.noDischarge);
    else if (pt.isDead) badges.push(ap.deadCell);
    if (pt.changeKind === "new") badges.push(ap.newlyAdded);
    else if (pt.changeKind === "updated") badges.push(ap.updated);

    lines.push(
      `<div style="font-weight:600;margin-top:${lines.length ? 4 : 0}px">${escapeHtml(pt.fileName)}${badges.length ? ` <span style="opacity:0.8">[${escapeHtml(badges.join(" · "))}]</span>` : ""}</div>`,
    );
    const meta = [pt.conditionLabel, pt.channel ? ap.channelPrefix(pt.channel) : "", pt.massMg != null ? ap.massUnit(pt.massMg) : ""].filter(Boolean).join(" · ");
    if (meta) lines.push(`<div style="opacity:0.75;font-size:11px">${escapeHtml(meta)}</div>`);
    lines.push(
      `<div style="font-size:11.5px;margin-top:2px">${ap.firstCharge} ${fmtNum(pt.firstSqCharge)} · ${ap.firstDischarge} <b>${fmtNum(pt.firstSqDischarge)}</b> mAh/g · ${ap.ice} <b>${fmtNum(pt.ice)}%</b></div>`,
    );
    const baseTag = pt.baseCycle != null ? `C${pt.baseCycle}` : ds.cycleStartShort;
    const endTag = pt.endCycle != null ? `C${pt.endCycle}` : ds.cycleEndShort;
    lines.push(
      `<div style="font-size:11.5px">${baseTag} ${fmtNum(pt.baseSqDischarge)} → ${endTag} ${fmtNum(pt.endSqDischarge)} mAh/g · ${ap.retention} <b>${fmtNum(pt.retention)}%</b></div>`,
    );
    if (pt.healthReasons.length > 0) {
      lines.push(`<div style="opacity:0.8;font-size:11px">${escapeHtml(pt.healthReasons[0])}</div>`);
    }
  }
  if (datum.count > 4) {
    lines.push(`<div style="opacity:0.7;font-size:11px">${escapeHtml(ds.clusterMore(datum.count - 4))}</div>`);
  }
  lines.push(`<div style="opacity:0.65;font-size:11px;margin-top:4px">${escapeHtml(ds.clickHint)}</div>`);
  return lines.join("");
}

function niceStep(span: number): number {
  const raw = Math.max(span / 4, 1e-6);
  const exp = Math.pow(10, Math.floor(Math.log10(raw)));
  const frac = raw / exp;
  if (frac <= 1) return 1 * exp;
  if (frac <= 2) return 2 * exp;
  if (frac <= 5) return 5 * exp;
  return 10 * exp;
}

export function axisBounds(values: number[], key: ArchiveMetricKey): { min: number; max: number; interval: number } | undefined {
  if (values.length === 0) return undefined;
  let min = values[0];
  let max = values[0];
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const span = max - min;
  const unit = ds.axes[key][2];
  const discrete = unit === ds.axes.endCycle[2] || key === "gittFirstPulseStep";
  const pad = span > 0 ? span * 0.14 : Math.max(Math.abs(max) * 0.08, discrete ? 1 : 0.01);
  const step = Math.max(discrete ? 1 : 0, niceStep(span + 2 * pad));
  let lo = Math.floor((min - pad) / step) * step;
  let hi = Math.ceil((max + pad) / step) * step;
  if (min >= 0) lo = Math.max(0, lo);
  if (unit === "%" && max <= 100 && hi > 105) hi = 105;
  return { min: Number(lo.toPrecision(12)), max: Number(hi.toPrecision(12)), interval: step };
}

function ScatterControls({ side, axes, onChange }: {
  side: ScatterSide;
  axes: ScatterAxes;
  onChange: (axes: ScatterAxes) => void;
}) {
  const [open, setOpen] = useState(false);
  const shortcuts = (side === "left" ? LEFT_SCATTER_PRESETS : RIGHT_SCATTER_PRESETS).slice(0, 2);
  const custom = !shortcuts.some((item) => sameAxes(item, axes));
  return (
    <div className="hub-archive-scatter-head" role="group" aria-label={side === "left" ? ds.leftTab : ds.rightTab}>
      {shortcuts.map((item) => (
        <button key={item.id} type="button" className="hub-archive-preset-btn" aria-pressed={sameAxes(item, axes)}
          data-archive-preset={item.id} onClick={() => onChange(item)}>
          {pairLabel(item)}
        </button>
      ))}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button type="button" className="hub-archive-preset-btn hub-archive-custom" aria-pressed={custom}
            data-archive-custom={side} aria-label={`${ds.custom} · ${pairLabel(axes)}`} title={`${ds.custom} · ${pairLabel(axes)}`}>
            <span className="truncate">{custom ? pairLabel(axes) : ds.custom}</span><ChevronDown size={11} />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="end" sideOffset={6} collisionPadding={12} aria-label={ds.custom}
            className="hub-popup hub-archive-axes" data-archive-axes={side}>
            <div className="flex items-center justify-between">
              <strong>{ds.common}</strong>
              <Popover.Close className="hub-action" aria-label={ds.close}><X size={13} /></Popover.Close>
            </div>
            <div className="grid grid-cols-2 gap-1">
              {COMMON_PAIRS.map((item) => (
                <button key={item.id} type="button" className="hub-archive-preset-btn justify-center"
                  data-archive-pair={item.id} aria-pressed={sameAxes(item, axes)}
                  onClick={() => { onChange(item); setOpen(false); }}>
                  {pairLabel(item)}
                </button>
              ))}
            </div>
            <strong className="border-t border-[var(--divider)] pt-2">{ds.chooseAxes}</strong>
            {(["xKey", "yKey"] as const).map((key) => (
              <label key={key} className="flex items-center gap-2">
                {key === "xKey" ? ds.xAxis : ds.yAxis}
                <select className="hub-select flex-1" data-archive-axis={key} value={axes[key]}
                  onChange={(event) => onChange({ ...axes, [key]: event.target.value })}>
                  {METRIC_KEYS.map((metric) => <option key={metric} value={metric}>{axisTitle(metric)}</option>)}
                </select>
              </label>
            ))}
            <div className="flex items-center justify-between">
              <button type="button" className="hub-chip" data-archive-swap onClick={() => onChange(swapAxes(axes))}>
                <ArrowLeftRight size={12} />{ds.swap}
              </button>
              <button type="button" className="hub-action text-[var(--accent)]" data-archive-reset
                onClick={() => onChange(defaultAxes(side))}>{ds.reset}</button>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}

const SingleScatterCanvas = memo(function SingleScatterCanvas({
  side,
  points,
  colorByCondition,
  hoveredFileId,
  onHoverFile,
  onLocateFile,
  onOpenCurve,
}: {
  side: ScatterSide;
  points: readonly ArchiveScatterPoint[];
  colorByCondition: ReadonlyMap<string, string>;
  hoveredFileId: number | null;
  onHoverFile: (fileId: number | null) => void;
  onLocateFile: (fileId: number) => void;
  onOpenCurve: (fileId: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const onHoverRef = useRef(onHoverFile);
  const onLocateRef = useRef(onLocateFile);
  const onOpenCurveRef = useRef(onOpenCurve);
  onHoverRef.current = onHoverFile;
  onLocateRef.current = onLocateFile;
  onOpenCurveRef.current = onOpenCurve;

  const [readySize, setReadySize] = useState({ width: 0, height: 0 });
  const theme = useChartTheme();

  const [axes, setAxes] = useState(() => loadAxes(side));
  const changeAxes = (next: ScatterAxes) => {
    setAxes(next);
    saveAxes(side, next);
  };

  const tokens = useMemo(() => ({
    textPrimary: cssVar("--text-primary"),
    textSecondary: cssVar("--text-secondary"),
    textTertiary: cssVar("--text-tertiary"),
    plotGrid: cssVar("--plot-grid"),
    panelBg: cssVar("--bg-panel"),
    divider: cssVar("--divider"),
    accent: cssVar("--accent"),
    warning: cssVar("--warning"),
    danger: cssVar("--danger"),
  }), [theme]);

  const clustered = useMemo(
    () => clusterScatterPoints(points, axes.xKey, axes.yKey, colorByCondition, tokens.accent),
    [points, axes.xKey, axes.yKey, colorByCondition, tokens.accent],
  );

  const hoverCoalescer = useMemo(
    () => createRafCoalescer<number | null>((fid) => onHoverRef.current(fid)),
    [],
  );
  useEffect(() => () => hoverCoalescer.cancel(), [hoverCoalescer]);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let instance: echarts.ECharts | null = null;
    let locateTimer: number | undefined;

    const ensureInit = (w: number, h: number) => {
      if (w <= 0 || h <= 0) return;
      if (!instance) {
        instance = echarts.init(el, undefined, chartInitOptions(el));
        chartRef.current = instance;
        instance.on("mouseover", (params) => {
          const d = params.data as ClusteredDatum | undefined;
          if (d && typeof d.fileId === "number") hoverCoalescer.schedule(d.fileId);
        });
        instance.on("mouseout", () => hoverCoalescer.schedule(null));
        instance.on("globalout", () => {
          hoverCoalescer.schedule(null);
        });
        instance.on("click", (params) => {
          const d = params.data as ClusteredDatum | undefined;
          if (!d || typeof d.fileId !== "number") return;
          // Keep the point under the pointer until a possible double-click resolves.
          window.clearTimeout(locateTimer);
          locateTimer = window.setTimeout(() => onLocateRef.current(d.fileId), 300);
        });
        instance.on("dblclick", (params) => {
          window.clearTimeout(locateTimer);
          const d = params.data as ClusteredDatum | undefined;
          if (d && typeof d.fileId === "number") onOpenCurveRef.current(d.fileId);
        });
      } else {
        instance.resize({ width: w, height: h });
      }
      setReadySize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };

    ensureInit(el.clientWidth, el.clientHeight);
    const observer = chartResizeObserver((w, h) => ensureInit(w, h));
    observer.observe(el);

    return () => {
      window.clearTimeout(locateTimer);
      observer.disconnect();
      if (instance) {
        instance.dispose();
        chartRef.current = null;
      }
    };
  }, [hoverCoalescer]);

  useLayoutEffect(() => {
    const instance = chartRef.current;
    if (!instance || readySize.width <= 0 || readySize.height <= 0) return;

    const allPlotted = [...clustered.normal, ...clustered.reps, ...clustered.dead];
    const xVals = allPlotted.map((d) => d.value[0]);
    const yVals = allPlotted.map((d) => d.value[1]);

    const normalX = [...clustered.normal, ...clustered.reps].flatMap((d) => Array(d.count).fill(d.value[0]) as number[]);
    const normalY = [...clustered.normal, ...clustered.reps].flatMap((d) => Array(d.count).fill(d.value[1]) as number[]);
    const medianX = computeMedian(normalX);
    const medianY = computeMedian(normalY);

    const xBounds = axisBounds(xVals, axes.xKey);
    const yBounds = axisBounds(yVals, axes.yKey);

    const markLineData: Record<string, unknown>[] = [];
    if (medianX != null) {
      markLineData.push({
        xAxis: medianX,
        lineStyle: { color: tokens.textTertiary, type: "dashed", width: 1, opacity: 0.45 },
      });
    }
    if (medianY != null) {
      markLineData.push({
        yAxis: medianY,
        lineStyle: { color: tokens.textTertiary, type: "dashed", width: 1, opacity: 0.45 },
      });
    }

    const option: echarts.EChartsOption = {
      animation: false,
      animationDurationUpdate: 0,
      grid: { left: 66, right: 28, top: 16, bottom: 46, outerBoundsMode: "none" },
      tooltip: {
        trigger: "item",
        confine: true,
        extraCssText: "max-width:95%;max-height:95%;overflow:auto;white-space:normal;overflow-wrap:anywhere;line-height:1.4",
        enterable: true,
        backgroundColor: tokens.panelBg,
        borderColor: tokens.divider,
        borderWidth: 1,
        textStyle: { color: tokens.textPrimary, fontSize: 11.5 },
        formatter: (params: unknown) => {
          const p = params as { data?: ClusteredDatum };
          if (!p.data || !Array.isArray(p.data.points)) return "";
          return buildTooltipHtml(p.data, axes);
        },
      },
      xAxis: {
        type: "value",
        name: axisTitle(axes.xKey),
        nameLocation: "middle",
        nameGap: 28,
        nameTextStyle: { color: tokens.textSecondary, fontSize: 11 },
        min: xBounds?.min,
        max: xBounds?.max,
        interval: xBounds?.interval,
        axisLine: { lineStyle: { color: tokens.divider } },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: tokens.plotGrid } },
        axisLabel: { color: tokens.textTertiary, fontSize: 11, margin: 7, hideOverlap: true },
      },
      yAxis: {
        type: "value",
        name: axisTitle(axes.yKey),
        nameLocation: "middle",
        nameGap: 52,
        nameTextStyle: { color: tokens.textSecondary, fontSize: 11 },
        min: yBounds?.min,
        max: yBounds?.max,
        interval: yBounds?.interval,
        axisLine: { lineStyle: { color: tokens.divider } },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: tokens.plotGrid } },
        axisLabel: { color: tokens.textTertiary, fontSize: 11, margin: 7, hideOverlap: true },
      },
      series: [
        {
          id: `${side}-normal`,
          type: "scatter",
          z: 3,
          symbolSize: 9,
          label: {
            show: true,
            position: "top",
            distance: 3,
            fontSize: 11,
            fontWeight: 600,
            color: tokens.textSecondary,
            formatter: (params: unknown) => {
              const d = (params as { data?: ClusteredDatum }).data;
              return d && d.count > 1 ? `×${d.count}` : "";
            },
          },
          data: clustered.normal.map((d) => ({
            ...d,
            symbolSize: d.count > 1 ? 13 : 9,
            itemStyle: {
              color: d.color,
              borderColor: tokens.panelBg,
              borderWidth: 1.2,
              opacity: 0.88,
            },
          })),
          ...(markLineData.length > 0
            ? {
                markLine: {
                  silent: true,
                  symbol: ["none", "none"],
                  animation: false,
                  label: { show: false },
                  data: markLineData as never,
                },
              }
            : {}),
        },
        {
          id: `${side}-rep`,
          type: "scatter",
          z: 6,
          symbolSize: 15,
          data: clustered.reps.map((d) => ({
            ...d,
            symbol: STAR_SYMBOL,
            itemStyle: {
              color: tokens.warning,
              borderColor: tokens.textPrimary,
              borderWidth: 1,
              opacity: 1,
            },
          })),
        },
        {
          id: `${side}-dead`,
          type: "scatter",
          z: 4,
          symbolSize: 10,
          data: clustered.dead.map((d) => ({
            ...d,
            symbol: DEAD_CROSS_SYMBOL,
            itemStyle: {
              color: tokens.danger,
              opacity: 0.72,
            },
          })),
        },
        buildScatterHoverOverlaySeries(),
      ],
    };

    instance.setOption(option, { notMerge: true, lazyUpdate: false });
  }, [clustered, axes, readySize, side, tokens]);

  // A full notMerge update destroys the tooltip under the pointer.
  useLayoutEffect(() => {
    const instance = chartRef.current;
    if (!instance || !readySize.width || !readySize.height) return;
    const hoveredXy = hoveredFileId != null ? clustered.xyByFileId.get(hoveredFileId) : undefined;
    const hoverOverlay = buildScatterHoverOverlaySeries(hoveredXy ? { xy: hoveredXy } : undefined);
    if (hoverOverlay.data.length > 0 && tokens.accent) {
      hoverOverlay.data[0].itemStyle = {
        color: tokens.accent,
        borderColor: tokens.panelBg || tokens.textPrimary,
        borderWidth: 2,
        opacity: 1,
      };
    }

    instance.setOption({ series: [hoverOverlay] });
  }, [clustered, readySize, tokens, hoveredFileId]);

  const hasData = clustered.normal.length + clustered.reps.length + clustered.dead.length > 0;

  const needsMass = [axes.xKey, axes.yKey].some(requiresMass);
  const missingMass = needsMass && points.length > 0 && points.every((pt) => !pt.hasMass);
  return (
    <div className="hub-archive-scatter-card" data-archive-scatter-plot={side}>
      <ScatterControls side={side} axes={axes} onChange={changeAxes} />
      <div className="hub-archive-scatter-canvas-wrap">
        <div ref={containerRef} className="hub-archive-scatter-canvas" data-x={axes.xKey} data-y={axes.yKey}
          style={{ visibility: hasData ? "visible" : "hidden" }} />
        {!hasData && (
          <div className="hub-archive-scatter-nodata">{missingMass ? ds.emptyNoMassHint : ds.noPair}</div>
        )}
      </div>
    </div>
  );
});

export interface ArchiveDualScatterProps {
  sampleId: number;
  activeGroup: string;
  points: readonly ArchiveScatterPoint[];
  loading: boolean;
  failed: boolean;
  hoveredFileId: number | null;
  onHoverFile: (fileId: number | null) => void;
  onLocateFile: (fileId: number) => void;
  onOpenCurve: (fileId: number) => void;
  onRetry: () => void;
}

export const ArchiveDualScatter = memo(function ArchiveDualScatter({
  sampleId,
  activeGroup,
  points,
  loading,
  failed,
  hoveredFileId,
  onHoverFile,
  onLocateFile,
  onOpenCurve,
  onRetry,
}: ArchiveDualScatterProps) {
  const [conditionFilter, setConditionFilter] = useState<string | null>(null);
  const [hideDead, setHideDead] = useState<boolean>(true);
  const [manualCollapsed, setManualCollapsed] = useState<boolean | null>(null);
  const [narrowSide, setNarrowSide] = useState<"left" | "right">("left");

  // Reset per-sample UI filters cleanly when switching samples
  useEffect(() => {
    setConditionFilter(null);
    setHideDead(true);
    setManualCollapsed(null);
  }, [sampleId]);

  // Switching tabs clears temporary manual expand so auto-collapse rules apply cleanly
  const prevGroupRef = useRef(activeGroup);
  useEffect(() => {
    if (prevGroupRef.current !== activeGroup) {
      if (manualCollapsed === false) setManualCollapsed(null);
      prevGroupRef.current = activeGroup;
    }
  }, [activeGroup, manualCollapsed]);

  const conditions = useMemo(() => {
    const map = new Map<string, { key: string; label: string; count: number }>();
    for (const pt of points) {
      const hit = map.get(pt.conditionKey);
      if (hit) hit.count += 1;
      else map.set(pt.conditionKey, { key: pt.conditionKey, label: pt.conditionLabel, count: 1 });
    }
    return [...map.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "zh-CN"));
  }, [points]);

  const theme = useChartTheme();
  const colorByCondition = useMemo(() => {
    const palette = [
      cssVar("--accent"),
      `color-mix(in srgb, ${cssVar("--danger")} 75%, ${cssVar("--warning-text")})`,
      `color-mix(in srgb, ${cssVar("--success")} 52%, ${cssVar("--accent")})`,
    ];
    const neutral = cssVar("--text-secondary");
    // Three inks and five shapes give 15 distinct combinations before the neutral fallback.
    return new Map(conditions.map((c, i) => [c.key,
      i < palette.length * CONDITION_SHAPES.length ? palette[i % palette.length] : neutral,
    ]));
  }, [conditions, theme]);

  const effectiveCondition = conditionFilter && conditions.some((c) => c.key === conditionFilter)
    ? conditionFilter
    : null;

  const conditionMatched = useMemo(
    () => (effectiveCondition ? points.filter((p) => p.conditionKey === effectiveCondition) : points),
    [points, effectiveCondition],
  );

  const deadCount = useMemo(
    () => conditionMatched.filter((p) => p.isDead).length,
    [conditionMatched],
  );
  const validCount = conditionMatched.length - deadCount;

  const visiblePoints = useMemo(
    () => filterArchiveScatterPoints(points, { conditionKey: effectiveCondition, hideDead }),
    [points, effectiveCondition, hideDead],
  );

  const display = useMemo(
    () => resolveDualScatterDisplayMode({
      activeGroup,
      totalCyclingCount: points.length,
      manualCollapsed,
    }),
    [activeGroup, points.length, manualCollapsed],
  );

  const handleToggleCollapse = useCallback(() => {
    if (display.mode === "collapsed") setManualCollapsed(false);
    else setManualCollapsed(true);
  }, [display.mode]);

  if (display.mode === "empty") {
    return (
      <section className="hub-archive-scatter-strip" data-archive-dual-scatter="empty">
        <div className="flex min-w-0 items-center gap-2 text-[12px] text-[var(--text-secondary)]">
          <ScatterChart size={14} className="shrink-0 text-[var(--text-tertiary)]" />
          <span className="truncate">
            {loading
              ? ap.pending
              : failed
                ? ap.failed
                : ds.emptyHint}
          </span>
        </div>
        {failed && (
          <button type="button" className="hub-action text-[var(--accent)]" onClick={onRetry}>
            <RefreshCw size={12} />
            {ap.retry}
          </button>
        )}
      </section>
    );
  }

  if (display.mode === "collapsed") {
    return (
      <section className="hub-archive-scatter-strip" data-archive-dual-scatter="collapsed">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          onClick={handleToggleCollapse}
          data-archive-scatter-expand="true"
        >
          <ScatterChart size={14} className="shrink-0 text-[var(--accent)]" />
          <span className="truncate font-medium">{ds.collapsedBar(validCount, deadCount)}</span>
        </button>
        <button
          type="button"
          className="hub-action shrink-0 text-[11.5px] text-[var(--accent)]"
          onClick={handleToggleCollapse}
        >
          {ds.expand}
          <ChevronDown size={13} />
        </button>
      </section>
    );
  }

  return (
    <section className="hub-archive-scatter-shell" data-archive-dual-scatter="expanded">
      <div className="hub-archive-scatter-toolbar">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
            <ScatterChart size={14} className="text-[var(--accent)]" />
            {ds.title}
          </span>
          {conditions.length > 1 && (
            <div className="flex flex-wrap items-center gap-1" data-archive-condition-chips="true">
              <button
                type="button"
                className="hub-chip h-[24px] px-2 text-[11px]"
                aria-pressed={effectiveCondition === null}
                onClick={() => setConditionFilter(null)}
              >
                {ds.allConditions}
              </button>
              {conditions.map((c, index) => (
                <button
                  key={c.key}
                  type="button"
                  className="hub-chip h-[24px] px-2 text-[11px]"
                  aria-pressed={effectiveCondition === c.key}
                  onClick={() => setConditionFilter(effectiveCondition === c.key ? null : c.key)}
                >
                  <span
                    className="hub-archive-condition-marker"
                    data-shape={conditionShape(index)}
                    style={{ background: colorByCondition.get(c.key) }}
                    aria-hidden="true"
                  />
                  <span>{c.label}</span>
                  <span className="tabular-nums opacity-70">{c.count}</span>
                </button>
              ))}
            </div>
          )}
          {conditions.length === 1 && (
            <span className="hub-inline-chip">{conditions[0].label}</span>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {deadCount > 0 && (
            <button
              type="button"
              className="hub-chip h-[24px] px-2 text-[11px]"
              aria-pressed={hideDead}
              data-archive-hide-dead="true"
              title={ds.hideDeadTip}
              onClick={() => setHideDead((prev) => !prev)}
            >
              {hideDead ? <EyeOff size={11} /> : <Eye size={11} />}
              {hideDead ? ds.hideDead(deadCount) : ds.showDead(deadCount)}
            </button>
          )}
          {loading && <span className="hub-muted text-[11px]">{ap.pending}</span>}
          {failed && (
            <button type="button" className="hub-action h-[24px] text-[11px] text-[var(--accent)]" onClick={onRetry}>
              <RefreshCw size={11} />
              {ap.retry}
            </button>
          )}
          <div className="hub-archive-scatter-narrow-switch" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={narrowSide === "left"}
              className="hub-archive-preset-btn"
              onClick={() => setNarrowSide("left")}
            >
              {ds.leftTab}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={narrowSide === "right"}
              className="hub-archive-preset-btn"
              onClick={() => setNarrowSide("right")}
            >
              {ds.rightTab}
            </button>
          </div>
          <button
            type="button"
            className="hub-action h-[24px] px-1.5 text-[11px] text-[var(--text-secondary)]"
            data-archive-scatter-collapse="true"
            onClick={handleToggleCollapse}
          >
            {ds.collapse}
            <ChevronUp size={12} />
          </button>
        </div>
      </div>

      <div className="hub-archive-scatter-grid" data-narrow-side={narrowSide}>
        <div className="hub-archive-scatter-slot" data-slot="left">
          <SingleScatterCanvas
            side="left"
            points={visiblePoints}
            colorByCondition={colorByCondition}
            hoveredFileId={hoveredFileId}
            onHoverFile={onHoverFile}
            onLocateFile={onLocateFile}
            onOpenCurve={onOpenCurve}
          />
        </div>
        <div className="hub-archive-scatter-slot" data-slot="right">
          <SingleScatterCanvas
            side="right"
            points={visiblePoints}
            colorByCondition={colorByCondition}
            hoveredFileId={hoveredFileId}
            onHoverFile={onHoverFile}
            onLocateFile={onLocateFile}
            onOpenCurve={onOpenCurve}
          />
        </div>
      </div>
    </section>
  );
});
