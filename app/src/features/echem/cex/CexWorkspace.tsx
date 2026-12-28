import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";
import {
  Activity, ArrowLeft, BatteryCharging, ChevronDown, Download, FileSpreadsheet, FolderOpen,
  Info, Layers, Loader2, Pencil, Search, Table2, X,
} from "lucide-react";
import { Button } from "../../../components/controls";
import { cn } from "../../../components/cn";
import { t } from "../../../i18n";
import { exportCexOriginCsv } from "../../../services/exports";
import { useSelectionStore, useUiStore } from "../../../stores";
import { useHubStore } from "../../hub/store";
import { EcChartModeSelect, type EcChartMode } from "../EcLineChart";
import { EcPlotStylePopover } from "../EcPlotStylePopover";
import { createDefaultPlotStyle, type EcPlotStyle } from "../plotStyle";
import { CexDataPane } from "./CexDataPane";
import { CexCycleOverview } from "./CexCycleOverview";
import { CexExportDialog, CexInfoDialog, CexMassDialog } from "./CexDialogs";
import { CexDqdvView } from "./CexDqdvView";
import { CexGittView } from "./CexGittView";
import { CexComparisonView } from "./CexComparisonView";
import { CexPlot, VqSummaryTable } from "./CexPlotView";
import { CycleSelector } from "./CycleSelector";
import {
  CEX_PLOTS, cexCommand, errorText, formatValue, unitLabel,
  type CexDirectionFilter, type CexDocument, type CexLocation,
  type CexOverlayInfo, type CexPlotKind, type CexRetentionInfo,
} from "./model";
import { samePath, syncTabs, type CexTool, type TabMemory } from "../tabs";
import { useCexSession } from "./session";
import { ChiCompareView, ChiDocumentView } from "../chi/ChiWorkspace";
import { useChiSession } from "../chi/session";
import { ChiLegacyPanel } from "../ChiLegacyPanel";
import { openHubOverview } from "../../hub/performance/openHubOverview";
import { OverviewQuickAssignPopover } from "../overview/QuickAssignPopover";
import { useOverviewStore } from "../overview/store";
import { cexArchiveItem, useEcArchive } from "../EcArchiveDialog";
import {
  chooseEcFiles,
  isGittHintPath,
  jumpToHubInbox,
  jumpToHubSample,
  returnFromWorkspace,
} from "../open";
import { useCexPlot } from "./useCexPlot";
import { buildOriginWideCsv, type OriginColumnSpec } from "./vqMetrics";

const sideBySideQuery = "(min-width: 1160px)";

function formatCycleList(cycles: number[]): string {
  if (!cycles.length) return "";
  const parts: string[] = [];
  let start = cycles[0];
  let prev = cycles[0];
  for (let i = 1; i < cycles.length; i++) {
    if (cycles[i] === prev + 1) {
      prev = cycles[i];
    } else {
      parts.push(start === prev ? String(start) : `${start}–${prev}`);
      start = prev = cycles[i];
    }
  }
  parts.push(start === prev ? String(start) : `${start}–${prev}`);
  return parts.length <= 6 ? parts.join(", ") : `${parts.slice(0, 5).join(", ")} … ${parts[parts.length - 1]}`;
}

function SegmentControls({
  total, first, last, apply,
}: { total: number; first: number; last: number; apply: (first: number, last: number) => void }) {
  const [from, setFrom] = useState(String(first));
  const [to, setTo] = useState(String(last));
  const a = Number(from);
  const b = Number(to);
  const valid = Number.isInteger(a) && Number.isInteger(b) && a >= 1 && b >= a && b <= total;
  function commit() {
    if (valid) apply(a, b);
  }
  return (
    <div className="flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)]"
      onKeyDown={(event) => { if (event.key === "Enter") commit(); }}>
      <span>圈段</span>
      <input aria-label="起始圈" type="number" min={1} max={total} className="cex-input w-16"
        value={from} onChange={(event) => setFrom(event.target.value)} />
      <span>–</span>
      <input aria-label="结束圈" type="number" min={1} max={total} className="cex-input w-16"
        value={to} onChange={(event) => setTo(event.target.value)} />
      <Button kind="ghost" disabled={!valid || (a === first && b === last)} onClick={commit}>查看</Button>
    </div>
  );
}

function RetentionBar({
  retention, total, base, override, onOverride,
}: {
  retention: CexRetentionInfo;
  total: number;
  base: boolean;
  override: number | null;
  onOverride: (cycle: number | null) => void;
}) {
  const [draft, setDraft] = useState(retention.baseCycle != null ? String(retention.baseCycle) : "");
  useEffect(() => {
    setDraft(retention.baseCycle != null ? String(retention.baseCycle) : "");
  }, [retention.baseCycle]);

  const manual = override != null && override !== retention.autoBaseCycle;
  return (
    <div
      role="region"
      aria-label="容量保持率"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/50 px-3 py-1.5 text-[12px]"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[var(--text-secondary)]">容量保持率</span>
        <span className="font-semibold tabular-nums text-[var(--text-primary)]">
          {retention.value != null ? `${retention.value.toFixed(2)}%` : "—"}
        </span>
        {retention.value != null && retention.endCycle != null && retention.baseCycle != null ? (
          <span className="text-[11px] tabular-nums text-[var(--text-secondary)]">
            （第 {retention.endCycle} 圈 / 第 {retention.baseCycle} 圈
            {retention.baseCapacity != null && retention.endCapacity != null && (
              <> · {formatValue(retention.baseCapacity, retention.unit, base)} → {formatValue(retention.endCapacity, retention.unit, base)} {unitLabel(retention.unit, base)}</>
            )}）
          </span>
        ) : retention.baseCycle != null && (
          <span className="text-[11px] text-[var(--text-secondary)]">
            （当前圈段内第 {retention.baseCycle} 圈起无可用放电容量）
          </span>
        )}
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-secondary)]">
        <span className="rounded bg-[var(--selected)] px-1.5 py-0.5 text-[var(--text-primary)]">
          {retention.reason}
        </span>
        <label className="flex items-center gap-1">
          基准圈
          <input
            aria-label="保持率基准圈"
            type="number"
            min={1}
            max={total}
            className="cex-input h-6 w-14 text-[11px] tabular-nums"
            value={draft}
            onChange={(event) => {
              const raw = event.target.value;
              setDraft(raw);
              const number = Number(raw.trim());
              if (raw.trim() && Number.isInteger(number) && number >= 1 && number <= total) {
                onOverride(number);
              }
            }}
            onBlur={() => {
              if (!draft.trim()) setDraft(retention.baseCycle != null ? String(retention.baseCycle) : "");
            }}
          />
        </label>
        {manual && retention.autoBaseCycle != null && (
          <Button
            kind="ghost"
            className="h-6 px-1.5 text-[11px]"
            onClick={() => onOverride(null)}
            title={`恢复智能选择（第 ${retention.autoBaseCycle} 圈）`}
          >
            智能选择
          </Button>
        )}
      </div>
    </div>
  );
}

function OverlayBar({
  overlay, total, baseCycle, cyclesExpr, onChangeCycles, direction, onDirection, ignoreRest, onIgnoreRest,
}: {
  overlay?: CexOverlayInfo;
  total: number;
  baseCycle?: number | null;
  cyclesExpr: string;
  onChangeCycles: (value: string) => void;
  direction: CexDirectionFilter;
  onDirection: (value: CexDirectionFilter) => void;
  ignoreRest: boolean;
  onIgnoreRest: (value: boolean) => void;
}) {
  return (
    <div
      role="region"
      aria-label="比容量曲线选圈设置"
      className="flex flex-col gap-1.5 border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/50 px-3 py-1.5 text-[12px]"
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <CycleSelector
            total={total}
            value={cyclesExpr}
            onChange={onChangeCycles}
            baseCycle={baseCycle}
            ariaLabel="比容量曲线选圈器"
          />
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <select
            aria-label="充放电方向"
            className="cex-input h-6 text-[11px]"
            value={direction}
            onChange={(event) => onDirection(event.target.value as CexDirectionFilter)}
          >
            <option value="both">充放电</option>
            <option value="charge">仅充电</option>
            <option value="discharge">仅放电</option>
          </select>
          <label className="flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
            <input type="checkbox" checked={ignoreRest} onChange={(event) => onIgnoreRest(event.target.checked)} />
            忽略静置
          </label>
          {overlay && overlay.cycles.length > 0 && (
            <span className="text-[11px] tabular-nums text-[var(--text-secondary)]">
              已叠加 {overlay.cycles.length} 圈（{formatCycleList(overlay.cycles)}）
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function CexDocumentView({
  doc,
  active,
  onOpenGitt,
}: {
  doc: CexDocument;
  active: boolean;
  onOpenGitt?: () => void;
}) {
  const size = doc.counts.cycles;
  const [range, setRange] = useState({ first: 1, last: size || 1 });
  const [dragRange, setDragRange] = useState<typeof range | null>(null);
  const [kind, setKind] = useState<CexPlotKind>("time");
  const [modes, setModes] = useState<Partial<Record<CexPlotKind, EcChartMode>>>({});
  const mode = modes[kind] ?? (kind === "cycles" || kind === "specificCycles" ? "scatter" : "line");
  // 单文件比容量–电压默认只画第 1 圈，彻底废除 linspace 乱抽 12 圈。
  const [cyclesExpr, setCyclesExpr] = useState("1");
  const [vcDirection, setVcDirection] = useState<CexDirectionFilter>("both");
  const [ignoreRest, setIgnoreRest] = useState(true);
  const [baseCycleOverride, setBaseCycleOverride] = useState<number | null>(null);
  const [base, setBase] = useState(false);
  const [plotStyle, setPlotStyle] = useState<EcPlotStyle>(() =>
    createDefaultPlotStyle({ mergeCycleLegend: true, chargeDischargeStyle: "solid" }),
  );
  const exportTriggerRef = useRef<(() => void) | null>(null);
  const [focus, setFocus] = useState<CexLocation | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [massOpen, setMassOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [recordWindow, setRecordWindow] = useState<{ first: number; end: number } | null>(null);
  const [sideBySide, setSideBySide] = useState(() => window.matchMedia(sideBySideQuery).matches);
  const orientation = sideBySide ? "horizontal" : "vertical";
  const layout = useDefaultLayout({ id: `xrd-cex-${orientation}`, onlySaveAfterUserInteractions: true });
  // 同时挂载的面板需要唯一 DOM id；保存时仍沿用共享布局原有的两个键。
  const chartId = "cex-chart-" + doc.id;
  const tableId = "cex-table-" + doc.id;
  const initialLayout = useMemo(() => {
    const saved = layout.defaultLayout;
    if (saved?.["cex-chart"] && saved["cex-table"]) {
      return { [chartId]: saved["cex-chart"], [tableId]: saved["cex-table"] };
    }
  }, [layout.defaultLayout, chartId, tableId]);
  const lastSeek = useRef(0);
  const current = useSelectionStore((s) => s.sampleId);
  const hubSamples = useHubStore((s) => s.samples);
  const hubSchemes = useHubStore((s) => s.schemes);
  const hubEcLinks = useHubStore((s) => s.ecLinks);
  const overviewRows = useOverviewStore((s) => s.rows);
  const overviewTarget = useOverviewStore((s) => s.target);
  const hubResolvedRow = useMemo(
    () => overviewRows.find((r) => samePath(r.path, doc.path)) ?? null,
    [overviewRows, doc.path],
  );
  const hubSampleInfo = useMemo(() => {
    const link = hubEcLinks.find((l) =>
      (doc.sha256 && (l.digest === doc.sha256 || l.currentDigest === doc.sha256))
      || (l.currentPath && samePath(l.currentPath, doc.path)),
    );
    if (!link) return null;
    const sample = hubSamples.find((s) => s.id === link.sampleId);
    if (!sample) return null;
    const scheme = hubSchemes.find((sc) => sc.id === sample.schemeId);
    return { sample, scheme, link };
  }, [hubEcLinks, hubSamples, hubSchemes, doc.sha256, doc.path]);
  const isGittDoc = useMemo(
    () => isGittHintPath(doc.path) || /gitt/i.test(doc.filename) || /gitt/i.test(doc.name),
    [doc.path, doc.filename, doc.name],
  );
  const activeRange = dragRange ?? range;
  const recordStart = kind === "time" && !dragRange ? recordWindow?.first : undefined;
  const recordEnd = kind === "time" && !dragRange ? recordWindow?.end : undefined;
  const isCyclePlot = kind === "cycles" || kind === "specificCycles";
  const isVoltageCapacity = kind === "voltageCapacity";
  const baseCycle = isCyclePlot ? baseCycleOverride ?? undefined : undefined;
  const appliedCycles = isVoltageCapacity ? (cyclesExpr.trim() || "1") : undefined;
  const first = activeRange.first;
  const last = activeRange.last;
  const preview = dragRange != null;
  const request = useMemo(() => ({
    key: [
      doc.id, kind, first, last, appliedCycles ?? "range",
      isVoltageCapacity ? vcDirection : "both",
      isVoltageCapacity ? ignoreRest : false,
      baseCycle ?? "auto", recordStart, recordEnd, preview, doc.massMg ?? "none",
    ].join(":"),
    id: doc.id,
    kind,
    first,
    last,
    cycles: appliedCycles,
    direction: isVoltageCapacity ? vcDirection : undefined,
    ignoreRest: isVoltageCapacity ? ignoreRest : undefined,
    baseCycle,
    recordStart,
    recordEnd,
    preview,
  }), [doc.id, kind, first, last, appliedCycles, isVoltageCapacity, vcDirection, ignoreRest, baseCycle, recordStart, recordEnd, preview, doc.massMg]);
  const plot = useCexPlot(request);
  const currentPlot = plot?.key === request.key;
  const missingMass = (kind === "voltageCapacity" || kind === "specificCycles") && doc.massMg == null;
  const overlayCyclesRef = useRef<number[]>([]);
  const kindRef = useRef(kind);
  kindRef.current = kind;
  useEffect(() => {
    overlayCyclesRef.current = plot?.kind === "voltageCapacity" && plot.overlay ? plot.overlay.cycles : [];
  }, [plot]);

  useEffect(() => {
    const media = window.matchMedia(sideBySideQuery);
    const update = () => setSideBySide(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => () => { lastSeek.current++; }, []);
  const locate = useCallback((number: number) => {
    const sequence = ++lastSeek.current;
    void cexCommand<CexLocation>("locate", { id: doc.id, number }).then((location) => {
      if (sequence !== lastSeek.current) return;
      setFocus(location);
      const nextKind: CexPlotKind = kindRef.current === "voltageCapacity" && location.cycle != null
        ? "voltageCapacity" : "time";
      setKind(nextKind);
      if (location.cycle != null) {
        const target = location.cycle;
        setRecordWindow(null);
        setRange((old) => target >= old.first && target <= old.last ? old : { first: target, last: target });
        if (nextKind === "voltageCapacity" && !overlayCyclesRef.current.includes(target)) {
          setCyclesExpr(String(target));
        }
      } else {
        const offset = Math.max(0, number - 25000);
        setRecordWindow({ first: offset, end: Math.min(doc.counts.records, offset + 50000) });
      }
    }, (error: unknown) => {
      if (sequence === lastSeek.current) useUiStore.getState().showToast("error", errorText(error));
    });
  }, [doc.id, doc.counts.records]);

  const setSection = useCallback((first: number, last: number) => {
    lastSeek.current++;
    setDragRange(null);
    setRange((old) => old.first === first && old.last === last ? old : { first, last });
    setRecordWindow(null);
    setFocus((old) => old && old.cycle != null && old.cycle >= first && old.cycle <= last ? old : null);
  }, []);

  const previewSection = useCallback((first: number, last: number) => {
    lastSeek.current++;
    setDragRange({ first, last });
  }, []);

  async function handleExportOrigin() {
    const notify = useUiStore.getState().showToast;
    try {
      if (isVoltageCapacity) {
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
            sources: [{ id: doc.id, label: doc.name, cycles: appliedCycles || "1" }],
          },
          buildClientVqCsv,
        );
        if (!res.cancelled) {
          notify(res.ok ? "success" : "error", res.ok ? t.ecPlot.dqdv.originExported : (res.error ?? "导出失败"));
        }
      } else if (isCyclePlot && plot?.kind === kind) {
        const buildClientCycleCsv = () => {
          const cycleSet = new Set<number>();
          for (const s of plot.series) for (const [x] of s.points) cycleSet.add(x);
          const xs = [...cycleSet].sort((a, b) => a - b);
          const cols: OriginColumnSpec[] = [
            { longName: "Cycle", unit: "", comment: doc.filename, values: xs },
          ];
          for (const s of plot.series) {
            const map = new Map<number, number | null>(s.points.map(([x, y]) => [x, y]));
            cols.push({
              longName: s.name,
              unit: s.axis === 1 ? "%" : (kind === "specificCycles" ? "mAh/g" : "mAh"),
              comment: `${doc.name} · ${s.name}`,
              values: xs.map((x) => map.get(x) ?? null),
            });
          }
          return buildOriginWideCsv(cols);
        };
        const res = await exportCexOriginCsv(
          "cex.compare_export_origin",
          `${doc.name}-${kind}-Origin.csv`,
          {
            metric: kind === "specificCycles" ? "specificDischarge" : "discharge",
            showEfficiency: true,
            alignFromBase: false,
            cycles: `${first}-${last}`,
            sources: [{ id: doc.id, label: doc.name, cycles: `${first}-${last}`, baseCycle: baseCycleOverride }],
          },
          buildClientCycleCsv,
        );
        if (!res.cancelled) {
          notify(res.ok ? "success" : "error", res.ok ? t.ecPlot.dqdv.originExported : (res.error ?? "导出失败"));
        }
      }
    } catch (err) {
      notify("error", errorText(err));
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--divider)] px-4 py-2.5">
        <div className="min-w-36 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[15px] font-semibold" title={doc.filename}>{doc.name}</span>
            {hubSampleInfo ? (
              <button
                type="button"
                onClick={() => jumpToHubSample(hubSampleInfo.sample.id)}
                title={`所属总样品：${hubSampleInfo.scheme ? `${hubSampleInfo.scheme.name} / ` : ""}${hubSampleInfo.sample.name}（点击前往档案）`}
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--selected)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:opacity-85"
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: hubSampleInfo.sample.color ?? hubSampleInfo.scheme?.color ?? "var(--accent)" }}
                />
                总样品 · {hubSampleInfo.sample.name}
              </button>
            ) : hubResolvedRow && overviewTarget ? (
              <OverviewQuickAssignPopover
                fileIds={[hubResolvedRow.fileId]}
                digests={[hubResolvedRow.digest]}
                rootId={overviewTarget.rootId}
                align="start"
                title="将此文件归入总样品库"
                trigger={
                  <button
                    type="button"
                    title="尚未归入总样品库，点击快速归入"
                    className="inline-flex shrink-0 items-center rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
                  >
                    未归类 · 点击归入
                  </button>
                }
              />
            ) : (
              <button
                type="button"
                onClick={() => jumpToHubInbox("ec")}
                title="尚未归入总样品库，点击前往收件箱归类"
                className="inline-flex shrink-0 items-center rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
              >
                未归类
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-x-2 text-[11px] text-[var(--text-secondary)]">
            {doc.channel && <span>通道 {doc.channel}</span>}
            <span>{size.toLocaleString()} 圈</span>
            <span>{doc.counts.steps.toLocaleString()} 工步</span>
            <span>{doc.counts.records.toLocaleString()} 条记录</span>
          </div>
        </div>
        {isGittDoc && doc.counts.steps > 0 && onOpenGitt && (
          <Button kind="secondary" onClick={onOpenGitt} title="切换到 GITT 扩散分析视图">
            <Activity size={13} /> 打开 GITT 分析
          </Button>
        )}
        <Button kind="ghost" onClick={() => setMassOpen(true)} title="修改并保存活性物质质量到当前文件">
          <Pencil size={13} />
          {doc.massMg != null ? "活性物质 " + Number(doc.massMg.toFixed(4)) + " mg" : "设置活性物质"}
        </Button>
        <Button kind="ghost" onClick={() => setInfoOpen(true)}><Info size={14} />工作信息</Button>
        <Button kind="ghost" onClick={() => setExportOpen(true)}><Download size={14} />导出数据</Button>
        {doc.cellId == null && (
          <Button
            kind="primary"
            title="会复制一份到项目实验，区别于总样品库的轻量关联"
            onClick={() => useEcArchive.getState().open({ items: [cexArchiveItem(doc)], sampleId: current })}
          >
            归档到项目实验
          </Button>
        )}
      </div>
      <Group key={orientation} orientation={orientation} className="min-h-0 flex-1" defaultLayout={initialLayout}
        onLayoutChanged={(sizes, meta) => {
          if (!active || !(sizes[chartId] > 0 && sizes[tableId] > 0)) return;
          layout.onLayoutChanged({ "cex-chart": sizes[chartId], "cex-table": sizes[tableId] }, meta);
        }}>
        <Panel id={chartId} defaultSize={sideBySide ? "51%" : "45%"} minSize={sideBySide ? 290 : 190}>
          <section aria-label="蓝电曲线" className="flex h-full min-h-0 min-w-0 flex-col">
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--divider)] px-3 py-2">
              <select aria-label="曲线类型" className="cex-input" value={kind}
                onChange={(event) => {
                  const next = event.target.value as CexPlotKind;
                  setKind(next);
                  if (next === "voltageCapacity" && !cyclesExpr.trim()) setCyclesExpr("1");
                }}>
                {CEX_PLOTS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
              <EcChartModeSelect value={mode} onChange={(value) => setModes((current) => ({ ...current, [kind]: value }))} />
              {size > 0 && !isVoltageCapacity && (
                <SegmentControls key={range.first + ":" + range.last} total={size} {...range} apply={setSection} />
              )}
              <select aria-label="电化学单位" className="cex-input" value={base ? "base" : "milli"}
                onChange={(event) => setBase(event.target.value === "base")}>
                <option value="milli">mA / mAh</option>
                <option value="base">A / Ah</option>
              </select>
              <span className="flex-1" />
              <EcPlotStylePopover
                style={plotStyle}
                onChange={setPlotStyle}
                paletteMode={isVoltageCapacity ? "sequential" : "categorical"}
                showChargeDischarge={isVoltageCapacity}
                hasY2={kind !== "voltageCapacity"}
              />
              {(isVoltageCapacity || isCyclePlot) && (
                <Button
                  kind="secondary"
                  disabled={!currentPlot || missingMass || !plot?.series.length}
                  onClick={() => void handleExportOrigin()}
                >
                  <FileSpreadsheet size={13} />
                  {t.ecPlot.originCsvBtn}
                </Button>
              )}
              <Button
                kind="secondary"
                disabled={!currentPlot || preview || missingMass || !plot?.series.length}
                onClick={() => exportTriggerRef.current?.()}
              >
                <Download size={13} />
                {t.ecPlot.exportPaperBtn}
              </Button>
            </div>
            {recordWindow && kind === "time" && (
              <div className="flex items-center gap-2 px-3 py-1 text-[11px] text-[var(--text-secondary)]">
                记录 {(recordWindow.first + 1).toLocaleString()}–{recordWindow.end.toLocaleString()}
                {recordWindow.first > 0 && <Button kind="ghost" onClick={() => {
                  const first = Math.max(0, recordWindow.first - 50000);
                  setRecordWindow({ first, end: Math.min(first + 50000, doc.counts.records) });
                }}>上一段</Button>}
                {recordWindow.end < doc.counts.records && <Button kind="ghost" onClick={() =>
                  setRecordWindow({ first: recordWindow.end, end: Math.min(recordWindow.end + 50000, doc.counts.records) })}>
                  下一段
                </Button>}
              </div>
            )}
            {isVoltageCapacity && size > 0 && !missingMass && (
              <OverlayBar
                overlay={plot?.kind === "voltageCapacity" ? plot.overlay : undefined}
                total={size}
                baseCycle={baseCycleOverride}
                cyclesExpr={cyclesExpr}
                onChangeCycles={(value) => setCyclesExpr(value.trim() || "1")}
                direction={vcDirection}
                onDirection={setVcDirection}
                ignoreRest={ignoreRest}
                onIgnoreRest={setIgnoreRest}
              />
            )}
            {isCyclePlot && size > 0 && !missingMass && plot?.kind === kind && plot.retention && (
              <RetentionBar
                retention={plot.retention}
                total={size}
                base={base}
                override={baseCycleOverride}
                onOverride={setBaseCycleOverride}
              />
            )}
            <div className="min-h-0 flex-1 p-2">
              {missingMass ? (
                <EmptyPlot
                  label="当前文件未设置活性物质质量，请先设置活性物质以绘制比容量曲线"
                  action={<Button kind="primary" onClick={() => setMassOpen(true)}>设置活性物质</Button>}
                />
              ) : plot?.kind === kind && plot.series.some((item) => item.points.some((point) => point[1] != null)) ? (
                <CexPlot
                  result={plot.series}
                  {...{ kind, base, mode, locate }}
                  plotStyle={plotStyle}
                  exportTriggerRef={exportTriggerRef}
                  focus={dragRange ? null : focus}
                  exportName={currentPlot && !preview ? doc.name + "-" + kind : undefined}
                />
              ) : <EmptyPlot label={currentPlot ? plot?.error ?? "该范围内没有可绘制的曲线" : "正在绘制曲线…"} />}
            </div>
            {isVoltageCapacity && plot?.kind === "voltageCapacity" && plot.cycleRows && plot.cycleRows.length > 0 && (
              <VqSummaryTable cycleRows={plot.cycleRows} />
            )}
            {size > 0 && !isVoltageCapacity && <CexCycleOverview id={doc.id} total={size} {...activeRange} preview={previewSection} apply={setSection} />}
            {focus && (
              <div className="flex flex-wrap gap-2 border-t border-[var(--divider)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                <span>记录 {focus.record.number}</span>
                <span>{formatValue(focus.record.time, "s")}</span>
                <span>{formatValue(focus.record.voltage, "V")} V</span>
                <span>{formatValue(focus.record.current, "mA", base)} {unitLabel("mA", base)}</span>
              </div>
            )}
          </section>
        </Panel>
        <Separator className="pane-divider" aria-label="调整蓝电曲线和数据表大小" title="拖动调整蓝电曲线和数据表大小" />
        <Panel id={tableId} minSize={sideBySide ? 250 : 125} className="flex flex-col">
          <CexDataPane doc={doc} {...range} base={base} focus={focus} locate={locate} selectCycle={() => {}} />
        </Panel>
      </Group>
      {infoOpen && (
        <CexInfoDialog
          doc={doc}
          onClose={() => setInfoOpen(false)}
          onEditMass={() => { setInfoOpen(false); setMassOpen(true); }}
        />
      )}
      {massOpen && <CexMassDialog doc={doc} onClose={() => setMassOpen(false)} />}
      {exportOpen && <CexExportDialog doc={doc} cycles={size ? range.first + "-" + range.last : ""} onClose={() => setExportOpen(false)} />}
    </>
  );
}

function EmptyPlot({ label, action }: { label: string; action?: ReactNode }) {
  return (
    <div role="status" className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-[13px] text-[var(--text-secondary)]">
      <span>{label}</span>
      {action}
    </div>
  );
}

/** 首次访问才挂载，之后保留组件的局部状态和图表实例。 */
function KeepView({ visible, children }: { visible: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(visible);
  if (visible && !visited) setVisited(true);
  if (!visited) return null;
  return <div hidden={!visible} className="flex min-h-0 flex-1 flex-col">{children}</div>;
}

const CexTab = memo(function CexTab({ doc, docs, active, tool, onOpenGitt }: {
  doc: CexDocument; docs: CexDocument[]; active: boolean; tool: CexTool; onOpenGitt: () => void;
}) {
  return (
    <>
      <div hidden={tool !== "browse"} className="flex min-h-0 flex-1 flex-col">
        <CexDocumentView doc={doc} active={active && tool === "browse"} onOpenGitt={onOpenGitt} />
      </div>
      <KeepView visible={tool === "dqdv"}><CexDqdvView primary={doc} docs={docs} /></KeepView>
      <KeepView visible={tool === "gitt"}><CexGittView primary={doc} docs={docs} /></KeepView>
    </>
  );
});

export function CexWorkspace() {
  const workspaceActive = useSelectionStore((s) => s.cexActive);
  const workspaceReturnContext = useSelectionStore((s) => s.workspaceReturnContext);
  const [memory, setMemory] = useState<TabMemory>({ mounted: [], views: {} });
  const [tabMenuOpen, setTabMenuOpen] = useState(false);
  const [tabQuery, setTabQuery] = useState("");
  const tabNavRef = useRef<HTMLElement | null>(null);
  const docs = useCexSession((s) => s.documents);
  const active = useCexSession((s) => s.active);
  const comparing = useCexSession((s) => s.comparing);
  const compareIds = useCexSession((s) => s.compareIds);
  const compareSeq = useCexSession((s) => s.compareSeq);
  const pending = useCexSession((s) => s.pending);
  const select = useCexSession((s) => s.select);
  const compare = useCexSession((s) => s.compare);
  const close = useCexSession((s) => s.close);
  const chiDocs = useChiSession((s) => s.documents);
  const chiActive = useChiSession((s) => s.active);
  const chiComparing = useChiSession((s) => s.comparing);
  const chiCompareIds = useChiSession((s) => s.compareIds);
  const chiCompareSeq = useChiSession((s) => s.compareSeq);
  const chiPending = useChiSession((s) => s.pending);
  const selectChi = useChiSession((s) => s.select);
  const compareChi = useChiSession((s) => s.compare);
  const closeChi = useChiSession((s) => s.close);
  const ecDocKind = useSelectionStore((s) => s.ecDocKind);
  const showingCex = ecDocKind === "cex";
  const showingChi = ecDocKind === "chi";
  const doc = docs.find((item) => item.id === active);
  const chiDoc = showingChi && !chiComparing ? chiDocs.find((item) => item.id === chiActive) : undefined;
  const currentId = showingCex ? (comparing ? null : doc?.id) : showingChi ? chiDoc?.id : null;
  const open = useMemo(() => new Set([...docs, ...chiDocs].map((item) => item.id)), [docs, chiDocs]);
  const nextMemory = syncTabs(memory, open, currentId ?? null);
  if (nextMemory !== memory) setMemory(nextMemory);
  const tool = doc ? memory.views[doc.id] ?? "browse" : "browse";
  function toggleTool(target: "dqdv" | "gitt") {
    if (!doc) return;
    const away = currentId !== doc.id;
    if (away) select(doc.id);
    setMemory((prev) => ({
      ...prev, views: { ...prev.views, [doc.id]: !away && tool === target ? "browse" : target },
    }));
  }
  const opening = pending + chiPending > 0;
  const totalOpenTabs = docs.length + chiDocs.length;
  const tabClass = (current: boolean) => cn(
    "flex shrink-0 items-center rounded-[var(--radius-control)] border border-transparent",
    current && "border-[var(--divider)] bg-[var(--selected)]",
  );

  // 选中标签变化时自动滚入视野，避免长文件名需要手动横向拖滚动条
  useEffect(() => {
    const activeBtn = tabNavRef.current?.querySelector<HTMLElement>("[aria-current='page']");
    activeBtn?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, chiActive, showingCex, showingChi, comparing, chiComparing]);

  const filteredOpenTabs = useMemo(() => {
    const q = tabQuery.trim().toLowerCase();
    const cexItems = docs.map((d) => ({
      kind: "cex" as const,
      id: d.id,
      filename: d.filename,
      path: d.path,
      badge: "CEX",
      current: showingCex && !comparing && d.id === active,
    }));
    const chiItems = chiDocs.map((d) => ({
      kind: "chi" as const,
      id: d.id,
      filename: d.filename,
      path: d.path,
      badge: d.kind,
      current: showingChi && !chiComparing && d.id === chiActive,
    }));
    return [...cexItems, ...chiItems].filter(
      (item) => !q || item.filename.toLowerCase().includes(q) || item.path.toLowerCase().includes(q),
    );
  }, [docs, chiDocs, tabQuery, showingCex, comparing, active, showingChi, chiComparing, chiActive]);

  const empty = (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 overflow-y-auto p-4 text-center text-[var(--text-secondary)]">
      <Activity size={26} />
      <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">电化学数据</h2>
      <p className="text-[12px]">蓝电 .cex 充放电数据，辰华 CV / EIS 文本（.txt / .csv）</p>
      <Button kind="primary" disabled={opening} onClick={() => void chooseEcFiles()}>
        <FolderOpen size={14} />打开电化学数据
      </Button>
      <ChiLegacyPanel />
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-w-0 items-center gap-2 border-b border-[var(--divider)] bg-[var(--bg-sidebar)] px-3 py-1.5">
        {workspaceReturnContext && workspaceReturnContext.fromWorkspace === "hub" && (
          <Button
            kind="ghost"
            className="h-7 shrink-0 px-2 text-[12px] font-medium text-[var(--accent)]"
            title="返回来源样品（Alt+←）"
            onClick={() => returnFromWorkspace()}
          >
            <ArrowLeft size={13} />
            <span className="max-w-40 truncate">{workspaceReturnContext.label}</span>
          </Button>
        )}
        {totalOpenTabs >= 2 && (
          <Popover.Root open={tabMenuOpen} onOpenChange={(o) => { setTabMenuOpen(o); if (o) setTabQuery(""); }}>
            <Popover.Trigger asChild>
              <button
                type="button"
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--radius-button)] border border-[var(--divider)] bg-[var(--bg-elevated)] px-2 text-[11px] font-medium tabular-nums text-[var(--text-primary)] hover:bg-[var(--hover)]"
                title="查看并搜索所有已打开的文件标签"
              >
                已打开 {totalOpenTabs} <ChevronDown size={12} />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="start"
                sideOffset={6}
                className="z-50 w-80 max-w-[92vw] rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-2 text-[12px] shadow-[var(--shadow-dialog)] backdrop-blur-2xl"
              >
                <div className="mb-1.5 flex items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-panel)] px-2 py-1">
                  <Search size={12} className="shrink-0 text-[var(--text-tertiary)]" />
                  <input
                    autoFocus
                    value={tabQuery}
                    onChange={(e) => setTabQuery(e.target.value)}
                    placeholder="搜索已打开的文件…"
                    className="w-full bg-transparent text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
                  />
                </div>
                <div className="max-h-60 overflow-y-auto">
                  {filteredOpenTabs.length === 0 ? (
                    <div className="px-2 py-3 text-center text-[11px] text-[var(--text-tertiary)]">
                      没有匹配的文件
                    </div>
                  ) : (
                    filteredOpenTabs.map((item) => (
                      <div
                        key={`${item.kind}:${item.id}`}
                        className={cn(
                          "flex items-center gap-1.5 rounded-[var(--radius-control)] px-2 py-1.5 hover:bg-[var(--hover)]",
                          item.current && "bg-[var(--selected)]",
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (item.kind === "cex") select(item.id);
                            else selectChi(item.id);
                            setTabMenuOpen(false);
                          }}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          <span className="shrink-0 rounded bg-[var(--bg-sidebar)] px-1 py-0 text-[11px] font-medium text-[var(--text-secondary)]">
                            {item.badge}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--text-primary)]" title={item.path}>
                            {item.filename}
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={`关闭 ${item.filename}`}
                          onClick={() => (item.kind === "cex" ? close(item.id) : closeChi(item.id))}
                          className="rounded p-0.5 text-[var(--text-tertiary)] hover:bg-[var(--hover)] hover:text-[var(--text-primary)]"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        )}
        <nav ref={tabNavRef} aria-label="已打开的电化学数据" className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
          {docs.map((item) => {
            const current = showingCex && item.id === active && !comparing;
            return (
              <div key={item.id} className={tabClass(current)}>
                <button className="flex max-w-42 items-center gap-1.5 py-1 pl-2 pr-1 text-[12px]"
                  aria-current={current ? "page" : undefined}
                  onClick={() => select(item.id)} title={item.path}>
                  <BatteryCharging size={13} className="shrink-0" />
                  <span className="truncate">{item.filename}</span>
                </button>
                <button className="m-0.5 rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                  aria-label={"关闭 " + item.filename} onClick={() => close(item.id)}><X size={12} /></button>
              </div>
            );
          })}
          {chiDocs.map((item) => {
            const current = showingChi && !chiComparing && item.id === chiActive;
            return (
              <div key={item.id} className={tabClass(current)}>
                <button className="flex max-w-42 items-center gap-1.5 py-1 pl-2 pr-1 text-[12px]"
                  aria-current={current ? "page" : undefined}
                  onClick={() => selectChi(item.id)} title={item.path}>
                  <Activity size={13} className="shrink-0" />
                  <span className="shrink-0 text-[11px] font-semibold text-[var(--text-secondary)]">{item.kind}</span>
                  <span className="truncate">{item.filename}</span>
                </button>
                <button className="m-0.5 rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--hover)]"
                  aria-label={"关闭 " + item.filename} onClick={() => closeChi(item.id)}><X size={12} /></button>
              </div>
            );
          })}
        </nav>
        {opening && (
          <span
            role="status"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[color-mix(in_srgb,var(--accent)_35%,var(--divider))] bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--accent)]"
          >
            <Loader2 size={13} className="animate-spin" />
            正在打开…
          </span>
        )}
        <Button kind={tool === "dqdv" && !comparing && showingCex ? "primary" : "secondary"} disabled={!doc?.counts.cycles}
          aria-pressed={tool === "dqdv" && !comparing && showingCex} onClick={() => toggleTool("dqdv")}>dQ/dV</Button>
        <Button kind={tool === "gitt" && !comparing && showingCex ? "primary" : "secondary"} disabled={!doc?.counts.steps}
          aria-pressed={tool === "gitt" && !comparing && showingCex} onClick={() => toggleTool("gitt")}>GITT</Button>
        <Button kind={comparing && showingCex ? "primary" : "secondary"} disabled={!docs.length}
          onClick={() => compare()}>
          <Layers size={14} />循环对比
        </Button>
        {chiDocs.length > 0 && (
          <Button kind={chiComparing && showingChi ? "primary" : "secondary"} onClick={() => compareChi()}>
            <Activity size={14} />CHI 叠图
          </Button>
        )}
        <Button kind="secondary" onClick={() => openHubOverview({ entry: "hub" })}>
          <Table2 size={14} />性能总览
        </Button>
      </div>
      {docs.length > 0 && (
        <KeepView visible={showingCex && comparing}>
          <CexComparisonView docs={docs} activeDocId={active} selectedIds={compareIds} compareSeq={compareSeq} />
        </KeepView>
      )}
      {chiDocs.length > 0 && (
        <KeepView visible={showingChi && chiComparing}>
          <ChiCompareView docs={chiDocs} selectedIds={chiCompareIds} compareSeq={chiCompareSeq} />
        </KeepView>
      )}
      {docs.map((item) => memory.mounted.includes(item.id) && (
        <div key={item.id} hidden={currentId !== item.id} className="flex min-h-0 flex-1 flex-col">
          <CexTab
            doc={item}
            docs={docs}
            active={workspaceActive && currentId === item.id}
            tool={memory.views[item.id] ?? "browse"}
            onOpenGitt={() => {
              if (currentId !== item.id) select(item.id);
              setMemory((prev) => ({ ...prev, views: { ...prev.views, [item.id]: "gitt" } }));
            }}
          />
        </div>
      ))}
      {chiDocs.map((item) => memory.mounted.includes(item.id) && (
        <div key={item.id} hidden={currentId !== item.id} className="flex min-h-0 flex-1 flex-col">
          <ChiDocumentView file={item} />
        </div>
      ))}
      {!currentId && !(showingCex && comparing && docs.length) && !(showingChi && chiComparing && chiDocs.length) && empty}
    </div>
  );
}
