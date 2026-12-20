import type { FolderChanges, FolderScanTask, FolderWatchState, TrackedFolder } from "../features/echem/folderWatch";
import type {
  CexOverviewSummary,
  CvOverviewSummary,
  EisOverviewSummary,
  OverviewBatchItem,
  OverviewCacheSource,
  OverviewChangeKind,
  OverviewKind,
  OverviewOptions,
  OverviewTerminalStatus,
  RateStage,
} from "../features/echem/overview/model";
import type { EngineResponse } from "../types/engine";

interface DemoFile {
  id: number;
  key: string;
  kind: OverviewKind;
  change: keyof FolderChanges;
  changeKind: OverviewChangeKind;
  introduced: number;
  size: number;
  mtimeNs: number;
  firstSeenAt: string | null;
  startTime: string;
  digest: string;
  cacheHint: OverviewCacheSource;
  programType?: "cycling" | "rate_test" | "gitt" | "standalone_activation" | "special_activation" | "unknown";
  terminalStatus?: OverviewTerminalStatus;
  hasNoDischarge?: boolean;
}

const DAY_MS = 86_400_000;
const NOW_MS = Date.now();
const isoDaysAgo = (days: number) => new Date(NOW_MS - days * DAY_MS).toISOString();
const nsDaysAgo = (days: number) => Math.floor((NOW_MS - days * DAY_MS) * 1e6);
const localDateTimeDaysAgo = (days: number) => {
  const d = new Date(NOW_MS - days * DAY_MS);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 09:00:00`;
};

const PROGRAM_LABELS: Record<NonNullable<DemoFile["programType"]>, string> = {
  cycling: "常规循环",
  rate_test: "倍率测试",
  gitt: "GITT",
  standalone_activation: "纯活化",
  special_activation: "专项激活",
  unknown: "未知",
};

const key = "xrd-mock-ec-watch";
const demo: DemoFile[] = [
  { id: 1, key: "循环/A01.cex", kind: "cex", change: "updated", changeKind: "updated", introduced: 1, size: 428000, mtimeNs: nsDaysAgo(0.2), firstSeenAt: isoDaysAgo(10), startTime: localDateTimeDaysAgo(14), digest: "demo-cex-a01", cacheHint: "memory", programType: "cycling", terminalStatus: "completed" },
  { id: 2, key: "循环/A02_无活化.cex", kind: "cex", change: "updated", changeKind: "seen", introduced: 1, size: 312000, mtimeNs: nsDaysAgo(2), firstSeenAt: isoDaysAgo(2), startTime: localDateTimeDaysAgo(5), digest: "demo-cex-a02", cacheHint: "disk", programType: "cycling", terminalStatus: "user_stopped" },
  { id: 3, key: "循环/A03_缺质量.cex", kind: "cex", change: "updated", changeKind: "new", introduced: 1, size: 288000, mtimeNs: nsDaysAgo(0.1), firstSeenAt: isoDaysAgo(0.1), startTime: localDateTimeDaysAgo(1), digest: "demo-cex-a03", cacheHint: "none", programType: "rate_test", terminalStatus: "protected_or_abnormal" },
  { id: 4, key: "循环/A04_损坏.cex", kind: "cex", change: "updated", changeKind: "seen", introduced: 1, size: 1024, mtimeNs: nsDaysAgo(12), firstSeenAt: null, startTime: "", digest: "demo-cex-a04", cacheHint: "none", programType: "unknown", terminalStatus: "unknown" },
  { id: 9, key: "循环/A05_GITT脉冲.cex", kind: "cex", change: "new", changeKind: "new", introduced: 1, size: 196000, mtimeNs: nsDaysAgo(1), firstSeenAt: isoDaysAgo(0.3), startTime: localDateTimeDaysAgo(3), digest: "demo-cex-a05", cacheHint: "disk", programType: "gitt", terminalStatus: "completed" },
  { id: 10, key: "循环/A06_纯活化.cex", kind: "cex", change: "new", changeKind: "new", introduced: 1, size: 142000, mtimeNs: nsDaysAgo(4), firstSeenAt: isoDaysAgo(4), startTime: localDateTimeDaysAgo(6), digest: "demo-cex-a06", cacheHint: "memory", programType: "standalone_activation", terminalStatus: "completed" },
  { id: 11, key: "循环/A07_专项激活无放电.cex", kind: "cex", change: "updated", changeKind: "updated", introduced: 1, size: 96000, mtimeNs: nsDaysAgo(15), firstSeenAt: isoDaysAgo(15), startTime: localDateTimeDaysAgo(20), digest: "demo-cex-a07", cacheHint: "none", programType: "special_activation", terminalStatus: "no_discharge", hasNoDischarge: true },
  { id: 12, key: "循环/A08_旧倍率.cex", kind: "cex", change: "updated", changeKind: "seen", introduced: 1, size: 520000, mtimeNs: nsDaysAgo(42), firstSeenAt: null, startTime: localDateTimeDaysAgo(45), digest: "demo-cex-a08", cacheHint: "none", programType: "rate_test", terminalStatus: "completed" },
  { id: 5, key: "伏安/CV01.txt", kind: "CV", change: "new", changeKind: "new", introduced: 1, size: 18400, mtimeNs: nsDaysAgo(0.5), firstSeenAt: isoDaysAgo(0.5), startTime: localDateTimeDaysAgo(0.5), digest: "demo-cv-01", cacheHint: "memory" },
  { id: 6, key: "伏安/CV02.txt", kind: "CV", change: "new", changeKind: "updated", introduced: 1, size: 21500, mtimeNs: nsDaysAgo(5), firstSeenAt: isoDaysAgo(5), startTime: localDateTimeDaysAgo(5), digest: "demo-cv-02", cacheHint: "disk" },
  { id: 7, key: "阻抗/B02.txt", kind: "EIS", change: "new", changeKind: "new", introduced: 2, size: 9600, mtimeNs: nsDaysAgo(1), firstSeenAt: isoDaysAgo(1), startTime: localDateTimeDaysAgo(1), digest: "demo-eis-b02", cacheHint: "memory" },
  { id: 8, key: "阻抗/B03_无拟合.txt", kind: "EIS", change: "new", changeKind: "seen", introduced: 1, size: 8400, mtimeNs: nsDaysAgo(25), firstSeenAt: null, startTime: localDateTimeDaysAgo(25), digest: "demo-eis-b03", cacheHint: "none" },
];
const branches: string[] = ["循环", "伏安", "阻抗"];

interface MockCopyRecord {
  sourcePath: string;
  targetPath: string;
  copiedAt: string;
}
interface MockRoot {
  root: TrackedFolder;
  seen: string[];
  copies?: MockCopyRecord[];
}

function restore(): MockRoot[] {
  try { return JSON.parse(localStorage.getItem(key) ?? "[]") as MockRoot[]; }
  catch { return []; }
}

const roots = restore();
let active: MockRoot | undefined = roots[roots.length - 1];
let task: FolderScanTask | null = null;
let started = 0;

function store() {
  try { localStorage.setItem(key, JSON.stringify(roots)); }
  catch { /* Preview still works if storage is unavailable. */ }
}

function changes(scope: string): FolderChanges {
  const counts: FolderChanges = { new: 0, updated: 0 };
  if (!active || active.root.version < 2) return counts;
  demo.forEach((file) => {
    if (!active?.seen.includes(file.key) && (!scope || file.key === scope || file.key.startsWith(`${scope}/`))) {
      counts[file.change] += 1;
    }
  });
  return counts;
}

function state(): FolderWatchState {
  return { root: active ? { ...active.root, changes: changes("") } : null, task: task && { ...task } };
}

function start() {
  if (task?.status === "running") return;
  started = Date.now();
  const scan: FolderScanTask = { id: String(started), status: "running", checked: 0, bytesRead: 0, elapsedMs: 0 };
  task = scan;
  setTimeout(() => {
    if (!active || task !== scan || scan.status !== "running") return;
    scan.status = "complete";
    scan.checked = demo.length;
    scan.bytesRead = 4096 * demo.length;
    scan.elapsedMs = Date.now() - started;
    active.root.version += 1;
    active.root.scannedAt = new Date().toISOString();
    store();
  }, 450);
}

function listing(scope: string) {
  if (!active) return { entries: [] };
  const { path, version, seenRevision } = active.root;
  const copies = active.copies ?? [];
  const norm = (value: string) => value.replace(/\\/g, "/").toLowerCase();
  const entries = scope
    ? demo.filter((file) => {
        const parent = file.key.includes("/") ? file.key.slice(0, file.key.lastIndexOf("/")) : "";
        return parent === scope && file.introduced <= Math.max(1, version);
      })
    : branches.map((branch) => ({ key: branch, kind: "folder" as const }));
  return {
    version,
    seenRevision,
    entries: entries.map((entry) => {
      const fullPath = `${path}\\${entry.key.replace(/\//g, "\\")}`;
      const fullNorm = norm(fullPath);
      const fromRec = copies.find((item) => norm(item.targetPath) === fullNorm);
      const toRecs = copies.filter((item) => norm(item.sourcePath) === fullNorm);
      const folderPrefix = `${fullNorm}/`;
      const copiedInCount = entry.kind === "folder"
        ? copies.filter((item) => norm(item.targetPath).startsWith(folderPrefix)).length
        : 0;
      return {
        ...entry,
        path: fullPath,
        name: entry.key.split("/").pop(),
        changes: changes(entry.key),
        ...(fromRec ? {
          copiedFrom: {
            sourcePath: fromRec.sourcePath,
            sourceName: fromRec.sourcePath.split(/[\\/]/).pop() ?? fromRec.sourcePath,
            copiedAt: fromRec.copiedAt,
          },
        } : {}),
        ...(toRecs.length ? {
          copiedTo: {
            count: toRecs.length,
            lastTarget: toRecs[toRecs.length - 1].targetPath,
            targets: toRecs.map((item) => item.targetPath),
            copiedAt: toRecs[toRecs.length - 1].copiedAt,
          },
        } : {}),
        ...(copiedInCount > 0 ? { copiedInCount } : {}),
      };
    }),
  };
}

function buildMockOverviewItem(file: DemoFile, rootPath: string, opts: Partial<OverviewOptions>): OverviewBatchItem {
  const fullPath = `${rootPath}\\${file.key.replace(/\//g, "\\")}`;
  const folderPath = file.key.includes("/") ? file.key.slice(0, file.key.lastIndexOf("/")) : "";
  const fileName = file.key.split("/").pop() ?? file.key;
  const meta = {
    fileId: file.id,
    path: fullPath,
    relativePath: file.key,
    folderPath,
    fileName,
    kind: file.kind,
    digest: file.digest,
    size: file.size,
    mtimeNs: file.mtimeNs,
    changeKind: file.changeKind,
    firstSeenAt: file.firstSeenAt,
    cacheSource: file.cacheHint,
    cached: file.cacheHint !== "none",
    terminalStatus: file.terminalStatus,
    hasNoDischarge: file.hasNoDischarge,
  };
  const ref1c = typeof opts.ref1cMaG === "number" && opts.ref1cMaG > 0 ? opts.ref1cMaG : null;
  const excludeLast = Boolean(opts.excludeLastCycle);

  if (file.id === 4) {
    return {
      ...meta,
      status: "error",
      stale: false,
      error: "蓝电组件无法打开此 CEX，文件可能损坏或格式不受当前版本支持",
    };
  }
  if (file.kind === "cex") {
    const isNoDischarge = Boolean(file.hasNoDischarge);
    const totalCycles = isNoDischarge ? 1 : file.id === 1 ? 100 : file.id === 2 ? 80 : file.id === 10 ? 3 : 60;
    const massMg = file.id === 3 ? null : 2;
    const toSq = (q: number | null) => massMg && q != null ? q * 1000 / massMg : null;
    const cycles = Array.from({ length: totalCycles }, (_, i) => {
      const currentMa = file.id === 1 ? (i < 3 ? 0.04 : 0.4)
        : file.id === 2 ? 0.2 : i < 1 ? 0.04 : i < 11 ? 0.2 : i < 21 ? 0.4 : 0.2;
      const qDischarge = isNoDischarge ? 0 : 0.36 - (file.id % 5) * 0.005 - i * 0.00055;
      const ce = isNoDischarge ? 0 : i === 0 ? 89 : 99.5 - i * 0.003;
      const qCharge = isNoDischarge ? 0.12 : qDischarge * 100 / ce;
      return { cycle: i + 1, currentMa, specificCurrentMaG: toSq(currentMa), ce, qCharge, qDischarge,
        sqCharge: toSq(qCharge), sqDischarge: toSq(qDischarge), v50: 3.8 - i * 0.001 };
    });
    const limit = opts.activationLimitMaG;
    const above = limit && massMg ? cycles.find((c) => c.specificCurrentMaG! > limit * 1.02) : null;
    const autoBaseCycle = isNoDischarge ? 1 : limit && massMg ? above?.cycle ?? 1 : file.id === 1 ? 4 : file.id === 2 ? 1 : 2;
    const manual = opts.baseCycleOverrides?.[file.key] ?? opts.baseCycle;
    const baseCycle = manual ?? autoBaseCycle;
    if (!Number.isInteger(baseCycle) || baseCycle < 1 || baseCycle > totalCycles) {
      return { ...meta, status: "error", stale: false, error: `循环起始圈超出范围（共 ${totalCycles} 圈）` };
    }
    const cutoffCycle = opts.cutoffCycle ?? null;
    const available = Math.max(1, totalCycles - Number(excludeLast));
    const endCycle = isNoDischarge ? null : cutoffCycle && cutoffCycle >= baseCycle ? Math.min(cutoffCycle, available) : available;
    const cutoffNote = !cutoffCycle || isNoDischarge ? null : cutoffCycle < baseCycle
      ? `截止第 ${cutoffCycle} 圈早于循环起始圈 C${baseCycle}，按实际末圈计算`
      : cutoffCycle > available ? `不足 ${cutoffCycle} 圈（实测 ${available} 圈）` : null;
    const warnings = massMg ? [] : ["活性物质质量缺失，已保留绝对容量 (mAh)"];
    if (file.terminalStatus === "protected_or_abnormal") warnings.push("检测到异常保护终止事件");
    if (file.programType === "gitt") warnings.push("GITT 脉冲数据已识别，请进入详情页查看扩散系数");
    if (cutoffNote) warnings.push(cutoffNote);
    const first = cycles[0];
    const base = cycles[baseCycle - 1];
    const end = endCycle ? cycles[endCycle - 1] : null;
    const formal = endCycle ? cycles.slice(baseCycle - 1, endCycle) : [];
    const activationCycles = cycles.slice(0, baseCycle - 1);
    const activationCount = activationCycles.length;
    const mean = (items: typeof cycles, key: "ce" | "qDischarge") => items.length
      ? items.reduce((sum, c) => sum + c[key], 0) / items.length : null;
    const rateStages: RateStage[] = [];
    for (let start = 0; start < (endCycle ?? 0);) {
      const { currentMa, specificCurrentMaG } = cycles[start];
      let stop = start + 1;
      while (stop < (endCycle ?? 0) && cycles[stop].currentMa === currentMa) stop++;
      const cRate = ref1c && specificCurrentMaG ? specificCurrentMaG / ref1c : null;
      const key = cRate ? `${Number(cRate.toFixed(2))}C` : specificCurrentMaG ? `${specificCurrentMaG} mA/g` : `${currentMa} mA`;
      const visit = 1 + rateStages.filter((stage) => stage.currentMa === currentMa).length;
      const items = cycles.slice(start, stop);
      const meanDischargeQ = mean(items, "qDischarge")!;
      const std = Math.sqrt(items.reduce((sum, c) => sum + (c.qDischarge - meanDischargeQ) ** 2, 0) / items.length);
      rateStages.push({ stageIndex: rateStages.length + 1, rateKey: `${key}#${visit}`,
        label: visit === 1 ? key : `${key} (回访${visit})`, currentMa, specificCurrentMaG, cRate,
        startCycle: start + 1, endCycle: stop, cycleCount: stop - start,
        meanDischargeSq: toSq(meanDischargeQ), meanDischargeQ, stdDischargeSq: toSq(std) });
      start = stop;
    }
    const programType = file.programType ?? "cycling";
    const summary: CexOverviewSummary = {
      channel: `00${(file.id % 3) + 1}_${(file.id % 4) + 1}`, barcode: `NCM-A${String(file.id).padStart(2, "0")}`, batch: "B2026-12",
      startTime: file.startTime, endTime: localDateTimeDaysAgo(0),
      massMg, totalCycles, excludeLastCycle: excludeLast, lastCycleExcluded: excludeLast,
      lastCycleMayBeRunning: endCycle === totalCycles && !isNoDischarge, cutoffCycle, cutoffNote,
      cutoffReached: cutoffCycle == null ? null : !cutoffNote,
      baseCycle: isNoDischarge ? null : baseCycle, autoBaseCycle: isNoDischarge ? null : autoBaseCycle, isBaseAuto: manual == null,
      baseReason: isNoDischarge ? "未检测到有效放电工步"
        : manual != null ? `手动指定第 ${baseCycle} 圈`
        : limit && massMg && !above ? "全部有效圈均未超过活化上限，保留第 1 圈"
        : `${limit && !massMg ? "缺少活性物质质量，已回退至自适应识别，" : ""}正式循环从第 ${baseCycle} 圈开始`,
      endCycle, firstQCharge: first.qCharge, firstQDischarge: isNoDischarge ? null : first.qDischarge,
      firstSqCharge: first.sqCharge, firstSqDischarge: isNoDischarge ? null : first.sqDischarge, ice: isNoDischarge ? null : first.ce, firstV50: isNoDischarge ? null : first.v50,
      activationCount, activationRange: !activationCount ? null : activationCount === 1 ? "1" : `1-${activationCount}`,
      activationLastDischargeSq: activationCycles[activationCount - 1]?.sqDischarge ?? null,
      activationLastDischargeQ: activationCycles[activationCount - 1]?.qDischarge ?? null,
      activationAvgDischargeSq: toSq(mean(activationCycles, "qDischarge")),
      activationAvgDischargeQ: mean(activationCycles, "qDischarge"), activationAvgCe: mean(activationCycles, "ce"),
      activationCycles,
      programType,
      programTypeLabel: PROGRAM_LABELS[programType],
      baseSqDischarge: isNoDischarge ? null : base.sqDischarge, baseQDischarge: isNoDischarge ? null : base.qDischarge,
      endSqDischarge: end?.sqDischarge ?? null, endQDischarge: end?.qDischarge ?? null,
      retention: formal.length && end && base.qDischarge > 0 ? end.qDischarge / base.qDischarge * 100 : null,
      meanEfficiency: mean(formal, "ce"), ceCount: formal.length,
      baseV50: isNoDischarge ? null : base.v50, lastV50: end?.v50 ?? null, voltageDecayMv: formal.length && end ? (base.v50 - end.v50) * 1000 : null,
      baseMeanDischargeVoltage: isNoDischarge ? null : base.v50 - 0.03, lastMeanDischargeVoltage: end ? end.v50 - 0.03 : null,
      rateStages, mixedCycles: [], warnings,
    };
    return { ...meta, status: "ok", stale: false, summary };
  }
  if (file.kind === "CV") {
    const isSecond = file.id === 6;
    const summary: CvOverviewSummary = {
      pointCount: isSecond ? 600 : 400,
      potentialMinV: 2.8,
      potentialMaxV: isSecond ? 4.4 : 4.3,
      scanRateVs: isSecond ? 0.05 : 0.01,
      measuredSegments: isSecond ? 4 : 2,
      plannedSegments: isSecond ? 4 : 2,
      maxCurrentMa: isSecond ? 2.45 : 1.18,
      maxCurrentPotentialV: isSecond ? 3.92 : 3.84,
      minCurrentMa: isSecond ? -2.12 : -0.96,
      minCurrentPotentialV: isSecond ? 3.55 : 3.61,
      segmentExtrema: [
        { segment: 1, direction: 1, start: 0, end: 200, maxCurrentMa: isSecond ? 2.45 : 1.18, maxCurrentPotentialV: isSecond ? 3.92 : 3.84, minCurrentMa: -0.08, minCurrentPotentialV: 2.82 },
        { segment: 2, direction: -1, start: 200, end: 400, maxCurrentMa: 0.12, maxCurrentPotentialV: 4.28, minCurrentMa: isSecond ? -2.12 : -0.96, minCurrentPotentialV: isSecond ? 3.55 : 3.61 },
      ],
      instrument: "CHI760E",
      rawDate: file.startTime,
      warnings: isSecond ? ["跳过 1 行无效记录"] : [],
    };
    return { ...meta, status: "ok", stale: false, summary };
  }
  const hasFit = file.id === 7;
  const summary: EisOverviewSummary = {
    pointCount: hasFit ? 54 : 48,
    freqMinHz: 0.01,
    freqMaxHz: 100000,
    highFreqZRealOhm: hasFit ? 3.12 : 4.85,
    lowFreqZMagOhm: hasFit ? 148.5 : 226.4,
    maxNegZImagOhm: hasFit ? 38.2 : 64.7,
    maxNegZImagFreqHz: hasFit ? 125.0 : 48.0,
    phaseMinDeg: -58.4,
    phaseMaxDeg: hasFit ? -4.2 : 3.6,
    zMagMinOhm: hasFit ? 3.2 : 4.9,
    zMagMaxOhm: hasFit ? 148.5 : 226.4,
    instrument: "CHI660E",
    rawDate: file.startTime,
    warnings: hasFit ? [] : ["实部为负 0 点，虚部为正 1 点。原始点完整保留，常见预设可能无法描述这些点。"],
    fitModel: hasFit ? "cpe" : null,
    fitCircuit: hasFit ? "Rₛ + (R₁ ∥ CPE₁)" : null,
    fitSource: hasFit ? "archive" : null,
    fitRsOhm: hasFit ? 3.08 : null,
    fitR1Ohm: hasFit ? 42.6 : null,
    fitR2Ohm: null,
    fitRelRmse: hasFit ? 2.15 : null,
    fitAmbiguous: false,
    fitWarnings: [],
  };
  return { ...meta, status: "ok", stale: false, summary };
}

function buildMockChiDoc(file: DemoFile, path: string) {
  const stem = file.key.split("/").pop()?.replace(/\.[^.]+$/, "") ?? file.key;
  const filename = file.key.split("/").pop() ?? file.key;
  if (file.kind === "CV") {
    const scale = file.id === 6 ? 1.8 : 1.0;
    const pts: [number, number][] = [];
    for (let i = 0; i <= 100; i++) {
      const v = 2.8 + (i / 100) * 1.5;
      const peak = 0.0012 * scale * Math.exp(-0.5 * ((v - (file.id === 6 ? 3.92 : 3.84)) / 0.14) ** 2);
      pts.push([v, 0.0001 + peak]);
    }
    for (let i = 0; i <= 100; i++) {
      const v = 4.3 - (i / 100) * 1.5;
      const peak = -0.001 * scale * Math.exp(-0.5 * ((v - (file.id === 6 ? 3.55 : 3.61)) / 0.16) ** 2);
      pts.push([v, -0.0001 + peak]);
    }
    return {
      id: `mock-chi-${file.id}`,
      kind: "CV",
      name: stem,
      filename,
      path,
      chiId: null,
      sampleId: null,
      sampleName: null,
      projectName: null,
      archivedCount: 0,
      pointCount: pts.length,
      metadata: { date: "Dec. 19, 2026", instrument: "CHI760E", scanRate: file.id === 6 ? 0.05 : 0.01 },
      sha256: file.digest,
      points: pts,
      segments: [{ start: 0, end: 101, direction: 1 }, { start: 101, end: pts.length, direction: -1 }],
      warnings: file.id === 6 ? ["跳过 1 行无效记录"] : [],
      models: { cpe: "Rₛ + (R₁ ∥ CPE₁)", cpe2: "Rₛ + (R₁ ∥ CPE₁) + (R₂ ∥ CPE₂)", warburg: "Rₛ + (CPE₁ ∥ (R₁ + W))" },
    };
  }
  const rs = file.id === 7 ? 3.1 : 4.8;
  const r1 = file.id === 7 ? 42.0 : 68.0;
  const pts: [number, number, number, number, number][] = [];
  for (let i = 0; i < 40; i++) {
    const f = 10 ** (5 - (i / 39) * 7);
    const omega = 2 * Math.PI * f;
    const tau = 0.002;
    const denom = 1 + (omega * tau) ** 2;
    const zr = rs + r1 / denom;
    const zi = -(r1 * omega * tau) / denom - (f < 1 ? 8 / Math.sqrt(f) : 0);
    pts.push([f, zr, zi, Math.hypot(zr, zi), (Math.atan2(zi, zr) * 180) / Math.PI]);
  }
  return {
    id: `mock-chi-${file.id}`,
    kind: "EIS",
    name: stem,
    filename,
    path,
    chiId: null,
    sampleId: null,
    sampleName: null,
    projectName: null,
    archivedCount: 0,
    pointCount: pts.length,
    metadata: { date: "Dec. 19, 2026", instrument: "CHI660E", amplitude: 0.005 },
    sha256: file.digest,
    points: pts,
    segments: [],
    warnings: [],
    fit: null,
    models: { cpe: "Rₛ + (R₁ ∥ CPE₁)", cpe2: "Rₛ + (R₁ ∥ CPE₁) + (R₂ ∥ CPE₂)", warburg: "Rₛ + (CPE₁ ∥ (R₁ + W))" },
  };
}

function ok(data: unknown): EngineResponse<unknown> { return { ok: true, data }; }
function fail(error: string): EngineResponse<unknown> { return { ok: false, error, detail: "" }; }

/** A small synthetic tree for the browser preview. Desktop always uses the Python engine. */
export function mockEcFolder(cmd: string, payload: Record<string, unknown>): EngineResponse<unknown> | undefined {
  switch (cmd) {
    case "ec.watch_state": return ok(state());
    case "ec.watch_select": {
      const path = String(payload.path ?? "");
      if (!path || /^[a-z]:[\\/]?$/i.test(path)) return fail("请选择存放电化学数据的子文件夹");
      const index = roots.findIndex((entry) => entry.root.path.toLowerCase() === path.toLowerCase());
      const next = index >= 0 ? roots.splice(index, 1)[0] : {
        root: { id: Math.max(0, ...roots.map((entry) => entry.root.id)) + 1, path, version: 0,
          seenRevision: 0, issueCount: 0, issues: [], scannedAt: null, removed: 0, changes: { new: 0, updated: 0 } },
        seen: [],
      };
      if (active !== next) task = null;
      active = next;
      roots.push(active);
      store();
      start();
      return ok(state());
    }
    case "ec.watch_start":
      if (active?.root.id !== payload.rootId) return fail("跟踪文件夹已切换，请重新选择");
      start();
      return ok(state().task);
    case "ec.watch_cancel":
    case "ec.watch_status":
      if (!task || task.id !== payload.taskId) {
        return ok({ id: payload.taskId, status: "superseded", elapsedMs: 0, checked: 0, bytesRead: 0 });
      }
      if (task.status === "running") {
        task.elapsedMs = Date.now() - started;
        if (cmd === "ec.watch_cancel") task.status = "cancelled";
      }
      return ok({ ...task });
    case "ec.watch_listing":
      if (!active || active.root.id !== payload.rootId) return fail("跟踪文件夹不存在");
      return ok(listing(String(payload.key ?? "")));
    case "ec.watch_seen": {
      if (!active || active.root.id !== payload.rootId) return fail("跟踪文件夹已切换，请重新选择");
      const scope = String(payload.key ?? "");
      const version = Number(payload.version);
      if (!Number.isInteger(version) || version < 1 || version > active.root.version) {
        return fail("检查结果已失效，请刷新文件夹");
      }
      if (version >= 2) {
        const seen = new Set(active.seen);
        demo.forEach((file) => {
          if (file.key === scope || (payload.subtree && (!scope || file.key.startsWith(`${scope}/`)))) seen.add(file.key);
        });
        active.seen = [...seen];
      }
      active.root.seenRevision += 1;
      store();
      return ok(state());
    }
    case "ec.watch_rename": {
      if (!active || active.root.id !== payload.rootId) return fail("跟踪文件夹已切换，请重新选择");
      const entryKey = String(payload.key ?? "");
      const newName = String(payload.newName ?? "").trim();
      if (!entryKey || !newName) return fail("名称不能为空");
      const rootPath = active.root.path;
      const fileIdx = demo.findIndex((file) => file.key === entryKey);
      const renamedFiles: { oldPath: string; newPath: string }[] = [];
      const oldPath = `${rootPath}\\${entryKey.replace(/\//g, "\\")}`;
      let newPath = oldPath;
      let isFolder = false;
      if (fileIdx >= 0) {
        const parent = entryKey.includes("/") ? entryKey.slice(0, entryKey.lastIndexOf("/")) : "";
        const nextKey = parent ? `${parent}/${newName}` : newName;
        newPath = `${rootPath}\\${nextKey.replace(/\//g, "\\")}`;
        demo[fileIdx] = { ...demo[fileIdx], key: nextKey };
        renamedFiles.push({ oldPath, newPath });
      } else if (branches.includes(entryKey)) {
        isFolder = true;
        branches[branches.indexOf(entryKey)] = newName;
        newPath = `${rootPath}\\${newName}`;
        demo.forEach((file, i) => {
          if (file.key.startsWith(`${entryKey}/`)) {
            const oldF = `${rootPath}\\${file.key.replace(/\//g, "\\")}`;
            const nextKey = `${newName}${file.key.slice(entryKey.length)}`;
            const newF = `${rootPath}\\${nextKey.replace(/\//g, "\\")}`;
            demo[i] = { ...file, key: nextKey };
            renamedFiles.push({ oldPath: oldF, newPath: newF });
          }
        });
      } else {
        return fail("条目不存在");
      }
      active.root.version += 1;
      active.root.seenRevision += 1;
      store();
      return ok({
        root: state().root,
        oldPath,
        newPath,
        newName,
        isFolder,
        renamedFiles,
      });
    }
    case "ec.watch_copy": {
      if (!active || active.root.id !== payload.rootId) return fail("跟踪文件夹已切换，请重新选择");
      const entryKey = String(payload.key ?? "");
      const targetDir = String(payload.targetDir ?? "").trim().replace(/[\\/]+$/, "");
      if (!targetDir) return fail("请选择目标文件夹");
      const name = entryKey ? entryKey.split("/").pop() ?? entryKey : active.root.path.split(/[\\/]/).pop() ?? "data";
      const srcPath = entryKey ? `${active.root.path}\\${entryKey.replace(/\//g, "\\")}` : active.root.path;
      const dstPath = `${targetDir}\\${name}`;
      const isFolder = !demo.some((file) => file.key === entryKey);
      active.copies = active.copies ?? [];
      active.copies.push({ sourcePath: srcPath, targetPath: dstPath, copiedAt: new Date().toISOString() });
      active.root.seenRevision += 1;
      store();
      return ok({
        status: "copied",
        root: state().root,
        targetDir,
        targetPath: dstPath,
        targetName: name,
        copiedCount: 1,
        totalFiles: 1,
        isFolder,
      });
    }
    case "ec.watch_clear_copy": {
      if (!active || active.root.id !== payload.rootId) return fail("跟踪文件夹已切换，请重新选择");
      const entryKey = String(payload.key ?? "");
      const norm = (value: string) => value.replace(/\\/g, "/").toLowerCase();
      const targetPath = entryKey ? `${active.root.path}\\${entryKey.replace(/\//g, "\\")}` : active.root.path;
      const targetNorm = norm(targetPath);
      const isFolder = !demo.some((file) => file.key === entryKey);
      const copies = active.copies ?? [];
      active.copies = isFolder
        ? copies.filter((item) => !norm(item.targetPath).startsWith(`${targetNorm}/`))
        : copies.filter((item) => norm(item.targetPath) !== targetNorm && norm(item.sourcePath) !== targetNorm);
      active.root.seenRevision += 1;
      store();
      return ok(state());
    }
    case "ec.overview_list": {
      if (!active || active.root.id !== payload.rootId) return fail("跟踪文件夹不存在");
      const scope = String(payload.key ?? "");
      const cursor = Number(payload.cursor ?? 0);
      const limit = Math.min(500, Math.max(1, Number(payload.limit ?? 200)));
      const matched = demo.filter((file) => (
        file.introduced <= Math.max(1, active!.root.version)
        && (!scope || file.key === scope || file.key.startsWith(`${scope}/`))
      ));
      const slice = matched.slice(cursor, cursor + limit);
      const items = slice.map((file) => {
        const folderPath = file.key.includes("/") ? file.key.slice(0, file.key.lastIndexOf("/")) : "";
        return {
          fileId: file.id,
          path: `${active!.root.path}\\${file.key.replace(/\//g, "\\")}`,
          relativePath: file.key,
          folderPath,
          fileName: file.key.split("/").pop() ?? file.key,
          kind: file.kind,
          digest: file.digest,
          size: file.size,
          mtimeNs: file.mtimeNs,
          changeKind: file.changeKind,
          seenRevision: file.changeKind === "seen" ? active!.root.seenRevision : null,
          firstSeenAt: file.firstSeenAt,
          cacheHint: file.cacheHint,
        };
      });
      return ok({
        version: active.root.version,
        rootId: active.root.id,
        scopeKey: scope,
        total: matched.length,
        items,
        next: cursor + items.length < matched.length ? cursor + items.length : null,
      });
    }
    case "ec.overview_batch": {
      if (!active || active.root.id !== payload.rootId) return fail("跟踪文件夹不存在");
      const ids = Array.isArray(payload.ids) ? (payload.ids as number[]) : [];
      const opts = (payload.options as Partial<OverviewOptions> | undefined) ?? {};
      const items = ids.map((id) => {
        const found = demo.find((file) => file.id === id);
        if (!found) {
          return { fileId: id, status: "error", stale: true, error: "文件已不在当前目录快照中，请重新扫描" } satisfies OverviewBatchItem;
        }
        return buildMockOverviewItem(found, active!.root.path, opts);
      });
      return ok({
        rootId: active.root.id,
        version: active.root.version,
        stale: items.some((item) => item.stale),
        items,
      });
    }
    case "ec.overview_prewarm": {
      if (payload.cancel) {
        return ok({ started: false, queued: 0, alreadyCached: 0, cancelled: true });
      }
      const alreadyCached = demo.filter((f) => f.cacheHint !== "none").length;
      return ok({ started: true, queued: demo.length - alreadyCached, alreadyCached });
    }
    case "ec.overview_export": {
      const fmt = String(payload.format ?? "xlsx").toLowerCase();
      const rows = Array.isArray(payload.rows) ? payload.rows.length : 0;
      const path = String(payload.path || `电化学性能总览.${fmt}`);
      return ok({ path, rows });
    }
    case "cex.open": {
      const path = String(payload.path ?? "");
      const filename = path.split(/[\\/]/).pop() ?? "demo.cex";
      const found = demo.find((file) => filename.toLowerCase() === (file.key.split("/").pop() ?? "").toLowerCase());
      if (found?.id === 4) return fail("蓝电组件无法打开此 CEX，文件可能损坏或格式不受当前版本支持");
      const id = `mock-cex-${found?.id ?? filename}`;
      return ok({
        id,
        name: filename.replace(/\.[^.]+$/, ""),
        filename,
        path,
        cellId: null,
        sampleId: null,
        counts: { cycles: found?.id === 2 ? 80 : 100, steps: 400, records: 20000 },
        channel: found?.id === 2 ? "001_2" : "001_1",
        barcode: found?.id === 2 ? "NCM-A02" : "NCM-A01",
        batch: "B2026-12",
        note: "",
        massMg: found?.id === 3 ? null : 2.0,
        startTime: "2026-12-01 09:00:00",
        endTime: "2026-12-18 18:20:00",
        programs: [{ name: found?.id === 2 ? "NCM-倍率5圈" : "NCM-0.1C活化3圈-0.5C循环", startTime: "2026-12-01 09:00:00" }],
        sha256: found?.digest ?? id,
      });
    }
    case "cex.procedure": {
      const id = String(payload.id ?? "");
      const isRate = id.endsWith("-2");
      const isNoMass = id.endsWith("-3");
      const summaryText = isRate
        ? "0.2C×5 → 0.5C×5 → 1C×5 → 2C×5 → 5C×5 → 0.2C×5"
        : "0.1C×3 → 0.5C×200";
      const entries = isRate
        ? [
            { directoryIndex: 1, kind: 2, kindLabel: "工步", withinExecutable: true, parseStatus: "ok", mode: 0x70, modeLabel: "静置", parameter: 0, parameterUnit: null, conditions: [{ kindCode: 1, kindLabel: "时间", comparisonCode: 1, value: 120, unit: "s" }] },
            { directoryIndex: 2, kind: 2, kindLabel: "工步", withinExecutable: true, parseStatus: "ok", mode: 0x76, modeLabel: "倍率充", parameter: 0.2, parameterUnit: "C", conditions: [{ kindCode: 2, kindLabel: "电压", comparisonCode: 1, value: 4.3, unit: "V" }] },
            { directoryIndex: 3, kind: 2, kindLabel: "工步", withinExecutable: true, parseStatus: "ok", mode: 0x75, modeLabel: "倍率放", parameter: 0.2, parameterUnit: "C", conditions: [{ kindCode: 2, kindLabel: "电压", comparisonCode: 0, value: 2.7, unit: "V" }] },
            { directoryIndex: 4, kind: 11, kindLabel: "条件跳转", withinExecutable: true, parseStatus: "ok", modeLabel: "条件跳转", target: 1, condition: { kindCode: 6, kindLabel: "全局计数", comparisonCode: 0, value: 4, unit: "cycle_counter" } },
          ]
        : [
            { directoryIndex: 1, kind: 2, kindLabel: "工步", withinExecutable: true, parseStatus: "ok", mode: 0x70, modeLabel: "静置", parameter: 0, parameterUnit: null, conditions: [{ kindCode: 1, kindLabel: "时间", comparisonCode: 6, value: 43200, unit: "s" }] },
            { directoryIndex: 2, kind: 2, kindLabel: "工步", withinExecutable: true, parseStatus: "ok", mode: 0x76, modeLabel: "倍率充", parameter: 0.1, parameterUnit: "C", conditions: [{ kindCode: 2, kindLabel: "电压", comparisonCode: 1, value: 4.3, unit: "V" }] },
            { directoryIndex: 3, kind: 2, kindLabel: "工步", withinExecutable: true, parseStatus: "ok", mode: 0x75, modeLabel: "倍率放", parameter: 0.1, parameterUnit: "C", conditions: [{ kindCode: 2, kindLabel: "电压", comparisonCode: 0, value: 2.7, unit: "V" }] },
            { directoryIndex: 4, kind: 11, kindLabel: "条件跳转", withinExecutable: true, parseStatus: "ok", modeLabel: "条件跳转", target: 2, condition: { kindCode: 6, kindLabel: "全局计数", comparisonCode: 0, value: 2, unit: "cycle_counter" } },
            { directoryIndex: 5, kind: 2, kindLabel: "工步", withinExecutable: true, parseStatus: "ok", mode: 0x76, modeLabel: "倍率充", parameter: 0.5, parameterUnit: "C", conditions: [{ kindCode: 2, kindLabel: "电压", comparisonCode: 1, value: 4.3, unit: "V" }] },
            { directoryIndex: 6, kind: 2, kindLabel: "工步", withinExecutable: true, parseStatus: "ok", mode: 0x75, modeLabel: "倍率放", parameter: 0.5, parameterUnit: "C", conditions: [{ kindCode: 2, kindLabel: "电压", comparisonCode: 0, value: 2.7, unit: "V" }] },
            { directoryIndex: 7, kind: 11, kindLabel: "条件跳转", withinExecutable: true, parseStatus: "ok", modeLabel: "条件跳转", target: 5, condition: { kindCode: 6, kindLabel: "全局计数", comparisonCode: 0, value: 202, unit: "cycle_counter" } },
          ];
      return ok({
        source: "native_v55",
        massMg: isNoMass ? null : 2.0,
        hasPlanStepMapping: true,
        plannedProcedures: [{
          index: 0,
          name: isRate ? "NCM-倍率5圈" : "NCM-0.1C活化3圈-0.5C循环",
          startTime: "2026-12-01 09:00:00",
          note: "",
          nominalCapacityAh: null,
          available: true,
          nativeFormat: 55,
          size: 3344,
          executableEnd: entries.length + 1,
          entries,
          family: isRate ? "rate_test" : "cycling",
          blocks: [],
          pulseInfo: null,
          restSeconds: [120],
          summaryText,
          hasUnverifiedCodes: false,
          decodeError: null,
        }],
        executionSummary: isRate
          ? [
              { kind: "steps", cycleStart: 1, cycleEnd: 5, cycleCount: 5, stepStart: 1, stepEnd: 20, stepCount: 20, modes: ["静置", "倍率充", "倍率放"], plannedCRates: [0.2], currentMa: 0.08, chargeCurrentMa: 0.08, dischargeCurrentMa: 0.08, specificCurrentMaG: isNoMass ? null : 40, totalSeconds: 180000, medianStepSeconds: 12000, endVMin: 2.7, endVMax: 4.3 },
            ]
          : [
              { kind: "steps", cycleStart: 1, cycleEnd: 3, cycleCount: 3, stepStart: 1, stepEnd: 12, stepCount: 12, modes: ["静置", "倍率充", "倍率放"], plannedCRates: [0.1], currentMa: 0.04, chargeCurrentMa: 0.04, dischargeCurrentMa: 0.04, specificCurrentMaG: isNoMass ? null : 20, totalSeconds: 210000, medianStepSeconds: 28000, endVMin: 2.7, endVMax: 4.3 },
              { kind: "steps", cycleStart: 4, cycleEnd: 100, cycleCount: 97, stepStart: 13, stepEnd: 400, stepCount: 388, modes: ["静置", "倍率充", "倍率放"], plannedCRates: [0.5], currentMa: 0.2, chargeCurrentMa: 0.2, dischargeCurrentMa: 0.2, specificCurrentMaG: isNoMass ? null : 100, totalSeconds: 980000, medianStepSeconds: 6000, endVMin: 2.7, endVMax: 4.3 },
            ],
        testEvents: [
          { code: 3, message: "数据记录正常开始", recordIndex: 0, category: "start" },
          { code: 257, message: "测试完成 [2026/12/18 18:20:00]", recordIndex: 20000, category: "complete" },
        ],
        eventSummary: {
          terminalStatus: "测试完成",
          total: 2,
          badges: [{ category: "complete", label: "测试完成", count: 1 }],
        },
        analysisSummary: {
          programType: isRate ? "rate_test" : "cycling",
          programTypeLabel: isRate ? "倍率测试" : "常规循环",
          activationCycles: isRate ? [1, 2] : [1, 2, 3],
          leadingAnomalyCycles: [],
          baseCycle: isRate ? 3 : 4,
          gittFirstPulseStep: null,
          gittFirstPulseCycle: null,
          gittPulseCount: 0,
          gittLongRestCount: 0,
          gittMaxSameDirRun: 0,
          gittQuality: null,
          rateHasLeadingBlock: false,
          rateDefaultFirstTwoActivation: isRate,
          reason: isRate
            ? "纯倍率程序（无独立前导块），默认前 2 圈为活化（C1–C2），正式起始 C3，保留全部倍率阶梯列"
            : "独立前导短循环块后进入长循环，活化 C1–C3，正式起始 C4",
          evidence: "原始程序 + 计划步号校验",
          warnings: [],
          plannedSummary: summaryText,
          protocolVersionMismatch: false,
          hasUnverifiedCodes: false,
          forcedJumpAfterStart: false,
          source: "native_v55",
        },
      });
    }
    case "cex.close":
    case "chi.close":
      return ok({});
    case "chi.open": {
      const path = String(payload.path ?? "");
      const filename = path.split(/[\\/]/).pop() ?? "";
      const found = demo.find((file) => filename.toLowerCase() === (file.key.split("/").pop() ?? "").toLowerCase())
        ?? demo.find((file) => file.kind === "CV")!;
      return ok(buildMockChiDoc(found, path));
    }
  }
}
