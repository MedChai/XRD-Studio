import * as echarts from "echarts";
import { useEffect, useMemo, useRef } from "react";
import { escapeHtml, isCexSummary, isCvSummary, isEisSummary, type OverviewRow } from "../../echem/overview/model";
import type { ReplicateMetricKey } from "../../echem/overview/replicates";
import { readRateStageSq, type SlimBucketRow, type SlimSampleInfo, type SlimTestFilter, type SlimViewMode } from "./slimOverviewModel";

const METRIC_OPTIONS: Record<"cycling", { key: ReplicateMetricKey; label: string; unit: string }[]> = {
  cycling: [
    { key: "firstSqDischarge", label: "首放", unit: "mAh/g" },
    { key: "ice", label: "首效", unit: "%" },
    { key: "endSqDischarge", label: "末放", unit: "mAh/g" },
    { key: "retention", label: "保持率", unit: "%" },
  ],
};

function readCellValue(
  row: OverviewRow,
  testFilter: SlimTestFilter,
  metric: ReplicateMetricKey,
  rateStageKey: string,
): { value: number | null; unit: string; label: string } {
  if (testFilter === "cycling" && isCexSummary(row)) {
    const hasMass = row.summary.massMg != null && row.summary.massMg > 0;
    if (metric === "firstSqDischarge") return { value: hasMass ? row.summary.firstSqDischarge : null, unit: "mAh/g", label: "首放" };
    if (metric === "ice") return { value: row.summary.ice, unit: "%", label: "首效" };
    if (metric === "endSqDischarge") return { value: hasMass ? row.summary.endSqDischarge : null, unit: "mAh/g", label: "末放" };
    if (metric === "retention") return { value: row.summary.retention, unit: "%", label: "保持率" };
  }
  if (testFilter === "rate_test") {
    return { value: readRateStageSq(row, rateStageKey), unit: "mAh/g", label: rateStageKey || "倍率档" };
  }
  if (testFilter === "cv" && isCvSummary(row)) {
    return { value: row.summary.maxCurrentMa, unit: "mA", label: "最大电流" };
  }
  if (testFilter === "eis" && isEisSummary(row)) {
    return { value: row.summary.lowFreqZMagOhm, unit: "Ω", label: "低频阻抗" };
  }
  return { value: null, unit: "", label: "" };
}

export interface SlimChartProps {
  mode: SlimViewMode;
  testFilter: SlimTestFilter;
  metric: ReplicateMetricKey;
  onMetricChange: (metric: ReplicateMetricKey) => void;
  buckets: readonly SlimBucketRow[];
  rows: readonly OverviewRow[];
  sampleMap: ReadonlyMap<number, SlimSampleInfo>;
  selectedIds: ReadonlySet<number>;
  rateStageKey: string;
  cutoffCycle: number | null;
  bottomInset?: boolean;
  onLocateFile: (fileId: number) => void;
  onLocateSample: (bucketId: string) => void;
}

export function SlimChart({
  mode,
  testFilter,
  metric,
  onMetricChange,
  buckets,
  rows,
  sampleMap,
  selectedIds,
  rateStageKey,
  cutoffCycle,
  bottomInset = false,
  onLocateFile,
  onLocateSample,
}: SlimChartProps) {
  const elRef = useRef<HTMLDivElement>(null);
  const hasSelection = selectedIds.size > 0;

  const isSampleMode = mode === "sample" && testFilter === "cycling";
  const showRetentionUnaligned =
    isSampleMode
    && metric === "retention"
    && buckets.some((b) => !b.retentionAligned && b.bucket.stats.retention.n > 0);

  const visibleRows = useMemo(() => {
    const base = hasSelection ? rows.filter((r) => selectedIds.has(r.fileId)) : rows;
    return base.map((r) => ({
      row: r,
      info: sampleMap.get(r.fileId),
      val: readCellValue(r, testFilter, metric, rateStageKey),
    })).filter((x) => x.val.value != null && Number.isFinite(x.val.value));
  }, [rows, hasSelection, selectedIds, sampleMap, testFilter, metric, rateStageKey]);

  const visibleBuckets = useMemo(() => {
    return buckets
      .filter((b) => !hasSelection || b.bucket.members.some((m) => selectedIds.has(m.row.fileId)))
      .filter((b) => (metric === "retention" ? b.retentionAligned && b.retentionStats && b.retentionStats.n > 0 : b.bucket.stats[metric].n > 0));
  }, [buckets, hasSelection, selectedIds, metric]);

  const hasData = isSampleMode ? visibleBuckets.length > 0 : visibleRows.length > 0;

  useEffect(() => {
    const el = elRef.current;
    if (!el || !hasData) return;
    const isDark = document.documentElement.dataset.theme === "dark";
    const textColor = isDark ? "#cbd5e1" : "#334155";
    const gridColor = isDark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.08)";
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#007aff";

    let chart: echarts.ECharts | null = null;

    const mountChart = () => {
      if (chart || !el || el.clientWidth <= 0 || el.clientHeight <= 0) return;
      chart = echarts.init(el);

      if (isSampleMode) {
        const labels = visibleBuckets.map((b) => `${b.bucket.groupName} (${b.conditionLabel})`);
        const metricInfo = METRIC_OPTIONS.cycling.find((m) => m.key === metric) ?? METRIC_OPTIONS.cycling[0];
        const means = visibleBuckets.map((b) => {
          const st = metric === "retention" ? b.retentionStats! : b.bucket.stats[metric];
          return {
            value: st.mean ?? 0,
            n: st.n,
            sd: st.n >= 2 ? st.sd : null,
            bucketId: b.bucket.bucketId,
            condition: b.conditionLabel,
          };
        });
        // Real member points (NO excluded grey-X points!)
        const memberPoints: { value: [number, number]; name: string; isRep: boolean; fileId: number }[] = [];
        visibleBuckets.forEach((b, idx) => {
          for (const m of b.bucket.members) {
            if (m.status !== "valid") continue;
            if (metric === "retention" && m.unreachedCutoff) continue;
            const v = readCellValue(m.row, "cycling", metric, rateStageKey).value;
            if (v == null || !Number.isFinite(v)) continue;
            memberPoints.push({
              value: [v, idx],
              name: m.row.fileName,
              isRep: m.isRep,
              fileId: m.row.fileId,
            });
          }
        });

        const errorData = means.map((m, idx) => [idx, m.value, m.sd ?? 0]);

        chart.setOption({
          animation: false,
          grid: { left: 16, right: 24, top: 20, bottom: bottomInset ? 36 : 28, containLabel: true },
          tooltip: {
            trigger: "item",
            formatter: (param: { seriesName?: string; data?: Record<string, unknown>; name?: string }) => {
              if (param.seriesName === "均值") {
                const d = param.data as { value: number; n: number; sd: number | null; condition: string };
                const sdText = d.sd != null ? ` ± ${d.sd.toFixed(1)}` : "";
                return `${escapeHtml(param.name ?? "")}<br/>${escapeHtml(d.condition)}<br/>${escapeHtml(metricInfo.label)}: <b>${d.value.toFixed(1)}${sdText} ${escapeHtml(metricInfo.unit)}</b>（${d.n} 颗）`;
              }
              if (param.seriesName === "单颗") {
                const d = param.data as { value: [number, number]; name: string; isRep: boolean };
                return `${escapeHtml(d.name)}${d.isRep ? " ★代表" : ""}<br/>${escapeHtml(metricInfo.label)}: <b>${d.value[0].toFixed(1)} ${escapeHtml(metricInfo.unit)}</b>`;
              }
              return "";
            },
          },
          xAxis: {
            type: "value",
            min: 0,
            name: `${metricInfo.label} (${metricInfo.unit})`,
            nameLocation: "middle",
            nameGap: 18,
            axisLabel: { color: textColor, fontSize: 11 },
            splitLine: { lineStyle: { color: gridColor } },
          },
          yAxis: {
            type: "category",
            inverse: true,
            data: labels,
            axisLabel: { color: textColor, fontSize: 11, width: 150, overflow: "truncate" },
          },
          series: [
            {
              name: "均值",
              type: "bar",
              barMaxWidth: 20,
              data: means,
              itemStyle: { color: accent, opacity: 0.28, borderRadius: [0, 4, 4, 0] },
            },
            {
              name: "标准差",
              type: "custom",
              silent: true,
              renderItem: (_params: unknown, api: { value: (i: number) => number; coord: (p: [number, number]) => [number, number] }) => {
                const idx = api.value(0);
                const mean = api.value(1);
                const sd = api.value(2);
                if (!sd) return null;
                const lo = api.coord([Math.max(0, mean - sd), idx]);
                const hi = api.coord([mean + sd, idx]);
                return {
                  type: "group",
                  children: [
                    { type: "line", shape: { x1: lo[0], y1: lo[1], x2: hi[0], y2: hi[1] }, style: { stroke: textColor, lineWidth: 1.4 } },
                    { type: "line", shape: { x1: lo[0], y1: lo[1] - 4, x2: lo[0], y2: lo[1] + 4 }, style: { stroke: textColor, lineWidth: 1.4 } },
                    { type: "line", shape: { x1: hi[0], y1: hi[1] - 4, x2: hi[0], y2: hi[1] + 4 }, style: { stroke: textColor, lineWidth: 1.4 } },
                  ],
                };
              },
              data: errorData,
            },
            {
              name: "单颗",
              type: "scatter",
              data: memberPoints.map((pt) => ({
                ...pt,
                symbol: pt.isRep ? "path://M12 2l2.9 6.26L22 9.27l-5 4.87L18.18 21 12 17.77 5.82 21 7 14.14l-5-4.87 7.1-1.01L12 2z" : "circle",
                symbolSize: pt.isRep ? 12 : 7,
                itemStyle: { color: pt.isRep ? "#f59e0b" : accent },
              })),
            },
          ],
        });

        chart.on("click", (params) => {
          const d = (params.data && typeof params.data === "object") ? (params.data as { bucketId?: string; fileId?: number }) : null;
          if (params.seriesName === "单颗" && d?.fileId != null) {
            onLocateFile(d.fileId);
          } else if (d?.bucketId) {
            onLocateSample(d.bucketId);
          }
        });
      } else {
        const unit = visibleRows[0]?.val.unit ?? "";
        const metricLabel = visibleRows[0]?.val.label ?? "";
        const labels = visibleRows.map((x) => x.info ? `${x.info.sampleName} · ${x.row.fileName}` : x.row.fileName);
        const barData = visibleRows.map((x) => ({
          value: x.val.value as number,
          fileId: x.row.fileId,
          sampleName: x.info?.sampleName ?? "未归类",
          fileName: x.row.fileName,
        }));
        chart.setOption({
          animation: false,
          grid: { left: 16, right: 24, top: 18, bottom: bottomInset ? 36 : 28, containLabel: true },
          tooltip: {
            trigger: "item",
            formatter: (param: { data?: { value: number; sampleName: string; fileName: string } }) => {
              const d = param.data;
              if (!d) return "";
              return `${escapeHtml(d.sampleName)} · ${escapeHtml(d.fileName)}<br/>${escapeHtml(metricLabel)}: <b>${d.value.toFixed(2)} ${escapeHtml(unit)}</b>`;
            },
          },
          xAxis: {
            type: "value",
            min: 0,
            name: unit ? `${metricLabel} (${unit})` : metricLabel,
            nameLocation: "middle",
            nameGap: 18,
            axisLabel: { color: textColor, fontSize: 11 },
            splitLine: { lineStyle: { color: gridColor } },
          },
          yAxis: {
            type: "category",
            inverse: true,
            data: labels,
            axisLabel: { color: textColor, fontSize: 11, width: 160, overflow: "truncate" },
          },
          series: [
            {
              type: "bar",
              barMaxWidth: 18,
              data: barData,
              itemStyle: { color: accent, borderRadius: [0, 4, 4, 0] },
            },
          ],
        });
        chart.on("click", (params) => {
          const d = (params.data && typeof params.data === "object") ? (params.data as { fileId?: number }) : null;
          if (d?.fileId != null) onLocateFile(d.fileId);
        });
      }
    };

    mountChart();
    const observer = new ResizeObserver(() => {
      if (!chart) mountChart();
      else if (el.clientWidth > 0 && el.clientHeight > 0) chart.resize();
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      chart?.dispose();
    };
  }, [hasData, isSampleMode, metric, visibleBuckets, visibleRows, rateStageKey, bottomInset, onLocateFile, onLocateSample]);

  return (
    <div
      className={`flex shrink-0 flex-col border-t border-[var(--divider)] bg-[var(--bg-panel)] px-3 pt-2 ${bottomInset ? "h-[288px] pb-16" : "h-[240px] pb-2"}`}
      data-slim-chart="true"
    >
      <div className="mb-1 flex flex-wrap items-center gap-2 text-[11px]">
        <span className="font-semibold text-[var(--text-secondary)]">
          {isSampleMode ? "按样品统计图（均值 ± 标准差 · 单颗 · ★代表）" : "单颗对比横条图"}
        </span>
        {testFilter === "cycling" && (
          <div className="inline-flex items-center gap-1">
            {METRIC_OPTIONS.cycling.map((opt) => (
              <button
                key={opt.key}
                type="button"
                className="hub-chip h-[20px] px-2 text-[10.5px]"
                aria-pressed={metric === opt.key}
                onClick={() => onMetricChange(opt.key)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
        {hasSelection && (
          <span className="hub-inline-chip hub-inline-chip-accent">只看已选 {selectedIds.size} 份</span>
        )}
        {cutoffCycle != null && testFilter === "cycling" && (
          <span className="hub-inline-chip">统一第 {cutoffCycle} 圈</span>
        )}
      </div>

      {showRetentionUnaligned && !hasData ? (
        <div className="hub-muted flex flex-1 items-center justify-center text-[12px]">
          各样品终点圈数或起始圈不一致，请在「保持率」列头指定「统一看第几圈」后再比较。
        </div>
      ) : !hasData ? (
        <div className="hub-muted flex flex-1 items-center justify-center text-[12px]">
          当前筛选下暂无可对比的数值。
        </div>
      ) : (
        <div ref={elRef} className="min-h-0 flex-1 w-full" />
      )}
    </div>
  );
}
