/** 浏览器开发模式 & 单测使用的总样品库 Mock（localStorage: xrd-mock-hub-v1）。 */

import { MOCK_DEFAULT_EXCLUDED_DIGESTS, mockEcFolder } from "./mockEcFolder";
import { matchesScopeFilter, normalizeMultiScope } from "../features/echem/overview/scopeTree";
import type { EngineResponse } from "../types/engine";
import type {
  HubBatchCreateGroupInput,
  HubCreateAndLinkInput,
  HubCreateAndLinkResult,
  HubLocation,
  HubLinkByFilesInput,
  HubLinkByFilesResult,
  HubUndoBatchResult,
  HubUndoOp,
  HubEcKind,
  HubEcLink,
  HubEcLinkInput,
  HubEcRole,
  HubEcSummarySnapshot,
  HubHealthFlag,
  HubIgnoreReasonCode,
  HubInboxCluster,
  HubInboxEcItem,
  HubInboxIgnore,
  HubInboxIgnoreInput,
  HubInboxPayload,
  HubInboxXrdItem,
  HubLoadPayload,
  HubSample,
  HubScheme,
  HubSchemeSampleRef,
  HubUnlinkedCountPayload,
  HubXrdLink,
  HubXrdRole,
  HubXrdTag,
} from "../types/hub";

const STORAGE_KEY = "xrd-mock-hub-v1";
const hasOwn = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

function ok<T>(data: T): EngineResponse<T> {
  return { ok: true, data };
}
function fail(error: string): EngineResponse<never> {
  return { ok: false, error, detail: "" };
}

interface MockXrdCatalogItem {
  datasetId: number;
  name: string;
  originalFilename: string;
  legacyProjectName: string;
  legacySampleName: string;
  legacyBatchName: string | null;
  pointCount: number;
  importedAt: string;
}

interface MockEcCatalogItem {
  fileId: number;
  digest: string;
  kind: HubEcKind;
  relativePath: string;
  folderPath: string;
  fileName: string;
  size: number;
  mtimeNs: number;
  dupFileCount: number;
  dupPaths: string[];
  cacheReady: boolean;
  summary: HubEcSummarySnapshot;
  clusterTitle: string;
  clusterKey: string;
  clusterSubtitle: string;
  conflictHint?: string;
  changeKind?: "new" | "updated" | "seen";
}

const XRD_CATALOG: MockXrdCatalogItem[] = [
  { datasetId: 1, name: "scan-01.xy", originalFilename: "LFP-500C_scan01.xy", legacyProjectName: "LFP Study", legacySampleName: "LFP-500C", legacyBatchName: null, pointCount: 3501, importedAt: "2026-11-10T08:00:00Z" },
  { datasetId: 2, name: "scan-01.xy", originalFilename: "LFP-450C_scan01.xy", legacyProjectName: "LFP Study", legacySampleName: "LFP-450C", legacyBatchName: "第一批", pointCount: 3501, importedAt: "2026-11-12T09:15:00Z" },
  { datasetId: 3, name: "scan-01.xy", originalFilename: "LFP-400C_scan01.xy", legacyProjectName: "LFP Study", legacySampleName: "LFP-400C", legacyBatchName: "第一批", pointCount: 3501, importedAt: "2026-11-14T11:30:00Z" },
  { datasetId: 4, name: "scan-01.xy", originalFilename: "NCM811-03_post.xy", legacyProjectName: "LFP Study", legacySampleName: "NCM811-03", legacyBatchName: null, pointCount: 3501, importedAt: "2026-11-18T14:20:00Z" },
];

const NS_BASE = 1765000000000000000;

const EC_CATALOG: MockEcCatalogItem[] = [
  {
    fileId: 101,
    digest: "hub-demo-am10-05c-1",
    changeKind: "updated",
    kind: "cex",
    relativePath: "AlMg-10/AM10-10_0.5C_006_1.cex",
    folderPath: "AlMg-10",
    fileName: "AM10-10_0.5C_006_1.cex",
    size: 421000,
    mtimeNs: NS_BASE - 86400e9 * 3,
    dupFileCount: 2,
    dupPaths: ["D:\\DemoData\\AlMg-10\\AM10-10_0.5C_006_1.cex", "D:\\DemoData\\备份\\AM10-10_0.5C_副本.cex"],
    cacheReady: true,
    clusterKey: "almg-10::am10-10",
    clusterTitle: "AM10-10",
    clusterSubtitle: "目录：AlMg-10",
    summary: {
      v: 2,
      programType: "cycling",
      programTypeLabel: "常规循环",
      plannedSummary: "0.1C×3 → 0.5C×200",
      plannedRateC: 0.5,
      plannedRateLabel: "0.5C",
      voltageWindow: "2.7–4.3V",
      measuredVoltageWindow: "2.70–4.30V",
      channel: "006",
      startTime: "2026-11-13 10:21:03",
      massMg: 1.42,
      totalCycles: 203,
      activationCount: 3,
      firstSqCharge: 204.8,
      firstSqDischarge: 178.4,
      baseCycle: 4,
      baseSqDischarge: 178.4,
      endCycle: 203,
      endSqDischarge: 162.8,
      ice: 87.1,
      retention: 91.3,
      terminalStatus: "completed",
      healthFlag: "ok",
      healthReasons: [],
    },
  },
  {
    fileId: 102,
    digest: "hub-demo-am10-gitt-1",
    changeKind: "new",
    kind: "cex",
    relativePath: "AlMg-10/AM10-10_GITT_004_2.cex",
    folderPath: "AlMg-10",
    fileName: "AM10-10_GITT_004_2.cex",
    size: 204000,
    mtimeNs: NS_BASE - 86400e9 * 2,
    dupFileCount: 1,
    dupPaths: ["D:\\DemoData\\AlMg-10\\AM10-10_GITT_004_2.cex"],
    cacheReady: true,
    clusterKey: "almg-10::am10-10",
    clusterTitle: "AM10-10",
    clusterSubtitle: "目录：AlMg-10",
    summary: {
      v: 1,
      programType: "gitt",
      programTypeLabel: "GITT",
      plannedSummary: "0.1C 脉冲 10min / 静置 60min",
      plannedRateC: 0.1,
      plannedRateLabel: "0.1C脉冲",
      voltageWindow: "2.7–4.3V",
      channel: "004",
      startTime: "2026-11-15 09:05:11",
      massMg: 1.38,
      totalCycles: 4,
      firstSqDischarge: 0.0,
      endSqDischarge: 158.2,
      terminalStatus: "completed",
      healthFlag: "ok",
      healthReasons: [],
    },
  },
  {
    fileId: 103,
    digest: "hub-demo-nb1-cyc-1",
    changeKind: "seen",
    kind: "cex",
    relativePath: "Nb-1.20Li/Nb-1-250-770_1C_006_3.cex",
    folderPath: "Nb-1.20Li",
    fileName: "Nb-1-250-770_1C_006_3.cex",
    size: 512000,
    mtimeNs: NS_BASE - 86400e9,
    dupFileCount: 1,
    dupPaths: ["D:\\DemoData\\Nb-1.20Li\\Nb-1-250-770_1C_006_3.cex"],
    cacheReady: true,
    clusterKey: "nb-1.20li::nb-1-250-770",
    clusterTitle: "Nb-1-250-770",
    clusterSubtitle: "目录：Nb-1.20Li",
    summary: {
      v: 2,
      programType: "cycling",
      programTypeLabel: "常规循环",
      plannedSummary: "0.1C×3 → 1C×400",
      plannedRateC: 1.0,
      plannedRateLabel: "1C",
      voltageWindow: "2.7–4.3V",
      measuredVoltageWindow: "2.70–4.30V",
      channel: "006",
      startTime: "2026-11-20 14:11:02",
      massMg: 1.5,
      totalCycles: 204,
      activationCount: 3,
      firstSqCharge: 208.5,
      firstSqDischarge: 181.2,
      baseCycle: 4,
      baseSqDischarge: 181.2,
      endCycle: 204,
      endSqDischarge: 168.5,
      ice: 86.9,
      retention: 93.0,
      terminalStatus: "completed",
      healthFlag: "ok",
      healthReasons: [],
    },
  },
  {
    fileId: 104,
    digest: "hub-demo-nb1-snap-old",
    changeKind: "seen",
    kind: "cex",
    relativePath: "Nb-1.20Li/垃圾性能_Nb-1-250-770_1C_006_3.cex.cex",
    folderPath: "Nb-1.20Li",
    fileName: "垃圾性能_Nb-1-250-770_1C_006_3.cex.cex",
    size: 118000,
    mtimeNs: NS_BASE - 86400e9 * 5,
    dupFileCount: 1,
    dupPaths: ["D:\\DemoData\\Nb-1.20Li\\垃圾性能_Nb-1-250-770_1C_006_3.cex.cex"],
    cacheReady: true,
    clusterKey: "nb-1.20li::nb-1-250-770",
    clusterTitle: "Nb-1-250-770",
    clusterSubtitle: "目录：Nb-1.20Li",
    summary: {
      v: 2,
      programType: "cycling",
      programTypeLabel: "常规循环",
      plannedSummary: "0.1C×3 → 1C×400",
      plannedRateC: 1.0,
      plannedRateLabel: "1C",
      voltageWindow: "2.7–4.3V",
      channel: "006",
      startTime: "2026-11-20 14:11:02",
      massMg: 1.5,
      totalCycles: 11,
      activationCount: 3,
      firstSqCharge: 208.6,
      firstSqDischarge: 179.8,
      baseCycle: 4,
      baseSqDischarge: 179.8,
      endCycle: 11,
      endSqDischarge: 174.1,
      ice: 86.2,
      retention: 96.8,
      terminalStatus: "user_stopped",
      healthFlag: "ok",
      healthReasons: [],
    },
  },
  {
    fileId: 105,
    digest: "hub-demo-nb1-rate-1",
    changeKind: "updated",
    kind: "cex",
    relativePath: "Nb-1.20Li/Nb-1-250-770_倍率_008_1.cex",
    folderPath: "Nb-1.20Li",
    fileName: "Nb-1-250-770_倍率_008_1.cex",
    size: 309000,
    mtimeNs: NS_BASE - 86400e9 * 1.5,
    dupFileCount: 1,
    dupPaths: ["D:\\DemoData\\Nb-1.20Li\\Nb-1-250-770_倍率_008_1.cex"],
    cacheReady: true,
    clusterKey: "nb-1.20li::nb-1-250-770",
    clusterTitle: "Nb-1-250-770",
    clusterSubtitle: "目录：Nb-1.20Li",
    summary: {
      v: 2,
      programType: "rate_test",
      programTypeLabel: "倍率测试",
      plannedSummary: "0.2C → 0.5C → 1C → 2C → 5C",
      plannedRateC: null,
      plannedRateLabel: "0.2–5C",
      voltageWindow: "2.7–4.3V",
      channel: "008",
      startTime: "2026-11-21 10:00:00",
      massMg: 1.45,
      totalCycles: 32,
      activationCount: 0,
      firstSqCharge: 210.9,
      firstSqDischarge: 185.6,
      baseCycle: 1,
      baseSqDischarge: 185.6,
      endCycle: 32,
      endSqDischarge: 121.4,
      ice: 88.0,
      terminalStatus: "completed",
      healthFlag: "ok",
      healthReasons: [],
    },
  },
  {
    fileId: 106,
    digest: "hub-demo-conflict-110",
    changeKind: "new",
    kind: "cex",
    relativePath: "Nb-1.20Li/Nb-1.10Li循环0.5C_033_2.cex",
    folderPath: "Nb-1.20Li",
    fileName: "Nb-1.10Li循环0.5C_033_2.cex",
    size: 294000,
    mtimeNs: NS_BASE - 86400e9 * 4,
    dupFileCount: 1,
    dupPaths: ["D:\\DemoData\\Nb-1.20Li\\Nb-1.10Li循环0.5C_033_2.cex"],
    cacheReady: true,
    clusterKey: "nb-1.20li::nb-1.10li",
    clusterTitle: "Nb-1.10Li",
    clusterSubtitle: "目录：Nb-1.20Li",
    conflictHint: "目录为 1.20Li，文件名含 1.10Li",
    summary: {
      v: 2,
      programType: "cycling",
      programTypeLabel: "常规循环",
      plannedSummary: "0.1C×3 → 0.5C×200",
      plannedRateC: 0.5,
      plannedRateLabel: "0.5C",
      voltageWindow: "2.7–4.3V",
      channel: "033",
      startTime: "2012-03-14 08:22:10",
      clockSuspicious: true,
      massMg: 1.41,
      totalCycles: 120,
      activationCount: 3,
      firstSqCharge: 203.2,
      firstSqDischarge: 173.5,
      baseCycle: 4,
      baseSqDischarge: 173.5,
      endCycle: 120,
      endSqDischarge: 155.1,
      ice: 85.4,
      retention: 89.4,
      terminalStatus: "completed",
      healthFlag: "ok",
      healthReasons: [],
    },
  },
  {
    fileId: 107,
    digest: "hub-demo-nodischarge",
    changeKind: "new",
    kind: "cex",
    relativePath: "Nb-1.20Li/过冲_Nb-1.20Li_033_5.cex",
    folderPath: "Nb-1.20Li",
    fileName: "过冲_Nb-1.20Li_033_5.cex",
    size: 84000,
    mtimeNs: NS_BASE - 86400e9 * 6,
    dupFileCount: 1,
    dupPaths: ["D:\\DemoData\\Nb-1.20Li\\过冲_Nb-1.20Li_033_5.cex"],
    cacheReady: true,
    clusterKey: "nb-1.20li::nb-1.20li-extra",
    clusterTitle: "Nb-1.20Li",
    clusterSubtitle: "目录：Nb-1.20Li · 异常记录",
    summary: {
      v: 1,
      programType: "cycling",
      programTypeLabel: "常规循环",
      plannedSummary: "0.1C×3 → 0.5C×200",
      plannedRateC: 0.5,
      plannedRateLabel: "0.5C",
      voltageWindow: "2.7–4.3V",
      channel: "033",
      startTime: "2012-03-16 11:08:40",
      clockSuspicious: true,
      massMg: 1.4,
      totalCycles: 1,
      firstSqDischarge: null,
      endSqDischarge: null,
      ice: null,
      terminalStatus: "no_discharge",
      healthFlag: "no_discharge",
      healthReasons: ["未完成有效放电工步"],
    },
  },
  {
    fileId: 108,
    digest: "hub-demo-deadcell",
    changeKind: "seen",
    kind: "cex",
    relativePath: "Nb-1.20Li/没容量_Nb-1-250-770_033_6.cex",
    folderPath: "Nb-1.20Li",
    fileName: "没容量_Nb-1-250-770_033_6.cex",
    size: 92000,
    mtimeNs: NS_BASE - 86400e9 * 7,
    dupFileCount: 1,
    dupPaths: ["D:\\DemoData\\Nb-1.20Li\\没容量_Nb-1-250-770_033_6.cex"],
    cacheReady: true,
    clusterKey: "nb-1.20li::nb-1-250-770",
    clusterTitle: "Nb-1-250-770",
    clusterSubtitle: "目录：Nb-1.20Li",
    summary: {
      v: 2,
      programType: "cycling",
      programTypeLabel: "常规循环",
      plannedSummary: "0.1C×3 → 1C×400",
      plannedRateC: 1.0,
      plannedRateLabel: "1C",
      voltageWindow: "2.7–4.3V",
      channel: "033",
      startTime: "2012-03-17 09:42:15",
      clockSuspicious: true,
      massMg: 1.48,
      totalCycles: 6,
      activationCount: 3,
      firstSqCharge: 52.9,
      firstSqDischarge: 6.4,
      baseCycle: 4,
      baseSqDischarge: 6.4,
      endCycle: 6,
      endSqDischarge: 0.4,
      ice: 12.1,
      retention: 6.2,
      terminalStatus: "protected_or_abnormal",
      healthFlag: "dead",
      healthReasons: ["首圈放电比容量极低 (6.4 mAh/g)"],
    },
  },
  {
    fileId: 109,
    digest: "hub-demo-activation",
    changeKind: "new",
    kind: "cex",
    relativePath: "AlMg-10/AM10-10_纯活化_002_1.cex",
    folderPath: "AlMg-10",
    fileName: "AM10-10_纯活化_002_1.cex",
    size: 132000,
    mtimeNs: NS_BASE - 86400e9 * 2.5,
    dupFileCount: 1,
    dupPaths: ["D:\\DemoData\\AlMg-10\\AM10-10_纯活化_002_1.cex"],
    cacheReady: true,
    clusterKey: "almg-10::am10-10",
    clusterTitle: "AM10-10",
    clusterSubtitle: "目录：AlMg-10",
    summary: {
      v: 2,
      programType: "standalone_activation",
      programTypeLabel: "纯活化",
      plannedSummary: "0.1C×3",
      plannedRateC: 0.1,
      plannedRateLabel: "0.1C",
      voltageWindow: "2.7–4.3V",
      channel: "002",
      startTime: "2026-11-12 08:30:00",
      massMg: 1.39,
      totalCycles: 3,
      activationCount: 3,
      firstSqCharge: 217.0,
      firstSqDischarge: 192.3,
      baseCycle: 1,
      baseSqDischarge: 192.3,
      endCycle: 3,
      endSqDischarge: 189.8,
      ice: 88.6,
      terminalStatus: "completed",
      healthFlag: "ok",
      healthReasons: [],
    },
  },
  {
    fileId: 110,
    digest: "hub-demo-cv-1",
    changeKind: "new",
    kind: "CV",
    relativePath: "伏安/CV_Nb1_0.1mVs.txt",
    folderPath: "伏安",
    fileName: "CV_Nb1_0.1mVs.txt",
    size: 18400,
    mtimeNs: NS_BASE - 86400e9,
    dupFileCount: 1,
    dupPaths: ["D:\\DemoData\\伏安\\CV_Nb1_0.1mVs.txt"],
    cacheReady: true,
    clusterKey: "伏安::cv-nb1",
    clusterTitle: "CV_Nb1",
    clusterSubtitle: "目录：伏安",
    summary: {
      v: 1,
      programType: "cv",
      programTypeLabel: "CV",
      voltageWindow: "2.8–4.3V",
      pointCount: 400,
      scanRateVs: 0.0001,
      healthFlag: "ok",
      healthReasons: [],
    },
  },
  {
    fileId: 111,
    digest: "hub-demo-eis-1",
    changeKind: "seen",
    kind: "EIS",
    relativePath: "阻抗/EIS_AM10_循环前.txt",
    folderPath: "阻抗",
    fileName: "EIS_AM10_循环前.txt",
    size: 9800,
    mtimeNs: NS_BASE - 86400e9 * 1.2,
    dupFileCount: 1,
    dupPaths: ["D:\\DemoData\\阻抗\\EIS_AM10_循环前.txt"],
    cacheReady: true,
    clusterKey: "阻抗::eis-am10",
    clusterTitle: "EIS_AM10",
    clusterSubtitle: "目录：阻抗",
    summary: {
      v: 1,
      programType: "eis",
      programTypeLabel: "EIS",
      freqRangeHz: "0.01 Hz–100 kHz",
      pointCount: 54,
      healthFlag: "ok",
      healthReasons: [],
    },
  },
];

interface StoredHubState {
  nextSchemeId: number;
  nextSampleId: number;
  nextXrdLinkId: number;
  schemes: HubScheme[];
  samples: HubSample[];
  refs: HubSchemeSampleRef[];
  xrdLinks: {
    id: number;
    sampleId: number;
    datasetId: number;
    role: HubXrdRole;
    isPrimary: boolean;
    note: string;
    addedAt: string;
    updatedAt: string;
  }[];
  ecLinks: {
    digest: string;
    sampleId: number;
    kind: HubEcKind;
    role: HubEcRole;
    isPrimary: boolean;
    note: string;
    lastRootKey: string;
    lastRelKey: string;
    lastRelPath: string;
    lastFileName: string;
    lastSize: number | null;
    lastMtimeNs: number | null;
    seenDigest?: string | null;
    summary: HubEcSummarySnapshot;
    summaryUpdatedAt: string | null;
    addedAt: string;
    updatedAt: string;
  }[];
  ignores: HubInboxIgnore[];
}

let lastWriteMs = 0;
function nowIso(): string {
  lastWriteMs = Math.max(Date.now(), lastWriteMs + 1);
  return new Date(lastWriteMs).toISOString();
}

function createSeedState(): StoredHubState {
  const ts = "2026-11-20T08:00:00.000Z";
  return {
    nextSchemeId: 3,
    nextSampleId: 4,
    nextXrdLinkId: 3,
    schemes: [
      { id: 1, uuid: "mock-hub-scheme-1", name: "AlMg 比例筛选", color: "#007aff", note: "评估不同 Al/Mg 共掺杂比例对层状结构与循环稳定性的影响", sortOrder: 0, createdAt: ts, updatedAt: ts },
      { id: 2, uuid: "mock-hub-scheme-2", name: "Nb 体相掺杂", color: "#af52de", note: "1 mol% Nb 掺杂及锂配比 1.10/1.20 对比", sortOrder: 1, createdAt: ts, updatedAt: ts },
    ],
    samples: [
      { id: 1, uuid: "mock-hub-sample-1", schemeId: 1, name: "AM10-10", formula: "LiNi0.90Co0.04Mn0.04Al0.01Mg0.01O2", processNote: "一次烧结 750 ℃ / 12 h，O₂ 气氛", color: "#007aff", sortOrder: 0, createdAt: ts, updatedAt: ts },
      { id: 2, uuid: "mock-hub-sample-2", schemeId: 1, name: "空白对照样", formula: "LiNi0.90Co0.05Mn0.05O2", processNote: "同批未掺杂基线母粉，750 ℃ / 12 h", color: "#34c759", sortOrder: 1, createdAt: ts, updatedAt: ts },
      { id: 3, uuid: "mock-hub-sample-3", schemeId: 2, name: "Nb-1-250-770", formula: "LiNi0.90Co0.05Mn0.04Nb0.01O2", processNote: "250 ℃ 预烧 → 770 ℃ 主烧结，1.20 倍配锂", color: "#af52de", sortOrder: 0, createdAt: ts, updatedAt: ts },
    ],
    refs: [
      { schemeId: 2, sampleId: 2, refLabel: "空白对照", sortOrder: 0, addedAt: ts },
    ],
    xrdLinks: [
      { id: 1, sampleId: 1, datasetId: 1, role: "as_prepared", isPrimary: true, note: "原始烧结粉", addedAt: ts, updatedAt: ts },
      { id: 2, sampleId: 2, datasetId: 2, role: "as_prepared", isPrimary: true, note: "基线对照原始粉", addedAt: ts, updatedAt: ts },
    ],
    ecLinks: [
      {
        digest: "hub-demo-am10-05c-1",
        sampleId: 1,
        kind: "cex",
        role: "cycling",
        isPrimary: true,
        note: "主力常规循环",
        lastRootKey: "demo-root",
        lastRelKey: "almg-10/am10-10_0.5c_006_1.cex",
        lastRelPath: "AlMg-10/AM10-10_0.5C_006_1.cex",
        lastFileName: "AM10-10_0.5C_006_1.cex",
        lastSize: 421000,
        lastMtimeNs: NS_BASE - 86400e9 * 3,
        seenDigest: "updated",
        summary: EC_CATALOG[0].summary,
        summaryUpdatedAt: ts,
        addedAt: ts,
        updatedAt: ts,
      },
      {
        digest: "hub-demo-offline-snapshot",
        sampleId: 1,
        kind: "cex",
        role: "rate_test",
        isPrimary: false,
        note: "早期归档记录（移动磁盘未挂载）",
        lastRootKey: "old-usb",
        lastRelKey: "backup/am10-10_rate_old.cex",
        lastRelPath: "backup/AM10-10_rate_old.cex",
        lastFileName: "AM10-10_rate_old.cex",
        lastSize: 312000,
        lastMtimeNs: NS_BASE - 86400e9 * 30,
        seenDigest: "seen",
        summary: {
          v: 1,
          programType: "rate_test",
          programTypeLabel: "倍率测试",
          plannedSummary: "0.2C → 1C → 5C",
          plannedRateLabel: "0.2–5C",
          voltageWindow: "2.7–4.3V",
          channel: "009",
          startTime: "2026-10-18 11:00:00",
          massMg: 1.44,
          totalCycles: 30,
          firstSqDischarge: 184.2,
          endSqDischarge: 129.5,
          ice: 87.8,
          terminalStatus: "completed",
          healthFlag: "ok",
          healthReasons: [],
        },
        summaryUpdatedAt: ts,
        addedAt: ts,
        updatedAt: ts,
      },
    ],
    ignores: [],
  };
}

let memoryState: StoredHubState | null = null;

function readState(): StoredHubState {
  if (memoryState) return memoryState;
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as StoredHubState;
        if (parsed && Array.isArray(parsed.schemes) && Array.isArray(parsed.samples)) {
          memoryState = parsed;
          return parsed;
        }
      }
    }
  } catch {
    /* ignore storage errors */
  }
  memoryState = createSeedState();
  return memoryState;
}

function writeState(state: StoredHubState): void {
  memoryState = state;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    /* ignore storage errors */
  }
}

export function resetMockHubState(): void {
  memoryState = createSeedState();
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

function hydrateXrdLink(raw: StoredHubState["xrdLinks"][number]): HubXrdLink {
  const cat = XRD_CATALOG.find((x) => x.datasetId === raw.datasetId);
  return {
    ...raw,
    datasetName: cat?.name ?? `dataset-${raw.datasetId}.xy`,
    originalFilename: cat?.originalFilename ?? `dataset-${raw.datasetId}.xy`,
    legacyProjectName: cat?.legacyProjectName ?? "LFP Study",
    legacySampleName: cat?.legacySampleName ?? "未知实验",
    legacyBatchName: cat?.legacyBatchName ?? null,
    pointCount: cat?.pointCount ?? null,
    importedAt: cat?.importedAt ?? raw.addedAt,
  };
}

/** 读取 mockEcFolder 的已读状态（active.seen 存的是相对路径 key），与「标为已读」保持一致。 */
function readMockSeenKeys(): Set<string> {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem("xrd-mock-ec-watch") : null;
    if (!raw) return new Set();
    const roots = JSON.parse(raw) as { seen?: string[] }[];
    const activeRoot = Array.isArray(roots) && roots.length ? roots[roots.length - 1] : null;
    return new Set((activeRoot?.seen ?? []).map((k) => String(k).replace(/\\/g, "/").toLowerCase()));
  } catch {
    return new Set();
  }
}

function catChangeKind(
  cat: Pick<MockEcCatalogItem, "relativePath" | "changeKind"> | undefined,
  seenKeys: ReadonlySet<string>,
): "new" | "updated" | "seen" {
  if (!cat) return "seen";
  if (seenKeys.has(cat.relativePath.replace(/\\/g, "/").toLowerCase())) return "seen";
  return cat.changeKind ?? "seen";
}

function hydrateEcLink(raw: StoredHubState["ecLinks"][number], seenKeys: ReadonlySet<string> = readMockSeenKeys()): HubEcLink {
  const cat = catalog.find((x) => x.digest === raw.digest);
  const online = Boolean(cat);
  const excludedDigests = readMockExcludedDigests();
  const isSeen = Boolean(cat && seenKeys.has(cat.relativePath.replace(/\\/g, "/").toLowerCase()));
  const seenDigest = raw.seenDigest === undefined ? (cat?.changeKind ?? "seen") : raw.seenDigest;
  const changeKind: "new" | "updated" | "seen" = !online || !cat || isSeen
    ? "seen"
    : !seenDigest || seenDigest === "new"
      ? "new"
      : seenDigest === "updated"
        ? "updated"
        : "seen";
  return {
    ...raw,
    matchSource: online ? "digest" : "offline",
    currentFileId: cat?.fileId ?? null,
    currentDigest: cat?.digest ?? null,
    currentPath: cat ? `D:\\DemoData\\${cat.relativePath.replace(/\//g, "\\")}` : null,
    currentRelPath: cat?.relativePath ?? null,
    online,
    changeKind,
    excluded: excludedDigests.has(raw.digest.toLowerCase()) || Boolean(cat && excludedDigests.has(cat.digest.toLowerCase())),
  };
}

function buildXrdTags(state: StoredHubState): Record<number, HubXrdTag[]> {
  const out: Record<number, HubXrdTag[]> = {};
  for (const link of state.xrdLinks) {
    const sample = state.samples.find((s) => s.id === link.sampleId);
    const scheme = sample ? state.schemes.find((sc) => sc.id === sample.schemeId) : undefined;
    if (!sample || !scheme) continue;
    const arr = out[link.datasetId] ?? [];
    arr.push({
      sampleId: sample.id,
      sampleName: sample.name,
      schemeId: scheme.id,
      schemeName: scheme.name,
      role: link.role,
      isPrimary: link.isPrimary,
    });
    out[link.datasetId] = arr;
  }
  return out;
}

const HEALTH_RANK: Record<HubHealthFlag, number> = {
  ok: 4,
  warning: 3,
  dead: 2,
  no_discharge: 1,
};

function computeSnapshots(items: HubInboxEcItem[], linkedDigests: Set<string>) {
  const groups = new Map<string, HubInboxEcItem[]>();
  for (const item of items) {
    const ch = (item.summary?.channel ?? "").trim();
    const st = (item.summary?.startTime ?? "").trim();
    if (!ch || !st || st.length < 16) continue;
    const key = `${ch}@${st}`;
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  for (const [key, list] of groups.entries()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => {
      const la = linkedDigests.has(a.digest) ? 1 : 0;
      const lb = linkedDigests.has(b.digest) ? 1 : 0;
      if (la !== lb) return lb - la;
      const ha = HEALTH_RANK[a.summary?.healthFlag ?? "ok"] ?? 0;
      const hb = HEALTH_RANK[b.summary?.healthFlag ?? "ok"] ?? 0;
      if (ha !== hb) return hb - ha;
      const ca = a.summary?.totalCycles ?? 0;
      const cb = b.summary?.totalCycles ?? 0;
      if (ca !== cb) return cb - ca;
      if (a.mtimeNs !== b.mtimeNs) return b.mtimeNs - a.mtimeNs;
      const ea = /\.cex\.cex$|_edit/i.test(a.fileName) ? 1 : 0;
      const eb = /\.cex\.cex$|_edit/i.test(b.fileName) ? 1 : 0;
      if (ea !== eb) return ea - eb;
      return a.fileName.length - b.fileName.length || a.fileName.localeCompare(b.fileName);
    });
    const keeper = sorted[0];
    for (const item of sorted) {
      item.snapshotGroupKey = key;
      item.snapshotKeeperDigest = keeper.digest;
      if (item.digest === keeper.digest) {
        item.snapshotRole = "keeper";
        item.snapshotReasons = ["建议保留此主版本"];
      } else {
        item.snapshotRole = "duplicate";
        const reasons: string[] = [];
        if (/\.cex\.cex$/i.test(item.fileName)) reasons.push("同通道同启动时间 · 早期快照 (.cex.cex)");
        else if (/_edit/i.test(item.fileName)) reasons.push("同通道同启动时间 · 重编辑版本 (_Edit)");
        else reasons.push("同通道同启动时间 · 重复快照");
        item.snapshotReasons = reasons;
      }
    }
  }
}

function buildLoadPayload(state: StoredHubState, rootId: number | null): HubLoadPayload {
  const ignoreMap = new Map(state.ignores.map((i) => [i.itemKey, i]));
  const linkByDigest = new Map(state.ecLinks.map((l) => [l.digest, l]));
  const sampleNameById = new Map(state.samples.map((s) => [s.id, s.name]));
  const seenKeys = readMockSeenKeys();
  const excludedDigests = readMockExcludedDigests();
  const resolvedEcByFileId: HubLoadPayload["resolvedEcByFileId"] = {};
  for (const cat of catalog) {
    const link = linkByDigest.get(cat.digest);
    const ign = ignoreMap.get(`ec:${cat.digest}`);
    resolvedEcByFileId[cat.fileId] = {
      fileId: cat.fileId,
      digest: cat.digest,
      relativePath: cat.relativePath,
      kind: cat.kind,
      matchedDigest: cat.digest,
      matchSource: "digest",
      sampleId: link?.sampleId ?? null,
      sampleName: link ? (sampleNameById.get(link.sampleId) ?? null) : null,
      linkId: link?.digest ?? null,
      ignored: Boolean(ign),
      ...(ign ? { ignoreReasonCode: ign.reasonCode } : {}),
      changeKind: link ? hydrateEcLink(link, seenKeys).changeKind : catChangeKind(cat, seenKeys),
      excluded: excludedDigests.has(cat.digest.toLowerCase()),
    };
  }
  return {
    rootId,
    rootKey: "demo-root",
    schemes: [...state.schemes].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id),
    samples: [...state.samples].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id),
    refs: [...state.refs],
    xrdLinks: state.xrdLinks.map(hydrateXrdLink),
    ecLinks: state.ecLinks.map((link) => hydrateEcLink(link, seenKeys)),
    ignores: [...state.ignores],
    xrdTagsByDatasetId: buildXrdTags(state),
    resolvedEcByFileId,
    migratedLegacyGroupCount: 0,
  };
}

function readMockExcludedDigests(): Set<string> {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem("xrd-mock-ec-replicates") : null;
    if (!raw) {
      // 尚未写入本地存储前，与 mockEcFolder 默认预置剔除项保持一致，避免首次剔除计数跳变
      return new Set(MOCK_DEFAULT_EXCLUDED_DIGESTS ?? []);
    }
    const parsed = JSON.parse(raw) as { annotationsByDigest?: Record<string, { excluded?: boolean }> };
    const out = new Set<string>();
    const map = parsed?.annotationsByDigest;
    if (map && typeof map === "object") {
      for (const [digest, ann] of Object.entries(map)) {
        if (ann?.excluded === true) out.add(digest);
      }
    }
    return out;
  } catch {
    return new Set(MOCK_DEFAULT_EXCLUDED_DIGESTS ?? []);
  }
}

function folderConflictHint(folderPath: string, fileNames: string[]): boolean {
  const parts = (text: string) => {
    const normal = text.normalize("NFKC");
    const li = normal.match(/(\d+(?:\.\d+)?)\s*li(?![a-z])/i);
    const bi = normal.match(/(\d+(?:\.\d+)?)\s*bi\s*(\d+(?:\.\d+)?)/i);
    return [li && `${Number(li[1]).toFixed(2)}Li`, bi && `${Number(bi[1])}bi${Number(bi[2])}`];
  };
  const fp = parts(folderPath);
  for (const name of fileNames) {
    const f = parts(name);
    if (fp.some((v, n) => v && f[n] && v !== f[n])) return true;
  }
  return false;
}

function buildInboxPayload(
  state: StoredHubState,
  rootId: number | null,
  scope?: { scopeKey?: string; scopeKeys?: string[]; directKeys?: string[] },
): HubInboxPayload & { excludedUnlinkedEcCount: number } {
  const linkByDigest = new Map(state.ecLinks.map((l) => [l.digest, l]));
  const ignoreMap = new Map(state.ignores.map((i) => [i.itemKey, i]));
  const excludedDigests = readMockExcludedDigests();
  // 先解析一次目录，让补充的监控文件（如 A01 新加入）也按已读状态给出 changeKind
  const seenKeys = readMockSeenKeys();
  const linkChange = new Map<string, "new" | "updated" | "seen">();
  for (const link of state.ecLinks) {
    const kind = hydrateEcLink(link, seenKeys).changeKind;
    if (kind) linkChange.set(link.digest, kind);
  }
  const hasMulti = Boolean((scope?.scopeKeys?.length ?? 0) > 0 || (scope?.directKeys?.length ?? 0) > 0);
  const normMulti = hasMulti ? normalizeMultiScope(scope?.scopeKeys, scope?.directKeys) : undefined;
  const scopeFilter = {
    scopeKey: scope?.scopeKey ?? "",
    scopeKeys: normMulti?.scopeKeys,
    directKeys: normMulti?.directKeys,
  };

  const byDigest = new Map<string, MockEcCatalogItem>();
  for (const cat of catalog) {
    if (!matchesScopeFilter(cat.folderPath, scopeFilter)) continue;
    const current = byDigest.get(cat.digest);
    if (!current || current.relativePath.length > cat.relativePath.length) byDigest.set(cat.digest, cat);
  }
  const ecItems: HubInboxEcItem[] = [...byDigest.values()].map((cat) => {
    const itemKey = `ec:${cat.digest}`;
    const link = linkByDigest.get(cat.digest);
    const ign = ignoreMap.get(itemKey) ?? null;
    return {
      itemKey,
      fileId: cat.fileId,
      digest: cat.digest,
      kind: cat.kind,
      path: `D:\\DemoData\\${cat.relativePath.replace(/\//g, "\\")}`,
      relativePath: cat.relativePath,
      folderPath: cat.folderPath,
      fileName: cat.fileName,
      size: cat.size,
      mtimeNs: cat.mtimeNs,
      dupFileCount: cat.dupFileCount,
      dupPaths: [...cat.dupPaths],
      state: link ? "linked" : ign ? "ignored" : excludedDigests.has(cat.digest) ? "excluded" : "pending",
      linkedSampleId: link?.sampleId ?? null,
      ignoreInfo: ign,
      changeKind: link ? (linkChange.get(cat.digest) ?? "seen") : catChangeKind(cat, seenKeys),
      cacheReady: cat.cacheReady,
      summary: { ...cat.summary },
      snapshotGroupKey: null,
      snapshotRole: null,
      snapshotKeeperDigest: null,
      snapshotReasons: [],
      clusterKey: "",
    };
  });

  computeSnapshots(ecItems, new Set(linkByDigest.keys()));

  // 与后端 build_ec_clusters 一致：严格按 (state, 直接父文件夹) 打包，不同状态互不混包。
  const clusterMap = new Map<string, { title: string; subtitle: string; items: HubInboxEcItem[] }>();
  for (const item of ecItems) {
    if (item.state === "excluded") continue;
    const folderNorm = item.folderPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
    const clusterKey = `${item.state}::${folderNorm || "__root__"}`;
    item.clusterKey = clusterKey;
    const folderPath = item.folderPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const title = folderPath ? folderPath.slice(folderPath.lastIndexOf("/") + 1) : "根目录直属文件";
    const subtitle = folderPath || "根目录";
    const existing = clusterMap.get(clusterKey);
    if (existing) existing.items.push(item);
    else clusterMap.set(clusterKey, { title, subtitle, items: [item] });
  }

  const ecClusters: HubInboxCluster[] = [];
  for (const [clusterKey, entry] of [...clusterMap.entries()].sort((a, b) =>
    a[1].subtitle.localeCompare(b[1].subtitle, "zh") || a[1].title.localeCompare(b[1].title, "zh"))) {
    const programCounts: Record<string, number> = {};
    const rates = new Set<string>();
    let validCount = 0;
    let deadOrEmptyCount = 0;
    let snapshotDupCount = 0;
    let conflictHint = "";
    for (const item of entry.items) {
      const pLabel = item.summary?.programTypeLabel ?? item.kind;
      programCounts[pLabel] = (programCounts[pLabel] ?? 0) + 1;
      if (item.summary?.plannedRateLabel) rates.add(item.summary.plannedRateLabel);
      const hf = item.summary?.healthFlag ?? "ok";
      if (hf === "no_discharge" || hf === "dead") deadOrEmptyCount += 1;
      else if (item.snapshotRole !== "duplicate") validCount += 1;
      if (item.snapshotRole === "duplicate") snapshotDupCount += 1;
      // 与后端一致：错放提示只在本包成员之间比对，不把别包/别状态的提示带过来
      const meta = byDigest.get(item.digest);
      if (meta?.conflictHint && folderConflictHint(entry.subtitle, entry.items.map((i) => i.fileName))) {
        conflictHint = meta.conflictHint;
      }
    }
    ecClusters.push({
      clusterKey,
      title: entry.title,
      subtitle: entry.subtitle,
      itemKeys: entry.items.map((i) => i.itemKey),
      hasConflictHint: Boolean(conflictHint),
      conflictHint,
      programCounts,
      rateLabels: [...rates],
      validCount,
      deadOrEmptyCount,
      snapshotDupCount,
    });
  }

  const xrdItems: HubInboxXrdItem[] = XRD_CATALOG.map((cat) => {
    const itemKey = `xrd:${cat.datasetId}`;
    const linkedSampleIds = state.xrdLinks.filter((l) => l.datasetId === cat.datasetId).map((l) => l.sampleId);
    const ign = ignoreMap.get(itemKey) ?? null;
    return {
      itemKey,
      datasetId: cat.datasetId,
      name: cat.name,
      originalFilename: cat.originalFilename,
      legacyProjectName: cat.legacyProjectName,
      legacySampleName: cat.legacySampleName,
      legacyBatchName: cat.legacyBatchName,
      pointCount: cat.pointCount,
      importedAt: cat.importedAt,
      state: linkedSampleIds.length > 0 ? "linked" : ign ? "ignored" : "pending",
      linkedSampleIds,
      ignoreInfo: ign,
    };
  });

  // 未归类但已手动剔除的电池不再在顶部「待归类」里催归类，恢复后自动回到待归类
  const excludedUnlinkedEcCount = ecItems.filter((i) => i.state === "excluded").length;
  const pendingEc = ecItems.filter((i) => i.state === "pending");
  const ecPhysicalPending = pendingEc.reduce((sum, i) => sum + Math.max(1, i.dupFileCount), 0);
  const ecShaDupSkipped = ecPhysicalPending - pendingEc.length;
  const noDischargeKeys = pendingEc.filter((i) => i.summary?.healthFlag === "no_discharge").map((i) => i.itemKey);
  const deadCellKeys = pendingEc.filter((i) => i.summary?.healthFlag === "dead").map((i) => i.itemKey);
  const snapshotDupKeys = pendingEc.filter((i) => i.snapshotRole === "duplicate").map((i) => i.itemKey);
  const ecSnapshotDupPending = pendingEc.filter(
    (i) => i.summary?.healthFlag !== "no_discharge" && i.summary?.healthFlag !== "dead" && i.snapshotRole === "duplicate",
  ).length;
  const ecValidPending = pendingEc.length - noDischargeKeys.length - deadCellKeys.length - ecSnapshotDupPending;

  return {
    rootId: rootId ?? 1,
    rootPath: "D:\\DemoData",
    rootVersion: 1,
    scopeKey: scope?.scopeKey ?? "",
    ...(normMulti ? { scopeKeys: normMulti.scopeKeys, directKeys: normMulti.directKeys } : {}),
    ecItems,
    ecClusters,
    xrdItems,
    prescreen: {
      noDischargeKeys,
      deadCellKeys,
      snapshotDupKeys,
    },
    counts: {
      ecPhysicalPending,
      ecShaDupSkipped,
      ecPending: pendingEc.length,
      ecLinked: ecItems.filter((i) => i.state === "linked").length,
      ecIgnored: ecItems.filter((i) => i.state === "ignored").length,
      ecNoDischargePending: noDischargeKeys.length,
      ecDeadPending: deadCellKeys.length,
      ecSnapshotDupPending,
      ecSnapshotDupAllPending: snapshotDupKeys.length,
      ecValidPending,
      xrdPending: xrdItems.filter((i) => i.state === "pending").length,
      xrdLinked: xrdItems.filter((i) => i.state === "linked").length,
      xrdIgnored: xrdItems.filter((i) => i.state === "ignored").length,
    },
    excludedUnlinkedEcCount,
  };
}

// The overview demo uses a separate watch catalogue. Resolve its actual file IDs,
// including physical SHA copies, even if the inbox has never been opened.
let catalog = EC_CATALOG;
function resolveCatalog(rootId: number | null): MockEcCatalogItem[] {
  const watch = mockEcFolder("ec.watch_state", {});
  const activeId = watch?.ok ? (watch.data as { root?: { id: number } }).root?.id : null;
  if (!activeId || (rootId != null && rootId !== activeId)) return EC_CATALOG;
  const list = mockEcFolder("ec.overview_list", { rootId: activeId });
  if (!list?.ok) return EC_CATALOG;
  const ids = (list.data as { items: { fileId: number }[] }).items.map((row) => row.fileId);
  const batch = mockEcFolder("ec.overview_batch", { rootId: activeId, ids });
  if (!batch?.ok) return EC_CATALOG;
  const rows = (batch.data as { items: (MockEcCatalogItem & { path: string })[] }).items;
  return [...EC_CATALOG, ...rows.map((row) => {
    const dupPaths = rows.filter((r) => r.digest === row.digest).map((r) => r.path);
    return { ...row, summary: { ...row.summary, v: 1 }, cacheReady: !!row.summary,
      dupPaths, dupFileCount: dupPaths.length, clusterKey: "",
      clusterTitle: row.folderPath, clusterSubtitle: row.folderPath,
      changeKind: (row.changeKind ?? "seen") as "new" | "updated" | "seen" };
  })];
}

function rememberIgnore(state: StoredHubState, itemKey: string, undoOps: HubUndoOp[]) {
  const prev = state.ignores.find((i) => i.itemKey === itemKey);
  if (prev) undoOps.push({ kind: "reignore", itemKey, snapshot: JSON.stringify(prev) });
}

function undoOne(state: StoredHubState, op: HubUndoOp) {
  switch (op.kind) {
    case "unlink_ec":
    case "relink_ec": {
      const index = state.ecLinks.findIndex((l) => l.digest === op.digest && l.sampleId === op.sampleId
        && (op.updatedAt == null || op.updatedAt === l.updatedAt));
      if (index < 0) throw Error("电化学关联已变更或不存在");
      if (op.kind === "unlink_ec") state.ecLinks.splice(index, 1);
      else {
        const old = JSON.parse(op.snapshot) as StoredHubState["ecLinks"][number];
        if (old.digest !== op.digest || !state.samples.some((s) => s.id === old.sampleId)) throw Error("原样品已删除");
        state.ecLinks[index] = old;
      }
      break;
    }
    case "unlink_xrd": {
      const index = state.xrdLinks.findIndex((l) => l.sampleId === op.sampleId && l.datasetId === op.datasetId
        && (op.linkId == null || op.linkId === l.id) && (op.updatedAt == null || op.updatedAt === l.updatedAt));
      if (index < 0) throw Error("XRD 关联已变更或不存在");
      state.xrdLinks.splice(index, 1);
      break;
    }
    case "restore_ignore": {
      const index = state.ignores.findIndex((i) => i.itemKey === op.itemKey && (op.ignoredAt == null || i.ignoredAt === op.ignoredAt));
      if (index < 0) throw Error("忽略记录已变更或不存在");
      state.ignores.splice(index, 1);
      break;
    }
    case "reignore": {
      const old = JSON.parse(op.snapshot) as HubInboxIgnore;
      if (old.itemKey !== op.itemKey || state.ignores.some((i) => i.itemKey === op.itemKey)
        || state.ecLinks.some((l) => l.digest === old.digest) || state.xrdLinks.some((l) => l.datasetId === old.datasetId)) {
        throw Error("该项已归入样品或已重新忽略");
      }
      state.ignores.push(old);
      break;
    }
    case "delete_sample_if_empty": {
      const index = state.samples.findIndex((s) => s.id === op.sampleId && (op.uuid == null || op.uuid === s.uuid));
      if (index < 0 || [...state.ecLinks, ...state.xrdLinks, ...state.refs].some((l) => l.sampleId === op.sampleId)) {
        throw Error("样品仍有关联数据或已不存在");
      }
      state.samples.splice(index, 1);
      break;
    }
    case "delete_scheme_if_empty": {
      const index = state.schemes.findIndex((s) => s.id === op.schemeId && (op.uuid == null || op.uuid === s.uuid));
      if (index < 0 || [...state.samples, ...state.refs].some((s) => s.schemeId === op.schemeId)) {
        throw Error("方案仍有样品或对照引用，或已不存在");
      }
      state.schemes.splice(index, 1);
      break;
    }
    default: throw Error("不支持的撤销操作");
  }
}

function checkedBatch<T>(items?: T[]): T[] {
  if (!Array.isArray(items) || !items.length || items.length > 500) throw Error("请选择 1–500 项");
  return items;
}

function resolveItems(p: { fileIds?: number[]; items?: HubEcLinkInput[] }) {
  const missing = new Set<number>();
  const unique = new Map<string, HubEcLinkInput & { fileId?: number }>();
  let dedupedCount = 0;
  const rows = p.fileIds == null ? checkedBatch(p.items) : checkedBatch(p.fileIds).flatMap((id) => {
    if (!Number.isSafeInteger(id) || id <= 0) throw Error("无效的数据编号");
    const cat = catalog.find((c) => c.fileId === id);
    if (!cat) missing.add(id);
    return cat ? [cat] : [];
  });
  for (const row of rows) {
    if (!row.digest) throw Error("无效的文件指纹");
    if (unique.has(row.digest)) dedupedCount++;
    else unique.set(row.digest, row);
  }
  return { items: [...unique.values()], dedupedCount, missingFileIds: [...missing] };
}

function run<T>(state: StoredHubState, cmd: string, payload: Record<string, unknown>): T {
  const response = dispatch(state, cmd, payload);
  if (!response?.ok) throw Error(response?.error ?? "不支持的操作");
  return response.data as T;
}

function linkFiles(state: StoredHubState, p: Omit<HubLinkByFilesInput, "fileIds"> & {
  items?: HubEcLinkInput[]; fileIds?: number[];
}): HubLinkByFilesResult {
  if (!state.samples.some((s) => s.id === p.sampleId)) throw Error("样品不存在");
  const { items, dedupedCount, missingFileIds } = resolveItems(p);
  const result: HubLinkByFilesResult = { linked: 0, reassigned: 0, skipped: 0, conflicts: [], undoOps: [], dedupedCount, missingFileIds };
  let moved = 0;
  const changes: HubEcLinkInput[] = [];
  for (const item of items) {
    if (p.expectedDigests && item.fileId && p.expectedDigests[item.fileId] !== item.digest) {
      missingFileIds.push(item.fileId);
      continue;
    }
    const prev = state.ecLinks.find((l) => l.digest === item.digest);
    if (prev?.sampleId === p.sampleId) { result.skipped++; continue; }
    if (prev) {
      moved++;
      if (p.overwriteExisting !== true || (p.confirmedOwners && p.confirmedOwners[item.fileId!] !== prev.sampleId)) result.conflicts.push({ fileId: item.fileId ?? null, digest: item.digest,
        fileName: item.fileName ?? "", currentSampleId: prev.sampleId,
        currentSampleName: state.samples.find((s) => s.id === prev.sampleId)?.name ?? "" });
    }
    changes.push({ ...item, role: p.role ?? item.role ?? "auto" });
  }
  if (!result.conflicts.length && changes.length) {
    const data = run<{ undoOps: HubUndoOp[] }>(state, "hub.ec_link", { ...p, items: changes });
    Object.assign(result, { linked: changes.length - moved, reassigned: moved, undoOps: data.undoOps });
  }
  return result;
}

function emptyResult(): HubCreateAndLinkResult {
  return { ok: false, createdScheme: false, createdSample: false, linkedCount: 0, skippedCount: 0,
    conflicts: [], missingFileIds: [], dedupedCount: 0, undoOps: [] };
}

function createAndLink(state: StoredHubState, p: HubCreateAndLinkInput): HubCreateAndLinkResult {
  const result = emptyResult();
  const draft = structuredClone(state);
  const name = p.sampleName.trim();
  let scheme = p.schemeId == null ? draft.schemes.find((s) => s.name === p.newSchemeName?.trim())
    : draft.schemes.find((s) => s.id === p.schemeId);
  if (!scheme) {
    if (p.schemeId != null) throw Error("方案不存在");
    scheme = run<{ scheme: HubScheme }>(draft, "hub.scheme_save", { name: p.newSchemeName }).scheme;
    result.createdScheme = true;
    result.undoOps.push({ kind: "delete_scheme_if_empty", schemeId: scheme.id, uuid: scheme.uuid });
  }
  const schemeId = scheme.id;
  let sample = draft.samples.find((s) => s.schemeId === schemeId && s.name === name);
  if (sample && p.reuseExisting !== true) {
    const id = sample.id;
    return { ...result, conflict: "duplicate_sample_name", existingSample: { id, name, schemeId,
      ecCount: draft.ecLinks.filter((l) => l.sampleId === id).length,
      xrdCount: draft.xrdLinks.filter((l) => l.sampleId === id).length } };
  }
  if (!sample) {
    if (p.color && !/^#[0-9a-f]{6}$/i.test(p.color)) throw Error("颜色格式无效");
    if ((p.formula?.length ?? 0) > 1000 || (p.process?.length ?? 0) > 1000) throw Error("样品信息过长");
    sample = run<{ sample: HubSample }>(draft, "hub.sample_save", {
      schemeId, name, formula: p.formula, processNote: p.process, color: p.color,
    }).sample;
    result.createdSample = true;
    result.undoOps.push({ kind: "delete_sample_if_empty", sampleId: sample.id, uuid: sample.uuid });
  }
  if (p.pool === "ec") {
    const data = linkFiles(draft, { ...p, sampleId: sample.id, role: p.role as HubEcRole | undefined });
    if (data.missingFileIds.length) throw Error("部分文件已失效，请刷新后重试");
    if (data.conflicts.length) return { ...emptyResult(), conflict: "linked_elsewhere",
      conflicts: data.conflicts, dedupedCount: data.dedupedCount };
    result.linkedCount = data.linked + data.reassigned;
    result.skippedCount = data.skipped;
    result.dedupedCount = data.dedupedCount;
    result.undoOps.push(...data.undoOps);
  } else if (p.pool === "xrd") {
    const ids = checkedBatch(p.datasetIds);
    const data = run<{ undoOps: HubUndoOp[] }>(draft, "hub.xrd_link", {
      sampleId: sample.id, datasetIds: ids, role: p.role, skipExisting: true,
    });
    result.linkedCount = data.undoOps.filter((op) => op.kind === "unlink_xrd").length;
    result.dedupedCount = ids.length - new Set(ids).size;
    result.skippedCount = new Set(ids).size - result.linkedCount;
    result.undoOps.push(...data.undoOps);
  } else throw Error("请选择电化学或 XRD 数据");
  Object.assign(state, draft);
  return { ...result, ok: true, scheme, sample, undoPayload: { ops: result.undoOps } };
}

export function mockHub(cmd: string, payload: Record<string, unknown>): EngineResponse<unknown> | undefined {
  if (!cmd.startsWith("hub.")) return undefined;
  const readOnly = ["hub.locations", "hub.load", "hub.inbox_load", "hub.unlinked_count"].includes(cmd);
  const state = readOnly ? readState() : structuredClone(readState());
  try {
    if (payload.rootId != null && (!Number.isSafeInteger(payload.rootId) || Number(payload.rootId) <= 0)) {
      return fail("跟踪文件夹不存在");
    }
    catalog = resolveCatalog(payload.rootId == null ? null : Number(payload.rootId));
    const result = dispatch(state, cmd, payload);
    if (!readOnly && result?.ok) writeState(state);
    return result;
  } catch (err) {
    return fail(err instanceof Error ? err.message : "样品库操作失败");
  }
}

function dispatch(state: StoredHubState, cmd: string, payload: Record<string, unknown>): EngineResponse<unknown> | undefined {
  const rootId = payload.rootId == null ? null : Number(payload.rootId);

  switch (cmd) {
    case "hub.ec_link_by_files": {
      const fileIds = checkedBatch(payload.fileIds as number[]);
      return ok(linkFiles(state, {
        expectedDigests: payload.expectedDigests as HubLinkByFilesInput["expectedDigests"],
        confirmedOwners: payload.confirmedOwners as HubLinkByFilesInput["confirmedOwners"],
        sampleId: Number(payload.sampleId), fileIds, role: payload.role as HubEcRole | undefined,
        overwriteExisting: payload.overwriteExisting === true, note: payload.note as string | undefined,
      }));
    }
    case "hub.inbox_ignore_by_files": {
      const { items, ...stats } = resolveItems({ fileIds: checkedBatch(payload.fileIds as number[]) });
      const data = run<{ ignored: HubInboxIgnore[]; skippedLinked: string[]; undoOps: HubUndoOp[] }>(
        state, "hub.inbox_ignore", { items: items.map((item) => ({ ...item, itemKind: "ec", reason: payload.reason ?? "" })) });
      return ok({ ...stats, ignored: data.ignored.length, skippedLinked: data.skippedLinked.length, undoOps: data.undoOps });
    }
    case "hub.create_and_link":
      return ok(createAndLink(state, payload as unknown as HubCreateAndLinkInput));
    case "hub.batch_create_and_link": {
      const results = checkedBatch(payload.groups as HubBatchCreateGroupInput[]).map((group) => {
        try {
          if (typeof group?.clientKey !== "string") throw Error("缺少分组标识");
          return { clientKey: group.clientKey, ...createAndLink(state, { ...group, rootId }) };
        } catch (err) {
          return { clientKey: group?.clientKey ?? "", ...emptyResult(), error: (err as Error).message };
        }
      });
      const succeededCount = results.filter((r) => r.ok).length;
      return ok({ results, succeededCount, failedCount: results.length - succeededCount });
    }
    case "hub.undo_batch": {
      const ops = payload.ops as HubUndoOp[];
      if (!Array.isArray(ops)) return fail("撤销列表格式无效");
      const failed: HubUndoBatchResult["failed"] = [];
      for (let index = ops.length - 1; index >= 0; index--) {
        try { undoOne(state, ops[index]); }
        catch (err) { failed.push({ index, kind: ops[index]?.kind ?? "", reason: (err as Error).message }); }
      }
      return ok({ ok: !failed.length, succeededCount: ops.length - failed.length, failed });
    }
    case "hub.locations": {
      const locations: HubLocation[] = [];
      function add(identity: string, kind: HubLocation["kind"], role: string, origin: HubLocation["origin"],
                   path: string, status: HubLocation["status"], excluded = false) {
        const displayPath = path.replace(/\//g, "\\");
        const parent = displayPath.slice(0, Math.max(0, displayPath.lastIndexOf("\\")));
        locations.push({ identity, kind, role, origin, displayPath, parent, status, excluded,
          folderKey: parent.toLowerCase(), locationKey: `${identity}/${origin}/${displayPath}`,
          matchSource: origin === "current" ? "digest" : origin === "last" ? "offline" : null });
      }
      for (const d of XRD_CATALOG) {
        if (d.datasetId !== payload.datasetId && !state.xrdLinks.some(l => l.sampleId === payload.sampleId && l.datasetId === d.datasetId)) continue;
        const id = `xrd:${d.datasetId}`;
        add(id, "xrd", "xrd", "source", d.datasetId === 3 ? "" : `D:/DemoData/XRD/${d.originalFilename}`,
          d.datasetId === 3 ? "unrecorded" : d.datasetId === 4 ? "missing" : "available");
        add(id, "xrd", "xrd", "stored", `D:/Library/${id.slice(4)}/${d.originalFilename}`, "available");
      }
      for (const l of state.ecLinks) {
        if (l.sampleId !== payload.sampleId && l.digest !== payload.linkDigest) continue;
        const link = hydrateEcLink(l);
        const current = rootId == null || rootId === 1 ? link.currentPath : null;
        const previous = link.lastRootKey === "old-usb" ? "F:/Offline" : "D:/DemoData";
        add(l.digest, l.kind, l.role === "auto" ? l.summary?.programType ?? "auto" : l.role,
          current ? "current" : "last", current ?? `${previous}/${l.lastRelPath}`,
          !l.lastRootKey && !current ? "unavailable" : previous === "F:/Offline" ? "missing" : "available", link.excluded);
      }
      const file = catalog.find(c => c.fileId === payload.fileId && (!payload.expectedDigest || payload.expectedDigest === c.digest));
      if (file && rootId) add(`file:${rootId}:${file.fileId}`, file.kind, "auto", "current",
        (file as {path?: string}).path ?? `D:/DemoData/${file.relativePath}`, "available", readMockExcludedDigests().has(file.digest));
      return ok({ locations });
    }
    case "hub.load":
      return ok(buildLoadPayload(state, rootId));

    case "hub.scheme_save": {
      const name = String(payload.name ?? "").trim();
      if (!name || name.length > 80) return fail("方案名称须为 1–80 个字符");
      const rawColor = payload.color;
      if (rawColor != null && rawColor !== "" && !/^#[0-9a-fA-F]{6}$/.test(String(rawColor))) {
        return fail("颜色格式无效");
      }
      const ts = nowIso();
      const id = payload.id == null ? null : Number(payload.id);
      let scheme: HubScheme | undefined;
      if (id == null) {
        scheme = {
          id: state.nextSchemeId++,
          uuid: `mock-hub-scheme-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
          name,
          color: rawColor ? String(rawColor) : "#007aff",
          note: String(payload.note ?? ""),
          sortOrder: payload.sortOrder == null ? state.schemes.length : Number(payload.sortOrder),
          createdAt: ts,
          updatedAt: ts,
        };
        state.schemes.push(scheme);
      } else {
        scheme = state.schemes.find((s) => s.id === id);
        if (!scheme) return fail("方案不存在");
        scheme.name = name;
        if (hasOwn(payload, "color")) scheme.color = rawColor ? String(rawColor) : null;
        if (hasOwn(payload, "note")) scheme.note = String(payload.note ?? "");
        if (hasOwn(payload, "sortOrder") && payload.sortOrder != null) scheme.sortOrder = Number(payload.sortOrder);
        scheme.updatedAt = ts;
      }
      return ok({ scheme: { ...scheme } });
    }

    case "hub.scheme_delete": {
      const id = Number(payload.id);
      const idx = state.schemes.findIndex((s) => s.id === id);
      if (idx < 0) return fail("方案不存在");
      const removedSamples = state.samples.filter((s) => s.schemeId === id).map((s) => s.id);
      const removedSet = new Set(removedSamples);
      state.schemes.splice(idx, 1);
      state.samples = state.samples.filter((s) => s.schemeId !== id);
      state.refs = state.refs.filter((r) => r.schemeId !== id && !removedSet.has(r.sampleId));
      state.xrdLinks = state.xrdLinks.filter((l) => !removedSet.has(l.sampleId));
      state.ecLinks = state.ecLinks.filter((l) => !removedSet.has(l.sampleId));
      return ok({ deletedId: id, deletedSamples: removedSamples.length });
    }

    case "hub.scheme_reorder": {
      const schemeIds = Array.isArray(payload.schemeIds) ? payload.schemeIds.map(Number) : [];
      schemeIds.forEach((id, i) => {
        const s = state.schemes.find((x) => x.id === id);
        if (s) s.sortOrder = i;
      });
      return ok({ ok: true as const });
    }

    case "hub.sample_save": {
      const schemeId = Number(payload.schemeId);
      if (!state.schemes.some((s) => s.id === schemeId)) return fail("所属方案不存在");
      const name = String(payload.name ?? "").trim();
      if (!name || name.length > 80) return fail("样品名称须为 1–80 个字符");
      const ts = nowIso();
      const id = payload.id == null ? null : Number(payload.id);
      let sample: HubSample | undefined;
      if (id == null) {
        sample = {
          id: state.nextSampleId++,
          uuid: `mock-hub-sample-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
          schemeId,
          name,
          formula: String(payload.formula ?? ""),
          processNote: String(payload.processNote ?? ""),
          color: payload.color ? String(payload.color) : "#007aff",
          sortOrder: payload.sortOrder == null ? state.samples.filter((s) => s.schemeId === schemeId).length : Number(payload.sortOrder),
          createdAt: ts,
          updatedAt: ts,
        };
        state.samples.push(sample);
      } else {
        sample = state.samples.find((s) => s.id === id);
        if (!sample) return fail("样品不存在");
        sample.name = name;
        sample.schemeId = schemeId;
        if (hasOwn(payload, "formula")) sample.formula = String(payload.formula ?? "");
        if (hasOwn(payload, "processNote")) sample.processNote = String(payload.processNote ?? "");
        if (hasOwn(payload, "color")) sample.color = payload.color ? String(payload.color) : null;
        if (hasOwn(payload, "sortOrder") && payload.sortOrder != null) sample.sortOrder = Number(payload.sortOrder);
        sample.updatedAt = ts;
      }
      return ok({ sample: { ...sample } });
    }

    case "hub.sample_delete": {
      const id = Number(payload.id);
      const idx = state.samples.findIndex((s) => s.id === id);
      if (idx < 0) return fail("样品不存在");
      state.samples.splice(idx, 1);
      state.refs = state.refs.filter((r) => r.sampleId !== id);
      state.xrdLinks = state.xrdLinks.filter((l) => l.sampleId !== id);
      state.ecLinks = state.ecLinks.filter((l) => l.sampleId !== id);
      return ok({ deletedId: id });
    }

    case "hub.sample_move": {
      const id = Number(payload.id);
      const targetSchemeId = Number(payload.targetSchemeId);
      const sample = state.samples.find((s) => s.id === id);
      if (!sample) return fail("样品不存在");
      if (!state.schemes.some((s) => s.id === targetSchemeId)) return fail("目标方案不存在");
      sample.schemeId = targetSchemeId;
      sample.updatedAt = nowIso();
      state.refs = state.refs.filter((r) => !(r.schemeId === targetSchemeId && r.sampleId === id));
      return ok({ sample: { ...sample } });
    }

    case "hub.ref_set": {
      const schemeId = Number(payload.schemeId);
      const sampleId = Number(payload.sampleId);
      const active = Boolean(payload.active);
      const refLabel = String(payload.refLabel ?? "对照").trim() || "对照";
      if (!state.schemes.some((s) => s.id === schemeId)) return fail("方案不存在");
      const sample = state.samples.find((s) => s.id === sampleId);
      if (!sample) return fail("对照样品不存在");
      if (active && sample.schemeId === schemeId) {
        return fail("不能引用本方案自己的样品作为跨方案对照");
      }
      state.refs = state.refs.filter((r) => !(r.schemeId === schemeId && r.sampleId === sampleId));
      if (active) {
        state.refs.push({
          schemeId,
          sampleId,
          refLabel,
          sortOrder: state.refs.filter((r) => r.schemeId === schemeId).length,
          addedAt: nowIso(),
        });
      }
      return ok({ refs: [...state.refs] });
    }

    case "hub.xrd_link": {
      const sampleId = Number(payload.sampleId);
      if (!state.samples.some((s) => s.id === sampleId)) return fail("目标样品不存在");
      const datasetIds = [...new Set(checkedBatch(payload.datasetIds as number[]))];
      const role = (payload.role as HubXrdRole | undefined) ?? "as_prepared";
      const setPrimary = Boolean(payload.setPrimary) && datasetIds.length === 1;
      const ts = nowIso();
      if (datasetIds.some((id) => !XRD_CATALOG.some((d) => d.datasetId === id))) return fail("XRD 数据集不存在或已在回收站中");
      if (!["as_prepared", "retest", "post_cycling", "heated", "other"].includes(role)) return fail("无效的 XRD 角色");
      const undoOps: HubUndoOp[] = [];
      const result: HubXrdLink[] = [];
      for (const dsId of datasetIds) {
        if (setPrimary) {
          for (const l of state.xrdLinks) {
            if (l.sampleId === sampleId) l.isPrimary = false;
          }
        }
        let existing = state.xrdLinks.find((l) => l.sampleId === sampleId && l.datasetId === dsId);
        if (existing && payload.skipExisting) continue;
        rememberIgnore(state, `xrd:${dsId}`, undoOps);
        if (!existing) {
          existing = {
            id: state.nextXrdLinkId++,
            sampleId,
            datasetId: dsId,
            role,
            isPrimary: setPrimary,
            note: "",
            addedAt: ts,
            updatedAt: ts,
          };
          state.xrdLinks.push(existing);
          undoOps.push({ kind: "unlink_xrd", sampleId, datasetId: dsId, linkId: existing.id, updatedAt: ts });
        } else {
          existing.role = role;
          if (setPrimary) existing.isPrimary = true;
          existing.updatedAt = ts;
        }
        state.ignores = state.ignores.filter((i) => i.itemKey !== `xrd:${dsId}`);
        result.push(hydrateXrdLink(existing));
      }
      return ok({ links: result, undoOps });
    }

    case "hub.xrd_update": {
      const id = Number(payload.id);
      const link = state.xrdLinks.find((l) => l.id === id);
      if (!link) return fail("XRD 关联不存在");
      if (hasOwn(payload, "role") && payload.role) link.role = payload.role as HubXrdRole;
      if (hasOwn(payload, "note")) link.note = String(payload.note ?? "");
      if (hasOwn(payload, "isPrimary")) {
        if (payload.isPrimary) {
          for (const other of state.xrdLinks) {
            if (other.sampleId === link.sampleId) other.isPrimary = false;
          }
          link.isPrimary = true;
        } else {
          link.isPrimary = false;
        }
      }
      link.updatedAt = nowIso();
      return ok({ link: hydrateXrdLink(link) });
    }

    case "hub.xrd_unlink": {
      const sampleId = Number(payload.sampleId);
      const datasetId = Number(payload.datasetId);
      const before = state.xrdLinks.length;
      state.xrdLinks = state.xrdLinks.filter((l) => !(l.sampleId === sampleId && l.datasetId === datasetId));
      return ok({ removed: state.xrdLinks.length !== before });
    }

    case "hub.ec_link": {
      const sampleId = Number(payload.sampleId);
      if (!state.samples.some((s) => s.id === sampleId)) return fail("目标样品不存在");
      const items = Array.isArray(payload.items) ? (payload.items as HubEcLinkInput[]) : [];
      const ts = nowIso();
      const undoOps: HubUndoOp[] = [];
      if (String(payload.note ?? "").length > 1000) return fail("备注过长");
      const evicted = new Set<number>();
      const out: HubEcLink[] = [];
      for (const item of items) {
        const digest = String(item.digest ?? "").trim();
        if (!digest) continue;
        const prev = state.ecLinks.find((l) => l.digest === digest);
        if (prev && prev.sampleId !== sampleId) evicted.add(prev.sampleId);
        const cat = catalog.find((c) => c.digest === digest);
        if (!["auto", "cycling", "rate_test", "gitt", "activation", "cv", "eis", "other"].includes(item.role ?? "auto")) return fail("无效的电化学角色");
        if (!["cex", "CV", "EIS"].includes(item.kind ?? "cex")) return fail("不支持的电化学文件类型");
        rememberIgnore(state, `ec:${digest}`, undoOps);
        undoOps.push(prev ? { kind: "relink_ec", sampleId, digest, updatedAt: ts, snapshot: JSON.stringify(prev) }
          : { kind: "unlink_ec", sampleId, digest, updatedAt: ts });
        const nextRow: StoredHubState["ecLinks"][number] = {
          digest,
          sampleId,
          kind: item.kind ?? cat?.kind ?? "cex",
          role: item.role ?? prev?.role ?? "auto",
          isPrimary: prev?.sampleId === sampleId ? prev.isPrimary : false,
          note: String(payload.note ?? (prev?.sampleId === sampleId ? prev.note : "")),
          lastRootKey: item.lastRootKey ?? "demo-root",
          lastRelKey: (item.relativePath ?? cat?.relativePath ?? "").toLowerCase(),
          lastRelPath: item.relativePath ?? cat?.relativePath ?? "",
          lastFileName: item.fileName ?? cat?.fileName ?? digest,
          lastSize: item.size ?? cat?.size ?? null,
          lastMtimeNs: item.mtimeNs ?? cat?.mtimeNs ?? null,
          seenDigest: cat?.changeKind === "new" ? "" : (cat?.changeKind ?? "seen"),
          summary: item.summary ?? cat?.summary ?? prev?.summary ?? { v: 1 },
          summaryUpdatedAt: ts,
          addedAt: prev?.addedAt ?? ts,
          updatedAt: ts,
        };
        state.ecLinks = state.ecLinks.filter((l) => l.digest !== digest);
        state.ecLinks.push(nextRow);
        state.ignores = state.ignores.filter((i) => i.itemKey !== `ec:${digest}`);
        out.push(hydrateEcLink(nextRow));
      }
      return ok({ links: out, undoOps, evictedFromSamples: [...evicted] });
    }

    case "hub.ec_update": {
      const digest = String(payload.digest ?? "").trim();
      const link = state.ecLinks.find((l) => l.digest === digest);
      if (!link) return fail("电化学关联不存在");
      if (hasOwn(payload, "role") && payload.role) link.role = payload.role as HubEcRole;
      if (hasOwn(payload, "note")) link.note = String(payload.note ?? "");
      if (hasOwn(payload, "isPrimary") && typeof payload.isPrimary === "boolean") {
        link.isPrimary = payload.isPrimary;
      }
      link.updatedAt = nowIso();
      return ok({ link: hydrateEcLink(link) });
    }

    case "hub.ec_unlink": {
      const digest = String(payload.digest ?? "").trim();
      const before = state.ecLinks.length;
      state.ecLinks = state.ecLinks.filter((l) => l.digest !== digest);
      return ok({ removed: state.ecLinks.length !== before });
    }

    case "hub.inbox_ignore": {
      const items = Array.isArray(payload.items) ? (payload.items as HubInboxIgnoreInput[]) : [];
      const ts = nowIso();
      const undoOps: HubUndoOp[] = [];
      const ignored: HubInboxIgnore[] = [];
      const skippedLinked: string[] = [];
      for (const item of items) {
        if ((item.reason?.length ?? 0) > 1000) return fail("忽略原因过长");
        if (item.itemKind === "ec") {
          const digest = String(item.digest ?? "").trim();
          if (!digest) continue;
          const itemKey = `ec:${digest}`;
          if (state.ecLinks.some((l) => l.digest === digest)) {
            skippedLinked.push(itemKey);
            continue;
          }
          const cat = catalog.find((c) => c.digest === digest);
          rememberIgnore(state, itemKey, undoOps);
          undoOps.push({ kind: "restore_ignore", itemKey, ignoredAt: ts });
          const rec: HubInboxIgnore = {
            itemKey,
            itemKind: "ec",
            digest,
            datasetId: null,
            reasonCode: (item.reasonCode as HubIgnoreReasonCode | undefined) ?? "manual",
            reason: item.reason ?? "",
            lastRelPath: item.relativePath ?? cat?.relativePath ?? "",
            lastFileName: item.fileName ?? cat?.fileName ?? digest,
            ignoredAt: ts,
          };
          state.ignores = state.ignores.filter((i) => i.itemKey !== itemKey);
          state.ignores.push(rec);
          ignored.push(rec);
        } else {
          const dsId = Number(item.datasetId);
          if (!Number.isFinite(dsId)) continue;
          const itemKey = `xrd:${dsId}`;
          if (state.xrdLinks.some((l) => l.datasetId === dsId)) {
            skippedLinked.push(itemKey);
            continue;
          }
          rememberIgnore(state, itemKey, undoOps);
          undoOps.push({ kind: "restore_ignore", itemKey, ignoredAt: ts });
          const cat = XRD_CATALOG.find((c) => c.datasetId === dsId);
          const rec: HubInboxIgnore = {
            itemKey,
            itemKind: "xrd",
            digest: null,
            datasetId: dsId,
            reasonCode: (item.reasonCode as HubIgnoreReasonCode | undefined) ?? "manual",
            reason: item.reason ?? "",
            lastRelPath: item.relativePath ?? cat?.originalFilename ?? "",
            lastFileName: item.fileName ?? cat?.name ?? `dataset-${dsId}`,
            ignoredAt: ts,
          };
          state.ignores = state.ignores.filter((i) => i.itemKey !== itemKey);
          state.ignores.push(rec);
          ignored.push(rec);
        }
      }
      return ok({ ignored, skippedLinked, undoOps });
    }

    case "hub.inbox_restore": {
      const keys = Array.isArray(payload.itemKeys) ? payload.itemKeys.map(String) : [];
      const keySet = new Set(keys);
      const undoOps: HubUndoOp[] = [];
      for (const key of keySet) rememberIgnore(state, key, undoOps);
      const restored = state.ignores.filter((i) => keySet.has(i.itemKey)).map((i) => i.itemKey);
      state.ignores = state.ignores.filter((i) => !keySet.has(i.itemKey));
      return ok({ restored, undoOps });
    }

    case "hub.inbox_load": {
      const scope = {
        scopeKey: typeof payload.scopeKey === "string" ? payload.scopeKey : "",
        scopeKeys: Array.isArray(payload.scopeKeys) ? (payload.scopeKeys as string[]) : undefined,
        directKeys: Array.isArray(payload.directKeys) ? (payload.directKeys as string[]) : undefined,
      };
      const built = buildInboxPayload(state, rootId, scope);
      const { excludedUnlinkedEcCount: _unused, ...inboxPayload } = built;
      return ok(inboxPayload);
    }

    case "hub.unlinked_count": {
      const scope = {
        scopeKey: typeof payload.scopeKey === "string" ? payload.scopeKey : "",
        scopeKeys: Array.isArray(payload.scopeKeys) ? (payload.scopeKeys as string[]) : undefined,
        directKeys: Array.isArray(payload.directKeys) ? (payload.directKeys as string[]) : undefined,
      };
      const inbox = buildInboxPayload(state, rootId, scope);
      const res: HubUnlinkedCountPayload = {
        rootId: inbox.rootId,
        rootPath: inbox.rootPath,
        physicalPendingEcCount: inbox.counts.ecPhysicalPending,
        shaDupSkippedCount: inbox.counts.ecShaDupSkipped,
        totalPendingEcCount: inbox.counts.ecPending,
        noDischargePendingCount: inbox.counts.ecNoDischargePending,
        deadPendingCount: inbox.counts.ecDeadPending,
        snapshotDupPendingCount: inbox.counts.ecSnapshotDupPending,
        snapshotDupAllPendingCount: inbox.counts.ecSnapshotDupAllPending,
        strictValidPendingEcCount: inbox.counts.ecValidPending,
        validPendingEcCount: inbox.counts.ecValidPending,
        pendingXrdCount: inbox.counts.xrdPending,
        ignoredEcCount: inbox.counts.ecIgnored,
        excludedUnlinkedEcCount: inbox.excludedUnlinkedEcCount,
      };
      return ok(res);
    }

    default:
      return fail(`mock: 未实现命令 ${cmd}`);
  }
}
