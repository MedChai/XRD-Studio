/** 仅已应用口径参与汇总。关闭弹层保留草稿，删除胶囊只丢弃对应字段的草稿。 */
import { memo, useState } from "react";
import { Search, X } from "lucide-react";
import { Button, Segmented } from "../../../components/controls";
import { t } from "../../../i18n";
import { useUiStore } from "../../../stores";
import { menuInput, menuRow, MenuSection, OverviewMenu, RateSelect } from "./Controls";
import { overviewItem17Copy as copy } from "./copy";
import {
  DEFAULT_OVERVIEW_OPTIONS,
  overviewChips,
  type ChangeFilter,
  type ConditionKey,
  type HubSampleFilter,
  type HubSchemeFilter,
  type OverviewOptions,
  type ProgramTypeFilter,
  type RateBucketMode,
  type TerminalStatusFilter,
  type TimeFilterField,
  type TimeFilterPreset,
} from "./model";
import type { ReplicateViewMode } from "./replicates";
import { useOverviewStore } from "./store";

const text = t.ecOverview;

function ruleFields(o: OverviewOptions) {
  return {
    baseCycle: o.baseCycle == null ? null : String(o.baseCycle),
    activationLimitMaG: String(o.activationLimitMaG ?? ""),
    cutoffCycle: String(o.cutoffCycle ?? ""),
    excludeLastCycle: o.excludeLastCycle,
    ref1cMaG: String(o.ref1cMaG ?? ""),
    rateTolerancePct: String(o.rateTolerancePct),
  };
}
type Draft = ReturnType<typeof ruleFields>;

export const OverviewToolbar = memo(function OverviewToolbar({ folders, rates, total, visible, filtered, errors, children }: {
  folders: string[];
  rates: ReadonlyMap<string, number>;
  total: number;
  visible: number;
  filtered: number;
  errors: number;
  children: React.ReactNode;
}) {
  const tab = useOverviewStore(s => s.tab);
  const search = useOverviewStore(s => s.search);
  const folderFilter = useOverviewStore(s => s.folderFilter);
  const groupByFolder = useOverviewStore(s => s.groupByFolder);
  const tableRate = useOverviewStore(s => s.tableRate);
  const chartRate = useOverviewStore(s => s.chartRate);
  const syncRates = useOverviewStore(s => s.syncRates);
  const minCycles = useOverviewStore(s => s.minCycles);
  const hideErrors = useOverviewStore(s => s.hideErrors);
  const changeFilter = useOverviewStore(s => s.changeFilter);
  const timeField = useOverviewStore(s => s.timeField);
  const timePreset = useOverviewStore(s => s.timePreset);
  const timeFrom = useOverviewStore(s => s.timeFrom);
  const timeTo = useOverviewStore(s => s.timeTo);
  const programTypeFilter = useOverviewStore(s => s.programTypeFilter);
  const terminalStatusFilter = useOverviewStore(s => s.terminalStatusFilter);
  const hideMissingMass = useOverviewStore(s => s.hideMissingMass);
  const warningsOnly = useOverviewStore(s => s.warningsOnly);
  const includeExcluded = useOverviewStore(s => s.includeExcluded);
  const isolateProgramInReplicate = useOverviewStore(s => s.isolateProgramInReplicate);
  const splitReplicateByRate = useOverviewStore(s => s.splitReplicateByRate);
  const rateBucketMode = useOverviewStore(s => s.rateBucketMode);
  const hubSchemeFilter = useOverviewStore(s => s.hubSchemeFilter);
  const hubSampleFilter = useOverviewStore(s => s.hubSampleFilter);
  const hideNoDischarge = useOverviewStore(s => s.hideNoDischarge);
  const hideDeadCells = useOverviewStore(s => s.hideDeadCells);
  const collapseSnapshotDups = useOverviewStore(s => s.collapseSnapshotDups);
  const hubContext = useOverviewStore(s => s.hubContext);
  const viewMode = useOverviewStore(s => s.viewMode);
  const options = useOverviewStore(s => s.options);
  const focus = useOverviewStore(s => s.focus);
  const {
    setSearch, setFolderFilter, setGroupByFolder, setHideErrors, setMinCycles,
    setChangeFilter, setTimeField, setTimePreset, setTimeRange,
    setProgramTypeFilter, setTerminalStatusFilter, setHideMissingMass, setWarningsOnly,
    setIncludeExcluded, setIsolateProgramInReplicate, setSplitReplicateByRate,
    setRateBucketMode, setHubSchemeFilter, setHubSampleFilter,
    setHideNoDischarge, setHideDeadCells, setCollapseSnapshotDups, setViewMode,
    locate, resetCondition, setOptions, recompute,
  } = useOverviewStore.getState();
  const notify = useUiStore(s => s.showToast);
  const hubSchemeNames = new Map(hubContext.schemes.map((sc) => [sc.id, sc.name]));
  const hubSampleNames = new Map(hubContext.samples.map((sp) => [sp.id, sp.name]));
  const availableSamples = typeof hubSchemeFilter === "number"
    ? hubContext.samples.filter((sp) => (
        sp.schemeId === hubSchemeFilter
        || hubContext.refs.some((r) => r.schemeId === hubSchemeFilter && r.sampleId === sp.id)
      ))
    : hubContext.samples;
  const { filters, rules } = overviewChips({
    tab, search, folderFilter, groupByFolder, tableRate, chartRate, syncRates, minCycles, hideErrors,
    changeFilter, timeField, timePreset, timeFrom, timeTo, programTypeFilter, terminalStatusFilter,
    hideMissingMass, warningsOnly, includeExcluded, isolateProgramInReplicate, splitReplicateByRate,
    rateBucketMode, hubSchemeFilter, hubSampleFilter, hideNoDischarge, hideDeadCells, collapseSnapshotDups,
    hubSchemeNames, hubSampleNames, options,
  });
  const chips = [...filters, ...rules];
  const [open, setOpen] = useState(false);
  const [changes, setChanges] = useState<Partial<Draft>>({});
  const applied = ruleFields(options);
  const draft = { ...applied, ...changes };
  const dirty = (Object.keys(applied) as (keyof Draft)[]).some(key => applied[key] !== draft[key]);
  const update = (patch: Partial<Draft>) => setChanges(prev => ({ ...prev, ...patch }));

  function clear(key: ConditionKey | "all") {
    if (key === "all" && tab === "cex") setChanges({});
    else if (key in applied) {
      const next = { ...changes };
      delete next[key as keyof Draft];
      setChanges(next);
    }
    resetCondition(key);
  }

  function apply(event: React.FormEvent) {
    event.preventDefault();
    const baseCycle = draft.baseCycle == null ? null : Number(draft.baseCycle);
    const activationLimitMaG = draft.activationLimitMaG ? Number(draft.activationLimitMaG) : null;
    const cutoffCycle = draft.cutoffCycle ? Number(draft.cutoffCycle) : null;
    const ref1cMaG = draft.ref1cMaG ? Number(draft.ref1cMaG) : null;
    const rateTolerancePct = Number(draft.rateTolerancePct);
    if (baseCycle != null && (!Number.isSafeInteger(baseCycle) || baseCycle < 1)) return notify("error", text.invalidBase);
    if (activationLimitMaG != null && (!Number.isFinite(activationLimitMaG) || activationLimitMaG <= 0)) return notify("error", text.invalidLimit);
    if (cutoffCycle != null && (!Number.isSafeInteger(cutoffCycle) || cutoffCycle < 1)) return notify("error", text.invalidCutoff);
    if (ref1cMaG != null && (!Number.isFinite(ref1cMaG) || ref1cMaG <= 0)) return notify("error", text.invalidRef);
    if (!Number.isFinite(rateTolerancePct) || rateTolerancePct <= 0 || rateTolerancePct > 50) return notify("error", text.invalidTolerance);
    setOptions({ baseCycle, activationLimitMaG, cutoffCycle, excludeLastCycle: draft.excludeLastCycle, ref1cMaG, rateTolerancePct });
    setChanges({});
    setOpen(false);
    void recompute();
  }

  return (
    <div className="shrink-0 border-b border-[var(--divider)] px-3 text-[12px]">
      <div className="flex items-center gap-1.5 overflow-x-auto whitespace-nowrap py-1.5">
        <label className="relative min-w-24 basis-56 text-[var(--text-secondary)]">
          <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2" />
          <input type="search" className="cex-input h-7 w-full !pl-7" placeholder={text.search} aria-label={text.search}
            value={search} onChange={e => setSearch(e.target.value)} />
        </label>
        {tab === "cex" && (
          <span title={copy.viewModeSampleStatsTip} className="inline-flex shrink-0">
            <Segmented<ReplicateViewMode>
              value={viewMode}
              onChange={setViewMode}
              options={[
                { value: "cell", label: text.viewModes.cell },
                { value: "replicate", label: copy.viewModeSampleStats },
              ]}
            />
          </span>
        )}
        <OverviewMenu wide label={text.filters} badge={filters.length}>
          <MenuSection title={text.changeGroup}>
            <label className={menuRow}>{text.changeLabel}
              <select
                aria-label={text.changeLabel}
                className={menuInput}
                value={changeFilter}
                onChange={e => setChangeFilter(e.target.value as ChangeFilter)}
              >
                <option value="all">{text.changeOptions.all}</option>
                <option value="new">{text.changeOptions.new}</option>
                <option value="updated">{text.changeOptions.updated}</option>
                <option value="new_or_updated">{text.changeOptions.new_or_updated}</option>
              </select>
            </label>
          </MenuSection>
          <MenuSection title={text.timeGroup}>
            <label className={menuRow}>{text.timeFieldLabel}
              <select
                aria-label={text.timeFieldLabel}
                className={menuInput}
                value={timeField}
                onChange={e => setTimeField(e.target.value as TimeFilterField)}
              >
                <option value="firstSeenAt">{text.timeFields.firstSeenAt}</option>
                <option value="mtimeNs">{text.timeFields.mtimeNs}</option>
                <option value="startTime">{text.timeFields.startTime}</option>
              </select>
            </label>
            <label className={menuRow}>{text.timePresetLabel}
              <select
                aria-label={text.timePresetLabel}
                className={menuInput}
                value={timePreset}
                onChange={e => setTimePreset(e.target.value as TimeFilterPreset)}
              >
                <option value="all">{text.timePresets.all}</option>
                <option value="today">{text.timePresets.today}</option>
                <option value="3d">{text.timePresets["3d"]}</option>
                <option value="7d">{text.timePresets["7d"]}</option>
                <option value="30d">{text.timePresets["30d"]}</option>
                <option value="custom">{text.timePresets.custom}</option>
              </select>
            </label>
            {timePreset === "custom" && (
              <div className="mt-1 grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-0.5 text-[11px] text-[var(--text-secondary)]">
                  {text.timeFrom}
                  <input
                    type="date"
                    aria-label={text.timeFrom}
                    className="cex-input h-7 w-full text-[11px] tabular-nums"
                    value={timeFrom}
                    onChange={e => setTimeRange(e.target.value, timeTo)}
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-[11px] text-[var(--text-secondary)]">
                  {text.timeTo}
                  <input
                    type="date"
                    aria-label={text.timeTo}
                    className="cex-input h-7 w-full text-[11px] tabular-nums"
                    value={timeTo}
                    onChange={e => setTimeRange(timeFrom, e.target.value)}
                  />
                </label>
              </div>
            )}
          </MenuSection>
          {tab === "cex" && (
            <MenuSection title={copy.hubFilterSection}>
              <label className={menuRow}>{copy.hubSchemeLabel}
                <select
                  aria-label={copy.hubSchemeLabel}
                  className={menuInput}
                  value={String(hubSchemeFilter)}
                  onChange={e => {
                    const v = e.target.value;
                    if (v === "all" || v === "unlinked") setHubSchemeFilter(v as HubSchemeFilter);
                    else setHubSchemeFilter(Number(v));
                  }}
                >
                  <option value="all">{copy.hubSchemeAll}</option>
                  {hubContext.schemes.map(sc => (
                    <option key={sc.id} value={String(sc.id)}>{sc.name}</option>
                  ))}
                  <option value="unlinked">{copy.hubSchemeUnlinked}</option>
                </select>
              </label>
              <label className={menuRow}>{copy.hubSampleLabel}
                <select
                  aria-label={copy.hubSampleLabel}
                  className={menuInput}
                  disabled={hubSchemeFilter === "unlinked"}
                  value={String(hubSampleFilter)}
                  onChange={e => {
                    const v = e.target.value;
                    setHubSampleFilter(v === "all" ? "all" : Number(v) as HubSampleFilter);
                  }}
                >
                  <option value="all">{copy.hubSampleAll}</option>
                  {availableSamples.map(sp => {
                    const isRef = typeof hubSchemeFilter === "number" && sp.schemeId !== hubSchemeFilter;
                    return (
                      <option key={sp.id} value={String(sp.id)}>
                        {isRef ? `[${copy.badgeRef}] ${sp.name}` : sp.name}
                      </option>
                    );
                  })}
                </select>
              </label>
              <label className={menuRow} title={rateBucketMode === "planned_c" ? copy.rateBucketPlannedTip : copy.rateBucketMeasuredTip}>
                {copy.rateBucketModeLabel}
                <select
                  aria-label={copy.rateBucketModeLabel}
                  className={menuInput}
                  value={rateBucketMode}
                  onChange={e => setRateBucketMode(e.target.value as RateBucketMode)}
                >
                  <option value="planned_c">{copy.rateBucketPlannedC}</option>
                  <option value="measured_ma_g">{copy.rateBucketMeasuredMaG}</option>
                </select>
              </label>
            </MenuSection>
          )}
          <MenuSection title={text.folderGroup}>
            <label className={menuRow}>{text.folder}
              <select className={menuInput} title={folderFilter} value={folderFilter} onChange={e => setFolderFilter(e.target.value)}>
                <option value="">{text.allFolders}</option>
                <option value="__ROOT__">{text.rootOnly}</option>
                {folders.map(folder => <option key={folder} value={folder}>{folder}</option>)}
              </select>
            </label>
            <label className={menuRow}>{text.group}
              <input type="checkbox" checked={groupByFolder} onChange={e => setGroupByFolder(e.target.checked)} />
            </label>
          </MenuSection>
          {tab === "cex" && <RateSelect side="table" counts={rates} total={filtered} />}
          {tab === "cex" && (
            <MenuSection title={text.programGroup}>
              <label className={menuRow}>{text.programLabel}
                <select
                  aria-label={text.programLabel}
                  className={menuInput}
                  value={programTypeFilter}
                  onChange={e => setProgramTypeFilter(e.target.value as ProgramTypeFilter)}
                >
                  <option value="all">{text.programTypes.all}</option>
                  <option value="cycling">{text.programTypes.cycling}</option>
                  <option value="rate_test">{text.programTypes.rate_test}</option>
                  <option value="gitt">{text.programTypes.gitt}</option>
                  <option value="standalone_activation">{text.programTypes.standalone_activation}</option>
                  <option value="special_activation">{text.programTypes.special_activation}</option>
                  <option value="unknown">{text.programTypes.unknown}</option>
                </select>
              </label>
            </MenuSection>
          )}
          {tab === "cex" && (
            <MenuSection title={text.terminalGroup}>
              <label className={menuRow}>{text.terminalLabel}
                <select
                  aria-label={text.terminalLabel}
                  className={menuInput}
                  value={terminalStatusFilter}
                  onChange={e => setTerminalStatusFilter(e.target.value as TerminalStatusFilter)}
                >
                  <option value="all">{text.terminalStatuses.all}</option>
                  <option value="completed">{text.terminalStatuses.completed}</option>
                  <option value="user_stopped">{text.terminalStatuses.user_stopped}</option>
                  <option value="protected_or_abnormal">{text.terminalStatuses.protected_or_abnormal}</option>
                  <option value="no_discharge">{text.terminalStatuses.no_discharge}</option>
                  <option value="unknown">{text.terminalStatuses.unknown}</option>
                </select>
              </label>
            </MenuSection>
          )}
          <MenuSection title={text.qualityGroup}>
            {tab === "cex" && <label className={menuRow}>{text.minCycles}
              <input type="number" min={1} step={1} list="ec-min-cycles" value={minCycles || ""} placeholder={text.noLimit}
                className={menuInput} onChange={e => setMinCycles(Math.max(0, Math.floor(Number(e.target.value))))} />
              <datalist id="ec-min-cycles">{[5, 10, 20, 50, 100].map(n => <option key={n} value={n} />)}</datalist>
            </label>}
            <label className={menuRow}>
              <span>{text.hideErrors} <span className="text-[var(--text-secondary)]">({text.errorCount(errors)})</span></span>
              <input type="checkbox" checked={hideErrors} onChange={e => setHideErrors(e.target.checked)} />
            </label>
            {tab === "cex" && (
              <label className={menuRow}>
                <span>{text.hideMissingMass}</span>
                <input type="checkbox" checked={hideMissingMass} onChange={e => setHideMissingMass(e.target.checked)} />
              </label>
            )}
            <label className={menuRow}>
              <span>{text.warningsOnly}</span>
              <input type="checkbox" checked={warningsOnly} onChange={e => setWarningsOnly(e.target.checked)} />
            </label>
          </MenuSection>
          {tab === "cex" && (
            <MenuSection title={copy.healthSection}>
              <label className={menuRow} title={copy.tipNoDischarge}>
                <span>{copy.hideNoDischarge}</span>
                <input type="checkbox" checked={hideNoDischarge} onChange={e => setHideNoDischarge(e.target.checked)} />
              </label>
              <label className={menuRow} title={copy.tipDead}>
                <span>{copy.hideDeadCells}</span>
                <input type="checkbox" checked={hideDeadCells} onChange={e => setHideDeadCells(e.target.checked)} />
              </label>
              <label className={menuRow} title={copy.collapseSnapshotDupsTip}>
                <span>{copy.collapseSnapshotDups}</span>
                <input type="checkbox" checked={collapseSnapshotDups} onChange={e => setCollapseSnapshotDups(e.target.checked)} />
              </label>
            </MenuSection>
          )}
          {tab === "cex" && (
            <MenuSection title={text.replicateGroupSection}>
              <label className={menuRow}>
                <span>{text.includeExcluded}</span>
                <input type="checkbox" checked={includeExcluded} onChange={e => setIncludeExcluded(e.target.checked)} />
              </label>
              <label className={menuRow}>
                <span>{text.isolateProgram}</span>
                <input type="checkbox" checked={isolateProgramInReplicate} onChange={e => setIsolateProgramInReplicate(e.target.checked)} />
              </label>
              <label className={menuRow}>
                <span>{text.splitByRate}</span>
                <input type="checkbox" checked={splitReplicateByRate} onChange={e => setSplitReplicateByRate(e.target.checked)} />
              </label>
            </MenuSection>
          )}
          <div className={menuRow}>
            <Button kind="ghost" onClick={() => resetCondition("filters")}>{text.resetFilters}</Button>
            <span className="text-[var(--text-secondary)]">{text.matches(visible, total)}</span>
          </div>
        </OverviewMenu>

        {tab === "cex" && <OverviewMenu wide open={open} onOpenChange={setOpen}
          label={<span title={dirty ? text.draftHint : undefined}>{text.rules}</span>} badge={dirty || !!rules.length}>
          <form onSubmit={apply} className="divide-y divide-[var(--divider)]">
            <MenuSection title={text.startGroup}>
              <label className={menuRow}>{text.base}
                <select aria-label={text.baseMode} className={menuInput} value={draft.baseCycle == null ? "auto" : "manual"}
                  onChange={e => update({ baseCycle: e.target.value === "auto" ? null : String(options.baseCycle ?? "") })}>
                  <option value="auto">{text.auto}</option>
                  <option value="manual">{text.manual}</option>
                </select>
              </label>
              {draft.baseCycle != null && <label className={menuRow}>{text.manualBase}
                <input type="number" min={1} required className={menuInput} value={draft.baseCycle} onChange={e => update({ baseCycle: e.target.value })} />
              </label>}
              <label className={menuRow} title={text.limitTip}>{text.limit}
                <input type="number" step="any" min={0} placeholder={text.optional} value={draft.activationLimitMaG}
                  className={menuInput} onChange={e => update({ activationLimitMaG: e.target.value })} />
              </label>
            </MenuSection>
            <MenuSection title={text.endGroup}>
              <label className={menuRow} title={text.cutoffTip}>{text.commonCutoff}
                <input type="number" min={1} placeholder={text.optional} value={draft.cutoffCycle}
                  className={menuInput} onChange={e => update({ cutoffCycle: e.target.value })} />
              </label>
              <label className={menuRow}>{text.excludeLast}
                <input type="checkbox" checked={draft.excludeLastCycle} onChange={e => update({ excludeLastCycle: e.target.checked })} />
              </label>
            </MenuSection>
            <MenuSection title={text.conversion}>
              <label className={menuRow} title={text.referenceHint}>{text.reference}
                <input type="number" step="any" min={0} placeholder={text.optional} value={draft.ref1cMaG}
                  className={menuInput} onChange={e => update({ ref1cMaG: e.target.value })} />
              </label>
              <label className={menuRow}>{text.tolerance}
                <input type="number" step="any" min={0} max={50} required value={draft.rateTolerancePct}
                  className={menuInput} onChange={e => update({ rateTolerancePct: e.target.value })} />
              </label>
            </MenuSection>
            <div className={menuRow}>
              <Button kind="ghost" onClick={() => setChanges(ruleFields(DEFAULT_OVERVIEW_OPTIONS))}>{text.defaults}</Button>
              {dirty && <span className="text-[11px] text-[var(--accent)]">{text.draftHint}</span>}
              <Button type="submit" kind="primary">{text.applyRules}</Button>
            </div>
          </form>
        </OverviewMenu>}
        {children}
        {focus && <Button kind="ghost" className="px-1 text-[11px]" onClick={() => locate(null)}>{text.clearFocus}</Button>}
        <span className="ml-auto tabular-nums text-[var(--text-secondary)]">{text.shown(visible, total)}</span>
      </div>
      {chips.length > 0 && <div className="flex items-center gap-1.5 overflow-x-auto whitespace-nowrap pb-1.5 text-[11px]">
        {chips.map(({ key, label }) => (
          <button type="button" key={key} aria-label={text.remove(label)} title={text.remove(label)} onClick={() => clear(key)}
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--selected)] px-2 py-0.5 text-[var(--accent)] hover:underline">
            <span className="max-w-56 truncate">{label}</span><X size={11} />
          </button>
        ))}
        <button type="button" onClick={() => clear("all")} className="shrink-0 text-[var(--text-secondary)] underline">{text.resetAll}</button>
      </div>}
    </div>
  );
});
