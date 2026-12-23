import { t } from "../../../i18n";
import type { HubEcLink, HubLoadPayload } from "../../../types/hub";
import { DEFAULT_OVERVIEW_OPTIONS, formalRate, type CexOverviewSummary, type CvOverviewSummary, type EisOverviewSummary, type OverviewOptions, type OverviewRow, type ProgramTypeFilter } from "../../echem/overview/model";
import { computeReplicateStats, formatMeanSd, isRowExcluded, type MetricStats, type ReplicateBucket, type ReplicateHubContext, type ReplicateMetaPayload } from "../../echem/overview/replicates";
import { matchesScopeFilter } from "../../echem/overview/scopeTree";
import { roleFromSummary } from "../copy";

const p = t.archivePerformance;
export type PerformanceRole = ReturnType<typeof roleFromSummary>;
export type PerformanceCard = {
  role: PerformanceRole;
  program: ProgramTypeFilter;
  condition: string;
  lines: string[];
  updated: boolean;
  fileCount: number;
  repLabel?: string;
  bucketId?: string;
  groupCount?: number;
};
export type PerformanceConditionSummary = {
  group: ReplicateBucket;
  retention: string;
  label: string;
  retentionStats: MetricStats | null;
};
export type PerformanceCounts = {
  total: number;
  normal: number;
  excluded: number;
  outside: number;
  offline: number;
};
type Scope = Parameters<typeof matchesScopeFilter>[1];
const join = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(" · ");
const number = (v: number) => Number(v.toFixed(4));
const metric = (name: string, value: number | null, unit: string) => value != null && Number.isFinite(value)
  ? `${name} ${number(value)}${unit}` : "";
const stat = (name: string, value: MetricStats, unit: string) => value.n
  ? `${name} ${formatMeanSd(value)}${unit} (${p.cells(value.n)})` : "";
const cex = (row: OverviewRow) => row.summary as CexOverviewSummary;

function normalizeRateLabel(s: CexOverviewSummary): string {
  if (s.plannedRateC != null && s.plannedRateC > 0) {
    return `${number(s.plannedRateC)}C`;
  }
  const plannedMatch = /^(\d+(?:\.\d+)?)\s*C$/i.exec((s.plannedRateLabel || "").trim());
  if (plannedMatch) {
    return `${number(Number(plannedMatch[1]))}C`;
  }
  const measured = s.rateStages?.length ? formalRate(s) : null;
  if (measured && !measured.multi) {
    return `${number(measured.value)} ${measured.unit}`;
  }
  return "";
}

function normalizeVoltageWindow(raw: string | null | undefined): string {
  return (raw ?? "").trim().replace(/\s+/g, "").replace(/[–—~～-]/g, "–");
}

function shortRepName(fileName: string): string {
  const base = fileName.replace(/\.(cex|txt|csv|dat)$/i, "");
  return base.length > 14 ? `${base.slice(0, 12)}…` : base;
}

export function partitionLinks(
  links: HubEcLink[],
  meta: ReplicateMetaPayload | null,
  scope: Scope,
  resolvedEcByFileId?: HubLoadPayload["resolvedEcByFileId"],
) {
  const sections: Record<"normal" | "excluded" | "outside" | "offline", HubEcLink[]> = {
    normal: [], excluded: [], outside: [], offline: [],
  };
  for (const link of links) {
    const resolvedRel = link.currentFileId != null ? resolvedEcByFileId?.[link.currentFileId]?.relativePath : undefined;
    const path = (resolvedRel || link.currentRelPath || link.lastRelPath || "").replace(/\\/g, "/");
    const identity = { fileId: link.currentFileId ?? -1, digest: link.currentDigest || link.digest };
    if (isRowExcluded(identity, meta)) sections.excluded.push(link);
    else if (!link.online || link.currentFileId == null) sections.offline.push(link);
    else if (!matchesScopeFilter(path.slice(0, Math.max(0, path.lastIndexOf("/"))), scope)) sections.outside.push(link);
    else sections.normal.push(link);
  }
  return sections;
}

function condition(s: CexOverviewSummary, id: number) {
  const rate = normalizeRateLabel(s);
  const rawWindow = s.voltageWindow || s.measuredVoltageWindow || "";
  const windowKey = normalizeVoltageWindow(rawWindow);
  const windowDisplay = rawWindow.trim() || "";
  // Unknown conditions must never form a shared bucket.
  return {
    rate,
    label: join(rate || p.unknown, windowDisplay || p.unknown),
    key: rate && windowKey ? JSON.stringify([rate, windowKey]) : `unknown:${id}`,
  };
}

function rateLines(s: CexOverviewSummary) {
  const stages = s.rateStages ?? [];
  const visits = new Set<string>();
  const results = stages.flatMap(stage => {
    const [value, unit] = stage.cRate != null && stage.cRate > 0 ? [stage.cRate, "C"] as const
      : stage.specificCurrentMaG != null && stage.specificCurrentMaG > 0 ? [stage.specificCurrentMaG, " mA/g"] as const
      : [stage.currentMa, " mA"] as const;
    if (!(value > 0)) return [];
    const key = `${number(value)}${unit}`;
    const label = visits.has(key) ? `${p.revisit} ${key}` : key;
    visits.add(key);
    if (!(s.massMg && s.massMg > 0) || stage.meanDischargeSq == null) return [];
    return [{ value, unit, text: metric(label, stage.meanDischargeSq, " mAh/g") }];
  });
  const sameUnit = new Set(results.map(r => r.unit)).size === 1;
  if (sameUnit) results.sort((a,b) => b.value - a.value);
  return [p.stages(stages.length), join(...results.slice(0, 2).map(r => r.text)) || (s.massMg ? p.noResult : p.missing)];
}

export function recordLines(row: OverviewRow): string[] {
  if (!row.summary) return [p.noResult];
  if (row.kind === "CV") {
    const s = row.summary as CvOverviewSummary;
    return [join(metric(p.scan, s.scanRateVs == null ? null : s.scanRateVs * 1000, " mV/s"), p.segments(s.measuredSegments)),
      `${p.current} ${number(s.minCurrentMa)}–${number(s.maxCurrentMa)} mA`];
  }
  if (row.kind === "EIS") {
    const s = row.summary as EisOverviewSummary;
    return [join(`${s.freqMinHz}–${s.freqMaxHz} Hz`, !s.fitAmbiguous && !!s.fitSource &&
      metric(s.fitSource === "session" ? p.session : p.saved, s.fitRsOhm, " Ω")),
      join(metric(p.high, s.highFreqZRealOhm, " Ω"), metric(p.low, s.lowFreqZMagOhm, " Ω"))];
  }
  const s = cex(row);
  const hasMass = s.massMg != null && s.massMg > 0;
  switch (s.programType) {
    case "cycling": return [join(condition(s, row.fileId).rate, s.endCycle != null && p.cycle(s.endCycle), s.lastCycleMayBeRunning && p.running),
      row.hasNoDischarge ? p.noDischarge : join(hasMass ? metric(p.first, s.firstSqDischarge, " mAh/g") : p.missing,
        s.baseCycle != null && s.endCycle != null && metric(p.retention, s.retention, "%"))];
    case "rate_test": return rateLines(s);
    case "gitt": return [join(p.pulse, s.gittFirstPulseCycle != null && p.cycle(s.gittFirstPulseCycle),
      s.gittFirstPulseStep != null && p.step(s.gittFirstPulseStep)), s.gittQuality === "abnormal" ? p.abnormal : s.gittQuality === "normal" ? p.normal : p.unknown];
    case "standalone_activation": case "special_activation": return [join(s.programType === "special_activation" ? p.special : p.standalone, p.activation(s.activationCount)),
      row.hasNoDischarge ? p.noDischarge : join(hasMass ? metric(p.last, s.activationLastDischargeSq, " mAh/g") : p.missing, metric(p.efficiency, s.activationAvgCe, "%"))];
    default: return [p.verify, p.noResult];
  }
}

export function buildSamplePerformance({ links, rows, meta, scope, hub, resolvedEcByFileId, options = DEFAULT_OVERVIEW_OPTIONS }: {
  links: HubEcLink[]; rows: OverviewRow[]; meta: ReplicateMetaPayload | null; scope: Scope;
  hub: ReplicateHubContext; resolvedEcByFileId?: HubLoadPayload["resolvedEcByFileId"]; options?: OverviewOptions;
}) {
  const sections = partitionLinks(links, meta, scope, resolvedEcByFileId);
  const byId = new Map(rows.map(row => [row.fileId, row]));
  const cards: PerformanceCard[] = [];
  const inline = new Map<number, string[]>();
  const updatedByFileId = new Set<number>();
  const mismatchByFileId = new Set<number>();
  const byRole = new Map<PerformanceRole, OverviewRow[]>();
  const rateIndex = new Map<number, string>();
  for (const link of [...sections.normal].sort((a,b) => Number(b.isPrimary) - Number(a.isPrimary) || b.addedAt.localeCompare(a.addedAt))) {
    const row = byId.get(link.currentFileId!);
    if (!meta || !row?.summary || row.state !== "ok" || row.stale || row.digest !== (link.currentDigest || link.digest)) continue;
    const s = cex(row);
    const role = roleFromSummary(s.programType, row.kind);
    const mismatch = link.role !== "auto" && role !== link.role;
    const isUpdated = row.changeKind === "updated";
    if (isUpdated) updatedByFileId.add(row.fileId);
    if (mismatch) mismatchByFileId.add(row.fileId);
    const progress = isUpdated && row.prevCycleCount != null && s.totalCycles != null && row.prevCycleCount !== s.totalCycles
      ? p.progress(row.prevCycleCount, s.totalCycles) : "";
    inline.set(row.fileId, [isUpdated ? p.updated : "", progress, mismatch ? p.verify : "", ...recordLines(row)].filter(Boolean));
    const key = mismatch ? "other" : role;
    const list = byRole.get(key) ?? [];
    list.push(row);
    byRole.set(key, list);
    if (key === "cycling") rateIndex.set(row.fileId, condition(s, row.fileId).key);
  }
  const cycling = (byRole.get("cycling") ?? []).filter(r => !r.hasNoDischarge).map(row => {
    const s = cex(row);
    const hasMass = s.massMg != null && s.massMg > 0;
    return { ...row, summary: { ...s,
      firstSqDischarge: hasMass ? s.firstSqDischarge : null,
      baseSqDischarge: hasMass ? s.baseSqDischarge : null,
      endSqDischarge: hasMass ? s.endSqDischarge : null,
      retention: s.baseCycle != null && s.endCycle != null && s.endCycle >= s.baseCycle ? s.retention : null } };
  });
  const groups = computeReplicateStats(cycling, meta, { options, hubContext: hub, rateIndex, programTypeFilter: "cycling" }).buckets
    .filter(b => b.n > 0)
    .sort((a,b) => Number(b.repSource === "manual_group") - Number(a.repSource === "manual_group") || b.n - a.n || a.bucketId.localeCompare(b.bucketId));
  const conditions: PerformanceConditionSummary[] = groups.map(group => {
    const members = group.members.filter(m => m.status === "valid" && !m.unreachedCutoff);
    const pairs = members
      .map(m => cex(m.row))
      .filter(s => s.retention != null && Number.isFinite(s.retention) && s.baseCycle != null && s.endCycle != null);
    const ends = pairs.map(s => s.endCycle!);
    const aligned = pairs.length > 0 && new Set(pairs.map(s => `${s.baseCycle}:${s.endCycle}`)).size === 1;
    const retention = !ends.length ? "" : aligned ? stat(`${p.cycle(ends[0])}${p.retention}`, group.stats.retention, "%")
      : p.separate(Math.min(...ends), Math.max(...ends));
    const first = group.members.find(m => m.status === "valid")!.row;
    return { group, retention, label: condition(cex(first), first.fileId).label,
      retentionStats: aligned ? group.stats.retention : null };
  });
  for (const [role, files] of byRole) {
    const row = files[0];
    const program = role === "other" ? "unknown" : (cex(row).programType || "all") as ProgramTypeFilter;
    const updated = files.some(r => r.changeKind === "updated");
    if (role === "cycling" && conditions.length) {
      const { group, label, retention } = conditions[0];
      const repLabel = group.rep ? `${p.representative} ${shortRepName(group.rep.row.fileName)}` : undefined;
      cards.unshift({
        role,
        program,
        updated,
        fileCount: files.length,
        repLabel,
        bucketId: group.bucketId,
        groupCount: conditions.length,
        condition: join(label, conditions.length > 1 && p.groups(conditions.length - 1)),
        lines: [join(stat(p.first, group.stats.firstSqDischarge, " mAh/g"), stat(p.ice, group.stats.ice, "%")) || p.noResult,
          retention || p.noResult],
      });
    } else cards.push({
      role,
      program,
      updated,
      fileCount: files.length,
      condition: join(row.fileName, files.length > 1 && p.extra(files.length - 1)),
      lines: role === "other" ? [p.verify, p.files(files.length)] : recordLines(row),
    });
  }
  const counts: PerformanceCounts = {
    total: links.length,
    normal: sections.normal.length,
    excluded: sections.excluded.length,
    outside: sections.outside.length,
    offline: sections.offline.length,
  };
  return { ...sections, counts, cards, inline, updatedByFileId, mismatchByFileId, conditions };
}
