import * as Popover from "@radix-ui/react-popover";
import { useState, type ReactNode } from "react";
import { ArrowLeft, Check, ChevronDown, ChevronRight, FolderInput, Sparkles } from "lucide-react";
import { CapsuleButton, CapsuleIsland, CapsuleSegment } from "../../../components/CapsuleIsland";
import { FloatingCapsuleDock } from "../../../components/FloatingCapsuleDock";
import { Button } from "../../../components/controls";
import { t } from "../../../i18n";
import type { HubSample, HubScheme } from "../../../types/hub";
import { isCexSummary, isCvSummary, isEisSummary, type OverviewRow } from "../../echem/overview/model";
import type { SlimNewDataTab, SlimSampleInfo } from "./slimOverviewModel";

const nt = t.slimOverview.newData;

function formatNewDataResult(row: OverviewRow): string {
  if (row.state === "pending" || row.state === "loading") return nt.loading;
  if (row.state === "error") return row.error || nt.readFailed;
  if (isCexSummary(row)) {
    const s = row.summary;
    const parts: string[] = [];
    if (row.changeKind === "updated" && row.prevCycleCount != null && s.totalCycles != null && row.prevCycleCount !== s.totalCycles) {
      parts.push(`${row.prevCycleCount} → ${s.totalCycles} 圈`);
    } else if (s.totalCycles != null) {
      parts.push(`${s.totalCycles} 圈`);
    }
    if (s.endSqDischarge != null && s.massMg && s.massMg > 0) {
      parts.push(`末放 ${s.endSqDischarge.toFixed(1)} mAh/g`);
    } else if (row.hasNoDischarge) {
      parts.push(nt.noDischarge);
    } else if (!s.massMg) {
      parts.push(nt.missingMass);
    }
    return parts.join(" · ") || nt.normalRecord;
  }
  if (isCvSummary(row)) {
    const s = row.summary;
    const parts = ["CV"];
    if (s.scanRateVs != null) parts.push(`${Number((s.scanRateVs * 1000).toFixed(2))} mV/s`);
    parts.push(`${s.measuredSegments} 段`);
    return parts.join(" · ");
  }
  if (isEisSummary(row)) {
    const s = row.summary;
    return `EIS · ${s.freqMinHz}–${s.freqMaxHz} Hz`;
  }
  return nt.pendingCheck;
}

function AssignSampleMenu({
  schemes,
  samples,
  onAssign,
}: {
  schemes: readonly HubScheme[];
  samples: readonly HubSample[];
  onAssign: (sampleId: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const needle = q.trim().toLocaleLowerCase();
  const visible = samples.filter((s) => !needle || s.name.toLocaleLowerCase().includes(needle));
  const schemeById = new Map(schemes.map((sc) => [sc.id, sc.name]));

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="hub-action text-[11px] text-[var(--accent)]">
          <FolderInput size={12} />
          {nt.assignSample}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={4} className="hub-popup flex w-56 flex-col gap-1.5 p-2">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={nt.searchSamplePlaceholder}
            className="hub-input text-[11.5px]"
          />
          <div className="flex max-h-52 flex-col gap-0.5 overflow-y-auto">
            {visible.length === 0 ? (
              <span className="hub-muted p-1.5 text-[11px]">{nt.noMatchSample}</span>
            ) : (
              visible.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="hub-action w-full justify-between text-[11.5px]"
                  onClick={() => {
                    setOpen(false);
                    onAssign(s.id);
                  }}
                >
                  <span className="truncate">{s.name}</span>
                  <span className="hub-muted truncate text-[11px]">{schemeById.get(s.schemeId) ?? ""}</span>
                </button>
              ))
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export interface NewDataPreviewBarProps {
  navigation?: ReactNode;
  tab: SlimNewDataTab;
  onTabChange: (tab: SlimNewDataTab) => void;
  totalCount: number;
  newCount: number;
  updatedCount: number;
  activeRows: readonly OverviewRow[];
  excludedOrIgnoredRows: readonly OverviewRow[];
  sampleMap: ReadonlyMap<number, SlimSampleInfo>;
  schemes: readonly HubScheme[];
  samples: readonly HubSample[];
  loading: boolean;
  pendingNewCount?: number;
  onBack: () => void;
  onGoInbox?: () => void;
  onViewCurve: (row: OverviewRow) => void;
  onAssignRow: (row: OverviewRow, sampleId: number) => void;
  onMarkSeenRows: (rows: readonly OverviewRow[]) => void;
}

export function NewDataPreviewBar({
  navigation,
  tab,
  onTabChange,
  totalCount,
  newCount,
  updatedCount,
  activeRows,
  excludedOrIgnoredRows,
  sampleMap,
  schemes,
  samples,
  loading,
  pendingNewCount = 0,
  onBack,
  onGoInbox,
  onViewCurve,
  onAssignRow,
  onMarkSeenRows,
}: NewDataPreviewBarProps) {
  const onlyFolded = activeRows.length === 0 && excludedOrIgnoredRows.length > 0;
  const [foldedOpen, setFoldedOpen] = useState(false);
  const showFolded = onlyFolded || foldedOpen;

  const displayedCount = activeRows.length + (showFolded ? excludedOrIgnoredRows.length : 0);
  const markVisible = () => {
    const targets = showFolded ? [...activeRows, ...excludedOrIgnoredRows] : [...activeRows];
    if (targets.length > 0) onMarkSeenRows(targets);
  };

  const renderRow = (row: OverviewRow, isFolded = false) => {
    const info = sampleMap.get(row.fileId);
    const isNew = row.changeKind === "new";
    return (
      <tr key={row.fileId} className="border-b border-[var(--divider)] hover:bg-[var(--hover)]" data-newdata-row={row.fileId}>
        <td className="w-[82px] px-3 py-2">
          <span
            className={
              isNew
                ? "hub-inline-chip hub-inline-chip-new"
                : "hub-inline-chip hub-inline-chip-updated"
            }
          >
            {isNew ? nt.statusNew : nt.statusUpdated}
          </span>
        </td>
        <td className="min-w-[180px] max-w-[320px] px-2 py-2">
          <button
            type="button"
            className="block max-w-full truncate text-left font-medium hover:text-[var(--accent)]"
            title={row.relativePath || row.fileName}
            onClick={() => onViewCurve(row)}
          >
            {row.fileName}
          </button>
          <div className="hub-muted truncate text-[11px]">{row.folderPath || t.slimOverview.table.rootDir}</div>
        </td>
        <td className="min-w-[140px] px-2 py-2 text-[11.5px]">
          {info ? (
            <span>{nt.linkedTo(info.sampleName)}</span>
          ) : (
            <span className="hub-muted">{nt.pendingAssign}</span>
          )}
          {isFolded && <span className="hub-inline-chip ml-1.5">{nt.excludedOrIgnored}</span>}
        </td>
        <td className="px-2 py-2 text-[11.5px] tabular-nums">
          {formatNewDataResult(row)}
        </td>
        <td className="w-[216px] px-3 py-2">
          <div className="flex items-center justify-start gap-1">
            <button type="button" className="hub-action text-[11px] text-[var(--accent)]" onClick={() => onViewCurve(row)}>
              {nt.viewCurve}
            </button>
            {!info && (
              <AssignSampleMenu
                schemes={schemes}
                samples={samples}
                onAssign={(sampleId) => onAssignRow(row, sampleId)}
              />
            )}
            <button type="button" className="hub-action ml-auto text-[11px]" onClick={() => onMarkSeenRows([row])}>
              <Check size={12} />
              {nt.markRead}
            </button>
          </div>
        </td>
      </tr>
    );
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col gap-2 px-4 pb-4 pt-14" data-newdata-preview="true">
      <FloatingCapsuleDock position="top" align="between" offsetPx={10} innerClassName="hub-toolbar">
        <div className="hub-pills min-w-0">
          {navigation}
          <CapsuleIsland size="sm" className="hub-pill">
            <CapsuleButton onClick={onBack} title={nt.backTitle}>
              <ArrowLeft size={13} />
              {nt.back}
            </CapsuleButton>
          </CapsuleIsland>
          <CapsuleIsland size="sm" className="hub-pill">
            <CapsuleSegment>
              <CapsuleButton active={tab === "all"} onClick={() => onTabChange("all")}>
                {nt.tabAll(totalCount)}
              </CapsuleButton>
              <CapsuleButton active={tab === "new"} onClick={() => onTabChange("new")}>
                {nt.tabNew(newCount)}
              </CapsuleButton>
              <CapsuleButton active={tab === "updated"} onClick={() => onTabChange("updated")}>
                {nt.tabUpdated(updatedCount)}
              </CapsuleButton>
            </CapsuleSegment>
          </CapsuleIsland>
          {pendingNewCount > 0 && onGoInbox && (
            <CapsuleIsland size="sm" className="hub-pill hub-new-pill is-pop">
              <CapsuleButton accent data-newdata-go-inbox="true" title={nt.goInboxTitle} onClick={onGoInbox}>
                <FolderInput size={12} />
                <span className="tabular-nums">{nt.goInbox(pendingNewCount)}</span>
              </CapsuleButton>
            </CapsuleIsland>
          )}
        </div>

        <div className="hub-pills shrink-0">
          <CapsuleIsland size="sm" className="hub-pill">
            <CapsuleButton
              primary
              disabled={displayedCount === 0}
              onClick={markVisible}
              data-newdata-mark-visible="true"
            >
              <Check size={13} />
              <span className="tabular-nums">{nt.markVisibleRead(displayedCount)}</span>
            </CapsuleButton>
          </CapsuleIsland>
        </div>
      </FloatingCapsuleDock>

      {!loading && totalCount === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--bg-panel)] p-8">
          <Sparkles size={24} className="text-[var(--accent)]" />
          <p className="text-[14px] font-medium">{nt.allReadTitle}</p>
          <Button kind="secondary" onClick={onBack}>{nt.backToOverview}</Button>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--bg-panel)]">
          <table className="w-full border-collapse text-left text-[12px]">
            <thead className="sticky top-0 z-10 border-b border-[var(--divider)] bg-[var(--bg-sidebar)] text-[11px] text-[var(--text-secondary)]">
              <tr>
                <th className="px-3 py-2 font-medium">{nt.colStatus}</th>
                <th className="px-2 py-2 font-medium">{nt.colFile}</th>
                <th className="px-2 py-2 font-medium">{nt.colOwnership}</th>
                <th className="px-2 py-2 font-medium">{nt.colResult}</th>
                <th className="w-[216px] px-3 py-2 text-left font-medium">{nt.colAction}</th>
              </tr>
            </thead>
            <tbody>
              {activeRows.map((row) => renderRow(row, false))}
              {excludedOrIgnoredRows.length > 0 && (
                <tr className="border-b border-[var(--divider)] bg-[var(--bg-sidebar)]/60">
                  <td colSpan={5} className="px-3 py-1.5">
                    <button
                      type="button"
                      className="hub-action hub-muted text-[11.5px]"
                      aria-expanded={showFolded}
                      onClick={() => setFoldedOpen((v) => !v)}
                    >
                      {showFolded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      {nt.foldedCount(excludedOrIgnoredRows.length)}
                    </button>
                  </td>
                </tr>
              )}
              {showFolded && excludedOrIgnoredRows.map((row) => renderRow(row, true))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
