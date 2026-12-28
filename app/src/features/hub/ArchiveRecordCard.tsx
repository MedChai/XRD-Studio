import * as Popover from "@radix-ui/react-popover";
import { memo, useMemo, useState } from "react";
import {
  AlertTriangle,
  ExternalLink,
  MoreHorizontal,
  Pin,
  RefreshCw,
  Star,
  Trash2,
  Unlink,
} from "lucide-react";
import { LocalLocations, LocationMenu, locationContext } from "./LocalLocations";
import { t } from "../../i18n";
import type { HubEcLink, HubEcRole, HubXrdLink } from "../../types/hub";
import {
  isCexSummary,
  isCvSummary,
  isEisSummary,
  type CexOverviewSummary,
  type CvOverviewSummary,
  type EisOverviewSummary,
  type OverviewRow,
} from "../echem/overview/model";
import { EC_GROUP_ORDER, HUB_COPY, type HubEcGroup } from "./copy";
import type { LinkChangeKind } from "./performance/buildSamplePerformance";

const ap = t.archivePerformance;
const copy = HUB_COPY;
const short = ap.compact;

export type RetentionTone = "high" | "mid" | "low" | "neutral";

export interface CyclingCardMetrics {
  missingMass: boolean;
  unit: "mAh/g" | "mAh";
  firstCharge: number | null;
  firstDischarge: number | null;
  ice: number | null;
  baseCycle: number | null;
  baseDischarge: number | null;
  endCycle: number | null;
  endDischarge: number | null;
  retention: number | null;
  retentionTone: RetentionTone;
  activationCount: number | null;
  massMg: number | null;
  rateLabel: string;
  voltageWindow: string;
  channel: string;
  running: boolean;
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function fmt(v: number | null | undefined, digits = 1): string {
  return v != null && Number.isFinite(v) ? v.toFixed(digits) : "—";
}

function retentionToneOf(v: number | null): RetentionTone {
  if (v == null || !Number.isFinite(v)) return "neutral";
  if (v >= 90) return "high";
  if (v >= 80) return "mid";
  return "low";
}

export function extractCyclingCardMetrics(link: HubEcLink, row?: OverviewRow): CyclingCardMetrics {
  const liveCex: CexOverviewSummary | null =
    row && row.state === "ok" && !row.stale && isCexSummary(row) ? row.summary : null;
  const snap = link.summary ?? {};

  const source = liveCex ?? snap;
  const massMg = finiteOrNull(source.massMg);
  const hasMass = massMg != null && massMg > 0;
  const missingMass = !hasMass;
  const unit: "mAh/g" | "mAh" = hasMass ? "mAh/g" : "mAh";

  const firstCharge = hasMass
    ? finiteOrNull(source.firstSqCharge)
    : finiteOrNull(liveCex?.firstQCharge);
  const firstDischarge = hasMass
    ? finiteOrNull(source.firstSqDischarge)
    : finiteOrNull(liveCex?.firstQDischarge);
  const ice = finiteOrNull(source.ice);
  const baseCycle = finiteOrNull(source.baseCycle);
  const baseDischarge = hasMass
    ? finiteOrNull(source.baseSqDischarge)
    : finiteOrNull(liveCex?.baseQDischarge);
  const endCycle = finiteOrNull(source.endCycle === undefined && !liveCex ? snap.totalCycles : source.endCycle);
  const endDischarge = hasMass
    ? finiteOrNull(source.endSqDischarge)
    : finiteOrNull(liveCex?.endQDischarge);
  const retention = finiteOrNull(source.retention);
  const activationCount = finiteOrNull(source.activationCount);

  const rate = liveCex?.plannedRateC ?? snap.plannedRateC;
  const rateLabel = rate != null && rate > 0
    ? `${Number(rate.toFixed(4))}C`
    : (liveCex?.plannedRateLabel || snap.plannedRateLabel || "");
  const voltageWindow = (liveCex?.voltageWindow || liveCex?.measuredVoltageWindow || snap.voltageWindow || snap.measuredVoltageWindow || "").trim();
  const channel = String(liveCex?.channel ?? snap.channel ?? "").trim();
  const running = Boolean(liveCex?.lastCycleMayBeRunning);

  return {
    missingMass,
    unit,
    firstCharge,
    firstDischarge,
    ice,
    baseCycle,
    baseDischarge,
    endCycle,
    endDischarge,
    retention,
    retentionTone: retentionToneOf(retention),
    activationCount,
    massMg,
    rateLabel,
    voltageWindow,
    channel,
    running,
  };
}

export interface ArchiveRecordCardProps {
  link: HubEcLink;
  row?: OverviewRow;
  group: HubEcGroup;
  changeKind: LinkChangeKind;
  progress?: string;
  mismatch?: boolean;
  isRep: boolean;
  isDead: boolean;
  isNoDischarge: boolean;
  healthReasons: string[];
  canSetRep: boolean;
  pending: boolean;
  failed: boolean;
  hovered: boolean;
  focused: boolean;
  offline?: boolean;
  onHover: (fileId: number | null) => void;
  onOpenCurve: (link: HubEcLink) => void;
  onTogglePin: (link: HubEcLink) => void;
  onToggleRep?: (link: HubEcLink) => void;
  onExclude?: (link: HubEcLink) => void;
  onUnlink: (link: HubEcLink) => void;
  onMoveRole: (link: HubEcLink, role: HubEcRole) => void;
  selected?: boolean;
  selecting?: boolean;
  onSelect?: () => void;
  onRetry?: () => void;
}

function Metric({ label, value, title = label, unit = "", tone }: {
  label: string;
  value: string;
  title?: string;
  unit?: string;
  tone?: RetentionTone;
}) {
  return (
    <div className="hub-archive-kpi-cell" title={`${title} ${value} ${unit}`.trim()}>
      <span className="hub-archive-kpi-label">{label}</span>
      <span className="hub-archive-kpi-val" data-retention-tone={tone}>{value}</span>
    </div>
  );
}

function CardMetrics({ link, row, group, pending, failed, onRetry }: Pick<ArchiveRecordCardProps,
  "link" | "row" | "group" | "pending" | "failed" | "onRetry">) {
  const snap = link.summary ?? {};
  const live = row?.state === "ok" && !row.stale ? row : undefined;
  const cex = live && isCexSummary(live) ? live.summary : null;
  const cv: CvOverviewSummary | null = live && isCvSummary(live) ? live.summary : null;
  const eis: EisOverviewSummary | null = live && isEisSummary(live) ? live.summary : null;
  const m = useMemo(() => extractCyclingCardMetrics(link, row), [link, row]);
  const digits = m.missingMass ? 3 : 1;
  const percent = (value: number | null) => value == null ? "—" : `${fmt(value)}%`;
  const stages = cex?.rateStages ?? [];
  const activation = m.activationCount ?? (group === "activation" ? snap.totalCycles : null);
  let info = [
    m.rateLabel || (stages.length && group === "rate_test" ? ap.stages(stages.length) : ""),
    m.voltageWindow.replace(/\s+/g, ""),
    m.channel && short.channel(m.channel),
    activation != null && activation > 0 && short.activation(activation),
    !m.missingMass && m.massMg != null && short.mass(m.massMg),
  ].filter(Boolean).join(" · ");
  let unit: string = m.unit;
  let metrics;
  if (group === "cycling" || group === "activation" || (group === "rate_test" && !stages.length)) {
    metrics = (
      <>
        {group === "rate_test" ? (
          <Metric label={ap.dualScatter.cycleEndShort} title={ap.last} value={fmt(m.endDischarge, digits)} unit={unit} />
        ) : (
          <Metric label={short.charge} title={ap.firstCharge} value={fmt(m.firstCharge, digits)} unit={unit} />
        )}
        <Metric label={ap.first} title={ap.firstDischarge} value={fmt(m.firstDischarge, digits)} unit={unit} />
        <Metric label={ap.ice} title={ap.iceKpi} value={percent(m.ice)} />
        {group === "cycling" && (
          <>
            <Metric label={m.baseCycle == null ? ap.dualScatter.cycleStartShort : `C${m.baseCycle}`}
              title={ap.cycleStart(m.baseCycle)} value={fmt(m.baseDischarge, digits)} unit={unit} />
            <Metric label={m.endCycle == null ? ap.dualScatter.cycleEndShort : `C${m.endCycle}`}
              title={ap.cycleEnd(m.endCycle)} value={fmt(m.endDischarge, digits)} unit={unit} />
            <Metric label={ap.retention} title={ap.retentionKpi} value={percent(m.retention)} tone={m.retentionTone} />
          </>
        )}
      </>
    );
  } else if (group === "rate_test") {
    metrics = stages.slice(0, 6).map((stage, i) => {
      const rate = stage.cRate != null && stage.cRate > 0
        ? `${Number(stage.cRate.toFixed(3))}C`
        : stage.specificCurrentMaG != null
          ? `${Number(stage.specificCurrentMaG.toFixed(1))} mA/g`
          : `${Number(stage.currentMa.toFixed(3))} mA`;
      const cap = m.missingMass ? stage.meanDischargeQ : stage.meanDischargeSq;
      return <Metric key={i} label={rate} value={fmt(cap, digits)} unit={unit} />;
    });
  } else if (group === "gitt") {
    const quality = cex?.gittQuality === "abnormal" ? ap.abnormal : cex?.gittQuality === "normal" ? ap.normal : "—";
    info = info || snap.plannedSummary || "";
    metrics = (
      <>
        <Metric label={short.pulse} title={ap.pulse} value={cex?.gittFirstPulseCycle != null ? `C${cex.gittFirstPulseCycle}` : "—"} />
        <Metric label={ap.dualScatter.cycleEndShort} title={ap.last} value={fmt(m.endDischarge, digits)} unit={unit} />
        <Metric label="GITT" value={quality} />
      </>
    );
  } else if (group === "cv") {
    const scan = cv ? cv.scanRateVs : snap.scanRateVs;
    info = cv ? `${fmt(cv.potentialMinV, 2)}–${fmt(cv.potentialMaxV, 2)} V · ${ap.segments(cv.measuredSegments)}` : snap.voltageWindow || "";
    unit = "mV/s · mA";
    metrics = (
      <>
        <Metric label={ap.scan} value={fmt(scan != null ? scan * 1000 : null, 2)} unit="mV/s" />
        <Metric label="Imax" title={t.slimOverview.table.colMaxCurrent} value={fmt(cv?.maxCurrentMa, 3)} unit="mA" />
        <Metric label="Imin" title={t.slimOverview.table.colMinCurrent} value={fmt(cv?.minCurrentMa, 3)} unit="mA" />
      </>
    );
  } else if (group === "eis") {
    info = eis ? `${eis.freqMinHz}–${eis.freqMaxHz} Hz` : snap.freqRangeHz || "";
    unit = "Ω";
    metrics = (
      <>
        <Metric label={ap.high} value={fmt(eis?.highFreqZRealOhm, 2)} unit={unit} />
        <Metric label={ap.low} value={fmt(eis?.lowFreqZMagOhm, 1)} unit={unit} />
        <Metric label="Rs" title={ap.saved} value={fmt(eis && !eis.fitAmbiguous ? eis.fitRsOhm : null, 2)} unit={unit} />
      </>
    );
  } else {
    info = snap.plannedSummary || snap.voltageWindow || ap.verify;
    unit = "";
  }
  const missing = unit === "mAh";
  return (
    <>
      <div className="hub-archive-card-sub">
        <span className="truncate" title={info || ap.unknown}>{info || ap.unknown}</span>
        {m.running && <span className="hub-archive-running-dot" role="img" aria-label={ap.running} title={ap.running} />}
        {pending && <span className="hub-muted">{ap.pending}</span>}
        {failed && onRetry && (
          <button type="button" className="flex items-center gap-1 text-[var(--accent)]" onClick={onRetry}>
            <RefreshCw size={10} />{ap.retry}
          </button>
        )}
        {unit && <span className={missing ? "ml-auto text-[var(--warning-text)]" : "ml-auto"}
          title={missing ? ap.missingMassShort : unit}>{unit}</span>}
      </div>
      {metrics && (
        <div className="hub-archive-kpi-grid" data-archive-cycling-kpis={group === "cycling" || undefined}>
          {metrics}
        </div>
      )}
    </>
  );
}

export const ArchiveRecordCard = memo(function ArchiveRecordCard({
  link,
  row,
  group,
  changeKind,
  progress,
  mismatch,
  isRep,
  isDead,
  isNoDischarge,
  healthReasons,
  canSetRep,
  pending,
  failed,
  hovered,
  focused,
  offline = false,
  onHover,
  onOpenCurve,
  onTogglePin,
  onToggleRep,
  onExclude,
  onUnlink,
  onMoveRole,
  selected, selecting, onSelect,
  onRetry,
}: ArchiveRecordCardProps) {
  const fid = link.currentFileId;
  const roleChoices: HubEcRole[] = ["auto", ...EC_GROUP_ORDER];
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <article
      className={[
        "hub-archive-card",
        isDead ? "hub-archive-card-dead" : "",
        hovered ? "hub-archive-card-hovered" : "",
        focused ? "hub-archive-card-focused" : "",
        offline ? "hub-archive-card-offline" : "",
      ].filter(Boolean).join(" ")}
      onContextMenu={e => { if (e.currentTarget.contains(e.target as Node)) { e.preventDefault(); setMenuOpen(true); } }}
      onDoubleClick={e => { if (!offline && e.currentTarget.contains(e.target as Node) && !(e.target as Element).closest("button,input,select,label")) onOpenCurve(link); }}
      data-archive-record-row={link.digest}
      data-archive-file-id={fid ?? undefined}
      data-archive-change-kind={changeKind}
      data-archive-dead-card={isDead ? "true" : undefined}
      data-archive-manual-rep={isRep ? "true" : undefined}
      onMouseEnter={() => { if (fid != null) onHover(fid); }}
      onMouseLeave={() => { if (fid != null) onHover(null); }}
    >
      <div className="hub-archive-card-head">
        <div className="flex min-w-0 flex-1 items-center gap-0.5">
          {onSelect && <input className="hub-checkbox hub-archive-check" type="checkbox" aria-label={link.lastFileName}
            data-active={selecting || undefined} checked={!!selected} onChange={onSelect}/>}
          <button
            type="button"
            className={`hub-action h-[22px] w-[22px] shrink-0 p-0 ${link.isPrimary ? "text-[var(--accent)]" : "text-[var(--text-tertiary)]"}`}
            title={link.isPrimary ? ap.pin : copy.ec.setPrimary}
            aria-label={link.isPrimary ? ap.pin : copy.ec.setPrimary}
            onClick={() => onTogglePin(link)}
          >
            <Pin size={12} fill={link.isPrimary ? "currentColor" : "none"} />
          </button>
          <button
            type="button"
            className="min-w-0 truncate text-left text-[12px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent)]"
            title={link.currentPath || link.lastRelPath || link.lastFileName}
            onClick={() => onOpenCurve(link)}
          >
            {link.currentPath?.split(/[\\/]/).pop() || link.lastFileName}
          </button>
          {isRep && <span className="hub-inline-chip hub-inline-chip-rep" title={ap.representative} data-archive-rep-badge="true">★</span>}
          {changeKind === "new" && (
            <span className="hub-inline-chip hub-inline-chip-new" title={ap.newlyAdded} data-archive-new-chip="true">{short.new}</span>
          )}
          {changeKind === "updated" && (
            <span className="hub-inline-chip hub-inline-chip-updated" title={progress ? `${ap.updated} · ${progress}` : ap.updated}
              data-archive-updated-chip="true">{short.updated}</span>
          )}
          {isDead && (
            <span className="hub-inline-chip hub-inline-chip-danger"
              title={[isNoDischarge ? ap.noDischarge : ap.deadCell, ...healthReasons].join(" · ")}>
              {isNoDischarge ? short.noDischarge : short.dead}
            </span>
          )}
          {mismatch && <span className="hub-inline-chip hub-inline-chip-warn" title={ap.verify}><AlertTriangle size={11} /></span>}
          {offline && <span className="hub-inline-chip" title={ap.offline}>{short.offline}</span>}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {!offline && !isDead && canSetRep && onToggleRep && (
            <button
              type="button"
              className={`hub-action h-[22px] px-1 text-[11px] ${isRep ? "text-[var(--warning-text)]" : "text-[var(--text-secondary)]"}`}
              title={isRep ? ap.clearRep : ap.manual}
              aria-label={isRep ? ap.clearRep : ap.manual}
              data-archive-rep-toggle="true"
              onClick={() => onToggleRep(link)}
            >
              <Star size={12} fill={isRep ? "currentColor" : "none"} />
            </button>
          )}
          {!offline && isDead && onExclude && (
            <button
              type="button"
              className="hub-action h-[22px] px-1 text-[11px] text-[var(--danger)]"
              title={ap.exclude}
              aria-label={ap.exclude}
              data-archive-dead-exclude="true"
              onClick={() => onExclude(link)}
            >
              <Trash2 size={12} />
            </button>
          )}
          {!offline && (
            <button
              type="button"
              className="hub-action h-[22px] px-1 text-[11px] text-[var(--accent)]"
              onClick={() => onOpenCurve(link)}
            >
              <ExternalLink size={11} />
              <span>{ap.curveShort}</span>
            </button>
          )}
          <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
            <Popover.Trigger asChild>
              <button type="button" className="hub-action h-[22px] w-[22px] p-0" aria-label={ap.moreActions}>
                <MoreHorizontal size={13} />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content align="end" sideOffset={4} className="hub-popup z-40 flex min-w-[180px] flex-col gap-0.5 p-1.5 text-[12px]">
                {!offline && canSetRep && !isDead && onToggleRep && (
                  <button
                    type="button"
                    className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--hover)]"
                    onClick={() => { setMenuOpen(false); onToggleRep(link); }}
                  >
                    <Star size={12} fill={isRep ? "currentColor" : "none"} />
                    {isRep ? ap.clearRep : ap.manual}
                  </button>
                )}
                <div className="flex items-center justify-between gap-2 px-2 py-1">
                  <span className="text-[11px] text-[var(--text-secondary)]">{ap.moveGroup}</span>
                  <select
                    aria-label={ap.moveGroup}
                    value={link.role}
                    className="hub-select h-6 py-0 text-[11px]"
                    onChange={(e) => {
                      setMenuOpen(false);
                      onMoveRole(link, e.target.value as HubEcRole);
                    }}
                  >
                    {roleChoices.map((role) => (
                      <option key={role} value={role}>{copy.ec.roles[role]}</option>
                    ))}
                  </select>
                </div>
                <LocalLocations action="reveal" target={{ linkDigest: link.digest }} />
                <LocalLocations action="copy" target={{ linkDigest: link.digest }} />
                {!offline && onExclude && (
                  <button
                    type="button"
                    className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[var(--danger)] hover:bg-[var(--hover)]"
                    onClick={() => { setMenuOpen(false); onExclude(link); }}
                  >
                    <Trash2 size={12} />
                    {ap.exclude}
                  </button>
                )}
                <div className="my-1 h-px bg-[var(--divider)]" />
                <button
                  type="button"
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[var(--danger)] hover:bg-[var(--hover)]"
                  onClick={() => { setMenuOpen(false); onUnlink(link); }}
                >
                  <Unlink size={12} />
                  {copy.ec.unlink}
                </button>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
      </div>

      <CardMetrics link={link} row={row} group={group} pending={pending} failed={failed} onRetry={onRetry} />
    </article>
  );
});

export const XrdArchiveCard = memo(function XrdArchiveCard({
  link,
  onOpen,
  onTogglePrimary,
  onUnlink,
}: {
  link: HubXrdLink;
  onOpen: (datasetId: number) => void;
  onTogglePrimary: (link: HubXrdLink) => void;
  onUnlink: (link: HubXrdLink) => void;
}) {
  return (
    <article className="hub-archive-card" onContextMenu={locationContext}
      onDoubleClick={e => { if (e.currentTarget.contains(e.target as Node) && !(e.target as Element).closest("button")) onOpen(link.datasetId); }} data-archive-xrd-card={link.id}>
      <div className="hub-archive-card-head">
        <div className="flex min-w-0 flex-1 items-center gap-0.5">
          <button
            type="button"
            className={`hub-action h-[22px] w-[22px] shrink-0 p-0 ${link.isPrimary ? "text-[var(--accent)]" : "text-[var(--text-tertiary)]"}`}
            title={link.isPrimary ? copy.xrd.primary : copy.xrd.setPrimary}
            onClick={() => onTogglePrimary(link)}
          >
            <Pin size={12} fill={link.isPrimary ? "currentColor" : "none"} />
          </button>
          <button
            type="button"
            className="min-w-0 truncate text-left text-[12px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent)]"
            title={link.originalFilename || link.datasetName}
            onClick={() => onOpen(link.datasetId)}
          >
            {link.datasetName || link.originalFilename}
          </button>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            className="hub-action h-[22px] px-1 text-[11px] text-[var(--accent)]"
            onClick={() => onOpen(link.datasetId)}
          >
            <ExternalLink size={11} />
            {ap.curveShort}
          </button>
          <LocationMenu target={{ datasetId: link.datasetId }}>
            <Popover.Close className="hub-action text-[var(--danger)]" onClick={() => onUnlink(link)}><Unlink size={12}/>{copy.xrd.unlink}</Popover.Close>
          </LocationMenu>
        </div>
      </div>

      <div className="flex min-w-0 items-center gap-1">
        <span className="hub-inline-chip">{copy.xrd.roles[link.role] ?? link.role}</span>
        {link.isPrimary && <span className="hub-inline-chip hub-inline-chip-accent">{copy.xrd.primary}</span>}
        {link.legacyBatchName && <span className="truncate text-[11px]" title={link.legacyBatchName}>{link.legacyBatchName}</span>}
      </div>

      <div className="hub-archive-card-sub">
        {link.pointCount != null && <span className="truncate">{copy.xrd.points(link.pointCount)}</span>}
        {link.note && <span className="truncate text-[var(--text-secondary)]">{link.note}</span>}
      </div>
    </article>
  );
});
