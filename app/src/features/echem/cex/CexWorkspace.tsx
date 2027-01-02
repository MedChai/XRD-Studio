/** 电化学统一工作区（Item 38：单行 46px L1 主顶栏 + 38px L2 轻量语境条 + L3 可折叠 Inspector + 底部液态玻璃悬浮数据表）。 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  Activity,
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Archive,
  Clock,
  Download,
  Info,
  FileText,
  FolderOpen,
  Layers,
  Loader2,
  Pencil,
  SlidersHorizontal,
  Table2,
} from "lucide-react";
import { Button, Segmented } from "../../../components/controls";
import { cn } from "../../../components/cn";
import { t } from "../../../i18n";
import { exportCexOriginCsv } from "../../../services/exports";
import { useSelectionStore, useUiStore } from "../../../stores";
import { useHubStore } from "../../hub/store";
import { openHubOverview } from "../../hub/performance/openHubOverview";
import { ChiLegacyPanel } from "../ChiLegacyPanel";
import { cexArchiveItem, useEcArchive } from "../EcArchiveDialog";
import { EcFloatingDataSheet } from "../EcFloatingDataSheet";
import { EcInspectorDrawer } from "../EcInspectorDrawer";
import type { EcChartExportActions, EcChartMode } from "../EcLineChart";
import { EcUnifiedExportMenu, type EcExportCapabilities } from "../EcUnifiedExportMenu";
import { chooseEcFiles, returnFromWorkspace } from "../open";
import { samePath } from "../tabs";
import { ChiCompareView, ChiDocumentView } from "../chi/ChiWorkspace";
import { useChiSession } from "../chi/session";
import { CexComparisonView } from "./CexComparisonView";
import { CexCycleOverview } from "./CexCycleOverview";
import { CexDataPane } from "./CexDataPane";
import { CexExportDialog, CexInfoDialog, CexMassDialog } from "./CexDialogs";
import { CexDqdvView } from "./CexDqdvView";
import { CexGittView } from "./CexGittView";
import { CexPlot, VqSummaryTable } from "./CexPlotView";
import { CexRateView } from "./CexRateView";
import { CycleSelector } from "./CycleSelector";
import { parseCycleExpression, stepSelectedCycles } from "./cycleSelection";
import {
  cexCommand,
  errorText,
  formatValue,
  unitLabel,
  type CexDirectionFilter,
  type CexDocument,
  type CexLocation,
} from "./model";
import { sampleCategoricalStyle } from "./palettes";
import { useCexSession } from "./session";
import { useCexPlot } from "./useCexPlot";
import { buildOriginWideCsv, buildVqSummaryRow, suggestShortSampleName, type OriginColumnSpec } from "./vqMetrics";
import { useEcWorkspaceStore, useViewPlotStyle, type EcCexView } from "./workspaceStore";

function EmptyPlot({ label, action }: { label: string; action?: ReactNode }) {
  return (
    <div role="status" className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-[13px] text-[var(--text-secondary)]">
      <span>{label}</span>
      {action}
    </div>
  );
}

/** 首次访问才挂载，之后保留子视图的局部状态和图表实例。 */
function KeepView({ visible, children }: { visible: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(visible);
  if (visible && !visited) setVisited(true);
  if (!visited) return null;
  return <div hidden={!visible} className="flex min-h-0 flex-1 flex-col">{children}</div>;
}

/** 单电池 V-Q（默认首圈比容量–电压）视图：L2 语境条 + 大 ECharts 画布 + 底部液态玻璃悬浮数据表 + L3 Inspector。 */
function CexSingleVqView({
  doc,
  active,
  checkedCount,
  onExportCapabilities,
  onEditMass,
  onOpenWorkInfo,
  onOpenRawExport,
}: {
  doc: CexDocument;
  active: boolean;
  checkedCount: number;
  onExportCapabilities: (caps: EcExportCapabilities) => void;
  onEditMass: (doc: CexDocument) => void;
  onOpenWorkInfo: (doc: CexDocument) => void;
  onOpenRawExport: (doc: CexDocument, cycles: string) => void;
}) {
  const size = doc.counts.cycles;
  const [plotStyle] = useViewPlotStyle("vq");
  const patchPlotStyle = useEcWorkspaceStore((s) => s.patchPlotStyle);
  const paperViewMode = useEcWorkspaceStore((s) => s.paperViewMode);
  const openInspectorForAxis = useEcWorkspaceStore((s) => s.openInspectorForAxis);
  const setDataSheetOpen = useEcWorkspaceStore((s) => s.setDataSheetOpen);
  const vqScope = useEcWorkspaceStore((s) => s.vqScope);
  const setVqScope = useEcWorkspaceStore((s) => s.setVqScope);

  const [cyclesExpr, setCyclesExpr] = useState("1");
  const [vcDirection, setVcDirection] = useState<CexDirectionFilter>("both");
  const [ignoreRest, setIgnoreRest] = useState(true);
  const [mode, setMode] = useState<EcChartMode>("line");
  const [focus, setFocus] = useState<CexLocation | null>(null);
  const lastSeek = useRef(0);
  const exportActionsRef = useRef<EcChartExportActions | null>(null);

  useEffect(() => {
    setCyclesExpr("1");
    setFocus(null);
  }, [doc.id]);

  const appliedCycles = cyclesExpr.trim() || "1";
  const missingMass = doc.massMg == null;
  const request = useMemo(
    () => ({
      key: [doc.id, "voltageCapacity", appliedCycles, vcDirection, ignoreRest, doc.massMg ?? "none"].join(":"),
      id: doc.id,
      kind: "voltageCapacity" as const,
      first: 1,
      last: size || 1,
      cycles: appliedCycles,
      direction: vcDirection,
      ignoreRest,
      preview: false,
    }),
    [doc.id, size, appliedCycles, vcDirection, ignoreRest, doc.massMg],
  );
  const plot = useCexPlot(request);
  const currentPlot = plot?.key === request.key;
  const hasSeries = Boolean(
    plot?.kind === "voltageCapacity" && plot.series.some((item) => item.points.some((point) => point[1] != null)),
  );

  const locate = useCallback(
    (number: number) => {
      const seq = ++lastSeek.current;
      void cexCommand<CexLocation>("locate", { id: doc.id, number }).then(
        (location) => {
          if (seq !== lastSeek.current) return;
          setFocus(location);
          setDataSheetOpen(true);
        },
        (err: unknown) => {
          if (seq === lastSeek.current) useUiStore.getState().showToast("error", errorText(err));
        },
      );
    },
    [doc.id, setDataSheetOpen],
  );

  const handleStep = useCallback(
    (delta: -1 | 1) => {
      if (size <= 0) return;
      const parsed = parseCycleExpression(appliedCycles, size).cycles;
      const baseList = parsed.length ? parsed : [1];
      const next = stepSelectedCycles(baseList, delta, size);
      setCyclesExpr(next.join(","));
    },
    [appliedCycles, size],
  );

  const handleExportOrigin = useCallback(async () => {
    const notify = useUiStore.getState().showToast;
    if (missingMass) {
      notify("error", "当前电池未填写活性物质质量，请先补填质量再导出 V-Q Origin 宽表");
      return;
    }
    try {
      const buildClientVqCsv = () => {
        const cols: OriginColumnSpec[] = [];
        for (const s of plot?.kind === "voltageCapacity" ? plot.series : []) {
          const isDis = s.direction === "discharge" || /放电/.test(s.name);
          const tag = `${s.cycle != null ? `C${s.cycle}` : s.group ?? s.name}_${isDis ? "Dis" : "Chg"}`;
          cols.push({ longName: `Q_${tag}`, unit: "mAh/g", comment: s.name, values: s.points.map(([x]) => x) });
          cols.push({ longName: `V_${tag}`, unit: "V", comment: s.name, values: s.points.map(([, y]) => y) });
        }
        return buildOriginWideCsv(cols);
      };
      const res = await exportCexOriginCsv(
        "cex.export_vq_origin",
        `${doc.name}-VQ-Origin.csv`,
        {
          direction: vcDirection,
          ignoreRest,
          sources: [{ id: doc.id, label: doc.name, cycles: appliedCycles }],
        },
        buildClientVqCsv,
      );
      if (!res.cancelled) {
        notify(res.ok ? "success" : "error", res.ok ? t.ecPlot.dqdv.originExported : (res.error ?? "导出失败"));
      }
    } catch (err) {
      notify("error", errorText(err));
    }
  }, [missingMass, plot, doc.id, doc.name, vcDirection, ignoreRest, appliedCycles]);

  useEffect(() => {
    if (!active) return;
    const ready = Boolean(currentPlot && !missingMass && hasSeries);
    onExportCapabilities({
      canQuickImage: ready,
      onQuickPng: () => void exportActionsRef.current?.quickPng(),
      onQuickSvg: () => void exportActionsRef.current?.quickSvg(),
      canOriginCsv: ready,
      originLabel: "导出 V-Q Origin 宽表 CSV",
      onOriginCsv: () => void handleExportOrigin(),
      canPublication: ready,
      onPublication: () => exportActionsRef.current?.openPublication(),
      canRawExport: true,
      rawLabel: "导出蓝电原始多级表…",
      onRawExport: () => onOpenRawExport(doc, size ? `1-${size}` : ""),
    });
  }, [active, currentPlot, missingMass, hasSeries, onExportCapabilities, handleExportOrigin, onOpenRawExport, doc, size]);

  const firstSummary = useMemo(() => {
    if (plot?.kind !== "voltageCapacity" || !plot.cycleRows?.length) return null;
    return buildVqSummaryRow(plot.cycleRows[0]);
  }, [plot]);

  const cycleLabel = useMemo(() => {
    const parsed = parseCycleExpression(appliedCycles, Math.max(size, 1)).cycles;
    if (!parsed.length) return appliedCycles;
    if (parsed.length === 1) return `第 ${parsed[0]} 圈`;
    if (parsed.length <= 4) return `C${parsed.join(",")}`;
    return `${parsed.length} 圈 (C${parsed[0]}…C${parsed[parsed.length - 1]})`;
  }, [appliedCycles, size]);

  const analysisContent = (
    <div className="space-y-3">
      <div className="space-y-2 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5">
        <div className="text-[11px] font-semibold text-[var(--text-secondary)]">V-Q 曲线设置</div>
        <label className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
          <span>线型</span>
          <select
            aria-label="绘图样式"
            className="cex-input h-6 text-[11px]"
            value={mode}
            onChange={(e) => setMode(e.target.value as EcChartMode)}
          >
            <option value="line">折线</option>
            <option value="lineAndPoints">点线</option>
            <option value="scatter">散点</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={plotStyle.chargeDischargeStyle === "dischargeDashed"}
            onChange={(e) =>
              patchPlotStyle({ chargeDischargeStyle: e.target.checked ? "dischargeDashed" : "solid" })
            }
          />
          <span>放电曲线用虚线区分</span>
        </label>
        <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
          <input type="checkbox" checked={ignoreRest} onChange={(e) => setIgnoreRest(e.target.checked)} />
          <span>忽略圈末静置段</span>
        </label>
      </div>
      {plot?.kind === "voltageCapacity" && plot.cycleRows && plot.cycleRows.length > 0 && (
        <VqSummaryTable cycleRows={plot.cycleRows} embedded />
      )}
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {/* L2 轻量单行语境条（38px，0 换行） */}
        <div
          data-ec-l2-strip="vq-single"
          className="flex h-[38px] shrink-0 items-center gap-2 overflow-x-auto border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/55 px-3 text-[12px]"
        >
          {checkedCount >= 2 && (
            <Segmented<"single" | "multi">
              value={vqScope}
              onChange={setVqScope}
              options={[
                { value: "single", label: "单电池跳圈" },
                { value: "multi", label: `多电池 (${checkedCount})` },
              ]}
            />
          )}

          {size > 0 && (
            <div className="inline-flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                aria-label="上一圈"
                title="所有已选圈号 -1"
                onClick={() => handleStep(-1)}
                className="tr flex h-7 w-6 items-center justify-center rounded-l-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
              >
                <ChevronLeft size={12} />
              </button>
              <Popover.Root>
                <Popover.Trigger asChild>
                  <button
                    type="button"
                    data-ec-vq-cycle-trigger="true"
                    className="inline-flex h-7 items-center gap-1 border-y border-[var(--divider)] bg-[var(--bg-panel)] px-2.5 text-[11px] font-medium tabular-nums text-[var(--text-primary)] hover:bg-[var(--hover)]"
                  >
                    <span>{cycleLabel}</span>
                    <ChevronDown size={11} className="text-[var(--text-secondary)]" />
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content align="start" sideOffset={6} className="capsule-popover z-50 w-[440px] max-w-[92vw] p-3">
                    <CycleSelector
                      total={size}
                      value={cyclesExpr}
                      onChange={(value) => setCyclesExpr(value.trim() || "1")}
                      ariaLabel="比容量曲线选圈器"
                    />
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
              <button
                type="button"
                aria-label="下一圈"
                title="所有已选圈号 +1"
                onClick={() => handleStep(1)}
                className="tr flex h-7 w-6 items-center justify-center rounded-r-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--hover)]"
              >
                <ChevronRight size={12} />
              </button>
            </div>
          )}

          <select
            aria-label="充放电方向"
            className="cex-input h-7 shrink-0 text-[11px]"
            value={vcDirection}
            onChange={(event) => setVcDirection(event.target.value as CexDirectionFilter)}
          >
            <option value="both">充放电</option>
            <option value="charge">仅充电</option>
            <option value="discharge">仅放电</option>
          </select>

          <span className="flex-1" />

          {firstSummary && (
            <div className="hidden shrink-0 items-center gap-3 text-[11px] tabular-nums text-[var(--text-secondary)] lg:flex">
              {firstSummary.sqDischarge != null && (
                <span>
                  C{firstSummary.cycle} 放电 <strong className="text-[var(--text-primary)]">{firstSummary.sqDischarge.toFixed(1)}</strong> mAh/g
                </span>
              )}
              {firstSummary.efficiency != null && (
                <span>
                  CE <strong className="text-[var(--text-primary)]">{firstSummary.efficiency.toFixed(1)}%</strong>
                </span>
              )}
              {firstSummary.polarizationMv != null && (
                <span>
                  ΔV <strong className="text-[var(--text-primary)]">{firstSummary.polarizationMv.toFixed(0)} mV</strong>
                </span>
              )}
            </div>
          )}
        </div>

        {/* 主画布（完整呼吸空间，不再有 49% 硬分屏！） */}
        <div className="relative min-h-0 flex-1 p-2 pb-10">
          {missingMass ? (
            <EmptyPlot
              label="当前文件未设置活性物质质量，请先补填质量以绘制比容量–电压曲线"
              action={<Button kind="primary" onClick={() => onEditMass(doc)}>设置活性物质质量</Button>}
            />
          ) : hasSeries && plot?.kind === "voltageCapacity" ? (
            <CexPlot
              result={plot.series}
              kind="voltageCapacity"
              base={false}
              mode={mode}
              locate={locate}
              plotStyle={plotStyle}
              paperPreview={paperViewMode}
              onAxisTitleClick={openInspectorForAxis}
              exportActionsRef={exportActionsRef}
              focus={focus}
              exportName={currentPlot ? `${doc.name}-VQ` : undefined}
            />
          ) : (
            <EmptyPlot label={currentPlot ? (plot?.error ?? "该范围内没有可绘制的曲线") : "正在绘制 V-Q 曲线…"} />
          )}
        </div>

        {/* 主人拍板定案 #3：底部默认收起的液态玻璃悬浮数据表 */}
        <EcFloatingDataSheet
          doc={doc}
          first={1}
          last={size || 1}
          base={false}
          focus={focus}
          locate={locate}
          selectCycle={(cycleNum) => setCyclesExpr(String(cycleNum))}
        />
      </div>

      <EcInspectorDrawer
        viewKey="vq"
        styleConfig={{ paletteMode: "sequential", showChargeDischarge: true, hasY2: false }}
        analysisContent={analysisContent}
        focusedCex={doc}
        onEditMass={onEditMass}
        onOpenWorkInfo={onOpenWorkInfo}
      />
    </div>
  );
}

type ClassicKind = "time" | "steps" | "cycles" | "specificCycles";
const more = t.ecPlot.more;
const CLASSIC_VIEWS = ["time", "specificCycles", "cycles", "steps"] as const;

/** 经典单文件绘图共用圈段、缩览、浮层和导出，始终绑定当前文件。 */
function ClassicPlotView({
  kind,
  doc,
  active,
  onExportCapabilities,
  onEditMass,
  onOpenWorkInfo,
  onOpenRawExport,
}: {
  kind: ClassicKind;
  doc: CexDocument;
  active: boolean;
  onExportCapabilities: (caps: EcExportCapabilities) => void;
  onEditMass: (doc: CexDocument) => void;
  onOpenWorkInfo: (doc: CexDocument) => void;
  onOpenRawExport: (doc: CexDocument, cycles: string) => void;
}) {
  const size = doc.counts.cycles;
  const [plotStyle] = useViewPlotStyle(kind);
  const isCycle = kind === "cycles" || kind === "specificCycles";
  const missingMass = kind === "specificCycles" && doc.massMg == null;
  const [baseline, setBaseline] = useState("");
  const baseCycle = Number(baseline) || undefined;
  const paperViewMode = useEcWorkspaceStore((s) => s.paperViewMode);
  const openInspectorForAxis = useEcWorkspaceStore((s) => s.openInspectorForAxis);
  const setDataSheetOpen = useEcWorkspaceStore((s) => s.setDataSheetOpen);

  const [range, setRange] = useState({ first: 1, last: size || 1 });
  const [dragRange, setDragRange] = useState<typeof range | null>(null);
  const [fromDraft, setFromDraft] = useState("1");
  const [toDraft, setToDraft] = useState(String(size || 1));
  const [base, setBase] = useState(false);
  const [mode, setMode] = useState<EcChartMode>(isCycle ? "scatter" : "line");
  const [focus, setFocus] = useState<CexLocation | null>(null);
  const [recordWindow, setRecordWindow] = useState<{ first: number; end: number } | null>(null);
  const lastSeek = useRef(0);
  const exportActionsRef = useRef<EcChartExportActions | null>(null);

  useEffect(() => {
    setBaseline("");
    setRange({ first: 1, last: size || 1 });
    setFromDraft("1");
    setToDraft(String(size || 1));
    setDragRange(null);
    setRecordWindow(null);
    setFocus(null);
  }, [doc.id, size]);

  const activeRange = dragRange ?? range;
  const preview = dragRange != null;
  const request = useMemo(
    () => ({
      key: [doc.id, kind, doc.massMg, baseCycle, activeRange.first, activeRange.last, recordWindow?.first, recordWindow?.end, preview].join(":"),
      id: doc.id,
      kind,
      baseCycle,
      first: activeRange.first,
      last: activeRange.last,
      recordStart: !dragRange ? recordWindow?.first : undefined,
      recordEnd: !dragRange ? recordWindow?.end : undefined,
      preview,
    }),
    [doc.id, kind, doc.massMg, baseCycle, activeRange.first, activeRange.last, recordWindow?.first, recordWindow?.end, dragRange, preview],
  );
  const plot = useCexPlot(request);
  const currentPlot = plot?.key === request.key;
  const hasSeries = Boolean(plot?.kind === kind && plot.series.some((item) => item.points.some((p) => p[1] != null)));

  const setSection = useCallback((first: number, last: number) => {
    lastSeek.current++;
    setDragRange(null);
    setRange({ first, last });
    setFromDraft(String(first));
    setToDraft(String(last));
    setRecordWindow(null);
  }, []);

  const locate = useCallback(
    (number: number) => {
      const seq = ++lastSeek.current;
      void cexCommand<CexLocation>("locate", { id: doc.id, number }).then(
        (location) => {
          if (seq !== lastSeek.current) return;
          setFocus(location);
          setDataSheetOpen(true);
          if (location.cycle != null) {
            const target = location.cycle;
            setRecordWindow(null);
            setRange((old) => (target >= old.first && target <= old.last ? old : { first: target, last: target }));
          } else {
            const offset = Math.max(0, number - 25000);
            setRecordWindow({ first: offset, end: Math.min(doc.counts.records, offset + 50000) });
          }
        },
        (err: unknown) => {
          if (seq === lastSeek.current) useUiStore.getState().showToast("error", errorText(err));
        },
      );
    },
    [doc.id, doc.counts.records, setDataSheetOpen],
  );

  useEffect(() => {
    if (!active) return;
    const ready = Boolean(currentPlot && !preview && hasSeries && !missingMass);
    const exportCycle = async () => {
      if (!plot || !isCycle || !ready) return;
      const specific = kind === "specificCycles";
      const metric = specific ? "specificDischarge" : "discharge";
      const res = await exportCexOriginCsv("cex.compare_export_origin", `${doc.name}-${kind}-Origin.csv`, {
        metric, showCharge: true, showEfficiency: true, showRetention: true, baseUnits: base,
        sources: [{ id: doc.id, label: doc.name, cycles: `${range.first}-${range.last}`, baseCycle }],
      }, () => {
        const names = [specific ? "specificCharge" : "charge", metric, "CE", "retention"];
        const first = plot.series[0].points;
        return buildOriginWideCsv([
          { longName: "Cycle", unit: "", comment: "Cycle number", values: first.map(([x]) => x) },
          ...plot.series.map((line, i) => ({
            longName: `${doc.name}_${names[i]}`, comment: line.name,
            unit: line.axis ? "%" : specific ? "mAh/g" : unitLabel("mAh", base),
            values: line.points.map(([, y]) => y != null && !line.axis && !specific && base ? y / 1000 : y),
          })),
        ]);
      });
      if (!res.cancelled) useUiStore.getState().showToast(res.ok ? "success" : "error", res.ok ? t.ecPlot.dqdv.originExported : errorText(res.error));
    };
    onExportCapabilities({
      canQuickImage: ready,
      onQuickPng: () => void exportActionsRef.current?.quickPng(),
      onQuickSvg: () => void exportActionsRef.current?.quickSvg(),
      canPublication: ready,
      onPublication: () => exportActionsRef.current?.openPublication(),
      canOriginCsv: ready && isCycle,
      onOriginCsv: () => void exportCycle().catch((e) => useUiStore.getState().showToast("error", errorText(e))),
      canRawExport: true,
      rawLabel: "导出蓝电原始多级表…",
      onRawExport: () => onOpenRawExport(doc, size ? `${range.first}-${range.last}` : ""),
    });
  }, [active, currentPlot, preview, hasSeries, kind, isCycle, plot, base, baseCycle, missingMass, onExportCapabilities, onOpenRawExport, doc, size, range.first, range.last]);

  const a = Number(fromDraft);
  const b = Number(toDraft);
  const validRange = Number.isInteger(a) && Number.isInteger(b) && a >= 1 && b >= a && b <= size;

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          data-ec-l2-strip={kind}
          className="flex h-[38px] shrink-0 items-center gap-2 overflow-x-auto border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/55 px-3 text-[12px]"
        >
          <span className="shrink-0 font-medium text-[var(--text-primary)]">{more[kind]}</span>
          {size > 0 && (
            <div
              className="flex shrink-0 items-center gap-1 text-[11px] text-[var(--text-secondary)]"
              onKeyDown={(e) => { if (e.key === "Enter" && validRange) setSection(a, b); }}
            >
              <span>圈段</span>
              <input
                aria-label="起始圈"
                type="number"
                min={1}
                max={size}
                className="cex-input h-7 w-14 text-[11px] tabular-nums"
                value={fromDraft}
                onChange={(e) => setFromDraft(e.target.value)}
              />
              <span>–</span>
              <input
                aria-label="结束圈"
                type="number"
                min={1}
                max={size}
                className="cex-input h-7 w-14 text-[11px] tabular-nums"
                value={toDraft}
                onChange={(e) => setToDraft(e.target.value)}
              />
              <Button
                kind="ghost"
                className="h-7 px-2 text-[11px]"
                disabled={!validRange || (a === range.first && b === range.last)}
                onClick={() => validRange && setSection(a, b)}
              >
                查看
              </Button>
            </div>
          )}
          {isCycle && (
            <label className="flex shrink-0 items-center gap-1 text-[11px]" title={plot?.retention?.reason}>
              {more.base}
              <input aria-label={more.base} className="cex-input h-7 w-16" type="number" min={1} max={size}
                placeholder={plot?.retention?.autoBaseCycle?.toString() ?? more.auto}
                value={baseline} onChange={(e) => setBaseline(e.target.value)} />
            </label>
          )}
          {kind !== "specificCycles" && <select
            aria-label="电化学单位"
            className="cex-input h-7 shrink-0 text-[11px]"
            value={base ? "base" : "milli"}
            onChange={(e) => setBase(e.target.value === "base")}
          >
            <option value="milli">mA / mAh</option>
            <option value="base">A / Ah</option>
          </select>}
          <select
            aria-label="绘图样式"
            className="cex-input h-7 shrink-0 text-[11px]"
            value={mode}
            onChange={(e) => setMode(e.target.value as EcChartMode)}
          >
            <option value="line">折线</option>
            <option value="lineAndPoints">点线</option>
            <option value="scatter">散点</option>
          </select>
          <span className="flex-1" />
          {focus && kind === "time" && (
            <span className="hidden truncate text-[11px] tabular-nums text-[var(--text-secondary)] lg:inline">
              记录 #{focus.record.number} · {formatValue(focus.record.voltage, "V")} V · {formatValue(focus.record.current, "mA", base)} {unitLabel("mA", base)}
            </span>
          )}
        </div>

        <div className="relative min-h-0 flex-1 p-2 pb-10">
          {missingMass ? (
            <EmptyPlot label={t.ecPlot.more.mass} action={<Button kind="primary" onClick={() => onEditMass(doc)}>{t.ecPlot.compare.fillMass}</Button>} />
          ) : hasSeries && plot?.kind === kind ? (
            <CexPlot
              result={plot.series}
              kind={kind}
              base={base}
              mode={mode}
              locate={kind === "time" ? locate : undefined}
              plotStyle={plotStyle}
              paperPreview={paperViewMode}
              onAxisTitleClick={openInspectorForAxis}
              exportActionsRef={exportActionsRef}
              focus={dragRange ? null : focus}
              exportName={currentPlot && !preview ? `${doc.name}-${kind}` : undefined}
            />
          ) : (
            <EmptyPlot label={currentPlot ? (plot?.error ?? "该范围内没有可绘制的曲线") : more.loading} />
          )}
        </div>

        {size > 0 && (
          <div className="pb-10">
            <CexCycleOverview
              id={doc.id}
              total={size}
              {...activeRange}
              preview={(f, l) => setDragRange({ first: f, last: l })}
              apply={setSection}
            />
          </div>
        )}

        <EcFloatingDataSheet
          doc={doc}
          first={range.first}
          last={range.last}
          base={base}
          focus={focus}
          locate={locate}
          selectCycle={(n) => setSection(n, n)}
        />
      </div>

      <EcInspectorDrawer
        viewKey={kind}
        styleConfig={{ paletteMode: "categorical", hasY2: true }}
        analysisContent={
          <div className="space-y-2 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-panel)] p-2.5 text-[11px] text-[var(--text-secondary)]">
            <div className="font-semibold text-[var(--text-primary)]">{more[kind]}</div>
            {kind === "time" ? <p>左轴电压 (V)，右轴电流 ({unitLabel("mA", base)})。点击曲线上任意点将自动弹出底部悬浮数据表并定位到原始采样行。</p> : <p>{isCycle ? more.cycleHint : more.stepsHint}</p>}
          </div>
        }
        focusedCex={doc}
        onEditMass={onEditMass}
        onOpenWorkInfo={onOpenWorkInfo}
      />
    </div>
  );
}

const MAIN_CEX_TABS: { value: EcCexView; label: string }[] = [
  { value: "vq", label: "V-Q" },
  { value: "dqdv", label: "dQ/dV" },
  { value: "cycle", label: "循环" },
  { value: "rate", label: "倍率" },
  { value: "gitt", label: "GITT" },
];

/** 非单谱视图也能就地核查当前电池的记录，不切换绘图或改动对比白名单。 */
function CurrentDataSheet({ doc }: { doc: CexDocument }) {
  const [focus, setFocus] = useState<CexLocation | null>(null);
  const seq = useRef(0);
  const locate = async (number: number) => {
    const ticket = ++seq.current;
    try {
      const next = await cexCommand<CexLocation>("locate", { id: doc.id, number });
      if (ticket === seq.current) setFocus(next);
    } catch (error) {
      if (ticket === seq.current) useUiStore.getState().showToast("error", errorText(error));
    }
  };
  return <EcFloatingDataSheet doc={doc} first={1} last={doc.counts.cycles || 1} base={false}
    focus={focus} locate={locate} selectCycle={() => setFocus(null)} />;
}

export function CexWorkspace() {
  const workspaceReturnContext = useSelectionStore((s) => s.workspaceReturnContext);
  const ecDocKind = useSelectionStore((s) => s.ecDocKind);

  const docs = useCexSession((s) => s.documents);
  const active = useCexSession((s) => s.active);
  const comparing = useCexSession((s) => s.comparing);
  const compareIds = useCexSession((s) => s.compareIds);
  const compareSeq = useCexSession((s) => s.compareSeq);
  const pending = useCexSession((s) => s.pending);
  const selectCex = useCexSession((s) => s.select);

  const chiDocs = useChiSession((s) => s.documents);
  const chiActive = useChiSession((s) => s.active);
  const chiComparing = useChiSession((s) => s.comparing);
  const chiCompareIds = useChiSession((s) => s.compareIds);
  const chiCompareSeq = useChiSession((s) => s.compareSeq);
  const chiPending = useChiSession((s) => s.pending);
  const selectChi = useChiSession((s) => s.select);
  const compareChi = useChiSession((s) => s.compare);

  const hubSamples = useHubStore((s) => s.samples);
  const hubEcLinks = useHubStore((s) => s.ecLinks);

  const activeView = useEcWorkspaceStore((s) => s.activeView);
  const setActiveView = useEcWorkspaceStore((s) => s.setActiveView);
  const checkedIds = useEcWorkspaceStore((s) => s.checkedIds);
  const sheetOpen = useEcWorkspaceStore((s) => s.dataSheetOpen);
  const clearedFor = useEcWorkspaceStore((s) => s.cycleClearedFor);
  useEffect(() => {
    if (clearedFor && clearedFor !== active) useEcWorkspaceStore.setState({ cycleClearedFor: null });
  }, [clearedFor, active]);
  const aliases = useEcWorkspaceStore((s) => s.aliases);
  const colorOverrides = useEcWorkspaceStore((s) => s.colorOverrides);
  const plotStyle = useEcWorkspaceStore((s) => s.plotStyle);
  const paperViewMode = useEcWorkspaceStore((s) => s.paperViewMode);
  const togglePaperViewMode = useEcWorkspaceStore((s) => s.togglePaperViewMode);
  const inspectorOpen = useEcWorkspaceStore((s) => s.inspectorOpen);
  const toggleInspector = useEcWorkspaceStore((s) => s.toggleInspector);
  const vqScope = useEcWorkspaceStore((s) => s.vqScope);
  const setVqScope = useEcWorkspaceStore((s) => s.setVqScope);
  const setSidebarTab = useEcWorkspaceStore((s) => s.setSidebarTab);
  const pruneClosedIds = useEcWorkspaceStore((s) => s.pruneClosedIds);
  const applyExternalCompare = useEcWorkspaceStore((s) => s.applyExternalCompare);
  const applyExternalChiCompare = useEcWorkspaceStore((s) => s.applyExternalChiCompare);

  const [exportCaps, setExportCaps] = useState<EcExportCapabilities>({});
  const [massDialogDoc, setMassDialogDoc] = useState<CexDocument | null>(null);
  const [infoDialogDoc, setInfoDialogDoc] = useState<CexDocument | null>(null);
  const [rawExportState, setRawExportState] = useState<{ doc: CexDocument; cycles: string } | null>(null);

  // 清理已关闭的文件 ID
  useEffect(() => {
    pruneClosedIds(
      new Set(docs.map((d) => d.id)),
      new Set(chiDocs.map((d) => d.id)),
    );
  }, [docs, chiDocs, pruneClosedIds]);

  // 响应外部显式 compare(ids)（如从性能总览/样品档案带入多选对比）
  const lastCompareSeqRef = useRef(comparing ? -1 : compareSeq);
  useEffect(() => {
    if (compareSeq === lastCompareSeqRef.current) return;
    lastCompareSeqRef.current = compareSeq;
    applyExternalCompare(compareIds, "cycle");
  }, [compareSeq, compareIds, applyExternalCompare]);

  // 若外部进入 comparing 状态（例如无 compareSeq 变化但 comparing 为 true），切到循环视图
  useEffect(() => {
    if (comparing && ecDocKind === "cex") {
      setActiveView("cycle");
    }
  }, [comparing, ecDocKind, setActiveView]);

  const lastChiSeqRef = useRef(chiCompareSeq);
  useEffect(() => {
    if (chiCompareSeq === lastChiSeqRef.current) return;
    lastChiSeqRef.current = chiCompareSeq;
    applyExternalChiCompare(chiCompareIds);
  }, [chiCompareSeq, chiCompareIds, applyExternalChiCompare]);

  const showingCex = ecDocKind === "cex" || (!chiDocs.length && docs.length > 0);
  const showingChi = ecDocKind === "chi" && chiDocs.length > 0;
  const doc = useMemo(() => docs.find((item) => item.id === active) ?? docs[0] ?? null, [docs, active]);
  const chiDoc = useMemo(() => chiDocs.find((item) => item.id === chiActive) ?? chiDocs[0] ?? null, [chiDocs, chiActive]);

  // 当从空工作区首次打开单电池时，默认直接进入 V-Q（主人拍板定案 #1）
  const prevDocCountRef = useRef(docs.length);
  useEffect(() => {
    if (prevDocCountRef.current === 0 && docs.length > 0 && !comparing) {
      setActiveView("vq");
    }
    prevDocCountRef.current = docs.length;
  }, [docs.length, comparing, setActiveView]);

  // 若仅剩 <2 勾选，自动回到单电池 V-Q 视角，避免空多选 V-Q
  const checkedCexDocs = useMemo(() => {
    const set = new Set(checkedIds);
    return docs.filter((d) => d.counts.cycles > 0 && set.has(d.id));
  }, [docs, checkedIds]);
  const effectiveVqMulti = activeView === "vq" && vqScope === "multi" && checkedCexDocs.length >= 2;

  const hubNameOfDoc = useCallback(
    (d: CexDocument | null) => {
      if (!d) return "";
      const link = hubEcLinks.find(
        (l) =>
          (d.sha256 && (l.digest === d.sha256 || l.currentDigest === d.sha256))
          || (l.currentPath && samePath(l.currentPath, d.path)),
      );
      const sample = link ? hubSamples.find((s) => s.id === link.sampleId) : null;
      return aliases[d.id]?.trim() || suggestShortSampleName(d, sample?.name);
    },
    [hubEcLinks, hubSamples, aliases],
  );

  const handleOpenRawExport = useCallback((targetDoc: CexDocument, cycles: string) => {
    setRawExportState({ doc: targetDoc, cycles });
  }, []);

  // 全屏原始工步表导出注册
  useEffect(() => {
    if (!showingCex || activeView !== "rawSteps" || !doc) return;
    setExportCaps({
      canRawExport: true,
      rawLabel: "导出蓝电原始多级表…",
      onRawExport: () => setRawExportState({ doc, cycles: doc.counts.cycles ? `1-${doc.counts.cycles}` : "" }),
    });
  }, [showingCex, activeView, doc]);

  const opening = pending + chiPending > 0;
  const hasAnyDoc = docs.length > 0 || chiDocs.length > 0;
  const classic = CLASSIC_VIEWS.find((kind) => kind === activeView);
  const moreLabel = classic ? more[classic] : activeView === "rawSteps" ? more.rawSteps : null;
  const isMoreViewActive = Boolean(moreLabel);
  const openSingleView = (view: EcCexView) => {
    if (comparing) useCexSession.setState({ comparing: false });
    if (view === "vq") setVqScope("single");
    setActiveView(view);
  };

  // 判断当前视图是否处于多电池对比身份态
  const showMultiIdentity =
    showingCex
    && checkedCexDocs.length >= 2
    && (activeView === "cycle" || activeView === "rate" || activeView === "dqdv" || activeView === "gitt" || effectiveVqMulti);

  const empty = (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 overflow-y-auto p-4 text-center text-[var(--text-secondary)]">
      <Activity size={26} />
      <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">电化学工作区</h2>
      <p className="text-[12px]">蓝电 .cex 充放电数据，辰华 CV / EIS 文本（.txt / .csv）</p>
      <Button kind="primary" disabled={opening} onClick={() => void chooseEcFiles()}>
        <FolderOpen size={14} />打开电化学数据
      </Button>
      <ChiLegacyPanel />
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* L1 单行主顶栏（46px，1280px 绝对 0 换行） */}
      <header
        data-ec-l1-bar="true"
        className="flex h-[46px] shrink-0 flex-nowrap items-center gap-2 border-b border-[var(--divider)] bg-[var(--bg-sidebar)] px-3"
      >
        {/* 左侧：来源返回胶囊 + 当前身份胶囊 */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {workspaceReturnContext && workspaceReturnContext.fromWorkspace === "hub" && (
            <button
              type="button"
              title="返回来源样品（Alt+←）"
              onClick={() => returnFromWorkspace()}
              className="tr inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-[var(--divider)] bg-[var(--bg-elevated)] px-2.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--hover)]"
            >
              <ArrowLeft size={12} />
              <span className="max-w-28 truncate">{workspaceReturnContext.label}</span>
            </button>
          )}

          {showingCex && doc && (
            showMultiIdentity ? (
              <button
                type="button"
                onClick={() => setSidebarTab("workset")}
                title="点击管理左侧共享工作集勾选"
                className="tr inline-flex h-7 min-w-0 items-center gap-1.5 rounded-full border border-[var(--divider)] bg-[var(--bg-elevated)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--hover)]"
              >
                <span className="flex shrink-0 items-center -space-x-1">
                  {checkedCexDocs.slice(0, 3).map((d, idx) => (
                    <span
                      key={d.id}
                      className="h-2.5 w-2.5 rounded-full border border-[var(--bg-elevated)]"
                      style={{
                        backgroundColor:
                          colorOverrides[d.id] || sampleCategoricalStyle(plotStyle.categoricalPalette, idx).color,
                      }}
                    />
                  ))}
                </span>
                <span className="truncate tabular-nums">已选 {checkedCexDocs.length} 颗</span>
              </button>
            ) : (
              <div className="flex min-w-0 items-center gap-1.5">
                <span
                  className="max-w-40 truncate text-[13px] font-semibold text-[var(--text-primary)]"
                  title={doc.path}
                >
                  {hubNameOfDoc(doc)}
                </span>
                <button
                  type="button"
                  onClick={() => setMassDialogDoc(doc)}
                  title="修改活性物质质量"
                  className={cn(
                    "tr inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-medium tabular-nums",
                    doc.massMg != null
                      ? "border border-[var(--divider)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
                      : "bg-[color-mix(in_srgb,var(--warning)_14%,transparent)] text-[var(--warning-text)] hover:opacity-85",
                  )}
                >
                  <Pencil size={10} />
                  <span>{doc.massMg != null ? `${Number(doc.massMg.toFixed(3))} mg` : "补质量"}</span>
                </button>
              </div>
            )
          )}

          {showingChi && chiDoc && (
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="shrink-0 rounded bg-[var(--selected)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                {chiComparing ? "CHI 叠图" : chiDoc.kind}
              </span>
              <span className="max-w-44 truncate text-[13px] font-semibold text-[var(--text-primary)]" title={chiDoc.path}>
                {chiComparing ? `共 ${chiDocs.length} 个文件` : (aliases[chiDoc.id]?.trim() || chiDoc.name)}
              </span>
            </div>
          )}

          {opening && (
            <span role="status" className="inline-flex shrink-0 items-center gap-1 text-[11px] text-[var(--accent)]">
              <Loader2 size={12} className="animate-spin" />
              <span className="hidden xl:inline">加载中…</span>
            </span>
          )}
        </div>

        {/* 中央：通透分段胶囊视图切换 */}
        {showingCex && doc && (
          <nav aria-label="蓝电分析视图" className="flex shrink-0 items-center gap-1">
            <div className="inline-flex h-8 items-center gap-0.5 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-panel)] p-0.5">
              {MAIN_CEX_TABS.map((item) => {
                const isOn = activeView === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    data-ec-view-tab={item.value}
                    aria-pressed={isOn}
                    onClick={() => {
                      if (comparing && item.value !== "cycle") {
                        useCexSession.setState({ comparing: false });
                      }
                      setActiveView(item.value);
                    }}
                    className={cn(
                      "tr inline-flex h-7 shrink-0 items-center rounded-[calc(var(--radius-control)-2px)] px-2.5 text-[12px] font-medium",
                      isOn
                        ? "bg-[var(--selected)] text-[var(--accent)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]",
                    )}
                  >
                    {item.label}
                  </button>
                );
              })}

              <Popover.Root>
                <Popover.Trigger asChild>
                  <button
                    type="button"
                    data-ec-view-tab="more"
                    aria-pressed={isMoreViewActive}
                    className={cn(
                      "tr inline-flex h-7 shrink-0 items-center gap-0.5 rounded-[calc(var(--radius-control)-2px)] px-2 text-[12px] font-medium",
                      isMoreViewActive
                        ? "bg-[var(--selected)] text-[var(--accent)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]",
                    )}
                  >
                    <span>{moreLabel ?? more.title}</span>
                    <ChevronDown size={11} />
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content align="center" sideOffset={6} className="capsule-popover z-50 w-60 p-1.5">
                    <div className="px-2.5 py-1 text-[11px] text-[var(--text-secondary)]">{more.views}</div>
                    {(["vq", ...CLASSIC_VIEWS, "rawSteps"] as const).map((view) => {
                      const Icon = view === "rawSteps" ? Table2 : view === "time" ? Clock : Activity;
                      return (
                        <Popover.Close asChild key={view}>
                          <button type="button" data-ec-more-view={view} aria-pressed={view === activeView && !effectiveVqMulti}
                            onClick={() => openSingleView(view)}
                            className="tr flex w-full items-center gap-2 rounded-[var(--radius-input)] px-2.5 py-1.5 text-left text-[12px] hover:bg-[var(--hover)] aria-pressed:bg-[var(--selected)] aria-pressed:text-[var(--accent)]">
                            <Icon size={13} />{more[view]}
                          </button>
                        </Popover.Close>
                      );
                    })}
                    <div className="my-1 h-px bg-[var(--divider)]" />
                    <div className="px-2.5 py-1 text-[11px] text-[var(--text-secondary)]">{more.tools}</div>
                    {([
                      [Info, more.info, () => setInfoDialogDoc(doc)],
                      [Pencil, more.mass, () => setMassDialogDoc(doc)],
                      [Archive, doc.cellId == null ? more.archive : more.archived, () => useEcArchive.getState().open({
                        items: [cexArchiveItem(doc)], sampleId: useSelectionStore.getState().sampleId,
                      }), doc.cellId != null],
                      [Table2, more.data, () => {
                        useEcWorkspaceStore.getState().setDataSheetOpen(true);
                      }],
                      [Download, more.export, () => handleOpenRawExport(doc, doc.counts.cycles ? `1-${doc.counts.cycles}` : "")],
                    ] as const).map(([Icon, label, action, disabled]) => (
                      <Popover.Close asChild key={label}>
                        <button type="button" disabled={disabled} onClick={action}
                          className="tr flex w-full items-center gap-2 rounded-[var(--radius-input)] px-2.5 py-1.5 text-left text-[12px] hover:bg-[var(--hover)] disabled:opacity-60">
                          <Icon size={13} />{label}
                        </button>
                      </Popover.Close>
                    ))}
                    <div className="my-1 h-px bg-[var(--divider)]" />
                    <Popover.Close asChild>
                      <button type="button" onClick={() => openHubOverview({ entry: "hub" })}
                        className="tr flex w-full items-center gap-2 rounded-[var(--radius-input)] px-2.5 py-1.5 text-[12px] hover:bg-[var(--hover)]">
                        <Layers size={13} />{more.overview}
                      </button>
                    </Popover.Close>
                    {chiDocs.length > 0 && (
                      <Popover.Close asChild>
                        <button type="button" onClick={() => selectChi(chiActive ?? chiDocs[0].id)}
                          className="tr flex w-full items-center gap-2 rounded-[var(--radius-input)] px-2.5 py-1.5 text-[12px] hover:bg-[var(--hover)]">
                          <Activity size={13} />{more.chi}
                        </button>
                      </Popover.Close>
                    )}
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            </div>
          </nav>
        )}

        {showingChi && chiDoc && (
          <nav aria-label="辰华分析视图" className="flex shrink-0 items-center gap-1.5">
            <div className="inline-flex h-8 items-center gap-0.5 rounded-[var(--radius-control)] border border-[var(--divider)] bg-[var(--bg-panel)] p-0.5">
              <button
                type="button"
                aria-pressed={!chiComparing}
                onClick={() => selectChi(chiDoc.id)}
                className={cn(
                  "tr inline-flex h-7 shrink-0 items-center rounded-[calc(var(--radius-control)-2px)] px-2.5 text-[12px] font-medium",
                  !chiComparing
                    ? "bg-[var(--selected)] text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--hover)]",
                )}
              >
                {chiDoc.kind === "CV" ? "CV 伏安" : "EIS 阻抗"}
              </button>
              <button
                type="button"
                aria-pressed={chiComparing}
                onClick={() => compareChi()}
                className={cn(
                  "tr inline-flex h-7 shrink-0 items-center rounded-[calc(var(--radius-control)-2px)] px-2.5 text-[12px] font-medium",
                  chiComparing
                    ? "bg-[var(--selected)] text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--hover)]",
                )}
              >
                多文件叠图
              </button>
            </div>
            {docs.length > 0 && (
              <Button
                kind="ghost"
                className="h-7 shrink-0 px-2 text-[11px]"
                onClick={() => selectCex(active ?? docs[0].id)}
              >
                <ArrowLeft size={12} /> 蓝电
              </Button>
            )}
          </nav>
        )}

        {/* 右侧：论文视图 + 调参 Inspector + 唯一统一导出入口 */}
        <div className="flex flex-1 shrink-0 items-center justify-end gap-1.5">
          {hasAnyDoc && (
            <>
              <button
                type="button"
                data-ec-paper-toggle="true"
                aria-pressed={paperViewMode}
                title="一键切换 SCI 论文白纸视图（纯白纸面、黑框内刻度、保留悬浮读数与缩放）"
                onClick={togglePaperViewMode}
                className={cn(
                  "tr inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--radius-button)] border px-2 text-[11px] font-medium",
                  paperViewMode
                    ? "border-[var(--accent)] bg-[var(--selected)] text-[var(--accent)]"
                    : "border-[var(--divider)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]",
                )}
              >
                <FileText size={12} />
                <span>论文视图</span>
              </button>

              <button
                type="button"
                data-ec-inspector-toggle="true"
                aria-pressed={inspectorOpen}
                title="展开/收起右侧参数与专业分析抽屉"
                onClick={() => toggleInspector()}
                className={cn(
                  "tr inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--radius-button)] border px-2 text-[11px] font-medium",
                  inspectorOpen
                    ? "border-[var(--accent)] bg-[var(--selected)] text-[var(--accent)]"
                    : "border-[var(--divider)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]",
                )}
              >
                <SlidersHorizontal size={12} />
                <span>调参</span>
              </button>

              <EcUnifiedExportMenu capabilities={exportCaps} />
            </>
          )}
        </div>
      </header>

      {/* 主体区域 */}
      {!hasAnyDoc ? (
        empty
      ) : showingCex && doc ? (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {sheetOpen && !classic && (activeView !== "vq" || effectiveVqMulti) && <CurrentDataSheet key={doc.id} doc={doc} />}
          <KeepView visible={activeView === "vq" && !effectiveVqMulti}>
            <CexSingleVqView
              doc={doc}
              active={showingCex && activeView === "vq" && !effectiveVqMulti}
              checkedCount={checkedCexDocs.length}
              onExportCapabilities={setExportCaps}
              onEditMass={setMassDialogDoc}
              onOpenWorkInfo={setInfoDialogDoc}
              onOpenRawExport={handleOpenRawExport}
            />
          </KeepView>

          <KeepView visible={effectiveVqMulti}>
            <CexComparisonView
              docs={docs}
              activeDocId={doc.id}
              selectedIds={compareIds}
              compareSeq={compareSeq}
              fixedMode="voltageCapacity"
              active={showingCex && effectiveVqMulti}
              onExportCapabilities={setExportCaps}
              onEditMass={setMassDialogDoc}
              onOpenWorkInfo={setInfoDialogDoc}
              l2LeadingSlot={
                <Segmented<"single" | "multi">
                  value={vqScope}
                  onChange={setVqScope}
                  options={[
                    { value: "single", label: "单电池跳圈" },
                    { value: "multi", label: `多电池 (${checkedCexDocs.length})` },
                  ]}
                />
              }
            />
          </KeepView>

          <KeepView visible={activeView === "dqdv"}>
            <CexDqdvView
              primary={doc}
              docs={docs}
              active={showingCex && activeView === "dqdv"}
              onExportCapabilities={setExportCaps}
              onEditMass={setMassDialogDoc}
              onOpenWorkInfo={setInfoDialogDoc}
            />
          </KeepView>

          <KeepView visible={activeView === "cycle"}>
            <CexComparisonView
              docs={docs}
              activeDocId={doc.id}
              selectedIds={compareIds}
              compareSeq={compareSeq}
              fixedMode="cycling"
              active={showingCex && activeView === "cycle"}
              onExportCapabilities={setExportCaps}
              onEditMass={setMassDialogDoc}
              onOpenWorkInfo={setInfoDialogDoc}
            />
          </KeepView>

          <KeepView visible={activeView === "rate"}>
            <CexRateView
              docs={docs}
              primary={doc}
              active={showingCex && activeView === "rate"}
              onExportCapabilities={setExportCaps}
              onEditMass={setMassDialogDoc}
              onOpenWorkInfo={setInfoDialogDoc}
            />
          </KeepView>

          <KeepView visible={activeView === "gitt"}>
            <CexGittView
              primary={doc}
              docs={docs}
              active={showingCex && activeView === "gitt"}
              onExportCapabilities={setExportCaps}
              onEditMass={setMassDialogDoc}
              onOpenWorkInfo={setInfoDialogDoc}
            />
          </KeepView>

          <KeepView visible={classic === "time"}>
            <ClassicPlotView kind="time" doc={doc} active={showingCex && classic === "time"}
              onExportCapabilities={setExportCaps} onEditMass={setMassDialogDoc}
              onOpenWorkInfo={setInfoDialogDoc} onOpenRawExport={handleOpenRawExport} />
          </KeepView>
          {classic && classic !== "time" && (
            <ClassicPlotView key={`${doc.id}:${classic}`} kind={classic}
              doc={doc}
              active={showingCex}
              onExportCapabilities={setExportCaps}
              onEditMass={setMassDialogDoc}
              onOpenWorkInfo={setInfoDialogDoc}
              onOpenRawExport={handleOpenRawExport}
            />
          )}

          {activeView === "rawSteps" && (
            <div className="flex min-h-0 flex-1 flex-col">
              <div data-ec-l2-strip="rawSteps" className="flex h-[38px] shrink-0 items-center justify-between border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/55 px-3 text-[12px]">
                <span className="truncate font-medium text-[var(--text-primary)]">
                  {doc.name} · {more.rawTitle}
                </span>
                <Button kind="ghost" className="h-7 px-2 text-[11px]" onClick={() => setActiveView("vq")}>
                  返回 V-Q 曲线
                </Button>
              </div>
              <div className="flex min-h-0 flex-1 flex-col">
                <CexDataPane
                  initialView="steps"
                  doc={doc}
                  first={1}
                  last={doc.counts.cycles || 1}
                  base={false}
                  focus={null}
                  locate={() => {}}
                  selectCycle={() => {}}
                />
              </div>
            </div>
          )}
        </div>
      ) : showingChi && chiDoc ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {chiComparing ? (
            <ChiCompareView
              docs={chiDocs}
              selectedIds={chiCompareIds}
              compareSeq={chiCompareSeq}
              active={showingChi && chiComparing}
              onExportCapabilities={setExportCaps}
            />
          ) : (
            <ChiDocumentView
              file={chiDoc}
              active={showingChi && !chiComparing}
              onExportCapabilities={setExportCaps}
            />
          )}
        </div>
      ) : (
        empty
      )}

      {/* 全局弹窗（质量、工作信息、原始多级表导出） */}
      {infoDialogDoc && (
        <CexInfoDialog
          doc={infoDialogDoc}
          onClose={() => setInfoDialogDoc(null)}
          onEditMass={() => {
            const target = infoDialogDoc;
            setInfoDialogDoc(null);
            setMassDialogDoc(target);
          }}
        />
      )}
      {massDialogDoc && (
        <CexMassDialog doc={massDialogDoc} onClose={() => setMassDialogDoc(null)} />
      )}
      {rawExportState && (
        <CexExportDialog
          doc={rawExportState.doc}
          cycles={rawExportState.cycles}
          onClose={() => setRawExportState(null)}
        />
      )}
    </div>
  );
}
