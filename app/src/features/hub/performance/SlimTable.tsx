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
import { CapsuleButton, CapsuleIsland, CapsuleSegment } from "../../../components/CapsuleIsland";
import {
  isCexSummary,
  isCvSummary,
  isEisSummary,
  type OverviewRow,
} from "../../echem/overview/model";
import { formatMeanSd } from "../../echem/overview/replicates";
import {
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
          className="ml-1 inline-flex items-center rounded px-1 py-0 text-[10px] font-normal text-[var(--accent)] hover:bg-[var(--selected)]"
          title="统一比较某一圈的保持率（未跑到该圈的不计入保持率平均）"
          data-slim-cutoff-trigger="true"
        >
          {cutoffCycle != null ? `第 ${cutoffCycle} 圈` : "统一圈"}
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
  onOpenSampleBin: (sampleName: string, digests: string[]) => void;
  onJumpSampleArchive?: (sampleId: number) => void;
}

export function SlimTable(props: SlimTableProps) {
  const {
    mode,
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
      {/* 简洁表头操作条：左 按样品 | 看单颗 · 右 看图 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/55 px-3 py-1.5">
        <div className="flex items-center gap-2">
          <CapsuleIsland size="sm" className="h-[28px] p-0.5">
            <CapsuleSegment>
              <CapsuleButton
                active={mode === "sample"}
                disabled={testFilter !== "cycling"}
                title={testFilter === "cycling" ? "按样品查看平行统计均值与标准差" : "仅常规循环支持按样品统计均值"}
                onClick={() => onModeChange("sample")}
              >
                按样品
              </CapsuleButton>
              <CapsuleButton active={mode === "cell"} onClick={() => onModeChange("cell")}>
                看单颗
              </CapsuleButton>
            </CapsuleSegment>
          </CapsuleIsland>
          <span className="hub-muted text-[11.5px] tabular-nums">
            {SLIM_TEST_LABELS[testFilter]} · {isSampleMode ? `${buckets.length} 组` : `${rows.length} 份`}
            {excludedCount > 0 ? ` · 已移出剔除 ${excludedCount} 份` : ""}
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
          看图
        </button>
      </div>

      {/* 固定最多 6 个主要数据列 */}
      <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-auto bg-[var(--bg-panel)]">
        <table className="w-full border-collapse text-left text-[12px]" data-slim-table={isSampleMode ? "sample" : testFilter}>
          <thead className="sticky top-0 z-10 border-b border-[var(--divider)] bg-[var(--bg-sidebar)] text-[11px] text-[var(--text-secondary)]">
            {isSampleMode ? (
              <tr>
                <th className="w-8 px-2 py-2" />
                {renderTh("name", "样品与工况")}
                {renderTh("n", "有效颗数", undefined, "right")}
                {renderTh("firstSqDischarge", "首放 (mAh/g)", undefined, "right")}
                {renderTh("ice", "首效 (%)", undefined, "right")}
                {renderTh("endSqDischarge", "末放 (mAh/g)", undefined, "right")}
                {renderTh("retention", "保持率", <CutoffPopover cutoffCycle={cutoffCycle} onCutoffChange={onCutoffChange} />, "right")}
              </tr>
            ) : testFilter === "cycling" ? (
              <tr>
                <th className="w-8 px-2 py-2">
                  <input type="checkbox" aria-label="全选可见项" checked={allChecked} onChange={(e) => onToggleSelectAll(allVisibleIds, e.target.checked)} />
                </th>
                {renderTh("name", "样品与文件")}
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">倍率 / 电压</th>
                {renderTh("endCycle", "有效圈数", undefined, "right")}
                {renderTh("firstSqDischarge", "首放 (mAh/g)", undefined, "right")}
                {renderTh("ice", "首效 (%)", undefined, "right")}
                {renderTh("retention", "保持率", <CutoffPopover cutoffCycle={cutoffCycle} onCutoffChange={onCutoffChange} />, "right")}
              </tr>
            ) : testFilter === "rate_test" ? (
              <tr>
                <th className="w-8 px-2 py-2">
                  <input type="checkbox" aria-label="全选可见项" checked={allChecked} onChange={(e) => onToggleSelectAll(allVisibleIds, e.target.checked)} />
                </th>
                {renderTh("name", "样品与文件")}
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">电压窗口</th>
                {renderTh("stages", "档位数", undefined, "right")}
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">
                  <select
                    aria-label="选择对比倍率档"
                    value={rateStageKey}
                    onChange={(e) => onRateStageChange(e.target.value)}
                    className="hub-input h-6 py-0 text-[11px]"
                  >
                    {rateStageOptions.length === 0 ? <option value="">暂无档位</option> : rateStageOptions.map((st) => (
                      <option key={st.key} value={st.key}>{st.label}</option>
                    ))}
                  </select>
                </th>
                {renderTh("rateStage", "该档放电 (mAh/g)", undefined, "right")}
                <th className="px-2.5 py-2 text-right font-medium whitespace-nowrap">操作</th>
              </tr>
            ) : testFilter === "cv" ? (
              <tr>
                <th className="w-8 px-2 py-2">
                  <input type="checkbox" aria-label="全选可见项" checked={allChecked} onChange={(e) => onToggleSelectAll(allVisibleIds, e.target.checked)} />
                </th>
                {renderTh("name", "文件")}
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">电位范围 (V)</th>
                {renderTh("scanRate", "扫速 (mV/s)", undefined, "right")}
                {renderTh("segments", "段数", undefined, "right")}
                {renderTh("maxCurrent", "最大电流 (mA)", undefined, "right")}
                {renderTh("minCurrent", "最小电流 (mA)", undefined, "right")}
              </tr>
            ) : testFilter === "eis" ? (
              <tr>
                <th className="w-8 px-2 py-2">
                  <input type="checkbox" aria-label="全选可见项" checked={allChecked} onChange={(e) => onToggleSelectAll(allVisibleIds, e.target.checked)} />
                </th>
                {renderTh("name", "文件")}
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">频率范围</th>
                {renderTh("highFreqZReal", "高频 Z′ (Ω)", undefined, "right")}
                {renderTh("lowFreqZMag", "低频阻抗 (Ω)", undefined, "right")}
                {renderTh("maxNegZImag", "最大负虚部 (Ω)", undefined, "right")}
                <th className="px-2.5 py-2 text-right font-medium whitespace-nowrap">拟合摘要</th>
              </tr>
            ) : (
              <tr>
                <th className="w-8 px-2 py-2">
                  <input type="checkbox" aria-label="全选可见项" checked={allChecked} onChange={(e) => onToggleSelectAll(allVisibleIds, e.target.checked)} />
                </th>
                {renderTh("name", "样品与文件")}
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">测试</th>
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">工况</th>
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">成绩摘要</th>
                <th className="px-2.5 py-2 font-medium whitespace-nowrap">状态</th>
                <th className="px-2.5 py-2 text-right font-medium whitespace-nowrap">操作</th>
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
                    data-slim-bucket-id={b.bucketId}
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
                        {b.isRefSample && <span className="hub-inline-chip">{b.refLabel || "对照"}</span>}
                        {item.excludedCount > 0 && (
                          <button
                            type="button"
                            className="hub-inline-chip text-[var(--danger)] hover:opacity-80"
                            title="点击查看该样品被剔除的文件"
                            onClick={() => onOpenSampleBin(b.groupName, b.excludedDigests)}
                          >
                            剔 {item.excludedCount}
                          </button>
                        )}
                      </div>
                      <div className="hub-muted truncate text-[10.5px]">{item.conditionLabel} · {item.endCycleLabel}</div>
                    </td>
                    <td className="px-2.5 py-2 text-right tabular-nums">{b.n} 颗</td>
                    <td className="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">
                      {formatMeanSd(b.stats.firstSqDischarge, 1)}
                      <span className="hub-muted ml-1 text-[10px]">({b.stats.firstSqDischarge.n})</span>
                    </td>
                    <td className="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">
                      {formatMeanSd(b.stats.ice, 1)}
                      <span className="hub-muted ml-1 text-[10px]">({b.stats.ice.n})</span>
                    </td>
                    <td className="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">
                      {formatMeanSd(b.stats.endSqDischarge, 1)}
                      <span className="hub-muted ml-1 text-[10px]">({b.stats.endSqDischarge.n})</span>
                    </td>
                    <td className="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">
                      <span className={item.retentionAligned ? "font-medium" : "hub-muted text-[11px]"}>
                        {item.retentionLabel}
                      </span>
                    </td>
                  </tr>

                  {isOpen && b.members.map((m) => {
                    const s = isCexSummary(m.row) ? m.row.summary : null;
                    const checked = selectedIds.has(m.row.fileId);
                    const isManual = b.manualRepDigest === m.digest || b.manualRepDigest === m.matchedDigest;
                    return (
                      <tr
                        key={`${b.bucketId}:${m.row.fileId}`}
                        className="border-b border-[var(--divider)] bg-[var(--bg-app)]/55 text-[11.5px] hover:bg-[var(--hover)]"
                        data-slim-file-id={m.row.fileId}
                        onDoubleClick={() => onOpenCurve(m.row)}
                      >
                        <td className="px-2 py-1.5 text-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            aria-label={`选择 ${m.row.fileName}`}
                            onChange={() => onToggleSelectId(m.row.fileId)}
                          />
                        </td>
                        <td className="px-2.5 py-1.5 pl-6">
                          <div className="flex items-center gap-1.5">
                            <button type="button" className="truncate hover:text-[var(--accent)]" onClick={() => onOpenCurve(m.row)}>
                              {m.row.fileName}
                            </button>
                            {m.isRep && (
                              <span className="hub-inline-chip hub-inline-chip-accent">
                                <Star size={9} fill="currentColor" className="mr-0.5" />
                                代表
                              </span>
                            )}
                            {m.status === "valid" && (
                              <button
                                type="button"
                                className="hub-action h-5 px-1.5 text-[10.5px] text-[var(--accent)]"
                                onClick={() => onSetRep(b.groupKey, isManual ? null : m.digest, m.row.fileName)}
                              >
                                {isManual ? "恢复自动" : "设为代表"}
                              </button>
                            )}
                          </div>
                          {m.excludedFromDenomReason && (
                            <div className="hub-muted text-[10px]">{m.excludedFromDenomReason}</div>
                          )}
                        </td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums hub-muted">
                          {s?.endCycle != null ? `第 ${s.endCycle} 圈` : "—"}
                        </td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums">{s?.massMg ? fmt(s.firstSqDischarge) : "缺质量"}</td>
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
              const sCex = isCexSummary(row) ? row.summary : null;
              const sCv = isCvSummary(row) ? row.summary : null;
              const sEis = isEisSummary(row) ? row.summary : null;
              const hasMass = Boolean(sCex && sCex.massMg && sCex.massMg > 0);
              const condLabel = extractRowConditionKey(row)?.label ?? "—";
              return (
                <tr
                  key={row.fileId}
                  data-slim-file-id={row.fileId}
                  className={`border-b border-[var(--divider)] hover:bg-[var(--hover)] ${isFocused ? "bg-[var(--selected)]" : ""}`}
                  onDoubleClick={() => onOpenCurve(row)}
                >
                  <td className="px-2 py-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      aria-label={`选择 ${row.fileName}`}
                      onChange={() => onToggleSelectId(row.fileId)}
                    />
                  </td>
                  <td className="min-w-[180px] max-w-[300px] px-2.5 py-2">
                    <button
                      type="button"
                      className="block max-w-full truncate text-left font-medium hover:text-[var(--accent)]"
                      title={row.relativePath || row.fileName}
                      onClick={() => onOpenCurve(row)}
                    >
                      {row.fileName}
                    </button>
                    <div className="hub-muted truncate text-[10.5px]">
                      {info ? `${info.sampleName} · ${row.folderPath || "根目录"}` : `未归类 · ${row.folderPath || "根目录"}`}
                    </div>
                  </td>

                  {testFilter === "cycling" ? (
                    <>
                      <td className="px-2.5 py-2 text-[11.5px] whitespace-nowrap">{condLabel}</td>
                      <td className="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">
                        {sCex?.endCycle != null ? `第 ${sCex.endCycle} 圈` : "—"}
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums whitespace-nowrap">
                        {hasMass ? fmt(sCex?.firstSqDischarge) : "缺质量"}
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
                        <button type="button" className="hub-action text-[11px] text-[var(--accent)]" onClick={() => onOpenCurve(row)}>看曲线</button>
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
                        {row.kind === "CV" ? "CV" : row.kind === "EIS" ? "EIS" : (sCex?.programTypeLabel || "蓝电")}
                      </td>
                      <td className="px-2.5 py-2 whitespace-nowrap text-[11.5px] hub-muted">{condLabel}</td>
                      <td className="px-2.5 py-2 text-[11.5px] tabular-nums">
                        {sCex?.programType === "gitt"
                          ? (sCex.gittFirstPulseCycle != null ? `首脉冲第 ${sCex.gittFirstPulseCycle} 圈` : "待核对")
                          : sCex?.programType === "standalone_activation" || sCex?.programType === "special_activation"
                            ? `活化 ${sCex.activationCount} 圈`
                            : sCex?.endCycle != null
                              ? `第 ${sCex.endCycle} 圈`
                              : sCv
                                ? `${sCv.measuredSegments} 段`
                                : sEis
                                  ? `${sEis.freqMinHz}–${sEis.freqMaxHz} Hz`
                                  : "—"}
                      </td>
                      <td className="px-2.5 py-2 text-[11px]">
                        {row.state === "error" ? (
                          <span className="hub-warn">读取失败</span>
                        ) : row.hasNoDischarge ? (
                          <span className="hub-warn">未放电</span>
                        ) : row.changeKind === "updated" ? (
                          <span className="hub-inline-chip hub-inline-chip-accent">有更新</span>
                        ) : row.changeKind === "new" ? (
                          <span className="hub-inline-chip hub-inline-chip-accent">新加入</span>
                        ) : (
                          <span className="hub-muted">正常</span>
                        )}
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        <button type="button" className="hub-action text-[11px] text-[var(--accent)]" onClick={() => onOpenCurve(row)}>看曲线</button>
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
            当前筛选条件下暂无数据
          </div>
        )}
      </div>
    </div>
  );
}
