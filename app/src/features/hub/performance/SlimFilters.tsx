import * as Popover from "@radix-ui/react-popover";
import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  Download,
  Filter,
  MoreHorizontal,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { CapsuleButton, CapsuleIsland } from "../../../components/CapsuleIsland";
import { FloatingCapsuleDock } from "../../../components/FloatingCapsuleDock";
import type { HubSample, HubScheme, HubSchemeSampleRef } from "../../../types/hub";
import type { WatchUnreadSummaryResponse } from "../../echem/folderWatch";
import type { HubSchemeFilter, OverviewTarget } from "../../echem/overview/model";
import { ScopePickerPopover } from "../../echem/overview/ScopePickerPopover";
import {
  SLIM_TEST_LABELS,
  type SlimConditionOption,
  type SlimTestFilter,
} from "./slimOverviewModel";

const TEST_ORDER: SlimTestFilter[] = [
  "cycling",
  "rate_test",
  "gitt",
  "activation",
  "cv",
  "eis",
  "other",
  "all",
];

export interface SlimFiltersProps {
  navigation: ReactNode;
  scopeTarget: OverviewTarget | null;
  rootName: string;
  hasScopedFilter: boolean;
  onApplyScope: (next: OverviewTarget) => void;
  onClearScope?: () => void;

  schemes: readonly HubScheme[];
  samples: readonly HubSample[];
  refs: readonly HubSchemeSampleRef[];
  schemeFilter: HubSchemeFilter;
  sampleFilter: number | "all";
  onSelectScheme: (scheme: HubSchemeFilter) => void;
  onSelectSample: (sampleId: number | "all") => void;

  testFilter: SlimTestFilter;
  testCounts: Record<SlimTestFilter, number>;
  conditions: readonly SlimConditionOption[];
  conditionKey: string;
  onSelectTest: (test: SlimTestFilter) => void;
  onSelectCondition: (key: string) => void;

  search: string;
  onSearchChange: (value: string) => void;
  onClearFilters: () => void;

  unreadSummary: WatchUnreadSummaryResponse | null;
  onOpenNewData: () => void;
  excludedTotal: number;
  onOpenBin: () => void;

  loading: boolean;
  batchDone: number;
  batchTotal: number;
  onCancelLoading: () => void;

  onExportCurrent: () => void;
  onRefresh: () => void;
  disabled?: boolean;
}

function SampleSchemeContent({
  schemes,
  samples,
  refs,
  schemeFilter,
  sampleFilter,
  onSelectScheme,
  onSelectSample,
  onDone,
}: {
  schemes: readonly HubScheme[];
  samples: readonly HubSample[];
  refs: readonly HubSchemeSampleRef[];
  schemeFilter: HubSchemeFilter;
  sampleFilter: number | "all";
  onSelectScheme: (scheme: HubSchemeFilter) => void;
  onSelectSample: (sampleId: number | "all") => void;
  onDone?: () => void;
}) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLocaleLowerCase();
  const sampleById = useMemo(() => new Map(samples.map((s) => [s.id, s])), [samples]);

  const filteredSchemes = useMemo(() => {
    return schemes.map((sc) => {
      const own = samples.filter((s) => s.schemeId === sc.id);
      const refSamples = refs
        .filter((r) => r.schemeId === sc.id)
        .map((r) => ({ ref: r, sample: sampleById.get(r.sampleId) }))
        .filter((x): x is { ref: HubSchemeSampleRef; sample: HubSample } => Boolean(x.sample));
      const schemeMatch = !needle || sc.name.toLocaleLowerCase().includes(needle);
      const shownOwn = schemeMatch ? own : own.filter((s) => s.name.toLocaleLowerCase().includes(needle));
      const shownRef = schemeMatch ? refSamples : refSamples.filter((x) => x.sample.name.toLocaleLowerCase().includes(needle));
      if (!schemeMatch && shownOwn.length === 0 && shownRef.length === 0) return null;
      return { scheme: sc, own: shownOwn, refs: shownRef };
    }).filter((x): x is NonNullable<typeof x> => x != null);
  }, [schemes, samples, refs, sampleById, needle]);

  const pick = (fn: () => void) => {
    fn();
    onDone?.();
  };

  return (
    <div className="flex w-[264px] flex-col gap-1.5">
      <div className="flex items-center gap-1.5 rounded-[var(--radius-input)] border border-[var(--divider)] bg-[var(--bg-app)] px-2 py-1">
        <Search size={12} className="shrink-0 text-[var(--text-tertiary)]" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜索方案或样品…"
          className="w-full bg-transparent text-[12px] outline-none"
        />
        {q && (
          <button type="button" onClick={() => setQ("")} aria-label="清空" className="text-[var(--text-tertiary)] hover:text-[var(--text-primary)]">
            <X size={11} />
          </button>
        )}
      </div>
      <div className="max-h-72 overflow-y-auto flex flex-col gap-0.5 pr-0.5">
        <button
          type="button"
          className="hub-action justify-start text-[12px]"
          aria-pressed={schemeFilter === "all" && sampleFilter === "all"}
          onClick={() => pick(() => { onSelectSample("all"); onSelectScheme("all"); })}
        >
          全部方案与样品
        </button>
        <button
          type="button"
          className="hub-action justify-start text-[12px]"
          aria-pressed={schemeFilter === "unlinked" && sampleFilter === "all"}
          onClick={() => pick(() => { onSelectSample("all"); onSelectScheme("unlinked"); })}
        >
          仅未归类文件
        </button>
        {filteredSchemes.map(({ scheme, own, refs: refList }) => (
          <div key={scheme.id} className="mt-1 border-t border-[var(--divider)] pt-1">
            <button
              type="button"
              className="hub-action w-full justify-start font-semibold text-[11.5px]"
              aria-pressed={sampleFilter === "all" && schemeFilter === scheme.id}
              onClick={() => pick(() => { onSelectSample("all"); onSelectScheme(scheme.id); })}
            >
              <i className="size-2 shrink-0 rounded-sm" style={{ background: scheme.color || "var(--accent)" }} />
              <span className="truncate">{scheme.name}</span>
              <span className="hub-muted ml-auto text-[10.5px] font-normal">含对照</span>
            </button>
            <div className="ml-2 flex flex-col gap-0.5">
              {own.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="hub-action w-full justify-start text-[11.5px]"
                  aria-pressed={sampleFilter === s.id}
                  onClick={() => pick(() => { onSelectScheme("all"); onSelectSample(s.id); })}
                >
                  <i className="size-1.5 shrink-0 rounded-full" style={{ background: s.color || scheme.color || "var(--accent)" }} />
                  <span className="truncate">{s.name}</span>
                </button>
              ))}
              {refList.map(({ ref, sample }) => (
                <button
                  key={`ref-${scheme.id}-${sample.id}`}
                  type="button"
                  className="hub-action hub-muted w-full justify-start text-[11.5px]"
                  aria-pressed={sampleFilter === sample.id}
                  onClick={() => pick(() => { onSelectScheme("all"); onSelectSample(sample.id); })}
                >
                  <span className="truncate">{sample.name}</span>
                  <span className="ml-auto rounded bg-[var(--hover)] px-1 text-[10px]">{ref.refLabel || "对照"}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function TestMenuContent({
  testFilter,
  testCounts,
  conditions,
  conditionKey,
  onSelectTest,
  onSelectCondition,
  onDone,
}: {
  testFilter: SlimTestFilter;
  testCounts: Record<SlimTestFilter, number>;
  conditions: readonly SlimConditionOption[];
  conditionKey: string;
  onSelectTest: (test: SlimTestFilter) => void;
  onSelectCondition: (key: string) => void;
  onDone?: () => void;
}) {
  return (
    <div className="flex w-[240px] flex-col gap-0.5">
      {TEST_ORDER.map((id) => (
        <button
          key={id}
          type="button"
          className="hub-action w-full justify-between text-[12px]"
          aria-pressed={testFilter === id}
          onClick={() => {
            onSelectTest(id);
            if (id !== "cycling") onSelectCondition("");
            if (id !== "cycling" || conditions.length <= 1) onDone?.();
          }}
        >
          <span>{SLIM_TEST_LABELS[id]}</span>
          <span className="hub-muted tabular-nums text-[11px]">{testCounts[id] ?? 0}</span>
        </button>
      ))}
      {testFilter === "cycling" && conditions.length > 0 && (
        <div className="mt-1 border-t border-[var(--divider)] pt-1">
          <div className="px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-tertiary)]">
            循环工况（倍率与电压）
          </div>
          <button
            type="button"
            className="hub-action w-full justify-between text-[11.5px]"
            aria-pressed={!conditionKey}
            onClick={() => { onSelectCondition(""); onDone?.(); }}
          >
            <span>全部工况</span>
          </button>
          {conditions.map((cond) => (
            <button
              key={cond.key}
              type="button"
              className="hub-action w-full justify-between text-[11.5px]"
              aria-pressed={conditionKey === cond.key}
              onClick={() => { onSelectCondition(cond.key); onDone?.(); }}
            >
              <span className="truncate">{cond.label}</span>
              <span className="hub-muted tabular-nums text-[10.5px]">{cond.count}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function SlimFilters(props: SlimFiltersProps) {
  const {
    navigation,
    scopeTarget,
    rootName,
    hasScopedFilter,
    onApplyScope,
    onClearScope,
    schemes,
    samples,
    refs,
    schemeFilter,
    sampleFilter,
    onSelectScheme,
    onSelectSample,
    testFilter,
    testCounts,
    conditions,
    conditionKey,
    onSelectTest,
    onSelectCondition,
    search,
    onSearchChange,
    onClearFilters,
    unreadSummary,
    onOpenNewData,
    excludedTotal,
    onOpenBin,
    loading,
    batchDone,
    batchTotal,
    onCancelLoading,
    onExportCurrent,
    onRefresh,
    disabled = false,
  } = props;

  const searchRef = useRef<HTMLInputElement>(null);
  const [schemeOpen, setSchemeOpen] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [narrowOpen, setNarrowOpen] = useState(false);

  const selectedSampleName = sampleFilter !== "all" ? samples.find((s) => s.id === sampleFilter)?.name : null;
  const selectedSchemeName = typeof schemeFilter === "number" ? schemes.find((sc) => sc.id === schemeFilter)?.name : null;
  const sampleLabel = selectedSampleName
    ? selectedSampleName
    : schemeFilter === "unlinked"
      ? "未归类"
      : selectedSchemeName
        ? `方案 · ${selectedSchemeName}`
        : "方案或样品";

  const activeCondLabel = conditionKey ? conditions.find((c) => c.key === conditionKey)?.label : null;
  const testLabel = activeCondLabel ? `${SLIM_TEST_LABELS[testFilter]} · ${activeCondLabel}` : SLIM_TEST_LABELS[testFilter];

  const activeFilterCount =
    (sampleFilter !== "all" || schemeFilter !== "all" ? 1 : 0)
    + (testFilter !== "cycling" || Boolean(conditionKey) ? 1 : 0);

  const unreadTotal = unreadSummary?.total ?? 0;

  return (
    <FloatingCapsuleDock position="top" align="between" offsetPx={10} innerClassName="hub-toolbar hub-slim-toolbar">
      <div className="hub-pills min-w-0">
        {navigation}

        {/* ① 文件夹范围 */}
        {scopeTarget && (
          <CapsuleIsland size="sm" className="hub-pill p-0.5">
            <ScopePickerPopover
              variant="capsule"
              target={scopeTarget}
              rootName={rootName}
              tooltipPrefix="当前共享文件夹范围"
              onApply={onApplyScope}
              onClear={hasScopedFilter ? onClearScope : undefined}
            />
          </CapsuleIsland>
        )}

        {/* 常规宽度：② 方案或样品 ③ 测试 */}
        <div className="hub-slim-wide-filters">
          <Popover.Root open={schemeOpen} onOpenChange={setSchemeOpen}>
            <Popover.Trigger asChild>
              <CapsuleIsland size="sm" className="hub-pill">
                <CapsuleButton active={sampleFilter !== "all" || schemeFilter !== "all"} title="筛选方案或样品">
                  <span className="max-w-[126px] truncate">{sampleLabel}</span>
                  <ChevronDown size={12} />
                </CapsuleButton>
              </CapsuleIsland>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content sideOffset={8} collisionPadding={10} className="capsule-popover hub-choices">
                <SampleSchemeContent
                  schemes={schemes}
                  samples={samples}
                  refs={refs}
                  schemeFilter={schemeFilter}
                  sampleFilter={sampleFilter}
                  onSelectScheme={onSelectScheme}
                  onSelectSample={onSelectSample}
                  onDone={() => setSchemeOpen(false)}
                />
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>

          <Popover.Root open={testOpen} onOpenChange={setTestOpen}>
            <Popover.Trigger asChild>
              <CapsuleIsland size="sm" className="hub-pill">
                <CapsuleButton active={testFilter !== "all"} title="选择测试类型与工况">
                  <span className="max-w-[152px] truncate">{testLabel}</span>
                  <ChevronDown size={12} />
                </CapsuleButton>
              </CapsuleIsland>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content sideOffset={8} collisionPadding={10} className="capsule-popover hub-choices">
                <TestMenuContent
                  testFilter={testFilter}
                  testCounts={testCounts}
                  conditions={conditions}
                  conditionKey={conditionKey}
                  onSelectTest={onSelectTest}
                  onSelectCondition={onSelectCondition}
                  onDone={() => setTestOpen(false)}
                />
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>

        {/* 窄窗合并：筛选 N */}
        <div className="hub-slim-narrow-filters">
          <Popover.Root open={narrowOpen} onOpenChange={setNarrowOpen}>
            <Popover.Trigger asChild>
              <CapsuleIsland size="sm" className="hub-pill">
                <CapsuleButton active={activeFilterCount > 0} title="筛选方案与测试">
                  <Filter size={13} />
                  <span>筛选{activeFilterCount > 0 ? ` ${activeFilterCount}` : ""}</span>
                </CapsuleButton>
              </CapsuleIsland>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content sideOffset={8} collisionPadding={10} className="capsule-popover hub-choices flex flex-col gap-2.5 p-2.5">
                <SampleSchemeContent
                  schemes={schemes}
                  samples={samples}
                  refs={refs}
                  schemeFilter={schemeFilter}
                  sampleFilter={sampleFilter}
                  onSelectScheme={onSelectScheme}
                  onSelectSample={onSelectSample}
                />
                <div className="border-t border-[var(--divider)] pt-2">
                  <TestMenuContent
                    testFilter={testFilter}
                    testCounts={testCounts}
                    conditions={conditions}
                    conditionKey={conditionKey}
                    onSelectTest={onSelectTest}
                    onSelectCondition={onSelectCondition}
                  />
                </div>
                <div className="flex justify-between border-t border-[var(--divider)] pt-1.5">
                  <button type="button" className="hub-action hub-muted text-[11.5px]" onClick={() => { onClearFilters(); setNarrowOpen(false); }}>
                    清空筛选
                  </button>
                  <button type="button" className="hub-action text-[11.5px] text-[var(--accent)]" onClick={() => setNarrowOpen(false)}>
                    完成
                  </button>
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>

        {/* ④ 单框搜索 */}
        <CapsuleIsland size="sm" className="hub-pill hub-search" data-searching={!!search} onClick={() => searchRef.current?.focus()}>
          <Search size={14} className="shrink-0" />
          <input
            ref={searchRef}
            type="search"
            value={search}
            aria-label="搜索文件、路径、样品、方案或通道"
            placeholder="搜文件/样品/通道…"
            onChange={(e) => onSearchChange(e.target.value)}
          />
          {search && (
            <button type="button" aria-label="清空搜索" onClick={(e) => { e.stopPropagation(); onSearchChange(""); }}>
              <X size={12} />
            </button>
          )}
        </CapsuleIsland>

        {loading && (
          <CapsuleIsland size="sm" className="hub-pill px-2 text-[11px] tabular-nums text-[var(--text-secondary)]">
            <RefreshCw size={11} className="animate-spin text-[var(--accent)]" />
            <span>已读 {batchDone}/{batchTotal || "…"}</span>
            <button type="button" className="ml-1 inline-flex items-center gap-0.5 text-[var(--accent)] hover:underline" onClick={onCancelLoading}>
              <Square size={9} fill="currentColor" />
              停止
            </button>
          </CapsuleIsland>
        )}
      </div>

      <div className="hub-pills hub-tools shrink-0">
        {unreadTotal > 0 && (
          <CapsuleIsland size="sm" className="hub-pill hub-slim-unread-island">
            <CapsuleButton
              active
              data-slim-unread-pill="true"
              title={`查看当前范围内 ${unreadTotal} 份未读新数据或更新（新加入 ${unreadSummary?.newCount ?? 0}，有更新 ${unreadSummary?.updatedCount ?? 0}）`}
              onClick={onOpenNewData}
            >
              <Sparkles size={13} />
              <span>新数据 {unreadTotal}</span>
            </CapsuleButton>
          </CapsuleIsland>
        )}

        <CapsuleIsland size="sm" className="hub-pill">
          <CapsuleButton
            data-slim-trash-pill="true"
            title="打开剔除站（统一管理已剔除文件）"
            onClick={onOpenBin}
          >
            <Trash2 size={13} className={excludedTotal > 0 ? "text-[var(--danger)]" : undefined} />
            <span className="tabular-nums">剔除站 {excludedTotal}</span>
          </CapsuleButton>
        </CapsuleIsland>

        <Popover.Root>
          <Popover.Trigger asChild>
            <CapsuleIsland size="sm" className="hub-pill">
              <CapsuleButton aria-label="更多操作" title="更多操作" disabled={disabled}>
                <MoreHorizontal size={14} />
              </CapsuleButton>
            </CapsuleIsland>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content align="end" sideOffset={8} collisionPadding={10} className="capsule-popover hub-choices min-w-[164px]">
              <Popover.Close asChild>
                <button type="button" className="hub-action w-full justify-start" onClick={onExportCurrent}>
                  <Download size={13} />
                  导出当前表
                </button>
              </Popover.Close>
              <Popover.Close asChild>
                <button type="button" className="hub-action w-full justify-start" onClick={onRefresh}>
                  <RefreshCw size={13} />
                  刷新 / 检查新数据
                </button>
              </Popover.Close>
              <Popover.Close asChild>
                <button type="button" className="hub-action w-full justify-start" onClick={onClearFilters}>
                  <X size={13} />
                  清空筛选（保留目录）
                </button>
              </Popover.Close>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
    </FloatingCapsuleDock>
  );
}
