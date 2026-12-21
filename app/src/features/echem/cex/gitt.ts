import { cexCommand, type CexDocument } from "./model";

export type GittGeometryMode = "area" | "sphere" | "length";
export type GittMethod = "sqrt_fit" | "two_point";
export type GittDirection = "charge" | "discharge";

export interface GittMaterialPreset {
  label: string;
  molarMass: number;
  molarVolume: number;
  density: number;
}

export interface GittSettings {
  geometryMode: GittGeometryMode;
  materialPreset: string;
  molarMass: number;
  molarVolume: number;
  diameterMm: number | null;
  areaCm2: number;
  particleRadiusUm: number;
  diffusionLengthUm: number;
  method: GittMethod;
  fitSkipSec: number;
  fitEndPct: number;
  twoPointSkipFirst: boolean;
  minR2: number;
  minPulseRatio: number;
  minRestRatio: number;
  minPulseSec: number;
  maxPulseSec: number;
  minPulsesPerSegment: number;
}

export interface GittSegmentInfo {
  id: string;
  index: number;
  direction: GittDirection;
  label: string;
  cycleSpan: [number, number] | null;
  stepSpan: [number, number];
  pulseSteps: number[];
  pulseCount: number;
  pairedCount: number;
  nominalPulseSec: number;
  nominalRestSec: number;
  meanCurrentMa: number;
  totalCapacityMah: number;
  totalSpecificCapacity: number | null;
  voltageRange: [number, number] | null;
  complete: boolean;
  warnings: string[];
}

export interface GittPulse {
  step: number;
  cycle: number | null;
  direction: GittDirection;
  pulseIndex: number;
  tauSec: number;
  preRestSec: number | null;
  postRestSec: number | null;
  sampleDtSec: number | null;
  currentMa: number;
  capacityMah: number;
  cumCapacityMah: number;
  cumSpecificCapacity: number | null;
  socPct: number;
  e0V: number | null;
  eStartV: number | null;
  eEndV: number | null;
  ePostStartV: number | null;
  eOcvV: number | null;
  dEsMv: number | null;
  dEtMv: number | null;
  dEtFitMv: number | null;
  dEtTwoPointMv: number | null;
  slopeVPerSqrtS: number | null;
  interceptV: number | null;
  fitWindowSec: [number, number];
  r2: number | null;
  irOnMv: number | null;
  irOffMv: number | null;
  rIrOhm: number | null;
  rIrOnOhm: number | null;
  rIrOffOhm: number | null;
  overpotentialMv: number | null;
  tailDriftMvH: number | null;
  dLi: number | null;
  log10D: number | null;
  dLiTwoPoint: number | null;
  valid: boolean;
  issues: string[];
  issueTexts: string[];
  firstRecord: number;
  lastRecord: number;
}

export interface GittSegmentSummary {
  totalPulses: number;
  validPulses: number;
  excludedPulses: number;
  medianD: number | null;
  geoMeanD: number | null;
  minD: number | null;
  maxD: number | null;
  medianR2: number | null;
  medianRIrOhm: number | null;
  medianOverpotentialMv: number | null;
  totalCapacityMah: number;
  totalSpecificCapacity: number | null;
}

export interface GittFittedSegment {
  id: string;
  index: number;
  direction: GittDirection;
  label: string;
  cycleSpan: [number, number] | null;
  stepSpan: [number, number];
  nominalPulseSec: number;
  nominalRestSec: number;
  meanCurrentMa: number;
  warnings: string[];
  summary: GittSegmentSummary;
  pulses: GittPulse[];
}

export interface GittFitResult {
  fitId?: string;
  algorithm: string;
  sha256: string;
  protocolStyle: string;
  protocolLabel: string;
  massMg: number | null;
  massSource: string;
  lCharCm: number;
  lCharUm: number;
  lCharFormula: string;
  saved: boolean;
  canSave: boolean;
  settings: GittSettings;
  segments: GittFittedSegment[];
}

export interface GittSavedRecord {
  params: {
    settings?: Partial<GittSettings>;
    segments?: string[] | null;
    massOverrideMg?: number | null;
  };
  result: GittFitResult | null;
  staleReason?: string | null;
  updatedAt: string | null;
  cellId: number;
}

export interface GittDetectResult {
  algorithm: string;
  sha256: string;
  massMg: number | null;
  canSave: boolean;
  saved: GittSavedRecord | null;
  presets: Record<string, GittMaterialPreset>;
  defaults: GittSettings;
  detected: boolean;
  protocolStyle: string;
  protocolLabel: string;
  preConditioningCycles: number;
  preConditioningCycleNumbers?: number[];
  preConditioningCcSteps: number;
  firstPulseStep?: number | null;
  firstPulseCycle?: number | null;
  pulseQuality?: "normal" | "abnormal" | null;
  pulseWarnings?: string[];
  segmentCount: number;
  chargeSegments: number;
  dischargeSegments: number;
  segments: GittSegmentInfo[];
}

export interface GittPulseDetail {
  metrics: GittPulse;
  waveform: {
    preRest: [number, number][];
    pulse: [number, number][];
    postRest: [number, number][];
  };
  sqrtPlot: {
    measured: [number, number][];
    fitLine: [number, number][];
    fitRangeSqrtS: [number, number];
  };
}

export const DEFAULT_DIAMETER_MM = 13;
export const DEFAULT_AREA_CM2 = Math.PI * (DEFAULT_DIAMETER_MM / 20) ** 2;

export const DEFAULT_GITT_PRESETS: Record<string, GittMaterialPreset> = {
  ncm90: { label: "高镍 NCM90+ / N91", molarMass: 97.6, molarVolume: 20.5, density: 4.76 },
  ncm811: { label: "NCM811", molarMass: 97.28, molarVolume: 20.4, density: 4.77 },
  ncm622: { label: "NCM622", molarMass: 96.93, molarVolume: 20.4, density: 4.75 },
  lco: { label: "LiCoO2 (LCO)", molarMass: 97.87, molarVolume: 19.38, density: 5.05 },
  lfp: { label: "LiFePO4 (LFP)", molarMass: 157.76, molarVolume: 43.82, density: 3.6 },
};

export const DEFAULT_GITT_SETTINGS: GittSettings = {
  geometryMode: "area",
  materialPreset: "ncm90",
  molarMass: 97.6,
  molarVolume: 20.5,
  diameterMm: DEFAULT_DIAMETER_MM,
  areaCm2: DEFAULT_AREA_CM2,
  particleRadiusUm: 5.0,
  diffusionLengthUm: 10.0,
  method: "sqrt_fit",
  fitSkipSec: 10.0,
  fitEndPct: 100.0,
  twoPointSkipFirst: false,
  minR2: 0.9,
  minPulseRatio: 0.8,
  minRestRatio: 0.5,
  minPulseSec: 5.0,
  maxPulseSec: 3600.0,
  minPulsesPerSegment: 3,
};

export function areaFromDiameterMm(diameterMm: number): number {
  return Math.PI * (diameterMm / 20) ** 2;
}

export function estimateLCharUm(settings: GittSettings, massMg: number | null): number | null {
  if (settings.geometryMode === "sphere") return settings.particleRadiusUm / 3;
  if (settings.geometryMode === "length") return settings.diffusionLengthUm;
  if (massMg == null || !Number.isFinite(massMg) || massMg <= 0) return null;
  if (!(settings.molarMass > 0 && settings.molarVolume > 0 && settings.areaCm2 > 0)) return null;
  const lCm = ((massMg / 1000) * settings.molarVolume) / (settings.molarMass * settings.areaCm2);
  return lCm * 1e4;
}

export interface GittCycleGroup {
  key: string;
  cycle: number | null;
  label: string;
  note: string;
  charge: GittSegmentInfo[];
  discharge: GittSegmentInfo[];
  segments: GittSegmentInfo[];
  pairedComplete: boolean;
  paired: boolean;
}

export function groupGittSegments(segments: GittSegmentInfo[]): GittCycleGroup[] {
  const byKey = new Map<string, GittSegmentInfo[]>();
  const order: string[] = [];
  for (const seg of segments) {
    const cyc = seg.cycleSpan?.[0] ?? null;
    const key = cyc != null ? `cycle-${cyc}` : `seg-${seg.index}`;
    if (!byKey.has(key)) {
      byKey.set(key, []);
      order.push(key);
    }
    byKey.get(key)!.push(seg);
  }
  return order.map((key) => {
    const segs = byKey.get(key)!;
    const cyc = segs[0].cycleSpan?.[0] ?? null;
    const charge = segs.filter((s) => s.direction === "charge");
    const discharge = segs.filter((s) => s.direction === "discharge");
    const paired = charge.length > 0 && discharge.length > 0;
    const pairedComplete = charge.some((s) => s.complete) && discharge.some((s) => s.complete);
    let note = "";
    if (pairedComplete) {
      note = "完整充放";
    } else if (paired) {
      note = "充放·部分未完";
    } else if (charge.length > 0) {
      note = charge.every((s) => s.complete) ? "仅充电" : "仅充电·未完";
    } else {
      note = discharge.every((s) => s.complete) ? "仅放电" : "仅放电·未完";
    }
    return {
      key,
      cycle: cyc,
      label: cyc != null ? `第 ${cyc} 圈` : `第 ${segs[0].index} 组`,
      note,
      charge,
      discharge,
      segments: segs,
      pairedComplete,
      paired,
    };
  });
}

export function firstCompleteCycleSelection(segments: GittSegmentInfo[]): string[] {
  const groups = groupGittSegments(segments);
  const fullPair = groups.find((g) => g.pairedComplete);
  if (fullPair) {
    const chg = fullPair.charge.find((s) => s.complete) ?? fullPair.charge[0];
    const dis = fullPair.discharge.find((s) => s.complete) ?? fullPair.discharge[0];
    return [chg.id, dis.id];
  }
  const anyPair = groups.find((g) => g.paired);
  if (anyPair) {
    return [anyPair.charge[0].id, anyPair.discharge[0].id];
  }
  const firstComplete = segments.find((s) => s.complete);
  if (firstComplete) return [firstComplete.id];
  return segments.length ? [segments[0].id] : [];
}

export function defaultSegmentSelection(detect: GittDetectResult): string[] {
  const savedSegs = detect.saved?.params?.segments;
  if (savedSegs && savedSegs.length) {
    const validIds = new Set(detect.segments.map((s) => s.id));
    const kept = savedSegs.filter((id) => validIds.has(id));
    if (kept.length) return kept;
  }
  return firstCompleteCycleSelection(detect.segments);
}

export function autoScaleExponent(values: number[]): number {
  const positives = values.filter((v) => Number.isFinite(v) && v > 0);
  if (!positives.length) return -12;
  const maxVal = Math.max(...positives);
  // Pick power of 10 so maxVal / 10^exp sits cleanly in [1, 10)
  return Math.floor(Math.log10(maxVal));
}

export function formatPower10(exp: number): string {
  return `10${toSuperscript(exp)}`;
}

export function cycleSegmentLabel(seg: { index: number; direction: GittDirection; cycleSpan: [number, number] | null }): string {
  const dir = seg.direction === "charge" ? "充电" : "放电";
  return seg.cycleSpan ? `第 ${seg.cycleSpan[0]} 圈 · ${dir}` : `${dir} #${seg.index}`;
}

const SUPERSCRIPTS: Record<string, string> = {
  "-": "⁻",
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
};

function toSuperscript(exp: number): string {
  return String(exp)
    .split("")
    .map((ch) => SUPERSCRIPTS[ch] ?? ch)
    .join("");
}

export function formatSci(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (value === 0) return "0";
  const exp = Math.floor(Math.log10(Math.abs(value)));
  if (Math.abs(exp) < 3) return value.toPrecision(digits + 1);
  const mantissa = value / 10 ** exp;
  return `${mantissa.toFixed(digits)}×10${toSuperscript(exp)}`;
}

export function formatLogTick(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "";
  const exp = Math.log10(value);
  const rounded = Math.round(exp);
  if (Math.abs(exp - rounded) < 1e-4) {
    return `10${toSuperscript(rounded)}`;
  }
  return value.toExponential(0);
}

export function formatNum(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toFixed(digits);
}

export async function detectCexGitt(docId: string, settings?: Partial<GittSettings>): Promise<GittDetectResult> {
  return cexCommand<GittDetectResult>("gitt_detect", {
    id: docId,
    ...(settings ? { settings } : {}),
  });
}

export async function fitCexGitt(
  docId: string,
  settings: GittSettings,
  segments: string[] | undefined,
  massOverrideMg?: number | null,
  save = true,
): Promise<GittFitResult> {
  return cexCommand<GittFitResult>("gitt_fit", {
    id: docId,
    settings,
    ...(segments && segments.length ? { segments } : {}),
    ...(massOverrideMg != null ? { massOverrideMg } : {}),
    save,
  });
}

export async function fetchGittPulseDetail(
  docId: string,
  step: number,
  settings: GittSettings,
  massOverrideMg?: number | null,
): Promise<GittPulseDetail> {
  return cexCommand<GittPulseDetail>("gitt_pulse", {
    id: docId,
    step,
    settings,
    ...(massOverrideMg != null ? { massOverrideMg } : {}),
  });
}

export interface GittSourceRun {
  doc: CexDocument;
  result: GittFitResult;
}
