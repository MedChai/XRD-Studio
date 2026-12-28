import * as Popover from "@radix-ui/react-popover";
import { Fragment, useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BarChart2,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  Star,
} from "lucide-react";
import { locationContext, LocationMenu } from "../LocalLocations";
import { t } from "../../../i18n";
import {
  isCvSummary,
  isEisSummary,
  type OverviewRow,
} from "../../echem/overview/model";
import { formatMeanSd } from "../../echem/overview/replicates";
import {
  cycleAtTarget, slimSummary,
  extractRowConditionKey,
  readRateStageSq,
  SLIM_TEST_LABELS,
  type SlimBucketRow,
  type SlimRateStageOption,
  type SlimSampleInfo,
  type SlimSortDir,
  type SlimTestFilter,
  type SlimViewMode,
} from "./slimOverviewModel";

const tt = t.slimOverview.table;

const QUICK_CUTOFFS = [50, 100, 200] as const;

function fmt(v: number | null | undefined, digits = 1): string {
  return v != null && Number.isFinite(v) ? v.toFixed(digits) : "—";
}

function CutoffPopover({
  cutoffCycle,
  onCutoffChange,
}: {
  cutoffCycle: number | null;
  onCutoffChange: (cycle: number | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(cutoffCycle != null ? String(cutoffCycle) : "");

  const apply = (val: number | null) => {
    onCutoffChange(val);
    setDraft(val != null ? String(val) : "");
    setOpen(false);
  };

  return (
    <Popover.Root open={open} onOpenChange={(v) => { setOpen(v); if (v) setDraft(cutoffCycle != null ? String(cutoffCycle) : ""); }}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="ml-1 inline-flex items-center rounded px-1 py-0 text-[11px] font-normal text-[var(--accent)] hover:bg-[var(--selected)]"
          title="统一比较某一圈的保持率（未跑到该圈的不计入保持率平均）"
          data-slim-cutoff-trigger="true"
        >
          {cutoffCycle != null ? tt.cycleAt(cutoffCycle) : "统一圈"}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={4} className="hub-popup flex w-56 flex-col gap-2 p-2.5 text-[11.5px]">
          <div className="font-medium">统一看第几圈</div>
          <div className="flex flex-wrap gap-1">
            {QUICK_CUTOFFS.map((c) => (
              <button
                key={c}
                type="button"
                className="hub-chip h-[22px] text-[11px]"
                aria-pressed={cutoffCycle === c}
                onClick={() => apply(c)}
              >
                {c} 圈
              </button>
            ))}
          </div>
          <form
            className="flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              const parsed = Math.floor(Number(draft));
              if (Number.isFinite(parsed) && parsed > 0) apply(parsed);
            }}
          >
            <input
              type="number"
              min={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="输入圈数…"
              className="hub-input flex-1 text-[11.5px]"
            />
            <button type="submit" className="hub-action text-[var(--accent)]">应用</button>
          </form>
          {cutoffCycle != null && (
            <button type="button" className="hub-action hub-muted justify-start text-[11px]" onClick={() => apply(null)}>
              <RotateCcw size={11} />
              清除，按各自终点圈显示
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export interface SlimTableProps {
  rootId: number;
  mode: SlimViewMode;
  onModeChange: (mode: SlimViewMode) => void;
  modeReason?: string;
  testFilter: SlimTestFilter;
  showChart: boolean;
  onToggleChart: () => void;

  buckets: readonly SlimBucketRow[];
  rows: readonly OverviewRow[];
  sampleMap: ReadonlyMap<number, SlimSampleInfo>;
  excludedCount: number;

  sortKey: string;
  sortDir: SlimSortDir;
  onSort: (key: string) => void;

  selectedIds: ReadonlySet<number>;
  onToggleSelectId: (fileId: number) => void;
  onToggleSelectAll: (fileIds: number[], checked: boolean) => void;

  cutoffCycle: number | null;
  onCutoffChange: (cycle: number | null) => void;

  rateStageOptions: readonly SlimRateStageOption[];
  rateStageKey: string;
  onRateStageChange: (key: string) => void;

  focusFileId: number | null;
  focusedBucketId: string | null;
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>;

  onOpenCurve: (row: OverviewRow) => void;
  onSetRep: (groupKey: string, repDigest: string | null, fileName?: string) => void;
  onOpenSampleBin: (sampleName: string, digests: string[], ids: number[]) => void;
  onJumpSampleArchive?: (sampleId: number) => void;
}

export function SlimTable(props: SlimTableProps) {
  const {
    rootId, mode,
    onModeChange,
    modeReason,
    testFilter,
    showChart,
    onToggleChart,
    buckets,
    rows,
    sampleMap,
    excludedCount,
    sortKey,
    sortDir,
    onSort,
    selectedIds,
    onToggleSelectId,
    onToggleSelectAll,
    cutoffCycle,
    onCutoffChange,
    rateStageOptions,
    rateStageKey,
    onRateStageChange,
    focusFileId,
    focusedBucketId,
    scrollContainerRef,
    onOpenCurve,
    onSetRep,
    onOpenSampleBin,
    onJumpSampleArchive,
  } = props;

  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const toggleBucket = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  useEffect(() => {
    if (focusFileId == null) return;
    const rowEl = document.querySelector<HTMLElement>(`[data-slim-file-id="${focusFileId}"]`);
    rowEl?.scrollIntoView({ block: "nearest" });
  }, [focusFileId]);

  const isSampleMode = mode === "sample" && testFilter === "cycling";
  const allVisibleIds = isSampleMode
    ? buckets.flatMap((b) => b.bucket.members.filter((m) => m.status === "valid").map((m) => m.row.fileId))
    : rows.map((r) => r.fileId);
  const allChecked = allVisibleIds.length > 0 && allVisibleIds.every((id) => selectedIds.has(id));

  const renderSortIcon = (key: string) => {
    if (sortKey !== key) return null;
    return sortDir === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />;
  };

  const renderTh = (key: string, label: string, extra?: React.ReactNode, align: "left" | "right" = "left") => (
    <th className={`px-2.5 py-2 font-medium whitespace-nowrap ${align === "right" ? "text-right" : "text-left"}`}>
      <span className={`inline-flex items-center gap-0.5 ${align === "right" ? "justify-end" : ""}`}>
        <button type="button" className="inline-flex items-center gap-0.5 hover:text-[var(--text-primary)]" onClick={() => onSort(key)}>
          <span>{label}</span>
          {renderSortIcon(key)}
        </button>
        {extra}
      </span>
    </th>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* 简洁表头操作条：左 扁平分段控件 按样品 | 看单颗 · 右 看图 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/55 px-3 py-1.5">
        <div className="flex items-center gap-2">
          <div className="inline-flex h-[26px] items-center rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--hover)] p-0.5" role="group">
            <button
              type="button"
              disabled={testFilter !== "cycling"}
              title={testFilter === "cycling" ? tt.bySampleTitle : tt.bySampleDisabledTitle}
              onClick={() => onModeChange("sample")}
              className={`tr h-full rounded-[var(--radius-control)] px-2.5 text-[11.5px] font-medium ${mode === "sample" ? "bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-xs" : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`}
            >
              {tt.bySample}
            </button>
            <button
              type="button"
              onClick={() => onModeChange("cell")}
              className={`tr h-full rounded-[var(--radius-control)] px-2.5 text-[11.5px] font-medium ${mode === "cell" ? "bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-xs" : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`}
            >
              {tt.byCell}
            </button>
          </div>
          <span className="hub-muted text-[11.5px] tabular-nums">
            {SLIM_TEST_LABELS[testFilter]} · {isSampleMode ? tt.groupCount(buckets.length) : tt.fileCount(rows.length)}
            {excludedCount > 0 ? ` · ${tt.excludedCount(excludedCount)}` : ""}
          </span>
          {modeReason && <span className="hub-muted hidden text-[11px] md:inline">{modeReason}</span>}
        </div>

        <button
          type="button"
          className="hub-chip h-[26px] px-2.5 text-[11.5px]"
          aria-pressed={showChart}
          data-slim-chart-toggle="true"
          onClick={onToggleChart}
        >
          <BarChart2 size={13} />
          {tt.showChart}
        </button>
      </div>

      {/* 固定最多 6 个主要数据列 */}
      <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-auto bg-[var(--bg-panel)]">
        <table className="w-full border-collapse text-left text-[12px]" data-slim-table={isSampleMode ? "sample" : testFilter}>
          <thead className="sticky top-0 z-10 border-b border-[var(--divider)] bg-[var(--bg-sidebar)] text-[11px] text-[var(--text-secondary)]">
            {isSampleMode ? (
              <tr>
                <th className="w-8 px-2 py-2" />
                {renderTh("name", tt.colSampleCond)}
                {renderTh("n", tt.colValidCells, undefined, "right")}
                {renderTh("firstSqDischarge", tt.colFirstDis, undefined, "right")}
                {renderTh("ice", tt.colIce, undefined, "right")}
                {renderTh("endSqDischarge", tt.colEndDis, undefined, "right")}
                {renderTh("retention", tt.colRetention, <CutoffPopover cutoffCycle={cutoffCycle} onCutoffChange={onCutoffChange} />, "right")}
              </tr>
            ) : testFilter === "cycling" ? (
              <tr>
                <th className="w-8 px-2 py-2">
                  <input className="hub-checkbox" type="checkbox" aria-label={tt.selectAllVisible} checked={allChecked} onChange={(e) => onToggleSelectAll(allVisibleIds, e.target.checked)} />
                </th>
                {renderTh("name", tt.colSampleFile)}
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">{tt.colRateVoltage}</th>
                {renderTh("endCycle", cutoffCycle ? t.hubActions.cycle(cutoffCycle) : tt.colValidCycles, undefined, "right")}
                {renderTh("firstSqDischarge", tt.colFirstDis, undefined, "right")}
                {renderTh("ice", tt.colIce, undefined, "right")}
                {renderTh("retention", tt.colRetention, <CutoffPopover cutoffCycle={cutoffCycle} onCutoffChange={onCutoffChange} />, "right")}
              </tr>
            ) : testFilter === "rate_test" ? (
              <tr>
                <th className="w-8 px-2 py-2">
                  <input className="hub-checkbox" type="checkbox" aria-label={tt.selectAllVisible} checked={allChecked} onChange={(e) => onToggleSelectAll(allVisibleIds, e.target.checked)} />
                </th>
                {renderTh("name", tt.colSampleFile)}
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">{tt.colVoltageWin}</th>
                {renderTh("stages", tt.colStages, undefined, "right")}
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">
                  <select
                    aria-label={tt.selectRateStage}
                    value={rateStageKey}
                    onChange={(e) => onRateStageChange(e.target.value)}
                    className="hub-select h-6 py-0 text-[11px]"
                  >
                    {rateStageOptions.length === 0 ? <option value="">{tt.noStages}</option> : rateStageOptions.map((st) => (
                      <option key={st.key} value={st.key}>{st.label}</option>
                    ))}
                  </select>
                </th>
                {renderTh("rateStage", tt.colStageDis, undefined, "right")}
                <th className="px-2.5 py-2 text-right font-medium whitespace-nowrap">{tt.colAction}</th>
              </tr>
            ) : testFilter === "cv" ? (
              <tr>
                <th className="w-8 px-2 py-2">
                  <input className="hub-checkbox" type="checkbox" aria-label={tt.selectAllVisible} checked={allChecked} onChange={(e) => onToggleSelectAll(allVisibleIds, e.target.checked)} />
                </th>
                {renderTh("name", tt.colFile)}
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">{tt.colPotential}</th>
                {renderTh("scanRate", tt.colScanRate, undefined, "right")}
                {renderTh("segments", tt.colSegments, undefined, "right")}
                {renderTh("maxCurrent", tt.colMaxCurrent, undefined, "right")}
                {renderTh("minCurrent", tt.colMinCurrent, undefined, "right")}
              </tr>
            ) : testFilter === "eis" ? (
              <tr>
                <th className="w-8 px-2 py-2">
                  <input className="hub-checkbox" type="checkbox" aria-label={tt.selectAllVisible} checked={allChecked} onChange={(e) => onToggleSelectAll(allVisibleIds, e.target.checked)} />
                </th>
                {renderTh("name", tt.colFile)}
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">{tt.colFreqRange}</th>
                {renderTh("highFreqZReal", tt.colHighFreqZ, undefined, "right")}
                {renderTh("lowFreqZMag", tt.colLowFreqZ, undefined, "right")}
                {renderTh("maxNegZImag", tt.colMaxNegZ, undefined, "right")}
                <th className="px-2.5 py-2 text-right font-medium whitespace-nowrap">{tt.colFitSummary}</th>
              </tr>
            ) : (
              <tr>
                <th className="w-8 px-2 py-2">
                  <input className="hub-checkbox" type="checkbox" aria-label={tt.selectAllVisible} checked={allChecked} onChange={(e) => onToggleSelectAll(allVisibleIds, e.target.checked)} />
                </th>
                {renderTh("name", tt.colSampleFile)}
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">{tt.colTest}</th>
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">{tt.colCondition}</th>
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">{tt.colSummary}</th>
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">{tt.colStatus}</th>
                <th className="px-2.5 py-2 text-right font-medium whitespace-nowrap">{tt.colAction}</th>
              </tr>
            )}
          </thead>

          <tbody>
            {isSampleMode && buckets.map((item) => {
              const b = item.bucket;
              const isOpen = expanded.has(b.bucketId);
              const isFocused = focusedBucketId === b.bucketId;
              return (
                <Fragment key={b.bucketId}>
                  <tr
                    className={`border-b border-[var(--divider)] hover:bg-[var(--hover)] ${isFocused ? "bg-[var(--selected)]" : ""}`}
                    onContextMenu={locationContext} data-slim-bucket-id={b.bucketId}
                  >
                    <td className="px-2 py-2">
                      <button type="button" aria-expanded={isOpen} className="hub-action h-5 w-5 p-0" onClick={() => toggleBucket(b.bucketId)}>
                        {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      </button>
                    </td>
                    <td className="min-w-[180px] px-2.5 py-2">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          className="truncate font-semibold hover:text-[var(--accent)]"
                          onClick={() => b.hubSampleId != null ? onJumpSampleArchive?.(b.hubSampleId) : toggleBucket(b.bucketId)}
                        >
                          {b.groupName}
                        </button>
                        {b.hubSampleId != null && <LocationMenu target={{ sampleId: b.hubSampleId, rootId }}/> }
                        {b.isRefSample && <span className="hub-inline-chip">{b.refLabel || "对照"}</span>}
                        {item.excludedCount > 0 && (
                          <button
                            type="button"
                            className="hub-inline-chip text-[var(--danger)] hover:opacity-80"
                            title={t.hubActions.sampleExcluded}
                            onClick={() => onOpenSampleBin(b.groupName, b.excludedDigests, b.excludedFileIds)}
                          >
                            {tt.excludedChip(item.excludedCount)}
                          </button>
                        )}
                      </div>
                      <div className="hub-muted truncate text-[11px]">{item.conditionLabel} · {item.endCycleLabel}</div>
                    </td>
                    <td className="px-2.5 py-2 text-right tabular-nums">{tt.cellsCount(b.n)}</td>
                    <td className="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">
                      {formatMeanSd(b.stats.firstSqDischarge, 1)}
                      <span className="hub-muted ml-1 text-[11px]">({b.stats.firstSqDischarge.n})</span>
                    </td>
                    <td className="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">
                      {formatMeanSd(b.stats.ice, 1)}
                      <span className="hub-muted ml-1 text-[11px]">({b.stats.ice.n})</span>
                    </td>
                    <td className="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">
                      {formatMeanSd(b.stats.endSqDischarge, 1)}
                      <span className="hub-muted ml-1 text-[11px]">({b.stats.endSqDischarge.n})</span>
                    </td>
                    <td className="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">
                      <span className={item.retentionAligned ? "font-medium" : "hub-muted text-[11px]"}>
                        {item.retentionLabel}
                      </span>
                    </td>
                  </tr>

                  {isOpen && b.members.map((m) => {
                    const s = cycleAtTarget(m.row, cutoffCycle);
                    const checked = selectedIds.has(m.row.fileId);
                    const isManual = b.manualRepDigest === m.digest || b.manualRepDigest === m.matchedDigest;
                    return (
                      <tr
                        key={`${b.bucketId}:${m.row.fileId}`}
                        className="border-b border-[var(--divider)] bg-[var(--bg-app)]/55 text-[11.5px] hover:bg-[var(--hover)]"
                        onContextMenu={locationContext} data-slim-file-id={m.row.fileId}
                        onDoubleClick={e => { if (!(e.target as Element).closest("button,input")) onOpenCurve(m.row); }}
                      >
                        <td className="px-2 py-1.5 text-center">
                          <input
                            className="hub-checkbox"
                            type="checkbox"
                            disabled={m.status !== "valid"} checked={checked}
                            aria-label={`选择 ${m.row.fileName}`}
                            onChange={() => onToggleSelectId(m.row.fileId)}
                          />
                        </td>
                        <td className="px-2.5 py-1.5 pl-6">
                          <div className="flex items-center gap-1.5">
                            <LocationMenu target={{ rootId, fileId: m.row.fileId, expectedDigest: m.row.digest }} fallback={m.row.path}/>
                            <button type="button" className="truncate hover:text-[var(--accent)]" onClick={() => onOpenCurve(m.row)}>
                              {m.row.fileName}
                            </button>
                            {m.isRep && (
                              <span className="hub-inline-chip hub-inline-chip-accent">
                                <Star size={9} fill="currentColor" className="mr-0.5" />
                                {tt.repBadge}
                              </span>
                            )}
                            {m.status === "valid" && m.healthFlag !== "dead" && (
                              <button
                                type="button"
                                className="hub-action h-5 px-1.5 text-[11px] text-[var(--accent)]"
                                onClick={() => onSetRep(b.groupKey, isManual ? null : m.digest, m.row.fileName)}
                              >
                                {isManual ? tt.restoreAutoRep : tt.setRep}
                              </button>
                            )}
                          </div>
                          {m.excludedFromDenomReason && (
                            <div className="hub-muted text-[11px]">{m.excludedFromDenomReason}</div>
                          )}
                        </td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums hub-muted">
                          {s?.endCycle != null ? tt.cycleAt(s.endCycle) : s?.cutoffNote || "—"}
                        </td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums">{s?.massMg ? fmt(s.firstSqDischarge) : tt.missingMass}</td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums">{fmt(s?.ice)}</td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums">{s?.massMg ? fmt(s.endSqDischarge) : "—"}</td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums">{s?.retention != null ? `${fmt(s.retention)}%` : "—"}</td>
                      </tr>
                    );
                  })}
                </Fragment>
              );
            })}

            {!isSampleMode && rows.map((row) => {
              const info = sampleMap.get(row.fileId);
              const checked = selectedIds.has(row.fileId);
              const isFocused = focusFileId === row.fileId;
              const sCex = cycleAtTarget(row, cutoffCycle);
              const sCv = isCvSummary(row) ? row.summary : null;
              const sEis = isEisSummary(row) ? row.summary : null;
              const hasMass = Boolean(sCex && sCex.massMg && sCex.massMg > 0);
              const condLabel = extractRowConditionKey(row)?.label ?? "—";
              return (
                <tr
                  key={row.fileId}
                  onContextMenu={locationContext} data-slim-file-id={row.fileId}
                  className={`border-b border-[var(--divider)] hover:bg-[var(--hover)] ${isFocused ? "bg-[var(--selected)]" : ""}`}
                  onDoubleClick={e => { if (!(e.target as Element).closest("button,input")) onOpenCurve(row); }}
                >
                  <td className="px-2 py-2">
                    <input
                      className="hub-checkbox"
                      type="checkbox"
                      checked={checked}
                      aria-label={`选择 ${row.fileName}`}
                      onChange={() => onToggleSelectId(row.fileId)}
                    />
                  </td>
                  <td className="min-w-[180px] max-w-[300px] px-2.5 py-2">
                    <span className="float-right"><LocationMenu target={{ rootId, fileId: row.fileId, expectedDigest: row.digest }} fallback={row.path}/></span>
                    <button
                      type="button"
                      className="block max-w-full truncate text-left font-medium hover:text-[var(--accent)]"
                      title={row.relativePath || row.fileName}
                      onClick={() => onOpenCurve(row)}
                    >
                      {row.fileName}
                    </button>
                    <div className="hub-muted truncate text-[11px]">
                      {info ? `${info.sampleName} · ${row.folderPath || tt.rootDir}` : `${tt.unlinkedPrefix} · ${row.folderPath || tt.rootDir}`}
                    </div>
                  </td>

                  {testFilter === "cycling" ? (
                    <>
                      <td className="px-2.5 py-2 text-[11.5px] whitespace-nowrap">{condLabel}</td>
                      <td className="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">
                        {sCex?.endCycle != null ? tt.cycleAt(sCex.endCycle) : sCex?.cutoffNote || "—"}
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">
                        {hasMass ? fmt(sCex?.firstSqDischarge) : tt.missingMass}
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">{fmt(sCex?.ice)}</td>
                      <td className="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">
                        {sCex?.retention != null ? `${fmt(sCex.retention)}%` : "—"}
                      </td>
                    </>
                  ) : testFilter === "rate_test" ? (
                    <>
                      <td className="px-2.5 py-2 text-[11.5px] whitespace-nowrap">{sCex?.voltageWindow || sCex?.measuredVoltageWindow || "—"}</td>
                      <td className="px-2.5 py-2 text-right tabular-nums">{sCex?.rateStages?.length ?? 0}</td>
                      <td className="px-2.5 py-2 text-[11.5px] hub-muted">{rateStageKey || "—"}</td>
                      <td className="px-2.5 py-2 text-right tabular-nums">{fmt(readRateStageSq(row, rateStageKey))}</td>
                      <td className="px-2.5 py-2 text-right">
                        <button type="button" className="hub-action text-[11px] text-[var(--accent)]" onClick={() => onOpenCurve(row)}>{tt.viewCurve}</button>
                      </td>
                    </>
                  ) : testFilter === "cv" ? (
                    <>
                      <td className="px-2.5 py-2 tabular-nums whitespace-nowrap">
                        {sCv ? `${sCv.potentialMinV.toFixed(2)}–${sCv.potentialMaxV.toFixed(2)}` : "—"}
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums">{sCv?.scanRateVs != null ? fmt(sCv.scanRateVs * 1000, 1) : "—"}</td>
                      <td className="px-2.5 py-2 text-right tabular-nums">{sCv?.measuredSegments ?? "—"}</td>
                      <td className="px-2.5 py-2 text-right tabular-nums">{fmt(sCv?.maxCurrentMa, 2)}</td>
                      <td className="px-2.5 py-2 text-right tabular-nums">{fmt(sCv?.minCurrentMa, 2)}</td>
                    </>
                  ) : testFilter === "eis" ? (
                    <>
                      <td className="px-2.5 py-2 tabular-nums whitespace-nowrap">{sEis ? `${sEis.freqMinHz}–${sEis.freqMaxHz} Hz` : "—"}</td>
                      <td className="px-2.5 py-2 text-right tabular-nums">{fmt(sEis?.highFreqZRealOhm, 2)}</td>
                      <td className="px-2.5 py-2 text-right tabular-nums">{fmt(sEis?.lowFreqZMagOhm, 2)}</td>
                      <td className="px-2.5 py-2 text-right tabular-nums">{fmt(sEis?.maxNegZImagOhm, 2)}</td>
                      <td className="px-2.5 py-2 text-right text-[11px] tabular-nums">
                        {sEis && !sEis.fitAmbiguous && sEis.fitRsOhm != null ? `Rs ${fmt(sEis.fitRsOhm, 2)} Ω` : "—"}
                      </td>
                    </>
                  ) : (
                    <>
                      <td className="px-2.5 py-2 whitespace-nowrap text-[11.5px]">
                        {row.kind === "CV" ? "CV" : row.kind === "EIS" ? "EIS" : (sCex?.programTypeLabel || tt.landDefault)}
                      </td>
                      <td className="px-2.5 py-2 whitespace-nowrap text-[11.5px] hub-muted">{condLabel}</td>
                      <td className="px-2.5 py-2 text-[11.5px] tabular-nums">
                        {slimSummary(row, cutoffCycle)}
                      </td>
                      <td className="px-2.5 py-2 text-[11px]">
                        {row.state === "error" ? (
                          <span className="hub-warn">{tt.statusError}</span>
                        ) : row.hasNoDischarge ? (
                          <span className="hub-warn">{tt.statusNoDischarge}</span>
                        ) : row.changeKind === "updated" ? (
                          <span className="hub-inline-chip hub-inline-chip-updated">{tt.statusUpdated}</span>
                        ) : row.changeKind === "new" ? (
                          <span className="hub-inline-chip hub-inline-chip-new">{tt.statusNew}</span>
                        ) : (
                          <span className="hub-muted">{tt.statusNormal}</span>
                        )}
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        <button type="button" className="hub-action text-[11px] text-[var(--accent)]" onClick={() => onOpenCurve(row)}>{tt.viewCurve}</button>
                      </td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>

        {((isSampleMode && buckets.length === 0) || (!isSampleMode && rows.length === 0)) && (
          <div className="hub-muted flex h-44 items-center justify-center text-[12px]">
            {tt.emptyTable}
          </div>
        )}
      </div>
    </div>
  );
}
