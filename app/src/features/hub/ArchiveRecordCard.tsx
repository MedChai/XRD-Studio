import * as Popover from "@radix-ui/react-popover";
import { memo, useMemo, useState } from "react";
import {
  AlertTriangle,
  Copy,
  ExternalLink,
  MoreHorizontal,
  Pin,
  RefreshCw,
  Star,
  Trash2,
  Unlink,
} from "lucide-react";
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

  const massMg = finiteOrNull(liveCex?.massMg ?? snap.massMg);
  const hasMass = massMg != null && massMg > 0;
  const missingMass = !hasMass;
  const unit: "mAh/g" | "mAh" = hasMass ? "mAh/g" : "mAh";

  const firstCharge = hasMass
    ? finiteOrNull(liveCex?.firstSqCharge ?? snap.firstSqCharge)
    : finiteOrNull(liveCex?.firstQCharge);
  const firstDischarge = hasMass
    ? finiteOrNull(liveCex?.firstSqDischarge ?? snap.firstSqDischarge)
    : finiteOrNull(liveCex?.firstQDischarge);
  const ice = finiteOrNull(liveCex?.ice ?? snap.ice);
  const baseCycle = finiteOrNull(liveCex?.baseCycle ?? snap.baseCycle);
  const baseDischarge = hasMass
    ? finiteOrNull(liveCex?.baseSqDischarge ?? snap.baseSqDischarge)
    : finiteOrNull(liveCex?.baseQDischarge);
  const endCycle = finiteOrNull(liveCex?.endCycle ?? snap.endCycle ?? snap.totalCycles);
  const endDischarge = hasMass
    ? finiteOrNull(liveCex?.endSqDischarge ?? snap.endSqDischarge)
    : finiteOrNull(liveCex?.endQDischarge);
  const retention = finiteOrNull(liveCex?.retention ?? snap.retention);
  const activationCount = finiteOrNull(liveCex?.activationCount ?? snap.activationCount);

  const rateLabel = liveCex?.plannedRateC != null && liveCex.plannedRateC > 0
    ? `${Number(liveCex.plannedRateC.toFixed(4))}C`
    : (liveCex?.plannedRateLabel || snap.plannedRateLabel || (snap.plannedRateC != null ? `${Number(snap.plannedRateC.toFixed(4))}C` : ""));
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
  onCopyPath: (link: HubEcLink) => void;
  onRetry?: () => void;
}

function CyclingMetricsBody({
  link,
  row,
  isNoDischarge,
  pending,
  failed,
  onRetry,
}: {
  link: HubEcLink;
  row?: OverviewRow;
  isNoDischarge: boolean;
  pending: boolean;
  failed: boolean;
  onRetry?: () => void;
}) {
  const m = useMemo(() => extractCyclingCardMetrics(link, row), [link, row]);
  const capDigits = m.unit === "mAh" ? 3 : 1;

  const subMeta = [
    m.rateLabel,
    m.voltageWindow,
    m.channel ? ap.channelPrefix(m.channel) : "",
    m.activationCount != null && m.activationCount > 0 ? ap.activation(m.activationCount) : "",
    m.massMg != null ? ap.massUnit(m.massMg) : "",
  ].filter(Boolean);

  return (
    <>
      <div className="hub-archive-card-sub">
        {subMeta.length > 0 ? (
          <span className="truncate">{subMeta.join(" · ")}</span>
        ) : (
          <span className="hub-muted">{ap.unknown}</span>
        )}
        {m.running && (
          <span className="hub-archive-running-pill">
            <span className="hub-archive-running-dot" aria-hidden="true" />
            {ap.running}
          </span>
        )}
        {m.missingMass && !isNoDischarge && (
          <span className="hub-inline-chip hub-inline-chip-warn">{ap.missingMassShort}</span>
        )}
        {pending && <span className="hub-muted text-[11px]">{ap.pending}</span>}
        {failed && onRetry && (
          <button type="button" className="hub-action h-5 px-1 text-[11px] text-[var(--accent)]" onClick={onRetry}>
            <RefreshCw size={10} />
            {ap.retry}
          </button>
        )}
      </div>

      <div className="hub-archive-kpi-grid" data-archive-cycling-kpis="true">
        <div className="hub-archive-kpi-cell">
          <span className="hub-archive-kpi-label">{ap.firstCharge}</span>
          <span className="hub-archive-kpi-val">
            {fmt(m.firstCharge, capDigits)}
            {m.firstCharge != null && <span className="hub-archive-kpi-unit">{m.unit}</span>}
          </span>
        </div>
        <div className="hub-archive-kpi-cell">
          <span className="hub-archive-kpi-label">{ap.firstDischarge}</span>
          <span className="hub-archive-kpi-val">
            {fmt(m.firstDischarge, capDigits)}
            {m.firstDischarge != null && <span className="hub-archive-kpi-unit">{m.unit}</span>}
          </span>
        </div>
        <div className="hub-archive-kpi-cell">
          <span className="hub-archive-kpi-label">{ap.iceKpi}</span>
          <span className="hub-archive-kpi-val">
            {fmt(m.ice, 1)}
            {m.ice != null && <span className="hub-archive-kpi-unit">%</span>}
          </span>
        </div>
        <div className="hub-archive-kpi-cell">
          <span className="hub-archive-kpi-label">{ap.cycleStart(m.baseCycle)}</span>
          <span className="hub-archive-kpi-val">
            {fmt(m.baseDischarge, capDigits)}
            {m.baseDischarge != null && <span className="hub-archive-kpi-unit">{m.unit}</span>}
          </span>
        </div>
        <div className="hub-archive-kpi-cell">
          <span className="hub-archive-kpi-label">{ap.cycleEnd(m.endCycle)}</span>
          <span className="hub-archive-kpi-val">
            {fmt(m.endDischarge, capDigits)}
            {m.endDischarge != null && <span className="hub-archive-kpi-unit">{m.unit}</span>}
          </span>
        </div>
        <div className="hub-archive-kpi-cell">
          <span className="hub-archive-kpi-label">{ap.retentionKpi}</span>
          <span className="hub-archive-kpi-val" data-retention-tone={m.retentionTone}>
            {fmt(m.retention, 1)}
            {m.retention != null && <span className="hub-archive-kpi-unit">%</span>}
          </span>
        </div>
      </div>
    </>
  );
}

function NonCyclingMetricsBody({
  link,
  row,
  group,
}: {
  link: HubEcLink;
  row?: OverviewRow;
  group: HubEcGroup;
}) {
  const snap = link.summary ?? {};
  const liveCex: CexOverviewSummary | null = row && row.state === "ok" && !row.stale && isCexSummary(row) ? row.summary : null;
  const liveCv: CvOverviewSummary | null = row && row.state === "ok" && !row.stale && isCvSummary(row) ? row.summary : null;
  const liveEis: EisOverviewSummary | null = row && row.state === "ok" && !row.stale && isEisSummary(row) ? row.summary : null;

  if (group === "rate_test") {
    const stages = liveCex?.rateStages ?? [];
    const hasMass = (liveCex?.massMg ?? snap.massMg ?? 0) > 0;
    const unit = hasMass ? "mAh/g" : "mAh";
    const capDigits = hasMass ? 1 : 3;
    const win = liveCex?.voltageWindow || snap.voltageWindow || "";
    const ch = liveCex?.channel || snap.channel || "";
    const firstDis = hasMass
      ? finiteOrNull(liveCex?.firstSqDischarge ?? snap.firstSqDischarge)
      : finiteOrNull(liveCex?.firstQDischarge);
    const endDis = hasMass
      ? finiteOrNull(liveCex?.endSqDischarge ?? snap.endSqDischarge)
      : finiteOrNull(liveCex?.endQDischarge);
    const ice = finiteOrNull(liveCex?.ice ?? snap.ice);
    return (
      <>
        <div className="hub-archive-card-sub">
          <span className="truncate">
            {[snap.plannedRateLabel || (stages.length > 0 ? ap.stages(stages.length) : ""), win, ch ? ap.channelPrefix(ch) : ""].filter(Boolean).join(" · ") || ap.unknown}
          </span>
          {!hasMass && <span className="hub-inline-chip hub-inline-chip-warn">{ap.missingMassShort}</span>}
        </div>
        {stages.length > 0 ? (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {stages.slice(0, 6).map((st, idx) => {
              const rateText = st.cRate != null && st.cRate > 0
                ? `${Number(st.cRate.toFixed(3))}C`
                : st.specificCurrentMaG != null
                  ? `${Number(st.specificCurrentMaG.toFixed(1))} mA/g`
                  : `${Number(st.currentMa.toFixed(3))} mA`;
              const stageCap = hasMass ? st.meanDischargeSq : st.meanDischargeQ;
              return (
                <span key={`${rateText}-${idx}`} className="hub-archive-stage-pill">
                  <span className="text-[var(--text-secondary)]">{rateText}</span>
                  <span className="font-semibold tabular-nums text-[var(--text-primary)]">
                    {stageCap != null && Number.isFinite(stageCap) ? `${stageCap.toFixed(capDigits)}` : "—"}
                  </span>
                </span>
              );
            })}
          </div>
        ) : (
          <div className="hub-archive-kpi-grid hub-archive-kpi-grid-3">
            <div className="hub-archive-kpi-cell">
              <span className="hub-archive-kpi-label">{ap.firstDischarge}</span>
              <span className="hub-archive-kpi-val">
                {fmt(firstDis, capDigits)}
                {firstDis != null && <span className="hub-archive-kpi-unit">{unit}</span>}
              </span>
            </div>
            <div className="hub-archive-kpi-cell">
              <span className="hub-archive-kpi-label">{ap.ice}</span>
              <span className="hub-archive-kpi-val">
                {fmt(ice)}
                {ice != null && <span className="hub-archive-kpi-unit">%</span>}
              </span>
            </div>
            <div className="hub-archive-kpi-cell">
              <span className="hub-archive-kpi-label">{ap.last}</span>
              <span className="hub-archive-kpi-val">
                {fmt(endDis, capDigits)}
                {endDis != null && <span className="hub-archive-kpi-unit">{unit}</span>}
              </span>
            </div>
          </div>
        )}
      </>
    );
  }

  if (group === "gitt") {
    const win = liveCex?.voltageWindow || snap.voltageWindow || "";
    const ch = liveCex?.channel || snap.channel || "";
    const qualityText = liveCex?.gittQuality === "abnormal"
      ? ap.abnormal
      : liveCex?.gittQuality === "normal"
        ? ap.normal
        : snap.plannedSummary || ap.unknown;
    return (
      <>
        <div className="hub-archive-card-sub">
          <span className="truncate">{[snap.plannedRateLabel, win, ch ? ap.channelPrefix(ch) : ""].filter(Boolean).join(" · ") || ap.unknown}</span>
        </div>
        <div className="hub-archive-kpi-grid hub-archive-kpi-grid-3">
          <div className="hub-archive-kpi-cell">
            <span className="hub-archive-kpi-label">{ap.pulse}</span>
            <span className="hub-archive-kpi-val">
              {liveCex?.gittFirstPulseCycle != null ? ap.cycle(liveCex.gittFirstPulseCycle) : "—"}
            </span>
          </div>
          <div className="hub-archive-kpi-cell">
            <span className="hub-archive-kpi-label">{ap.last}</span>
            <span className="hub-archive-kpi-val">{fmt(liveCex?.endSqDischarge ?? snap.endSqDischarge)}</span>
          </div>
          <div className="hub-archive-kpi-cell">
            <span className="hub-archive-kpi-label">{copy.ec.groups.gitt}</span>
            <span className="hub-archive-kpi-val text-[12px]">{qualityText}</span>
          </div>
        </div>
      </>
    );
  }

  if (group === "activation") {
    const actCount = liveCex?.activationCount ?? snap.activationCount ?? snap.totalCycles ?? null;
    const hasMass = (liveCex?.massMg ?? snap.massMg ?? 0) > 0;
    const unit = hasMass ? "mAh/g" : "mAh";
    const capDigits = hasMass ? 1 : 3;
    const firstChg = hasMass
      ? finiteOrNull(liveCex?.firstSqCharge ?? snap.firstSqCharge)
      : finiteOrNull(liveCex?.firstQCharge);
    const firstDis = hasMass
      ? finiteOrNull(liveCex?.firstSqDischarge ?? snap.firstSqDischarge)
      : finiteOrNull(liveCex?.firstQDischarge);
    const ice = finiteOrNull(liveCex?.ice ?? snap.ice);
    const win = liveCex?.voltageWindow || snap.voltageWindow || "";
    const ch = liveCex?.channel || snap.channel || "";
    return (
      <>
        <div className="hub-archive-card-sub">
          <span className="truncate">{[actCount != null ? ap.activation(actCount) : "", win, ch ? ap.channelPrefix(ch) : ""].filter(Boolean).join(" · ") || ap.unknown}</span>
          {!hasMass && <span className="hub-inline-chip hub-inline-chip-warn">{ap.missingMassShort}</span>}
        </div>
        <div className="hub-archive-kpi-grid hub-archive-kpi-grid-3">
          <div className="hub-archive-kpi-cell">
            <span className="hub-archive-kpi-label">{ap.firstCharge}</span>
            <span className="hub-archive-kpi-val">
              {fmt(firstChg, capDigits)}
              {firstChg != null && <span className="hub-archive-kpi-unit">{unit}</span>}
            </span>
          </div>
          <div className="hub-archive-kpi-cell">
            <span className="hub-archive-kpi-label">{ap.firstDischarge}</span>
            <span className="hub-archive-kpi-val">
              {fmt(firstDis, capDigits)}
              {firstDis != null && <span className="hub-archive-kpi-unit">{unit}</span>}
            </span>
          </div>
          <div className="hub-archive-kpi-cell">
            <span className="hub-archive-kpi-label">{ap.ice}</span>
            <span className="hub-archive-kpi-val">
              {fmt(ice)}
              {ice != null && <span className="hub-archive-kpi-unit">%</span>}
            </span>
          </div>
        </div>
      </>
    );
  }

  if (group === "cv") {
    const scanMv = liveCv?.scanRateVs != null
      ? liveCv.scanRateVs * 1000
      : snap.scanRateVs != null
        ? snap.scanRateVs * 1000
        : null;
    const potWin = liveCv ? `${liveCv.potentialMinV.toFixed(2)}–${liveCv.potentialMaxV.toFixed(2)} V` : (snap.voltageWindow || "");
    return (
      <>
        <div className="hub-archive-card-sub">
          <span className="truncate">{[potWin, liveCv ? ap.segments(liveCv.measuredSegments) : ""].filter(Boolean).join(" · ") || ap.unknown}</span>
        </div>
        <div className="hub-archive-kpi-grid hub-archive-kpi-grid-3">
          <div className="hub-archive-kpi-cell">
            <span className="hub-archive-kpi-label">{ap.scan}</span>
            <span className="hub-archive-kpi-val">{fmt(scanMv, 2)}<span className="hub-archive-kpi-unit">mV/s</span></span>
          </div>
          <div className="hub-archive-kpi-cell">
            <span className="hub-archive-kpi-label">{t.slimOverview.table.colMaxCurrent}</span>
            <span className="hub-archive-kpi-val">{fmt(liveCv?.maxCurrentMa, 3)}</span>
          </div>
          <div className="hub-archive-kpi-cell">
            <span className="hub-archive-kpi-label">{t.slimOverview.table.colMinCurrent}</span>
            <span className="hub-archive-kpi-val">{fmt(liveCv?.minCurrentMa, 3)}</span>
          </div>
        </div>
      </>
    );
  }

  if (group === "eis") {
    const freqText = liveEis
      ? `${liveEis.freqMinHz}–${liveEis.freqMaxHz} Hz`
      : (snap.freqRangeHz || "");
    const rs = liveEis && !liveEis.fitAmbiguous ? liveEis.fitRsOhm : null;
    return (
      <>
        <div className="hub-archive-card-sub">
          <span className="truncate">{freqText || ap.unknown}</span>
        </div>
        <div className="hub-archive-kpi-grid hub-archive-kpi-grid-3">
          <div className="hub-archive-kpi-cell">
            <span className="hub-archive-kpi-label">{ap.high}</span>
            <span className="hub-archive-kpi-val">{fmt(liveEis?.highFreqZRealOhm, 2)}<span className="hub-archive-kpi-unit">Ω</span></span>
          </div>
          <div className="hub-archive-kpi-cell">
            <span className="hub-archive-kpi-label">{ap.low}</span>
            <span className="hub-archive-kpi-val">{fmt(liveEis?.lowFreqZMagOhm, 1)}<span className="hub-archive-kpi-unit">Ω</span></span>
          </div>
          <div className="hub-archive-kpi-cell">
            <span className="hub-archive-kpi-label">{ap.saved}</span>
            <span className="hub-archive-kpi-val">{fmt(rs, 2)}{rs != null && <span className="hub-archive-kpi-unit">Ω</span>}</span>
          </div>
        </div>
      </>
    );
  }

  return (
    <div className="hub-archive-card-sub">
      <span className="truncate">{snap.plannedSummary || snap.voltageWindow || ap.verify}</span>
    </div>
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
  onCopyPath,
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
      data-archive-record-row={link.digest}
      data-archive-file-id={fid ?? undefined}
      data-archive-change-kind={changeKind}
      data-archive-dead-card={isDead ? "true" : undefined}
      data-archive-manual-rep={isRep ? "true" : undefined}
      onMouseEnter={() => { if (fid != null) onHover(fid); }}
      onMouseLeave={() => { if (fid != null) onHover(null); }}
    >
      <div className="hub-archive-card-head">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <button
            type="button"
            className={`hub-action h-6 w-6 shrink-0 p-0 ${link.isPrimary ? "text-[var(--accent)]" : "text-[var(--text-tertiary)]"}`}
            title={link.isPrimary ? ap.pin : copy.ec.setPrimary}
            aria-label={link.isPrimary ? ap.pin : copy.ec.setPrimary}
            onClick={() => onTogglePin(link)}
          >
            <Pin size={12} fill={link.isPrimary ? "currentColor" : "none"} />
          </button>
          <button
            type="button"
            className="min-w-0 truncate text-left text-[12.5px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent)]"
            title={link.lastRelPath || link.lastFileName}
            onClick={() => onOpenCurve(link)}
          >
            {link.lastFileName}
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!offline && !isDead && canSetRep && onToggleRep && (
            <button
              type="button"
              className={`hub-action h-6 px-1.5 text-[11px] ${isRep ? "text-[var(--warning-text)]" : "text-[var(--text-secondary)]"}`}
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
              className="hub-action h-6 px-1.5 text-[11px] text-[var(--danger)]"
              title={ap.exclude}
              data-archive-dead-exclude="true"
              onClick={() => onExclude(link)}
            >
              <Trash2 size={11} />
              <span>{ap.exclude}</span>
            </button>
          )}
          {!offline && (
            <button
              type="button"
              className="hub-action h-6 px-1.5 text-[11px] text-[var(--accent)]"
              onClick={() => onOpenCurve(link)}
            >
              <ExternalLink size={11} />
              <span>{ap.curveShort}</span>
            </button>
          )}
          <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
            <Popover.Trigger asChild>
              <button type="button" className="hub-action h-6 w-6 p-0" aria-label={ap.moreActions}>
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
                <button
                  type="button"
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--hover)]"
                  onClick={() => { setMenuOpen(false); onCopyPath(link); }}
                >
                  <Copy size={12} />
                  {ap.copyPath}
                </button>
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

      {/* 语义徽标行：仅在有徽标时渲染，避免无意义占位 */}
      {(isRep || changeKind !== "seen" || isDead || mismatch || offline || Boolean(progress)) && (
        <div className="flex flex-wrap items-center gap-1">
          {isRep && (
            <span className="hub-inline-chip hub-inline-chip-rep" data-archive-rep-badge="true">
              <Star size={10} fill="currentColor" />
              {ap.representative}
            </span>
          )}
          {changeKind === "new" && (
            <span className="hub-inline-chip hub-inline-chip-new" data-archive-new-chip="true">
              {ap.newlyAdded}
            </span>
          )}
          {changeKind === "updated" && (
            <span className="hub-inline-chip hub-inline-chip-updated" data-archive-updated-chip="true">
              {progress ? `${ap.updated} · ${progress}` : ap.updated}
            </span>
          )}
          {isDead && (
            <span
              className="hub-inline-chip hub-inline-chip-danger"
              title={healthReasons.join("；") || (isNoDischarge ? ap.noDischarge : ap.deadCell)}
            >
              <AlertTriangle size={10} />
              {isNoDischarge ? ap.noDischarge : ap.deadCell}
            </span>
          )}
          {mismatch && <span className="hub-inline-chip hub-inline-chip-warn">{ap.verify}</span>}
          {offline && <span className="hub-inline-chip">{ap.offline}</span>}
        </div>
      )}

      {group === "cycling" ? (
        <CyclingMetricsBody
          link={link}
          row={row}
          isNoDischarge={isNoDischarge}
          pending={pending}
          failed={failed}
          onRetry={onRetry}
        />
      ) : (
        <NonCyclingMetricsBody link={link} row={row} group={group} />
      )}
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
    <article className="hub-archive-card" data-archive-xrd-card={link.id}>
      <div className="hub-archive-card-head">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <button
            type="button"
            className={`hub-action h-6 w-6 shrink-0 p-0 ${link.isPrimary ? "text-[var(--accent)]" : "text-[var(--text-tertiary)]"}`}
            title={link.isPrimary ? copy.xrd.primary : copy.xrd.setPrimary}
            onClick={() => onTogglePrimary(link)}
          >
            <Pin size={12} fill={link.isPrimary ? "currentColor" : "none"} />
          </button>
          <button
            type="button"
            className="min-w-0 truncate text-left text-[12.5px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent)]"
            title={link.originalFilename || link.datasetName}
            onClick={() => onOpen(link.datasetId)}
          >
            {link.datasetName || link.originalFilename}
          </button>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            className="hub-action h-6 px-1.5 text-[11px] text-[var(--accent)]"
            onClick={() => onOpen(link.datasetId)}
          >
            <ExternalLink size={11} />
            {ap.curveShort}
          </button>
          <button
            type="button"
            className="hub-action h-6 w-6 p-0 text-[var(--text-secondary)] hover:text-[var(--danger)]"
            title={copy.xrd.unlink}
            aria-label={copy.xrd.unlink}
            onClick={() => onUnlink(link)}
          >
            <Unlink size={12} />
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        <span className="hub-inline-chip">{copy.xrd.roles[link.role] ?? link.role}</span>
        {link.isPrimary && <span className="hub-inline-chip hub-inline-chip-accent">{copy.xrd.primary}</span>}
        {link.legacyBatchName && <span className="hub-inline-chip">{link.legacyBatchName}</span>}
      </div>

      <div className="hub-archive-card-sub">
        {link.pointCount != null && <span className="truncate">{copy.xrd.points(link.pointCount)}</span>}
        {link.note && <span className="truncate text-[var(--text-secondary)]">{link.note}</span>}
      </div>
    </article>
  );
});
