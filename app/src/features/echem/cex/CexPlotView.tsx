/** 单文件与对比视图复用的蓝电曲线渲染器与 V-Q 摘要表。 */

import { useMemo, type MutableRefObject } from "react";
import { Copy } from "lucide-react";
import { Button } from "../../../components/controls";
import { t } from "../../../i18n";
import { useUiStore } from "../../../stores";
import { ecPublicationAxis } from "../../plot/publicationLabels";
import { EcLineChart, type EcChartExportActions, type EcChartMode, type EcSeries } from "../EcLineChart";
import { resolvePlotAxisRanges, type EcPlotStyle } from "../plotStyle";
import { formatOrdinalCycle } from "./cycleSelection";
import {
  elapsed,
  errorText,
  scaled,
  unitLabel,
  type CexCycle,
  type CexLocation,
  type CexPlotKind,
  type CexSeries,
  type Unit,
} from "./model";
import { sampleCategoricalStyle, sampleSequentialColor } from "./palettes";
import { buildVqSummaryRow, type VqCycleSummary } from "./vqMetrics";

export const PLOT_AXES: Record<CexPlotKind, { x: string; y: string; u?: Unit; second?: string; secondUnit?: Unit }> = {
  time: { x: "测试时间", y: "电压", u: "V", second: "电流", secondUnit: "mA" },
  voltageCapacity: { x: "比容量", y: "电压", u: "V" },
  cycles: { x: "循环序号", y: "容量", u: "mAh", second: "效率 / 保持率", secondUnit: "%" },
  specificCycles: { x: "循环序号", y: "比容量", u: "mAh/g", second: "效率 / 保持率", secondUnit: "%" },
  steps: { x: "工步序号", y: "容量", u: "mAh", second: "能量", secondUnit: "mWh" },
};

const CYCLE_SYMBOLS: Record<string, EcSeries["symbol"]> = {
  充电: "circle",
  放电: "diamond",
  库仑效率: "triangle",
  容量保持率: "rect",
};

export function described(name: string, unit: Unit | undefined, base: boolean) {
  return unit ? name + " (" + unitLabel(unit, base) + ")" : name;
}

function parseCycleNumberFromSeries(source: CexSeries): number | null {
  if (source.cycle != null && Number.isInteger(source.cycle)) return source.cycle;
  const m = /第\s*(\d+)\s*圈/.exec(source.group ?? source.name);
  return m ? Number(m[1]) : null;
}

function isDischargeSeries(source: CexSeries): boolean {
  if (source.direction) return source.direction === "discharge";
  return /放电/.test(source.name);
}

export function CexPlot({
  result,
  kind,
  base,
  mode,
  focus,
  locate,
  exportName,
  plotStyle,
  paperPreview = false,
  exportTriggerRef,
  exportActionsRef,
  onAxisTitleClick,
  onLegendClickRename,
  isMultiSample = false,
  aliasByDocId,
  colorOverrides,
}: {
  result: CexSeries[];
  kind: CexPlotKind;
  base: boolean;
  mode: EcChartMode;
  focus?: CexLocation | null;
  locate?: (number: number) => void;
  exportName?: string;
  plotStyle: EcPlotStyle;
  paperPreview?: boolean;
  exportTriggerRef?: MutableRefObject<(() => void) | null>;
  exportActionsRef?: MutableRefObject<EcChartExportActions | null>;
  onAxisTitleClick?: (axis: "x" | "y1" | "y2") => void;
  onLegendClickRename?: (seriesName: string) => void;
  isMultiSample?: boolean;
  aliasByDocId?: Record<string, string>;
  colorOverrides?: Record<string, string>;
}) {
  const axes = PLOT_AXES[kind];
  const axisResolved = useMemo(() => resolvePlotAxisRanges(plotStyle), [plotStyle]);

  const series = useMemo<EcSeries[]>(() => {
    const groups = new Map<string, number>();
    const docIds = new Map<string, number>();
    for (const source of result) {
      const group = source.group ?? source.id;
      if (!groups.has(group)) groups.set(group, groups.size);
      const docId = source.id.split(":")[0];
      if (!docIds.has(docId)) docIds.set(docId, docIds.size);
    }
    const groupTotal = groups.size;
    const isVq = kind === "voltageCapacity";
    const dischargeDashed = plotStyle.chargeDischargeStyle === "dischargeDashed";
    const labels = new Map<string, number>();

    return result.map((source) => {
      const group = source.group ?? source.id;
      const docId = source.id.split(":")[0];
      const axisUnit = source.axis === 1 ? axes.secondUnit : axes.u;
      const isDis = isDischargeSeries(source);
      const cycleNum = parseCycleNumberFromSeries(source);

      let color: string;
      let lineType: EcSeries["lineType"] = "solid";
      let symbol: EcSeries["symbol"] | undefined =
        kind === "cycles" || kind === "specificCycles" ? CYCLE_SYMBOLS[source.name] : undefined;

      if (isVq && !isMultiSample) {
        // 单电池 V-Q 演化：始终使用连续科研渐变色阶，同圈充放电共用同色。
        color = sampleSequentialColor(
          plotStyle.sequentialPalette,
          groups.get(group) ?? 0,
          groupTotal,
        );
      } else if (isMultiSample) {
        const cat = sampleCategoricalStyle(plotStyle.categoricalPalette, docIds.get(docId) ?? 0);
        color = colorOverrides?.[docId] || cat.color;
        lineType = cat.lineType;
        symbol = symbol ?? cat.symbol;
      } else {
        const cat = sampleCategoricalStyle(plotStyle.categoricalPalette, groups.get(group) ?? 0);
        color = cat.color;
        lineType = cat.lineType;
        symbol = symbol ?? cat.symbol;
      }

      let name = source.name;
      if (isVq) {
        const dirText = plotStyle.language === "en"
          ? (isDis ? "Discharge" : "Charge")
          : (isDis ? "放电" : "充电");
        if (isMultiSample) {
          const sampleLabel = aliasByDocId?.[docId] || source.group?.split(" · ")[0] || source.name;
          const cycTag = cycleNum != null ? formatOrdinalCycle(cycleNum, plotStyle.language) : "";
          const baseName = cycTag ? `${sampleLabel} (${cycTag})` : sampleLabel;
          name = plotStyle.mergeCycleLegend ? baseName : `${baseName} · ${dirText}`;
        } else {
          const cycTag = cycleNum != null ? formatOrdinalCycle(cycleNum, plotStyle.language) : group;
          name = plotStyle.mergeCycleLegend ? cycTag : `${cycTag} · ${dirText}`;
        }
      } else {
        const labelCount = (labels.get(source.name) ?? 0) + 1;
        labels.set(source.name, labelCount);
        name = source.name + (labelCount > 1 ? " (" + labelCount + ")" : "");
      }

      const dashed = isVq ? (dischargeDashed && isDis) : source.dashed;
      return {
        key: source.id,
        name,
        yAxisIndex: source.axis,
        data: source.points.map(([x, y]) => [
          isVq ? scaled(x, "mAh/g", base) ?? x : x,
          scaled(y, axisUnit, base),
        ]),
        recordNumbers: source.points.map((point) => point[2]),
        color,
        dashed,
        lineType: dashed ? "dashed" : lineType,
        symbol,
      };
    });
  }, [result, axes, base, kind, plotStyle, isMultiSample, aliasByDocId, colorOverrides]);

  const record = focus?.record;
  const recordX = record && (kind === "time" ? record.time
    : kind === "voltageCapacity" ? scaled(record.specificCapacity, "mAh/g", base) : null);
  const focusedPoint = useMemo(() => record && recordX != null ? {
    x: recordX, y: [record.voltage, kind === "time" ? scaled(record.current, "mA", base) : null] as [number | null, number | null],
  } : null, [recordX, record, kind, base]);

  const xLabel = ecPublicationAxis(
    described(axes.x, kind === "voltageCapacity" ? "mAh/g" : undefined, base),
    plotStyle.language,
  );
  const y1Label = ecPublicationAxis(described(axes.y, axes.u, base), plotStyle.language);
  const y2Label = axes.second
    ? ecPublicationAxis(described(axes.second, axes.secondUnit, base), plotStyle.language)
    : undefined;

  return (
    <EcLineChart
      series={series}
      mode={mode}
      height="100%"
      xName={xLabel}
      y1Name={y1Label}
      y2Name={y2Label}
      formatX={kind === "time" ? elapsed : undefined}
      xMinInterval={kind === "time" || kind === "voltageCapacity" ? undefined : 1}
      xRange={axisResolved.xRange}
      y1Range={axisResolved.y1Range}
      y2Range={axisResolved.y2Range}
      xInterval={axisResolved.xInterval}
      y1Interval={axisResolved.y1Interval}
      zeroLine={false}
      symmetricY={false}
      plotStyle={plotStyle}
      paperPreview={paperPreview}
      hideFloatingExport={Boolean(exportTriggerRef || exportActionsRef)}
      exportTriggerRef={exportTriggerRef}
      exportActionsRef={exportActionsRef}
      onAxisTitleClick={onAxisTitleClick}
      onLegendClickRename={onLegendClickRename}
      focusedPoint={focusedPoint}
      onRecord={locate ? (num) => locate(num) : undefined}
      exportName={exportName}
    />
  );
}

function fmtNum(value: number | null, digits = 2): string {
  return value == null || !Number.isFinite(value) ? "—" : value.toFixed(digits);
}

/** 单电池比容量–电压图下方的电化学摘要表（支持嵌入 Inspector 分析抽屉或独立折叠显示）。 */
export function VqSummaryTable({ cycleRows, embedded = false }: { cycleRows: CexCycle[]; embedded?: boolean }) {
  const notify = useUiStore((s) => s.showToast);
  const rows = useMemo<VqCycleSummary[]>(
    () => cycleRows.map((row) => buildVqSummaryRow(row)),
    [cycleRows],
  );
  if (!rows.length) return null;
  const vs = t.ecPlot.vqSummary;

  async function copyTable() {
    const header = [
      vs.cycle, vs.sqCharge, vs.sqDischarge, vs.ce, vs.avgChargeV, vs.avgDischargeV, vs.deltaV,
    ];
    const body = rows.map((r) => [
      String(r.cycle),
      fmtNum(r.sqCharge, 2),
      fmtNum(r.sqDischarge, 2),
      fmtNum(r.efficiency, 2),
      fmtNum(r.avgChargeV, 4),
      fmtNum(r.avgDischargeV, 4),
      fmtNum(r.polarizationMv, 1),
    ]);
    const tsv = [header, ...body].map((line) => line.join("\t")).join("\n");
    try {
      await navigator.clipboard.writeText(tsv);
      notify("success", vs.copied);
    } catch (err) {
      notify("error", errorText(err));
    }
  }

  const tableBody = (
    <div className={embedded ? "max-h-60 overflow-auto rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)]" : "max-h-36 overflow-auto border-t border-[var(--divider)]"}>
      <table className="w-full text-left text-[11px] tabular-nums">
        <thead className="sticky top-0 bg-[var(--bg-sidebar)] text-[var(--text-secondary)]">
          <tr>
            <th className="whitespace-nowrap px-2 py-1">{vs.cycle}</th>
            <th className="whitespace-nowrap px-2 py-1">{vs.sqCharge}</th>
            <th className="whitespace-nowrap px-2 py-1">{vs.sqDischarge}</th>
            <th className="whitespace-nowrap px-2 py-1">{vs.ce}</th>
            <th className="whitespace-nowrap px-2 py-1">{vs.avgChargeV}</th>
            <th className="whitespace-nowrap px-2 py-1">{vs.avgDischargeV}</th>
            <th className="whitespace-nowrap px-2 py-1">{vs.deltaV}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.cycle} className="border-t border-[var(--divider)]">
              <td className="whitespace-nowrap px-2 py-1 font-medium">C{r.cycle}</td>
              <td className="whitespace-nowrap px-2 py-1">{fmtNum(r.sqCharge, 2)}</td>
              <td className="whitespace-nowrap px-2 py-1">{fmtNum(r.sqDischarge, 2)}</td>
              <td className="whitespace-nowrap px-2 py-1">{fmtNum(r.efficiency, 2)}</td>
              <td className="whitespace-nowrap px-2 py-1">{fmtNum(r.avgChargeV, 4)}</td>
              <td className="whitespace-nowrap px-2 py-1">{fmtNum(r.avgDischargeV, 4)}</td>
              <td className="whitespace-nowrap px-2 py-1">{fmtNum(r.polarizationMv, 1)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  if (embedded) {
    return (
      <div className="space-y-1.5 text-[11px]">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-[var(--text-secondary)]">{vs.title(rows.length)}</span>
          <Button kind="ghost" className="h-6 px-2 text-[11px]" onClick={() => void copyTable()}>
            <Copy size={11} />
            {vs.copy}
          </Button>
        </div>
        {tableBody}
      </div>
    );
  }

  return (
    <details className="shrink-0 border-t border-[var(--divider)] bg-[var(--bg-sidebar)]/40 text-[11px]">
      <summary className="flex cursor-pointer select-none items-center justify-between gap-2 px-3 py-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
        <span className="font-medium">{vs.title(rows.length)}</span>
        <Button
          kind="ghost"
          className="h-6 px-2 text-[11px]"
          onClick={(e) => {
            e.preventDefault();
            void copyTable();
          }}
        >
          <Copy size={11} />
          {vs.copy}
        </Button>
      </summary>
      {tableBody}
    </details>
  );
}
