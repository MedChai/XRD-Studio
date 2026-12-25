import type { FolderChanges, FolderScanTask, FolderWatchState, TrackedFolder } from "../features/echem/folderWatch";
import type {
  CellHealthFlag,
  CexOverviewSummary,
  CvOverviewSummary,
  EisOverviewSummary,
  OverviewBatchItem,
  OverviewCacheSource,
  OverviewChangeKind,
  OverviewFolderCounts,
  OverviewFolderNode,
  OverviewFoldersResponse,
  OverviewKind,
  OverviewOptions,
  OverviewTerminalStatus,
  RateStage,
} from "../features/echem/overview/model";
import { matchesScopeFilter, normalizeMultiScope } from "../features/echem/overview/scopeTree";
import type { EngineResponse } from "../types/engine";
import type {
  CellAnnotation,
  CustomReplicateGroup,
  GroupPref,
  ReplicateAnnotateItemInput,
  ResolvedCellMeta,
} from "../features/echem/overview/replicates";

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
  channel?: string;
  plannedRateC?: number | null;
  plannedRateLabel?: string;
  voltageWindow?: string;
  measuredVoltageWindow?: string;
  clockSuspicious?: boolean;
  healthFlag?: CellHealthFlag;
  healthReasons?: string[];
  totalCyclesOverride?: number;
  isDeadDemo?: boolean;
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
  { id: 1, key: "循环/A01.cex", kind: "cex", change: "updated", changeKind: "updated", introduced: 1, size: 428000, mtimeNs: nsDaysAgo(0.2), firstSeenAt: isoDaysAgo(10), startTime: localDateTimeDaysAgo(14), digest: "demo-cex-a01", cacheHint: "memory", programType: "cycling", terminalStatus: "completed", channel: "001", plannedRateC: 1.0, plannedRateLabel: "1C", voltageWindow: "2.7–4.3V", healthFlag: "ok", healthReasons: [] },
  { id: 2, key: "循环/A02_无活化.cex", kind: "cex", change: "updated", changeKind: "seen", introduced: 1, size: 312000, mtimeNs: nsDaysAgo(2), firstSeenAt: isoDaysAgo(2), startTime: localDateTimeDaysAgo(5), digest: "demo-cex-a02", cacheHint: "disk", programType: "cycling", terminalStatus: "user_stopped", channel: "002", plannedRateC: 0.5, plannedRateLabel: "0.5C", voltageWindow: "2.7–4.3V", healthFlag: "ok", healthReasons: [] },
  { id: 3, key: "循环/A03_缺质量.cex", kind: "cex", change: "updated", changeKind: "new", introduced: 1, size: 288000, mtimeNs: nsDaysAgo(0.1), firstSeenAt: isoDaysAgo(0.1), startTime: localDateTimeDaysAgo(1), digest: "demo-cex-a03", cacheHint: "none", programType: "rate_test", terminalStatus: "protected_or_abnormal", channel: "003", plannedRateC: null, plannedRateLabel: "0.2–5C", voltageWindow: "2.7–4.3V", healthFlag: "warning", healthReasons: ["缺少活性物质质量", "存在异常保护终止事件"] },
  { id: 4, key: "循环/A04_损坏.cex", kind: "cex", change: "updated", changeKind: "seen", introduced: 1, size: 1024, mtimeNs: nsDaysAgo(12), firstSeenAt: null, startTime: "", digest: "demo-cex-a04", cacheHint: "none", programType: "unknown", terminalStatus: "unknown" },
  { id: 9, key: "循环/A05_GITT脉冲.cex", kind: "cex", change: "new", changeKind: "new", introduced: 1, size: 196000, mtimeNs: nsDaysAgo(1), firstSeenAt: isoDaysAgo(0.3), startTime: localDateTimeDaysAgo(3), digest: "demo-cex-a05", cacheHint: "disk", programType: "gitt", terminalStatus: "completed", channel: "004", plannedRateC: 0.1, plannedRateLabel: "0.1C脉冲", voltageWindow: "", measuredVoltageWindow: "3.74–3.85V", healthFlag: "ok", healthReasons: [] },
  { id: 10, key: "循环/A06_纯活化.cex", kind: "cex", change: "new", changeKind: "new", introduced: 1, size: 142000, mtimeNs: nsDaysAgo(4), firstSeenAt: isoDaysAgo(4), startTime: localDateTimeDaysAgo(6), digest: "demo-cex-a06", cacheHint: "memory", programType: "standalone_activation", terminalStatus: "completed", channel: "005", plannedRateC: 0.1, plannedRateLabel: "0.1C", voltageWindow: "2.7–4.3V", healthFlag: "ok", healthReasons: [] },
  { id: 11, key: "循环/A07_专项激活无放电.cex", kind: "cex", change: "updated", changeKind: "updated", introduced: 1, size: 96000, mtimeNs: nsDaysAgo(15), firstSeenAt: isoDaysAgo(15), startTime: "2012-03-16 11:08:40", digest: "demo-cex-a07", cacheHint: "none", programType: "special_activation", terminalStatus: "no_discharge", hasNoDischarge: true, channel: "033", plannedRateC: null, plannedRateLabel: "专项激活", voltageWindow: "2.5–4.7V", clockSuspicious: true, healthFlag: "no_discharge", healthReasons: ["未完成有效放电工步"] },
  { id: 12, key: "循环/A08_旧倍率.cex", kind: "cex", change: "updated", changeKind: "seen", introduced: 1, size: 520000, mtimeNs: nsDaysAgo(42), firstSeenAt: null, startTime: localDateTimeDaysAgo(45), digest: "demo-cex-a08", cacheHint: "none", programType: "rate_test", terminalStatus: "completed", channel: "012", plannedRateC: null, plannedRateLabel: "0.2–5C", voltageWindow: "2.7–4.3V", healthFlag: "ok", healthReasons: [] },
  // 平行电池统计演示样例：3 颗同组平行电池 + 1 颗同指纹副本 + 1 颗异常电池 + 1 颗同通道旧快照 + 1 颗 2012 日期较早死电池
  { id: 13, key: "循环/AM10-10_0.5C_#1.cex", kind: "cex", change: "updated", changeKind: "seen", introduced: 1, size: 421000, mtimeNs: nsDaysAgo(3), firstSeenAt: isoDaysAgo(8), startTime: localDateTimeDaysAgo(12), digest: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f01", cacheHint: "memory", programType: "cycling", terminalStatus: "completed", channel: "006", plannedRateC: 0.5, plannedRateLabel: "0.5C", voltageWindow: "2.7–4.3V", healthFlag: "ok", healthReasons: [] },
  { id: 14, key: "循环/AM10-10_0.5C_#2.cex", kind: "cex", change: "updated", changeKind: "seen", introduced: 1, size: 422000, mtimeNs: nsDaysAgo(3), firstSeenAt: isoDaysAgo(8), startTime: localDateTimeDaysAgo(12), digest: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f02", cacheHint: "memory", programType: "cycling", terminalStatus: "completed", channel: "007", plannedRateC: 0.5, plannedRateLabel: "0.5C", voltageWindow: "2.7–4.3V", healthFlag: "ok", healthReasons: [] },
  { id: 15, key: "循环/AM10-10_0.5C_#3.cex", kind: "cex", change: "updated", changeKind: "seen", introduced: 1, size: 420500, mtimeNs: nsDaysAgo(3), firstSeenAt: isoDaysAgo(8), startTime: localDateTimeDaysAgo(12), digest: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f03", cacheHint: "disk", programType: "cycling", terminalStatus: "completed", channel: "008", plannedRateC: 0.5, plannedRateLabel: "0.5C", voltageWindow: "2.7–4.3V", healthFlag: "ok", healthReasons: [] },
  { id: 16, key: "循环/AM10-10_0.5C_#1（重复副本）.cex", kind: "cex", change: "updated", changeKind: "seen", introduced: 1, size: 421000, mtimeNs: nsDaysAgo(3), firstSeenAt: isoDaysAgo(8), startTime: localDateTimeDaysAgo(12), digest: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f01", cacheHint: "memory", programType: "cycling", terminalStatus: "completed", channel: "006", plannedRateC: 0.5, plannedRateLabel: "0.5C", voltageWindow: "2.7–4.3V", healthFlag: "ok", healthReasons: [] },
  { id: 17, key: "循环/AM10-10_0.5C_异常短路.cex", kind: "cex", change: "updated", changeKind: "seen", introduced: 1, size: 418000, mtimeNs: nsDaysAgo(3), firstSeenAt: isoDaysAgo(8), startTime: localDateTimeDaysAgo(12), digest: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f05", cacheHint: "disk", programType: "cycling", terminalStatus: "protected_or_abnormal", channel: "009", plannedRateC: 0.5, plannedRateLabel: "0.5C", voltageWindow: "2.7–4.3V", healthFlag: "warning", healthReasons: ["存在异常保护终止事件"] },
  { id: 18, key: "循环/AM10-10_0.5C_#2.cex.cex", kind: "cex", change: "updated", changeKind: "seen", introduced: 1, size: 118000, mtimeNs: nsDaysAgo(7), firstSeenAt: isoDaysAgo(10), startTime: localDateTimeDaysAgo(12), digest: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f08", cacheHint: "disk", programType: "cycling", terminalStatus: "user_stopped", channel: "007", plannedRateC: 0.5, plannedRateLabel: "0.5C", voltageWindow: "2.7–4.3V", healthFlag: "ok", healthReasons: [], totalCyclesOverride: 11 },
  { id: 19, key: "循环/没容量_AM10-10_0.5C_033_6.cex", kind: "cex", change: "updated", changeKind: "seen", introduced: 1, size: 92000, mtimeNs: nsDaysAgo(5), firstSeenAt: isoDaysAgo(9), startTime: "2012-03-17 09:42:15", digest: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f09", cacheHint: "disk", programType: "cycling", terminalStatus: "protected_or_abnormal", channel: "033", plannedRateC: 0.5, plannedRateLabel: "0.5C", voltageWindow: "2.7–4.3V", clockSuspicious: true, healthFlag: "dead", healthReasons: ["首圈放电比容量极低（6.4 mAh/g）"], totalCyclesOverride: 6, isDeadDemo: true },
  { id: 5, key: "伏安/CV01.txt", kind: "CV", change: "new", changeKind: "new", introduced: 1, size: 18400, mtimeNs: nsDaysAgo(0.5), firstSeenAt: isoDaysAgo(0.5), startTime: localDateTimeDaysAgo(0.5), digest: "demo-cv-01", cacheHint: "memory" },
  { id: 6, key: "伏安/CV02.txt", kind: "CV", change: "new", changeKind: "updated", introduced: 1, size: 21500, mtimeNs: nsDaysAgo(5), firstSeenAt: isoDaysAgo(5), startTime: localDateTimeDaysAgo(5), digest: "demo-cv-02", cacheHint: "disk" },
  { id: 7, key: "阻抗/B02.txt", kind: "EIS", change: "new", changeKind: "new", introduced: 2, size: 9600, mtimeNs: nsDaysAgo(1), firstSeenAt: isoDaysAgo(1), startTime: localDateTimeDaysAgo(1), digest: "demo-eis-b02", cacheHint: "memory" },
  { id: 8, key: "阻抗/B03_无拟合.txt", kind: "EIS", change: "new", changeKind: "seen", introduced: 1, size: 8400, mtimeNs: nsDaysAgo(25), firstSeenAt: null, startTime: localDateTimeDaysAgo(25), digest: "demo-eis-b03", cacheHint: "none" },
  // Item 22 多层目录演示：混合目录（含直属文件 + 子目录）、3 级子目录、空目录
  { id: 20, key: "循环/子批次A/A09_混合直属.cex", kind: "cex", change: "new", changeKind: "new", introduced: 1, size: 302000, mtimeNs: nsDaysAgo(1.2), firstSeenAt: isoDaysAgo(1.2), startTime: localDateTimeDaysAgo(2), digest: "demo-cex-a09-mixed", cacheHint: "disk", programType: "cycling", terminalStatus: "completed", channel: "015", plannedRateC: 0.5, plannedRateLabel: "0.5C", voltageWindow: "2.7–4.3V", healthFlag: "ok", healthReasons: [] },
  { id: 21, key: "循环/子批次A/复测/A10_三级子目录.cex", kind: "cex", change: "new", changeKind: "new", introduced: 1, size: 298000, mtimeNs: nsDaysAgo(0.8), firstSeenAt: isoDaysAgo(0.8), startTime: localDateTimeDaysAgo(1), digest: "demo-cex-a10-nested", cacheHint: "memory", programType: "cycling", terminalStatus: "completed", channel: "016", plannedRateC: 1.0, plannedRateLabel: "1C", voltageWindow: "2.7–4.3V", healthFlag: "ok", healthReasons: [] },
];
// mockHub EC_CATALOG 的 Hub 演示文件镜像：只参与未读/已读对账，不改变 demo 的目录与总览列表计数。
interface MockHubCatalogWatchFile {
  id: number;
  key: string;
  digest: string;
  kind: OverviewKind;
  changeKind: OverviewChangeKind;
  introduced: number;
}
const MOCK_HUB_CATALOG_WATCH_FILES: MockHubCatalogWatchFile[] = [
  { id: 101, key: "AlMg-10/AM10-10_0.5C_006_1.cex", digest: "hub-demo-am10-05c-1", kind: "cex", changeKind: "updated", introduced: 1 },
  { id: 102, key: "AlMg-10/AM10-10_GITT_004_2.cex", digest: "hub-demo-am10-gitt-1", kind: "cex", changeKind: "new", introduced: 1 },
  { id: 103, key: "Nb-1.20Li/Nb-1-250-770_1C_006_3.cex", digest: "hub-demo-nb1-cyc-1", kind: "cex", changeKind: "seen", introduced: 1 },
  { id: 104, key: "Nb-1.20Li/垃圾性能_Nb-1-250-770_1C_006_3.cex.cex", digest: "hub-demo-nb1-snap-old", kind: "cex", changeKind: "seen", introduced: 1 },
  { id: 105, key: "Nb-1.20Li/Nb-1-250-770_倍率_008_1.cex", digest: "hub-demo-nb1-rate-1", kind: "cex", changeKind: "updated", introduced: 1 },
  { id: 106, key: "Nb-1.20Li/Nb-1.10Li循环0.5C_033_2.cex", digest: "hub-demo-conflict-110", kind: "cex", changeKind: "new", introduced: 1 },
  { id: 107, key: "Nb-1.20Li/过冲_Nb-1.20Li_033_5.cex", digest: "hub-demo-nodischarge", kind: "cex", changeKind: "new", introduced: 1 },
  { id: 108, key: "Nb-1.20Li/没容量_Nb-1-250-770_033_6.cex", digest: "hub-demo-deadcell", kind: "cex", changeKind: "seen", introduced: 1 },
  { id: 109, key: "AlMg-10/AM10-10_纯活化_002_1.cex", digest: "hub-demo-activation", kind: "cex", changeKind: "new", introduced: 1 },
  { id: 110, key: "伏安/CV_Nb1_0.1mVs.txt", digest: "hub-demo-cv-1", kind: "CV", changeKind: "new", introduced: 1 },
  { id: 111, key: "阻抗/EIS_AM10_循环前.txt", digest: "hub-demo-eis-1", kind: "EIS", changeKind: "seen", introduced: 1 },
];
const MOCK_DEFAULT_HUB_EC_LINKS: { digest: string }[] = [
  { digest: "hub-demo-am10-05c-1" },
  { digest: "hub-demo-offline-snapshot" },
];
const branches: string[] = ["循环", "循环/子批次A", "循环/子批次A/复测", "循环/空目录", "伏安", "阻抗"];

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

/** 浏览器直接进入总样品库预览时，按需为默认 demo rootId=1 兜底，不干扰无根态单测。 */
function ensureDemoRoot(rootId: number | null | undefined): boolean {
  if (active) return rootId == null || active.root.id === rootId;
  if (rootId === 1 && roots.length === 0) {
    active = {
      root: {
        id: 1,
        path: "D:\\DemoData",
        version: 1,
        seenRevision: 0,
        issueCount: 0,
        issues: [],
        scannedAt: new Date().toISOString(),
        removed: 0,
        changes: { new: 0, updated: 0 },
      },
      seen: [],
    };
    roots.push(active);
    return true;
  }
  return false;
}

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
  const childFolders = branches
    .filter((branch) => {
      const parent = branch.includes("/") ? branch.slice(0, branch.lastIndexOf("/")) : "";
      return parent === scope;
    })
    .map((branch) => ({ key: branch, kind: "folder" as const }));
  const childFiles = demo.filter((file) => {
    const parent = file.key.includes("/") ? file.key.slice(0, file.key.lastIndexOf("/")) : "";
    return parent === scope && file.introduced <= Math.max(1, version);
  });
  const entries = [...childFolders, ...childFiles];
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
    changeKind: active?.seen.includes(file.key) ? "seen" as const : file.changeKind,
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
    const isDeadDemo = Boolean(file.isDeadDemo);
    const isRepDemo = (file.id >= 13 && file.id <= 18);
    const totalCycles = file.totalCyclesOverride ?? (isNoDischarge ? 1 : file.id === 1 || isRepDemo ? 100 : file.id === 2 ? 80 : file.id === 10 ? 3 : 60);
    const massMg = file.id === 3 ? null : 2;
    const toSq = (q: number | null) => massMg && q != null ? q * 1000 / massMg : null;
    const cycles = Array.from({ length: totalCycles }, (_, i) => {
      const currentMa = file.id === 1 || isRepDemo || isDeadDemo ? (i < 3 ? 0.04 : 0.4)
        : file.id === 2 ? 0.2 : i < 1 ? 0.04 : i < 11 ? 0.2 : i < 21 ? 0.4 : 0.2;
      const repOffset = file.id === 13 || file.id === 16 ? 0
        : file.id === 14 || file.id === 18 ? 0.012
          : file.id === 15 ? -0.010
            : file.id === 17 ? -0.14
              : 0;
      const repFade = file.id === 17 ? 0.0014 : file.id === 14 || file.id === 18 ? 0.00048 : file.id === 15 ? 0.00062 : 0.00055;
      const qDischarge = isNoDischarge ? 0
        : isDeadDemo ? Math.max(0.0008, 0.0128 - i * 0.0022)
          : Math.max(0.01, (isRepDemo ? 0.36 + repOffset : 0.36 - (file.id % 5) * 0.005) - i * repFade);
      const ce = isNoDischarge ? 0 : isDeadDemo ? 12.1 : i === 0 ? (file.id === 17 ? 62 : 89) : 99.5 - i * (file.id === 17 ? 0.04 : 0.003);
      const qCharge = isNoDischarge ? 0.12 : qDischarge * 100 / ce;
      return { cycle: i + 1, currentMa, specificCurrentMaG: toSq(currentMa), ce, qCharge, qDischarge,
        sqCharge: toSq(qCharge), sqDischarge: toSq(qDischarge), v50: 3.8 - i * (file.id === 17 ? 0.0035 : 0.001) };
    });
    const limit = opts.activationLimitMaG;
    const above = limit && massMg ? cycles.find((c) => c.specificCurrentMaG! > limit * 1.02) : null;
    const autoBaseCycle = isNoDischarge ? 1 : limit && massMg ? above?.cycle ?? 1 : file.id === 1 || isRepDemo ? 4 : file.id === 2 ? 1 : 2;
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
      channel: file.channel ?? `00${(file.id % 3) + 1}`, barcode: `NCM-A${String(file.id).padStart(2, "0")}`, batch: "B2026-12",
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
      plannedRateC: file.plannedRateC ?? null,
      plannedRateLabel: file.plannedRateLabel ?? "",
      plannedVoltageMinV: file.voltageWindow === "2.5–4.7V" ? 2.5 : (file.voltageWindow ? 2.7 : null),
      plannedVoltageMaxV: file.voltageWindow === "2.5–4.7V" ? 4.7 : (file.voltageWindow ? 4.3 : null),
      voltageWindow: file.voltageWindow ?? "",
      measuredVoltageWindow: file.measuredVoltageWindow ?? (file.voltageWindow ? file.voltageWindow : ""),
      clockSuspicious: file.clockSuspicious ?? false,
      healthFlag: file.healthFlag ?? (isNoDischarge ? "no_discharge" : isDeadDemo ? "dead" : "ok"),
      healthReasons: file.healthReasons ?? [],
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

// ---------- Item 15 平行电池统计 Mock（localStorage: xrd-mock-ec-replicates） ----------

const REP_STORE_KEY = "xrd-mock-ec-replicates";

interface MockReplicateStore {
  nextGroupId: number;
  annotationsByDigest: Record<string, CellAnnotation>;
  groups: CustomReplicateGroup[];
  groupPrefs: Record<string, GroupPref>;
}

export const MOCK_DEFAULT_EXCLUDED_DIGESTS: readonly string[] = [
  "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f05",
];

function defaultMockReplicateStore(): MockReplicateStore {
  const now = new Date().toISOString();
  const badDigest = MOCK_DEFAULT_EXCLUDED_DIGESTS[0];
  return {
    nextGroupId: 1,
    annotationsByDigest: {
      [badDigest]: {
        digest: badDigest,
        starred: false,
        starredAt: null,
        excluded: true,
        excludeReason: "首圈短路，充进去放不出电",
        excludedAt: now,
        restoredAt: null,
        excludeHistory: [{ action: "exclude", reason: "首圈短路，充进去放不出电", at: now }],
        note: "浏览器演示预置异常电池",
        canonicalRelPath: null,
        lastRootKey: active?.root.path.toLowerCase() ?? "",
        lastKind: "cex",
        lastRelPath: "循环/AM10-10_0.5C_异常短路.cex",
        lastFileName: "AM10-10_0.5C_异常短路.cex",
        updatedAt: now,
      },
    },
    groups: [],
    groupPrefs: {},
  };
}

function loadMockRep(): MockReplicateStore {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(REP_STORE_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<MockReplicateStore>;
      if (parsed && typeof parsed === "object" && parsed.annotationsByDigest && Array.isArray(parsed.groups) && parsed.groupPrefs) {
        return {
          nextGroupId: Number(parsed.nextGroupId) || 1,
          annotationsByDigest: parsed.annotationsByDigest,
          groups: parsed.groups,
          groupPrefs: parsed.groupPrefs,
        };
      }
    }
  } catch { /* ignore */ }
  return defaultMockReplicateStore();
}

function saveMockRep(data: MockReplicateStore) {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(REP_STORE_KEY, JSON.stringify(data));
    }
  } catch { /* ignore */ }
}

function findDigestGroupId(rep: MockReplicateStore, digest: string): number | null {
  const g = rep.groups.find((item) => item.memberDigests.includes(digest));
  return g ? g.id : null;
}

function inferMockKind(digest: string, fileName?: string): OverviewKind | undefined {
  const found = demo.find((f) => f.digest === digest);
  if (found) return found.kind;
  const lower = (fileName ?? "").toLowerCase();
  if (lower.endsWith(".cex")) return "cex";
  if (lower.includes("cv")) return "CV";
  if (lower.includes("eis") || lower.includes("imp")) return "EIS";
  return undefined;
}

function emptyCounts(): OverviewFolderCounts {
  return { total: 0, cex: 0, cv: 0, eis: 0 };
}

function addCount(target: OverviewFolderCounts, kind: OverviewKind) {
  target.total += 1;
  if (kind === "cex") target.cex += 1;
  else if (kind === "CV") target.cv += 1;
  else if (kind === "EIS") target.eis += 1;
}

function buildMockFoldersResponse(): OverviewFoldersResponse {
  const version = active?.root.version ?? 1;
  const rootPath = active?.root.path ?? "";
  const rootName = rootPath.split(/[\\/]/).filter(Boolean).pop() ?? (rootPath || "总文件夹");
  const folderSet = new Set<string>(branches);
  const directByFolder = new Map<string, OverviewFolderCounts>();
  const subtreeByFolder = new Map<string, OverviewFolderCounts>();
  const rootDirectCounts = emptyCounts();
  const totalCounts = emptyCounts();

  const ensureDir = (dir: string) => {
    if (!dir) return;
    folderSet.add(dir);
    if (!directByFolder.has(dir)) directByFolder.set(dir, emptyCounts());
    if (!subtreeByFolder.has(dir)) subtreeByFolder.set(dir, emptyCounts());
    const idx = dir.lastIndexOf("/");
    if (idx > 0) ensureDir(dir.slice(0, idx));
  };

  for (const b of branches) ensureDir(b);
  for (const file of demo) {
    if (file.introduced > Math.max(1, version)) continue;
    addCount(totalCounts, file.kind);
    const dir = file.key.includes("/") ? file.key.slice(0, file.key.lastIndexOf("/")) : "";
    if (!dir) {
      addCount(rootDirectCounts, file.kind);
    } else {
      ensureDir(dir);
      addCount(directByFolder.get(dir)!, file.kind);
      let cursor = dir;
      while (cursor) {
        addCount(subtreeByFolder.get(cursor)!, file.kind);
        const slash = cursor.lastIndexOf("/");
        cursor = slash > 0 ? cursor.slice(0, slash) : "";
      }
    }
  }

  const folders: OverviewFolderNode[] = [...folderSet]
    .sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }))
    .map((dir) => {
      const slash = dir.lastIndexOf("/");
      const parent = slash > 0 ? dir.slice(0, slash) : "";
      const name = slash > 0 ? dir.slice(slash + 1) : dir;
      const depth = dir.split("/").length;
      return {
        key: dir,
        name,
        parent,
        depth,
        directCounts: directByFolder.get(dir) ?? emptyCounts(),
        subtreeCounts: subtreeByFolder.get(dir) ?? emptyCounts(),
      };
    });

  return {
    rootId: active?.root.id ?? 0,
    rootName,
    version,
    rootDirectCounts,
    totalCounts,
    folders,
  };
}

function handleMockReplicate(cmd: string, payload: Record<string, unknown>): EngineResponse<unknown> | undefined {
  switch (cmd) {
    case "ec.replicate_meta_load": {
      const rep = loadMockRep();
      const rootId = payload.rootId == null ? null : Number(payload.rootId);
      const scope = String(payload.scopeKey ?? "");
      const scopeKeys = Array.isArray(payload.scopeKeys) ? (payload.scopeKeys as string[]) : undefined;
      const directKeys = Array.isArray(payload.directKeys) ? (payload.directKeys as string[]) : undefined;
      if (rootId != null && !ensureDemoRoot(rootId)) {
        return fail("跟踪文件夹不存在");
      }
      const resolvedByFileId: Record<number, ResolvedCellMeta> = {};
      if (rootId != null) {
        for (const file of demo) {
          const folderPath = file.key.includes("/") ? file.key.slice(0, file.key.lastIndexOf("/")) : "";
          if (!matchesScopeFilter(folderPath, { scopeKey: scope, scopeKeys, directKeys })) continue;
          resolvedByFileId[file.id] = {
            fileId: file.id,
            digest: file.digest,
            historyDigests: file.changeKind === "updated" ? [`${file.digest}-previous`] : [],
            matchedDigest: file.digest,
            matchSource: "digest",
            annotation: rep.annotationsByDigest[file.digest] ?? null,
            customGroupId: findDigestGroupId(rep, file.digest),
          };
        }
        // Align all Hub browser catalog demo records (101–111) without altering demo file counts.
        for (const catFile of MOCK_HUB_CATALOG_WATCH_FILES) {
          const folderPath = catFile.key.includes("/") ? catFile.key.slice(0, catFile.key.lastIndexOf("/")) : "";
          if (!matchesScopeFilter(folderPath, { scopeKey: scope, scopeKeys, directKeys })) continue;
          resolvedByFileId[catFile.id] = {
            fileId: catFile.id,
            digest: catFile.digest,
            historyDigests: [],
            matchedDigest: catFile.digest,
            matchSource: "digest",
            annotation: rep.annotationsByDigest[catFile.digest] ?? null,
            customGroupId: findDigestGroupId(rep, catFile.digest),
          };
        }
      }
      return ok({
        rootId,
        rootKey: active?.root.path.toLowerCase() ?? "",
        annotationsByDigest: rep.annotationsByDigest,
        resolvedByFileId,
        groups: rep.groups,
        groupPrefs: rep.groupPrefs,
      });
    }
    case "ec.replicate_annotate": {
      const items = Array.isArray(payload.items) ? (payload.items as ReplicateAnnotateItemInput[]) : [];
      if (items.length > 500) return fail("单批最多 500 条标注");
      const rep = loadMockRep();
      const now = new Date().toISOString();
      const updated: CellAnnotation[] = [];
      for (const item of items) {
        const digest = String(item.digest ?? "").trim();
        if (!digest) return fail("无效的文件指纹");
        if ((item.excludeReason ?? "").length > 1000 || (item.note ?? "").length > 1000) {
          return fail("原因或备注过长（最多 1000 字）");
        }
        const inheritFrom = typeof item.inheritFromDigest === "string" ? item.inheritFromDigest.trim() : "";
        const prev = rep.annotationsByDigest[digest];
        const inheritSrc = !prev && inheritFrom && inheritFrom !== digest
          ? rep.annotationsByDigest[inheritFrom]
          : undefined;
        const next: CellAnnotation = prev
          ? { ...prev, excludeHistory: [...prev.excludeHistory] }
          : inheritSrc
            ? {
                ...inheritSrc,
                digest,
                excludeHistory: [...inheritSrc.excludeHistory],
                lastRelPath: item.relativePath ?? inheritSrc.lastRelPath,
                lastFileName: item.fileName ?? inheritSrc.lastFileName,
                updatedAt: now,
              }
            : {
                digest,
                starred: false,
                starredAt: null,
                excluded: false,
                excludeReason: "",
                excludedAt: null,
                restoredAt: null,
                excludeHistory: [],
                note: "",
                canonicalRelPath: null,
                lastRelPath: item.relativePath ?? "",
                lastFileName: item.fileName ?? "",
                updatedAt: now,
              };
        // 若传入 inheritFromDigest 且新指纹尚未归入任何自定义组，则继承原指纹所在自定义组成员关系（不改旧记录）
        if (inheritFrom && inheritFrom !== digest && findDigestGroupId(rep, digest) == null) {
          const oldGroupId = findDigestGroupId(rep, inheritFrom);
          if (oldGroupId != null) {
            const oldGroup = rep.groups.find((g) => g.id === oldGroupId);
            if (oldGroup && !oldGroup.memberDigests.includes(digest)) {
              oldGroup.memberDigests.push(digest);
              oldGroup.updatedAt = now;
            }
          }
        }
        if (item.relativePath !== undefined) next.lastRelPath = item.relativePath;
        if (item.fileName !== undefined) next.lastFileName = item.fileName;
        if (active?.root.path) next.lastRootKey = active.root.path.toLowerCase();
        if (!next.lastKind) {
          next.lastKind = inferMockKind(digest, next.lastFileName);
        }
        if (Object.prototype.hasOwnProperty.call(item, "starred") && typeof item.starred === "boolean") {
          next.starred = item.starred;
          next.starredAt = item.starred ? now : null;
        }
        if (Object.prototype.hasOwnProperty.call(item, "excluded") && typeof item.excluded === "boolean") {
          if (item.excluded) {
            next.excluded = true;
            next.excludedAt = now;
            if (Object.prototype.hasOwnProperty.call(item, "excludeReason")) {
              next.excludeReason = String(item.excludeReason ?? "");
            }
            next.excludeHistory.push({ action: "exclude", reason: next.excludeReason, at: now });
          } else {
            next.excluded = false;
            next.restoredAt = now;
            // 恢复时绝不清空 excludeReason
            next.excludeHistory.push({ action: "restore", reason: next.excludeReason, at: now });
          }
        } else if (Object.prototype.hasOwnProperty.call(item, "excludeReason")) {
          next.excludeReason = String(item.excludeReason ?? "");
        }
        if (Object.prototype.hasOwnProperty.call(item, "note")) {
          next.note = String(item.note ?? "");
        }
        if (Object.prototype.hasOwnProperty.call(item, "canonicalRelPath")) {
          next.canonicalRelPath = item.canonicalRelPath ?? null;
        }
        next.updatedAt = now;
        rep.annotationsByDigest[digest] = next;
        updated.push(next);
      }
      saveMockRep(rep);
      return ok({ updated });
    }
    case "ec.replicate_group_save": {
      const rep = loadMockRep();
      const now = new Date().toISOString();
      const id = payload.id == null ? null : Number(payload.id);
      const rawColor = payload.color;
      if (rawColor != null && rawColor !== "" && !/^#[0-9a-fA-F]{6}$/.test(String(rawColor))) {
        return fail("颜色格式无效");
      }
      const members = Array.isArray(payload.members)
        ? (payload.members as { digest: string }[]).map((m) => String(m.digest)).filter(Boolean)
        : null;
      let group: CustomReplicateGroup | undefined;
      if (id == null) {
        const name = String(payload.name ?? "").trim();
        if (!name || name.length > 80) return fail("配方组名称须为 1–80 个字符");
        const newId = rep.nextGroupId++;
        group = {
          id: newId,
          uuid: `mock-grp-${newId}-${Date.now()}`,
          originRootKey: active?.root.path.toLowerCase() ?? "",
          name,
          color: rawColor ? String(rawColor) : null,
          note: String(payload.note ?? ""),
          sortOrder: rep.groups.length,
          memberDigests: [],
          createdAt: now,
          updatedAt: now,
        };
        rep.groups.push(group);
      } else {
        group = rep.groups.find((g) => g.id === id);
        if (!group) return fail("自定义配方组不存在");
        if (Object.prototype.hasOwnProperty.call(payload, "name")) {
          const name = String(payload.name ?? "").trim();
          if (!name || name.length > 80) return fail("配方组名称须为 1–80 个字符");
          group.name = name;
        }
        if (Object.prototype.hasOwnProperty.call(payload, "color")) {
          group.color = rawColor ? String(rawColor) : null;
        }
        if (Object.prototype.hasOwnProperty.call(payload, "note")) {
          group.note = String(payload.note ?? "");
        }
        group.updatedAt = now;
      }
      const evictedFromGroups: number[] = [];
      if (members && members.length) {
        const memberSet = new Set(members);
        for (const other of rep.groups) {
          if (other.id === group.id) continue;
          const before = other.memberDigests.length;
          other.memberDigests = other.memberDigests.filter((d) => !memberSet.has(d));
          if (other.memberDigests.length !== before) evictedFromGroups.push(other.id);
        }
        group.memberDigests = [...new Set([...group.memberDigests, ...members])];
      }
      saveMockRep(rep);
      return ok({ group, evictedFromGroups });
    }
    case "ec.replicate_group_delete": {
      const rep = loadMockRep();
      const id = Number(payload.id);
      const mode = String(payload.mode ?? "revert");
      const targetGroupId = payload.targetGroupId == null ? null : Number(payload.targetGroupId);
      const idx = rep.groups.findIndex((g) => g.id === id);
      if (idx < 0) return fail("自定义配方组不存在");
      const src = rep.groups[idx];
      let movedCount = src.memberDigests.length;
      if (mode === "merge") {
        if (targetGroupId == null || targetGroupId === id) return fail("请选择有效的合并目标组");
        const dst = rep.groups.find((g) => g.id === targetGroupId);
        if (!dst) return fail("合并目标组不存在");
        dst.memberDigests = [...new Set([...dst.memberDigests, ...src.memberDigests])];
        if (!rep.groupPrefs[`custom:${targetGroupId}`]?.repDigest && rep.groupPrefs[`custom:${id}`]?.repDigest) {
          rep.groupPrefs[`custom:${targetGroupId}`] = {
            groupKey: `custom:${targetGroupId}`,
            repDigest: rep.groupPrefs[`custom:${id}`].repDigest,
            note: rep.groupPrefs[`custom:${targetGroupId}`]?.note ?? "",
            updatedAt: new Date().toISOString(),
          };
        }
      }
      rep.groups.splice(idx, 1);
      delete rep.groupPrefs[`custom:${id}`];
      saveMockRep(rep);
      return ok({ deletedId: id, movedCount, targetGroupId: mode === "merge" ? targetGroupId : null });
    }
    case "ec.replicate_group_assign": {
      const rep = loadMockRep();
      const groupId = payload.groupId == null ? null : Number(payload.groupId);
      const resetAll = Boolean(payload.resetAll);
      const pruneEmpty = Boolean(payload.pruneEmptyGroups);
      const members = Array.isArray(payload.members)
        ? (payload.members as { digest: string }[]).map((m) => String(m.digest)).filter(Boolean)
        : [];
      let affectedDigests: string[] = [];
      const prunedGroupIds: number[] = [];
      if (resetAll) {
        const targetSet = members.length ? new Set(members) : null;
        for (const g of rep.groups) {
          if (targetSet) {
            const removed = g.memberDigests.filter((d) => targetSet.has(d));
            affectedDigests.push(...removed);
            g.memberDigests = g.memberDigests.filter((d) => !targetSet.has(d));
          } else {
            affectedDigests.push(...g.memberDigests);
            g.memberDigests = [];
          }
        }
        affectedDigests = [...new Set(affectedDigests)];
      } else {
        const memberSet = new Set(members);
        for (const g of rep.groups) {
          g.memberDigests = g.memberDigests.filter((d) => !memberSet.has(d));
        }
        if (groupId != null) {
          const dst = rep.groups.find((g) => g.id === groupId);
          if (!dst) return fail("自定义配方组不存在");
          dst.memberDigests = [...new Set([...dst.memberDigests, ...members])];
        }
        affectedDigests = [...memberSet];
      }
      if (pruneEmpty) {
        rep.groups = rep.groups.filter((g) => {
          if (g.memberDigests.length === 0) {
            prunedGroupIds.push(g.id);
            delete rep.groupPrefs[`custom:${g.id}`];
            return false;
          }
          return true;
        });
      }
      saveMockRep(rep);
      return ok({ affectedDigests, prunedGroupIds });
    }
    case "ec.replicate_group_rep": {
      const rep = loadMockRep();
      const groupKey = String(payload.groupKey ?? "").trim();
      if (!groupKey) return fail("组标识不能为空");
      const now = new Date().toISOString();
      const prev = rep.groupPrefs[groupKey];
      const pref: GroupPref = {
        groupKey,
        repDigest: Object.prototype.hasOwnProperty.call(payload, "repDigest")
          ? (payload.repDigest ? String(payload.repDigest) : null)
          : (prev?.repDigest ?? null),
        note: Object.prototype.hasOwnProperty.call(payload, "note")
          ? String(payload.note ?? "")
          : (prev?.note ?? ""),
        updatedAt: now,
      };
      rep.groupPrefs[groupKey] = pref;
      saveMockRep(rep);
      return ok({ pref });
    }
    case "ec.replicate_export": {
      const fmt = String(payload.format ?? "xlsx").toLowerCase();
      if (fmt !== "xlsx" && fmt !== "csv") return fail("仅支持导出 xlsx 或 csv 格式");
      const summarySheet = payload.summarySheet as { rows?: unknown[] } | undefined;
      const detailSheet = payload.detailSheet as { rows?: unknown[] } | undefined;
      const path = String(payload.path || `平行电池统计报告.${fmt}`);
      const extraPaths = fmt === "csv" ? [path.replace(/\.csv$/i, "_明细与淘汰清单.csv")] : [];
      return ok({
        path,
        extraPaths,
        summaryRows: Array.isArray(summarySheet?.rows) ? summarySheet.rows.length : 0,
        detailRows: Array.isArray(detailSheet?.rows) ? detailSheet.rows.length : 0,
      });
    }
  }
  return undefined;
}

/** A small synthetic tree for the browser preview. Desktop always uses the Python engine. */
export function mockEcFolder(cmd: string, payload: Record<string, unknown>): EngineResponse<unknown> | undefined {
  const repRes = handleMockReplicate(cmd, payload);
  if (repRes) return repRes;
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
      if (Array.isArray(payload.items)) {
        const reqRootId = payload.rootId == null ? null : Number(payload.rootId);
        if (!ensureDemoRoot(reqRootId) || !active) return fail("跟踪文件夹已切换，请重新选择");
        const version = Number(payload.upToVersion ?? payload.version ?? active.root.version);
        const seen = new Set(active.seen);
        const before = seen.size;
        for (const item of payload.items) {
          const digest = String(item.digest ?? "").toLowerCase();
          const file = demo.find(f => f.id === item.fileId)
            ?? MOCK_HUB_CATALOG_WATCH_FILES.find(f =>
              (Number(item.fileId) === f.id && (!digest || digest === f.digest.toLowerCase()))
              || (digest && digest === f.digest.toLowerCase()));
          if (file && file.introduced <= version && version <= active.root.version && file.changeKind !== "seen"
            && (!digest || digest === file.digest.toLowerCase())) seen.add(file.key);
        }
        const updated = seen.size - before;
        active.seen = [...seen];
        if (updated > 0) active.root.seenRevision += 1;
        store();
        return ok({ ok: true, rootId: active.root.id, version: active.root.version,
          seenRevision: active.root.seenRevision, updated });
      }
      if (!active || active.root.id !== payload.rootId) return fail("跟踪文件夹已切换，请重新选择");
      const scope = String(payload.scopeKey ?? payload.key ?? "");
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
    case "ec.overview_folders": {
      const reqRootId = payload.rootId == null ? null : Number(payload.rootId);
      if (!ensureDemoRoot(reqRootId) || !active) return fail("跟踪文件夹不存在");
      return ok(buildMockFoldersResponse());
    }
    case "ec.watch_unread_summary":
    case "ec.overview_list": {
      const reqRootId = payload.rootId == null ? null : Number(payload.rootId);
      if (!ensureDemoRoot(reqRootId) || !active) return fail("跟踪文件夹不存在");
      const scope = String(payload.scopeKey ?? payload.key ?? "");
      const rawScopeKeys = Array.isArray(payload.scopeKeys) ? (payload.scopeKeys as string[]) : undefined;
      const rawDirectKeys = Array.isArray(payload.directKeys) ? (payload.directKeys as string[]) : undefined;
      const hasMulti = (rawScopeKeys && rawScopeKeys.length > 0) || (rawDirectKeys && rawDirectKeys.length > 0);
      const normMulti = hasMulti ? normalizeMultiScope(rawScopeKeys, rawDirectKeys) : undefined;
      const cursor = Number(payload.cursor ?? 0);
      const limit = Math.min(500, Math.max(1, Number(payload.limit ?? 200)));
      const matchesScope = (file: { key: string; introduced: number }) => {
        if (file.introduced > Math.max(1, active!.root.version)) return false;
        const folderPath = file.key.includes("/") ? file.key.slice(0, file.key.lastIndexOf("/")) : "";
        return matchesScopeFilter(folderPath, {
          scopeKey: scope,
          scopeKeys: normMulti?.scopeKeys,
          directKeys: normMulti?.directKeys,
        });
      };
      const scoped = demo.filter(matchesScope);
      // 与 mockHub 的 EC_CATALOG 演示文件共享同一未读宇宙，避免总览待归类数与收件箱「仅看新加入」口径分叉。
      const unread = [...demo, ...MOCK_HUB_CATALOG_WATCH_FILES]
        .filter(matchesScope)
        .filter(f => f.changeKind !== "seen" && !active!.seen.includes(f.key));
      const annotations = loadMockRep().annotationsByDigest;
      const ignored = new Set<string>();
      try {
        const hub = JSON.parse(localStorage.getItem("xrd-mock-hub-v1") || "{}");
        for (const entry of hub.ignores ?? []) ignored.add(entry.itemKey);
      } catch { /* no saved inbox */ }
      const linkedDigests = new Set<string>();
      try {
        const raw = localStorage.getItem("xrd-mock-hub-v1");
        const hub = raw ? JSON.parse(raw) : null;
        const links = Array.isArray(hub?.ecLinks) ? hub.ecLinks : MOCK_DEFAULT_HUB_EC_LINKS;
        for (const link of links) {
          if (link?.digest) linkedDigests.add(String(link.digest).toLowerCase());
        }
      } catch {
        for (const link of MOCK_DEFAULT_HUB_EC_LINKS) linkedDigests.add(link.digest.toLowerCase());
      }
      const unreadCounts = {
        total: unread.length,
        newCount: unread.filter(f => f.changeKind === "new").length,
        updatedCount: unread.filter(f => f.changeKind === "updated").length,
        excludedOrIgnoredCount: unread.filter(f => annotations[f.digest]?.excluded || ignored.has(`ec:${f.digest}`)).length,
      };
      // 与引擎 overview.py `_unread_counts` 同口径：已剔除不计入已归档变化；已忽略/已剔除的未链接项不算未归类新数据。
      const isExcluded = (f: typeof unread[number]) => Boolean(annotations[f.digest]?.excluded);
      const isIgnoredUnlinked = (f: typeof unread[number]) => ignored.has(`ec:${f.digest}`) && !linkedDigests.has(f.digest.toLowerCase());
      const pendingNewCount = unread.filter(f => f.changeKind === "new" && !linkedDigests.has(f.digest.toLowerCase()) && !isExcluded(f) && !isIgnoredUnlinked(f)).length;
      const linkedNewCount = unread.filter(f => f.changeKind === "new" && linkedDigests.has(f.digest.toLowerCase()) && !isExcluded(f)).length;
      const linkedUpdatedCount = unread.filter(f => f.changeKind === "updated" && linkedDigests.has(f.digest.toLowerCase()) && !isExcluded(f)).length;
      const seenRevision = active.root.seenRevision;
      if (cmd === "ec.watch_unread_summary") return ok({ rootId: active.root.id, version: active.root.version,
        seenRevision, ...unreadCounts, pendingNewCount, linkedNewCount, linkedUpdatedCount,
        activeCount: unread.length - unreadCounts.excludedOrIgnoredCount });
      const matched = !payload.changeFilter ? scoped : unread.filter(f =>
        payload.changeFilter === "new_or_updated" || payload.changeFilter === f.changeKind);
      const slice = matched.slice(cursor, cursor + limit);
      const items = slice.map((file) => {
        const folderPath = file.key.includes("/") ? file.key.slice(0, file.key.lastIndexOf("/")) : "";
        const demoFile = "mtimeNs" in file ? (file as (typeof demo)[number]) : null;
        return {
          fileId: file.id,
          path: `${active!.root.path}\\${file.key.replace(/\//g, "\\")}`,
          relativePath: file.key,
          folderPath,
          fileName: file.key.split("/").pop() ?? file.key,
          kind: file.kind,
          digest: file.digest,
          size: demoFile ? demoFile.size : 256000,
          mtimeNs: demoFile ? demoFile.mtimeNs : nsDaysAgo(2),
          changeKind: active?.seen.includes(file.key) ? "seen" as const : file.changeKind,
          seenRevision: active!.seen.includes(file.key) || file.changeKind === "seen" ? active!.root.seenRevision : null,
          firstSeenAt: demoFile ? demoFile.firstSeenAt : isoDaysAgo(4),
          cacheHint: demoFile ? demoFile.cacheHint : "memory",
        };
      });
      return ok({
        version: active.root.version,
        rootId: active.root.id,
        scopeKey: scope,
        ...(normMulti ? { scopeKeys: normMulti.scopeKeys, directKeys: normMulti.directKeys } : {}),
        seenRevision, unreadCounts,
        total: matched.length,
        items,
        next: cursor + items.length < matched.length ? cursor + items.length : null,
      });
    }
    case "ec.overview_batch": {
      const reqRootId = payload.rootId == null ? null : Number(payload.rootId);
      if (!ensureDemoRoot(reqRootId) || !active) return fail("跟踪文件夹不存在");
      const ids = Array.isArray(payload.ids) ? (payload.ids as number[]) : [];
      const opts = (payload.options as Partial<OverviewOptions> | undefined) ?? {};
      const items = ids.map((id) => {
        if (id === 101) {
          // Match mockHub AM10-10 sample record so browser archive preview shows live cards immediately.
          return {
            fileId: 101,
            path: `${active!.root.path}\\AlMg-10\\AM10-10_0.5C_006_1.cex`,
            relativePath: "AlMg-10/AM10-10_0.5C_006_1.cex",
            folderPath: "AlMg-10",
            fileName: "AM10-10_0.5C_006_1.cex",
            kind: "cex",
            digest: "hub-demo-am10-05c-1",
            size: 421000,
            mtimeNs: nsDaysAgo(3),
            changeKind: "seen",
            firstSeenAt: isoDaysAgo(10),
            cacheSource: "memory",
            cached: true,
            terminalStatus: "completed",
            hasNoDischarge: false,
            status: "ok",
            stale: false,
            summary: {
              programType: "cycling",
              programTypeLabel: "常规循环",
              totalCycles: 203,
              baseCycle: 4,
              endCycle: 203,
              cutoffReached: true,
              massMg: 1.42,
              plannedRateC: 0.5,
              plannedRateLabel: "0.5C",
              voltageWindow: "2.7–4.3V",
              measuredVoltageWindow: "2.70–4.30V",
              firstSqCharge: 204.8,
              firstSqDischarge: 178.4,
              baseSqDischarge: 178.4,
              endSqDischarge: 162.8,
              firstQCharge: 0.2908,
              firstQDischarge: 0.2533,
              baseQDischarge: 0.2533,
              endQDischarge: 0.2312,
              ice: 87.1,
              retention: 91.3,
              meanEfficiency: 99.6,
              lastCycleMayBeRunning: false,
              startTime: "2026-11-13 10:21:03",
              channel: "006",
              rateStages: [],
              activationCount: 3,
              activationRange: "1–3",
            },
          } as unknown as OverviewBatchItem;
        }
        const found = demo.find((file) => file.id === id);
        if (!found) {
          const catFile = MOCK_HUB_CATALOG_WATCH_FILES.find((file) => file.id === id);
          if (catFile) {
            const folderPath = catFile.key.includes("/") ? catFile.key.slice(0, catFile.key.lastIndexOf("/")) : "";
            const fileName = catFile.key.split("/").pop() ?? catFile.key;
            const isSeen = active!.seen.includes(catFile.key) || catFile.changeKind === "seen";
            const baseItem = {
              fileId: catFile.id,
              path: `${active!.root.path}\\${catFile.key.replace(/\//g, "\\")}`,
              relativePath: catFile.key,
              folderPath,
              fileName,
              kind: catFile.kind,
              digest: catFile.digest,
              size: 256000,
              mtimeNs: nsDaysAgo(2),
              changeKind: isSeen ? "seen" as const : catFile.changeKind,
              firstSeenAt: isoDaysAgo(4),
              cacheSource: "memory" as const,
              cached: true,
              status: "ok" as const,
              stale: false,
            };
            if (catFile.kind === "CV") {
              return { ...baseItem, summary: { scanRateVs: 0.0001, measuredSegments: 4, potentialMinV: 2.7, potentialMaxV: 4.3, maxCurrentMa: 0.62, minCurrentMa: -0.58 } } as unknown as OverviewBatchItem;
            }
            if (catFile.kind === "EIS") {
              return { ...baseItem, summary: { freqMinHz: 0.01, freqMaxHz: 100000, highFreqZRealOhm: 3.1, lowFreqZMagOhm: 92, maxNegZImagOhm: 44, fitAmbiguous: false, fitRsOhm: 3.0 } } as unknown as OverviewBatchItem;
            }
            return {
              ...baseItem,
              terminalStatus: catFile.id === 107 ? "no_discharge" : catFile.id === 108 ? "protected_or_abnormal" : "completed",
              hasNoDischarge: catFile.id === 107,
              summary: {
                programType: catFile.id === 102 ? "gitt" : catFile.id === 105 ? "rate_test" : catFile.id === 109 ? "standalone_activation" : "cycling",
                programTypeLabel: catFile.id === 102 ? "GITT" : catFile.id === 105 ? "倍率测试" : catFile.id === 109 ? "纯活化" : "常规循环",
                totalCycles: catFile.id === 107 ? 1 : catFile.id === 108 ? 6 : 45,
                baseCycle: catFile.id === 107 ? 1 : 4,
                endCycle: catFile.id === 107 ? 1 : catFile.id === 108 ? 6 : 45,
                cutoffReached: false,
                massMg: 1.4,
                plannedRateC: catFile.id === 103 || catFile.id === 108 ? 1.0 : 0.5,
                plannedRateLabel: catFile.id === 103 || catFile.id === 108 ? "1C" : "0.5C",
                voltageWindow: "2.7–4.3V",
                measuredVoltageWindow: "2.70–4.30V",
                firstSqCharge: catFile.id === 107 ? 12.4 : catFile.id === 108 ? 52.9 : 206.5,
                firstSqDischarge: catFile.id === 107 ? 0 : catFile.id === 108 ? 6.4 : 180.5,
                baseSqDischarge: catFile.id === 107 ? 0 : catFile.id === 108 ? 6.4 : 180.5,
                endSqDischarge: catFile.id === 107 ? 0 : catFile.id === 108 ? 0.4 : 168.2,
                ice: catFile.id === 107 ? 0 : catFile.id === 108 ? 12.1 : 87.4,
                retention: catFile.id === 107 ? null : catFile.id === 108 ? 6.2 : 93.2,
                meanEfficiency: 99.5,
                lastCycleMayBeRunning: false,
                startTime: "2026-11-18 09:00:00",
                channel: catFile.id === 108 ? "033" : "004",
                rateStages: [],
                activationCount: catFile.id === 109 ? 3 : 3,
                activationRange: "1–3",
              },
            } as unknown as OverviewBatchItem;
          }
          return { fileId: id, status: "error", stale: true, error: "文件已不在当前目录快照中，请重新扫描" } satisfies OverviewBatchItem;
        }
        return { ...buildMockOverviewItem(found, active!.root.path, opts),
          ...(found.changeKind === "updated" && !active!.seen.includes(found.key) && found.kind === "cex"
            ? { prevCycleCount: found.id === 1 ? 10 : 1, prevLastDischargeSpecific: found.id === 1 ? 187 : null } : {}) };
      });
      return ok({
        rootId: active.root.id,
        version: active.root.version,
        seenRevision: active.root.seenRevision,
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
