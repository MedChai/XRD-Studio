import * as echarts from "echarts";
import { useEffect, useMemo, useRef } from "react";
import { t } from "../../../i18n";
import { escapeHtml, isCexSummary, isCvSummary, isEisSummary, type OverviewRow } from "../../echem/overview/model";
import type { ReplicateMetricKey } from "../../echem/overview/replicates";
import { cycleAtTarget, readRateStageSq, type SlimBucketRow, type SlimSampleInfo, type SlimTestFilter, type SlimViewMode } from "./slimOverviewModel";

const ct = t.slimOverview.chart;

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
  cutoffCycle: number | null,
): { value: number | null; unit: string; label: string } {
  if (testFilter === "cycling" && isCexSummary(row)) {
    const endpoint = cycleAtTarget(row, cutoffCycle)!;
    const hasMass = row.summary.massMg != null && row.summary.massMg > 0;
    if (metric === "firstSqDischarge") return { value: hasMass ? row.summary.firstSqDischarge : null, unit: "mAh/g", label: "首放" };
    if (metric === "ice") return { value: row.summary.ice, unit: "%", label: "首效" };
    if (metric === "endSqDischarge") return { value: hasMass ? endpoint.endSqDischarge : null, unit: "mAh/g", label: "末放" };
    if (metric === "retention") return { value: endpoint.retention, unit: "%", label: "保持率" };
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
      val: readCellValue(r, testFilter, metric, rateStageKey, cutoffCycle),
    })).filter((x) => x.val.value != null && Number.isFinite(x.val.value));
  }, [rows, hasSelection, selectedIds, sampleMap, testFilter, metric, rateStageKey, cutoffCycle]);

  const visibleBuckets = useMemo(() => {
    return buckets
      .filter((b) => (metric === "retention" ? b.retentionAligned && b.retentionStats && b.retentionStats.n > 0 : b.bucket.stats[metric].n > 0));
  }, [buckets, metric]);

  const hasData = isSampleMode ? visibleBuckets.length > 0 : visibleRows.length > 0;

  useEffect(() => {
    const el = elRef.current;
    if (!el || !hasData) return;
    const style = getComputedStyle(document.documentElement);
    const readVar = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
    const textColor = readVar("--text-secondary", "currentColor");
    const gridColor = readVar("--plot-grid", "var(--divider)");
    const accent = readVar("--accent", "var(--text-primary)");
    const repColor = readVar("--warning", accent);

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
            value: st.mean,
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
            if ((metric === "retention" || metric === "endSqDischarge") && m.unreachedCutoff) continue;
            const v = readCellValue(m.row, "cycling", metric, rateStageKey, cutoffCycle).value;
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
          grid: { left: 16, right: 24, top: 16, bottom: bottomInset ? 50 : 42, containLabel: true },
          tooltip: {
            trigger: "item",
            formatter: (param: { seriesName?: string; data?: Record<string, unknown>; name?: string }) => {
              if (param.seriesName === ct.seriesMean) {
                const d = param.data as { value: number; n: number; sd: number | null; condition: string };
                const sdText = d.sd != null ? ` ± ${d.sd.toFixed(1)}` : "";
                return `${escapeHtml(param.name ?? "")}<br/>${escapeHtml(d.condition)}<br/>${escapeHtml(metricInfo.label)}: <b>${d.value.toFixed(1)}${sdText} ${escapeHtml(metricInfo.unit)}</b>（${d.n} 颗）`;
              }
              if (param.seriesName === ct.seriesCell) {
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
            nameGap: 28,
            nameTextStyle: { color: textColor, fontSize: 11 },
            axisLabel: { color: textColor, fontSize: 11, margin: 8 },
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
              name: ct.seriesMean,
              type: "bar",
              barMaxWidth: 20,
              data: means,
              itemStyle: { color: accent, opacity: 0.28, borderRadius: [0, 4, 4, 0] },
            },
            {
              name: ct.seriesSd,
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
              name: ct.seriesCell,
              type: "scatter",
              data: memberPoints.map((pt) => ({
                ...pt,
                symbol: pt.isRep ? "path://M12 2l2.9 6.26L22 9.27l-5 4.87L18.18 21 12 17.77 5.82 21 7 14.14l-5-4.87 7.1-1.01L12 2z" : "circle",
                symbolSize: pt.isRep ? 12 : 7,
                itemStyle: { color: pt.isRep ? repColor : accent },
              })),
            },
          ],
        });

        chart.on("click", (params) => {
          const d = (params.data && typeof params.data === "object") ? (params.data as { bucketId?: string; fileId?: number }) : null;
          if (params.seriesName === ct.seriesCell && d?.fileId != null) {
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
          sampleName: x.info?.sampleName ?? ct.unlinked,
          fileName: x.row.fileName,
        }));
        chart.setOption({
          animation: false,
          grid: { left: 16, right: 24, top: 16, bottom: bottomInset ? 50 : 42, containLabel: true },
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
            nameGap: 28,
            nameTextStyle: { color: textColor, fontSize: 11 },
            axisLabel: { color: textColor, fontSize: 11, margin: 8 },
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
  }, [hasData, isSampleMode, metric, visibleBuckets, visibleRows, rateStageKey, cutoffCycle, bottomInset, onLocateFile, onLocateSample]);

  return (
    <div
      className={`flex shrink-0 flex-col border-t border-[var(--divider)] bg-[var(--bg-panel)] px-3 pt-2 ${bottomInset ? "h-[296px] pb-16" : "h-[248px] pb-2"}`}
      data-slim-chart="true"
    >
      <div className="mb-1 flex flex-wrap items-center gap-2 text-[11px]">
        <span className="font-semibold text-[var(--text-secondary)]">
          {isSampleMode ? ct.sampleTitle : ct.cellTitle}
        </span>
        {testFilter === "cycling" && (
          <div className="inline-flex items-center gap-1">
            {METRIC_OPTIONS.cycling.map((opt) => (
              <button
                key={opt.key}
                type="button"
                className="hub-chip h-[22px] px-2 text-[11px]"
                aria-pressed={metric === opt.key}
                onClick={() => onMetricChange(opt.key)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
        {hasSelection && (
          <span className="hub-inline-chip hub-inline-chip-accent">{ct.onlySelected(selectedIds.size)}</span>
        )}
        {cutoffCycle != null && testFilter === "cycling" && (
          <span className="hub-inline-chip">{ct.unifiedCycle(cutoffCycle)}</span>
        )}
      </div>

      {showRetentionUnaligned && !hasData ? (
        <div className="hub-muted flex flex-1 items-center justify-center text-[12px]">
          {ct.retentionUnaligned}
        </div>
      ) : !hasData ? (
        <div className="hub-muted flex flex-1 items-center justify-center text-[12px]">
          {ct.noData}
        </div>
      ) : (
        <div ref={elRef} className="min-h-0 flex-1 w-full" />
      )}
    </div>
  );
}
