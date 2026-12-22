/** 平行电池误差棒 + 抖动散点叠加图（ECharts 6.1.0，category X + bar + custom ±SD 须线 + symbolOffset 散点）。 */

import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as echarts from "echarts";
import { chartInitOptions, chartResizeObserver, useChartTheme } from "../../plot/chartLifecycle";
import { escapeHtml, formatCompactNum, truncateSampleLabel } from "./model";
import { overviewItem17Copy as copy } from "./copy";
import {
  readCexMetric,
  REPLICATE_TABLE_METRICS,
  type ReplicateBucket,
  type ReplicateMemberInfo,
  type ReplicateMetricKey,
} from "./replicates";

const STAR_PATH = "path://M0,-10 L2.9,-3.1 L10,-3.1 L4.3,1.2 L6.5,8.2 L0,3.9 L-6.5,8.2 L-4.3,1.2 L-10,-3.1 L-2.9,-3.1 Z";
const CROSS_PATH = "path://M-5,-5 L5,5 M5,-5 L-5,5";

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** 确定性抖动偏移（基于有序索引与可用柱宽），保证 hover 与重绘时不跳动。 */
function computeJitterOffsetPx(idxInGroup: number, countInGroup: number, barWidthPx: number): number {
  if (countInGroup <= 1) return 0;
  const maxHalf = Math.min(18, Math.max(4, barWidthPx * 0.28));
  const t = countInGroup === 1 ? 0 : idxInGroup / (countInGroup - 1) - 0.5;
  return Number((t * 2 * maxHalf).toFixed(1));
}

function formatRepTooltipHtml(
  bucket: ReplicateBucket,
  metricKey: ReplicateMetricKey,
  metricLabel: string,
  unit: string,
  digits: number,
  cutoffCycle: number | null,
  extraMember?: ReplicateMemberInfo,
  extraValue?: number | null,
): string {
  const st = bucket.stats[metricKey];
  const u = unit ? ` ${escapeHtml(unit)}` : "";
  const lines: string[] = [];
  if (extraMember) {
    lines.push(`<b>${escapeHtml(extraMember.row.fileName)}</b>`);
    if (extraMember.isRep) {
      lines.push(`<span style="color:#f59e0b">${extraMember.repSource === "auto" ? "◇ 自动推荐代表样" : "★ 手动代表样"}</span>`);
    }
    if (extraMember.status === "valid_excluded" || extraMember.status === "excluded") {
      lines.push(`<span style="color:#ef4444">已剔除${extraMember.annotation?.excludeReason ? ` · 理由：${escapeHtml(extraMember.annotation.excludeReason)}` : ""}</span>`);
    }
    if (extraValue != null) {
      lines.push(`${escapeHtml(metricLabel)}：<b>${extraValue.toFixed(digits)}</b>${u}`);
    }
    lines.push(`<span style="opacity:0.75">所属组：${escapeHtml(bucket.groupName)} · ${escapeHtml(bucket.rateBucket)}</span>`);
    return lines.join("<br/>");
  }
  lines.push(`<b>${escapeHtml(bucket.groupName)}${bucket.isRefSample ? ` [${escapeHtml(bucket.refLabel || copy.badgeRef)}]` : ""}</b> · ${escapeHtml(bucket.rateBucket)}${bucket.voltageWindow && !bucket.rateBucket.includes(bucket.voltageWindow) ? ` · ${escapeHtml(bucket.voltageWindow)}` : ""}`);
  const meanStr = st.mean != null ? st.mean.toFixed(digits) : "—";
  const sdStr = st.n >= 2 && st.sd != null ? ` ± ${st.sd.toFixed(digits)}` : "";
  lines.push(`${escapeHtml(metricLabel)}：<b>${meanStr}${sdStr}</b>${u}（${copy.sampleSdNote}）`);
  if (st.median != null) lines.push(`中位数：${st.median.toFixed(digits)}${u}`);
  if (st.min != null && st.max != null) lines.push(`范围：${st.min.toFixed(digits)} – ${st.max.toFixed(digits)}${u}`);
  const metaParts = [`有效数=${st.n}`];
  if (cutoffCycle != null && bucket.unreachedCutoffCount > 0) metaParts.push(`未达C${cutoffCycle}:${bucket.unreachedCutoffCount}`);
  if (bucket.excludedCount > 0) metaParts.push(`剔除:${bucket.excludedCount}`);
  if (bucket.duplicateCount > 0) metaParts.push(`重复:${bucket.duplicateCount}`);
  if (bucket.snapshotDupCount > 0) metaParts.push(`旧快照:${bucket.snapshotDupCount}`);
  if (bucket.noDischargeCount > 0) metaParts.push(`未放电:${bucket.noDischargeCount}`);
  lines.push(metaParts.join(" · "));
  if (bucket.rep) {
    lines.push(`代表电池：${escapeHtml(bucket.rep.row.fileName)} (${escapeHtml(bucket.repReason)})`);
  }
  return lines.join("<br/>");
}

export const ReplicateChart = memo(function ReplicateChart({
  buckets,
  metricKey,
  includeExcluded,
  cutoffCycle,
  collapsed,
  onSelectGroup,
  onSelectCell,
}: {
  buckets: ReplicateBucket[];
  metricKey: ReplicateMetricKey;
  includeExcluded: boolean;
  cutoffCycle: number | null;
  collapsed: boolean;
  onSelectGroup: (bucketId: string) => void;
  onSelectCell: (fileId: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const onSelectGroupRef = useRef(onSelectGroup);
  const onSelectCellRef = useRef(onSelectCell);
  onSelectGroupRef.current = onSelectGroup;
  onSelectCellRef.current = onSelectCell;
  const [size, setSize] = useState({ width: 0, height: 0 });
  const theme = useChartTheme();
  const themeColors = useMemo(() => ({
    textSecondary: cssVar("--text-secondary") || "#666",
    textPrimary: cssVar("--text-primary") || "#111",
    gridColor: cssVar("--plot-grid") || "#e5e7eb",
    panelBg: cssVar("--bg-panel") || "#fff",
    divider: cssVar("--divider") || "#e5e7eb",
    plotBg: cssVar("--plot-bg") || "transparent",
  }), [theme]);

  const metricDef = useMemo(
    () => REPLICATE_TABLE_METRICS.find((m) => m.key === metricKey) ?? REPLICATE_TABLE_METRICS[2],
    [metricKey],
  );

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const instance = echarts.init(el, undefined, chartInitOptions(el));
    chartRef.current = instance;
    setSize({ width: el.clientWidth, height: el.clientHeight });
    const observer = chartResizeObserver((width, height) => {
      instance.resize({ width, height });
      setSize({ width, height });
    });
    observer.observe(el);
    instance.on("click", (params) => {
      const data = params.data as { kind?: "bar" | "cell"; bucketId?: string; fileId?: number } | undefined;
      if (!data) return;
      if (data.kind === "cell" && typeof data.fileId === "number") {
        onSelectCellRef.current(data.fileId);
      } else if (data.kind === "bar" && data.bucketId) {
        onSelectGroupRef.current(data.bucketId);
      }
    });
    return () => {
      observer.disconnect();
      instance.dispose();
      chartRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const instance = chartRef.current;
    if (!instance || collapsed || !size.width || !size.height) return;
    const { textSecondary, textPrimary, gridColor, panelBg, divider, plotBg } = themeColors;

    const bucketIds = buckets.map((b) => b.bucketId);
    const labelByBucket = new Map(
      buckets.map((b) => [
        b.bucketId,
        `${truncateSampleLabel(b.groupName, 14, "end")}${b.isRefSample ? `[${b.refLabel || copy.badgeRef}]` : ""}${b.rateBucket && b.rateBucket !== "全部倍率" ? ` ${b.rateBucket}` : ""}\n(n=${b.n}${b.unreachedCutoffCount > 0 ? "*" : ""})`,
      ]),
    );

    const gridLeft = 68;
    const gridRight = 24;
    const plotW = Math.max(80, size.width - gridLeft - gridRight);
    const visibleBucketCount = Math.min(buckets.length, 12);
    const approxBarW = Math.min(44, Math.max(12, (plotW / Math.max(1, visibleBucketCount)) * 0.56));

    // 计算 Y 轴显式边界，确保 ±SD 须线与全部散点/已剔除点均不被裁切
    let dataMin = Number.POSITIVE_INFINITY;
    let dataMax = Number.NEGATIVE_INFINITY;
    const pushVal = (v: number | null | undefined) => {
      if (typeof v === "number" && Number.isFinite(v)) {
        if (v < dataMin) dataMin = v;
        if (v > dataMax) dataMax = v;
      }
    };

    const barData: unknown[] = [];
    const whiskerData: [number, number, number, number][] = []; // [catIdx, mean, sd, n]
    const normalScatterData: unknown[] = [];
    const repScatterData: unknown[] = [];
    const excludedScatterData: unknown[] = [];

    const isCapacityLike = metricDef.key === "firstSqDischarge" || metricDef.key === "endSqDischarge" || metricDef.key === "ice" || metricDef.key === "retention";

    buckets.forEach((bucket, idx) => {
      const st = bucket.stats[metricDef.key];
      if (st.n >= 1 && st.mean != null) {
        pushVal(st.mean);
        if (st.n >= 2 && st.sd != null) {
          pushVal(st.mean + st.sd);
          pushVal(isCapacityLike ? Math.max(0, st.mean - st.sd) : st.mean - st.sd);
          whiskerData.push([idx, st.mean, st.sd, st.n]);
        }
        barData.push({
          kind: "bar",
          value: st.mean,
          bucketId: bucket.bucketId,
          bucket,
          itemStyle: {
            color: bucket.color,
            opacity: 0.72,
            borderRadius: [3, 3, 0, 0],
          },
        });
      } else {
        barData.push({ kind: "bar", value: null, bucketId: bucket.bucketId, bucket });
      }

      // 有效/未剔除单颗点（按 fileId 稳定排序 + 确定性 jitter）
      const plotMembers = bucket.members
        .filter((m) => {
          if (m.status === "valid") return !(metricDef.isEndpoint && cutoffCycle != null && m.unreachedCutoff);
          return false;
        })
        .map((m) => ({ m, v: readCexMetric(m.row, metricDef.key) }))
        .filter((x): x is { m: ReplicateMemberInfo; v: number } => x.v != null && Number.isFinite(x.v))
        .sort((a, b) => a.m.row.fileId - b.m.row.fileId);

      plotMembers.forEach(({ m, v }, pIdx) => {
        pushVal(v);
        const offsetPx = computeJitterOffsetPx(pIdx, plotMembers.length, approxBarW);
        if (m.isRep) {
          const isManual = m.repSource === "manual_group" || m.repSource === "manual_star";
          repScatterData.push({
            kind: "cell",
            value: [idx, v],
            symbolOffset: [offsetPx, 0],
            fileId: m.row.fileId,
            bucketId: bucket.bucketId,
            bucket,
            member: m,
            metricValue: v,
            itemStyle: isManual
              ? { color: "#f59e0b", borderColor: textPrimary, borderWidth: 1.2, opacity: 1 }
              : { color: "rgba(245, 158, 11, 0.25)", borderColor: "#f59e0b", borderWidth: 1.6, opacity: 1 },
          });
        } else {
          normalScatterData.push({
            kind: "cell",
            value: [idx, v],
            symbolOffset: [offsetPx, 0],
            fileId: m.row.fileId,
            bucketId: bucket.bucketId,
            bucket,
            member: m,
            metricValue: v,
          });
        }
      });

      // 已剔除对照点（仅在 includeExcluded === true 时绘制）
      if (includeExcluded) {
        const excMembers = bucket.members
          .filter((m) => m.status === "valid_excluded" || m.status === "excluded")
          .map((m) => ({ m, v: readCexMetric(m.row, metricDef.key) }))
          .filter((x): x is { m: ReplicateMemberInfo; v: number } => x.v != null && Number.isFinite(x.v))
          .sort((a, b) => a.m.row.fileId - b.m.row.fileId);

        excMembers.forEach(({ m, v }, eIdx) => {
          pushVal(v);
          const offsetPx = computeJitterOffsetPx(eIdx, excMembers.length, approxBarW);
          excludedScatterData.push({
            kind: "cell",
            value: [idx, v],
            symbolOffset: [offsetPx, 0],
            fileId: m.row.fileId,
            bucketId: bucket.bucketId,
            bucket,
            member: m,
            metricValue: v,
          });
        });
      }
    });

    if (!Number.isFinite(dataMin) || !Number.isFinite(dataMax)) {
      dataMin = 0;
      dataMax = 100;
    }
    const span = Math.max(1e-6, dataMax - dataMin);
    const pad = span * 0.10;
    let yMin = dataMin - pad;
    const yMax = dataMax + pad;
    if (isCapacityLike && dataMin >= 0) {
      yMin = Math.max(0, yMin);
    }

    const useZoom = buckets.length > 12;

    const option: echarts.EChartsOption = {
      animation: false,
      animationDurationUpdate: 0,
      backgroundColor: plotBg,
      legend: {
        top: 2,
        right: 16,
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: textSecondary, fontSize: 11 },
        data: includeExcluded
          ? ["均值", "单颗样本", "代表样", "已剔除(对照)"]
          : ["均值", "单颗样本", "代表样"],
      },
      grid: {
        left: gridLeft,
        right: gridRight,
        top: 28,
        bottom: useZoom ? 74 : 50,
      },
      tooltip: {
        trigger: "item",
        confine: true,
        backgroundColor: panelBg,
        borderColor: divider,
        textStyle: { color: textPrimary, fontSize: 12 },
        formatter: (params: unknown) => {
          const p = params as { data?: { kind?: string; bucket?: ReplicateBucket; member?: ReplicateMemberInfo; metricValue?: number } };
          if (!p?.data?.bucket) return "";
          if (p.data.kind === "cell" && p.data.member) {
            return formatRepTooltipHtml(
              p.data.bucket,
              metricDef.key,
              metricDef.label,
              metricDef.unit,
              metricDef.digits,
              cutoffCycle,
              p.data.member,
              p.data.metricValue,
            );
          }
          return formatRepTooltipHtml(
            p.data.bucket,
            metricDef.key,
            metricDef.label,
            metricDef.unit,
            metricDef.digits,
            cutoffCycle,
          );
        },
      },
      xAxis: {
        type: "category",
        data: bucketIds,
        axisLabel: {
          color: textSecondary,
          fontSize: 11,
          interval: 0,
          formatter: (val: string) => labelByBucket.get(val) ?? val,
        },
        axisLine: { lineStyle: { color: gridColor } },
      },
      yAxis: {
        type: "value",
        name: metricDef.unit ? `${metricDef.shortLabel} (${metricDef.unit})` : metricDef.shortLabel,
        nameLocation: "middle",
        nameGap: 48,
        nameTextStyle: { color: textSecondary, fontSize: 11 },
        min: Number(yMin.toFixed(4)),
        max: Number(yMax.toFixed(4)),
        axisLabel: {
          color: textSecondary,
          fontSize: 11,
          formatter: (v: number) => formatCompactNum(v, 4),
        },
        splitLine: { lineStyle: { color: gridColor } },
      },
      dataZoom: useZoom
        ? [
            { type: "inside", xAxisIndex: 0, startValue: 0, endValue: 11, zoomOnMouseWheel: "ctrl" },
            {
              type: "slider",
              xAxisIndex: 0,
              left: gridLeft,
              right: gridRight,
              bottom: 6,
              height: 14,
              startValue: 0,
              endValue: 11,
              showDetail: false,
              borderColor: divider,
            },
          ]
        : [],
      series: [
        {
          name: "均值",
          type: "bar",
          z: 1,
          barMaxWidth: 44,
          itemStyle: { color: buckets[0]?.color || "#4a90d9", opacity: 0.72 },
          data: barData as echarts.BarSeriesOption["data"],
        },
        {
          name: "±SD",
          type: "custom",
          silent: true,
          z: 3,
          tooltip: { show: false },
          renderItem: (_params, api) => {
            const idx = Number(api.value(0));
            const mean = Number(api.value(1));
            const sd = Number(api.value(2));
            const n = Number(api.value(3));
            if (!(n >= 2) || !Number.isFinite(sd)) return null;
            const lowVal = isCapacityLike && mean - sd < yMin ? yMin : mean - sd;
            const x = api.coord([idx, mean])[0];
            const yTop = api.coord([idx, mean + sd])[1];
            const yBot = api.coord([idx, lowVal])[1];
            const cap = 7;
            return {
              type: "group",
              children: [
                { type: "line", shape: { x1: x, y1: yTop, x2: x, y2: yBot }, style: { stroke: textPrimary, lineWidth: 1.5 } },
                { type: "line", shape: { x1: x - cap, y1: yTop, x2: x + cap, y2: yTop }, style: { stroke: textPrimary, lineWidth: 1.5 } },
                { type: "line", shape: { x1: x - cap, y1: yBot, x2: x + cap, y2: yBot }, style: { stroke: textPrimary, lineWidth: 1.5 } },
              ],
            };
          },
          data: whiskerData,
        },
        {
          name: "单颗样本",
          type: "scatter",
          z: 4,
          symbolSize: 6.5,
          itemStyle: {
            color: textPrimary,
            opacity: 0.72,
            borderColor: panelBg,
            borderWidth: 1,
          },
          data: normalScatterData as echarts.ScatterSeriesOption["data"],
        },
        {
          name: "代表样",
          type: "scatter",
          z: 5,
          symbol: STAR_PATH,
          symbolSize: 13,
          itemStyle: { color: "#f59e0b" },
          data: repScatterData as echarts.ScatterSeriesOption["data"],
        },
        ...(includeExcluded
          ? [{
              name: "已剔除(对照)",
              type: "scatter" as const,
              z: 2,
              symbol: CROSS_PATH,
              symbolSize: 9,
              itemStyle: {
                color: "#6b7280",
                borderColor: "#6b7280",
                borderWidth: 1.6,
                opacity: 0.5,
              },
              data: excludedScatterData as echarts.ScatterSeriesOption["data"],
            }]
          : []),
      ],
    };

    instance.setOption(option, true);
  }, [buckets, metricDef, includeExcluded, cutoffCycle, collapsed, size, themeColors]);

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" />
      {buckets.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[12px] text-[var(--text-secondary)]">
          {copy.chartEmptyHint}
        </div>
      )}
    </div>
  );
});
