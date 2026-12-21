import type { GittPulse, GittSettings, GittSourceRun } from "./gitt";
import type { CexDocument } from "./model";

export type XAxisKind = "voltage" | "capacity" | "soc";

export function gittConfigKey(
  settings: GittSettings,
  docs: CexDocument[],
  selected: Record<string, string[]>,
  overrides: Record<string, string>,
) {
  return JSON.stringify({
    settings,
    sources: docs.map((d) => [d.id, d.massMg, d.sha256, selected[d.id] ?? [], overrides[d.id] ?? ""]),
  });
}

export function gittAxes(runs: GittSourceRun[]) {
  const specific = runs.length > 0 && runs.every(({ result: { massMg } }) =>
    massMg != null && Number.isFinite(massMg) && massMg > 0);
  const capacityUnit = specific ? "mAh/g" : "mAh";
  const capacity = (p: GittPulse) => specific ? p.cumSpecificCapacity : p.cumCapacityMah;
  return {
    capacityUnit,
    capacity,
    key: (kind: XAxisKind) => kind === "capacity" && specific ? "specificCapacity" : kind,
    label: (kind: XAxisKind) => {
      if (kind === "voltage") return "平衡电位 (V)";
      if (kind === "soc") return "荷电状态 (%)";
      return specific ? "比容量 (mAh/g)" : "容量 (mAh)";
    },
    value: (p: GittPulse, kind: XAxisKind) => {
      if (kind === "voltage") return p.eOcvV ?? p.e0V;
      if (kind === "soc") return p.socPct;
      return capacity(p);
    },
  };
}

export function gittFigureMetadata(runs: GittSourceRun[], xKind: XAxisKind | null) {
  const axes = gittAxes(runs);
  return {
    kind: "cex_gitt",
    algorithm: runs[0]?.result.algorithm,
    capacityUnit: axes.capacityUnit,
    ...(xKind ? { xKind, xLabel: axes.label(xKind) } : {}),
    settings: runs[0]?.result.settings,
    sources: runs.map(({ doc, result }) => ({
      name: doc.name,
      filename: doc.filename,
      sha256: result.sha256,
      fitId: result.fitId,
      protocolStyle: result.protocolStyle,
      massMg: result.massMg,
      massSource: result.massSource,
      lCharCm: result.lCharCm,
      segments: result.segments.map((s) => s.id),
      stepSpans: result.segments.map((s) => s.stepSpan),
      validPulses: result.segments.reduce((n, s) => n + s.summary.validPulses, 0),
    })),
  };
}

/** Only completed runs supply export values. Drafts can invalidate them but never supply inputs. */
export function gittExportSnapshot(runs: GittSourceRun[], stale: boolean, busy: boolean) {
  if (!runs.length || stale || busy) return null;
  return {
    settings: runs[0].result.settings,
    capacityUnit: gittAxes(runs).capacityUnit,
    sources: runs.map(({ doc, result }) => ({
      id: doc.id,
      displayName: doc.name,
      sha256: result.sha256,
      fitId: result.fitId,
      segments: result.segments.map((s) => s.id),
      massOverrideMg: result.massSource === "manual" ? result.massMg : null,
    })),
  };
}
