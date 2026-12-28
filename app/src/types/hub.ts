/** Item 17 总样品库前后端共享类型契约（蓝图 §3.2）。 */

export type HubXrdRole = "as_prepared" | "retest" | "post_cycling" | "heated" | "other";

export type HubEcRole =
  | "auto"
  | "cycling"
  | "rate_test"
  | "gitt"
  | "activation"
  | "cv"
  | "eis"
  | "other";

export type HubEcKind = "cex" | "CV" | "EIS";
export type HubHealthFlag = "ok" | "no_discharge" | "dead" | "warning";
export type HubIgnoreReasonCode = "no_discharge" | "dead_cell" | "snapshot_dup" | "manual";
export type HubMatchSource = "digest" | "history" | "rel_path" | "offline";

export type HubInboxState = "pending" | "linked" | "ignored" | "excluded";
export type HubInboxPool = "ec" | "xrd";
export type HubViewTab = "archive" | "overview" | "inbox";

export interface HubEcSummarySnapshot {
  v: number;
  programType?: string;
  programTypeLabel?: string;
  plannedSummary?: string;
  plannedRateC?: number | null;
  plannedRateLabel?: string;
  voltageWindow?: string;
  measuredVoltageWindow?: string;
  channel?: string;
  startTime?: string;
  clockSuspicious?: boolean;
  massMg?: number | null;
  totalCycles?: number | null;
  firstSqCharge?: number | null;
  firstSqDischarge?: number | null;
  baseCycle?: number | null;
  baseSqDischarge?: number | null;
  endCycle?: number | null;
  endSqDischarge?: number | null;
  activationCount?: number | null;
  ice?: number | null;
  retention?: number | null;
  terminalStatus?: string;
  healthFlag?: HubHealthFlag;
  healthReasons?: string[];
  pointCount?: number | null;
  scanRateVs?: number | null;
  freqRangeHz?: string | null;
}

export interface HubScheme {
  id: number;
  uuid: string;
  name: string;
  color: string | null;
  note: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface HubSample {
  id: number;
  uuid: string;
  schemeId: number;
  name: string;
  formula: string;
  processNote: string;
  color: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface HubSchemeSampleRef {
  schemeId: number;
  sampleId: number;
  refLabel: string;
  sortOrder: number;
  addedAt: string;
}

export interface HubXrdLink {
  id: number;
  sampleId: number;
  datasetId: number;
  role: HubXrdRole;
  isPrimary: boolean;
  note: string;
  // 联表补全的只读展示字段
  datasetName: string;
  originalFilename: string;
  legacyProjectName: string;
  legacySampleName: string;
  legacyBatchName: string | null;
  pointCount: number | null;
  importedAt: string;
  addedAt: string;
  updatedAt: string;
}

export interface HubEcLink {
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
  summary: HubEcSummarySnapshot;
  summaryUpdatedAt: string | null;
  // 相对当前 active rootId 的实时解析结果
  matchSource: HubMatchSource;
  currentFileId: number | null;
  currentDigest: string | null;
  currentPath: string | null;
  currentRelPath: string | null;
  online: boolean;
  /** 相对上次已读的变化：new=新加入 / updated=已更新 / seen=已看过 */
  changeKind?: "new" | "updated" | "seen";
  /** 已移入剔除站（按全根标注 + 历史链解析，不受共享文件夹范围限制） */
  excluded?: boolean;
  addedAt: string;
  updatedAt: string;
}

export interface HubInboxIgnore {
  itemKey: string; // "ec:<digest>" | "xrd:<dataset_id>"
  itemKind: "ec" | "xrd";
  digest: string | null;
  datasetId: number | null;
  reasonCode: HubIgnoreReasonCode;
  reason: string;
  lastRelPath: string;
  lastFileName: string;
  ignoredAt: string;
}

export interface HubXrdTag {
  sampleId: number;
  sampleName: string;
  schemeId: number;
  schemeName: string;
  role: HubXrdRole;
  isPrimary: boolean;
}

export interface HubLoadPayload {
  rootId: number | null;
  rootKey: string;
  schemes: HubScheme[];
  samples: HubSample[];
  refs: HubSchemeSampleRef[];
  xrdLinks: HubXrdLink[];
  ecLinks: HubEcLink[];
  ignores: HubInboxIgnore[];
  /** 供 XRD 侧栏直接 O(1) 渲染轻量归属标签 */
  xrdTagsByDatasetId: Record<number, HubXrdTag[]>;
  /** 供性能总览按 fileId O(1) 查所属总样品与忽略状态 */
  resolvedEcByFileId: Record<
    number,
    {
      fileId: number;
      digest: string;
      relativePath?: string;
      kind?: string;
      matchedDigest: string;
      matchSource: Exclude<HubMatchSource, "offline">;
      sampleId: number | null;
      sampleName?: string | null;
      linkId?: string | null;
      ignored: boolean;
      ignoreReasonCode?: HubIgnoreReasonCode;
      changeKind?: "new" | "updated" | "seen";
      excluded?: boolean;
    }
  >;
  migratedLegacyGroupCount: number;
}

export type LocationTarget =
  | { sampleId: number; rootId?: number | null }
  | { linkDigest: string; rootId?: number | null }
  | { rootId: number; fileId: number; expectedDigest?: string }
  | { datasetId: number };

export interface HubLocation {
  identity: string; locationKey: string; kind: HubEcKind | "xrd"; role: string;
  origin: "current" | "last" | "source" | "stored"; matchSource: string | null;
  displayPath: string; parent: string; folderKey: string; excluded: boolean;
  status: "available" | "parent_only" | "missing" | "unrecorded" | "unavailable";
  datasetId?: number;
  reason?: "timeout" | "invalid" | "access" | "remote" | null;
}

export interface HubEcLinkInput {
  lastRootKey?: string;
  digest: string;
  kind: HubEcKind;
  role?: HubEcRole;
  relativePath?: string;
  fileName?: string;
  size?: number | null;
  mtimeNs?: number | null;
  summary?: HubEcSummarySnapshot;
}

export interface HubInboxIgnoreInput {
  itemKind: "ec" | "xrd";
  digest?: string;
  datasetId?: number;
  reasonCode?: HubIgnoreReasonCode;
  reason?: string;
  relativePath?: string;
  fileName?: string;
}

export interface HubInboxEcItem {
  itemKey: string; // "ec:<digest>"
  fileId: number;
  digest: string;
  kind: HubEcKind;
  path: string;
  relativePath: string;
  folderPath: string;
  fileName: string;
  size: number;
  mtimeNs: number;
  dupFileCount: number; // 同 SHA-256 物理文件数（≥2 表示有完全相同副本）
  dupPaths: string[];
  state: HubInboxState;
  linkedSampleId: number | null;
  ignoreInfo: HubInboxIgnore | null;
  /** 相对上次已读的变化：new=新加入 / updated=已更新 / seen=已看过 */
  changeKind?: "new" | "updated" | "seen";
  cacheReady: boolean;
  summary: HubEcSummarySnapshot | null;
  // 同 (channel, startTime) 非 SHA-256 重复快照检测结果
  snapshotGroupKey: string | null;
  snapshotRole: "keeper" | "duplicate" | null;
  snapshotKeeperDigest: string | null;
  snapshotReasons: string[];
  // 智能聚类包裹卡分组键（同清洗词干 / 同文件夹 / 同批次线索）
  clusterKey: string;
}

export interface HubInboxXrdItem {
  itemKey: string; // "xrd:<dataset_id>"
  datasetId: number;
  name: string;
  originalFilename: string;
  legacyProjectName: string;
  legacySampleName: string;
  legacyBatchName: string | null;
  pointCount: number | null;
  importedAt: string;
  state: HubInboxState;
  linkedSampleIds: number[];
  ignoreInfo: HubInboxIgnore | null;
}

export interface HubInboxCluster {
  clusterKey: string;
  title: string; // 清洗掉情绪前缀/后缀后的可读线索名，如 "Nb-1-250-770"
  subtitle: string; // 原生目录或疑似跨日期合并提示
  itemKeys: string[]; // 属于该包裹的 ec itemKey
  hasConflictHint: boolean; // 如目录名含 1.20Li 但文件名含 1.10Li
  conflictHint: string;
  programCounts: Record<string, number>;
  rateLabels: string[];
  validCount: number;
  deadOrEmptyCount: number;
  snapshotDupCount: number;
}

export interface HubInboxCounts {
  ecPhysicalPending: number;
  ecShaDupSkipped: number;
  ecPending: number;
  ecLinked: number;
  ecIgnored: number;
  ecNoDischargePending: number;
  ecDeadPending: number;
  ecSnapshotDupPending: number;
  ecSnapshotDupAllPending: number;
  ecValidPending: number;
  xrdPending: number;
  xrdLinked: number;
  xrdIgnored: number;
  excludedUnlinkedEcCount?: number;
}

export interface HubInboxPayload {
  rootId: number | null;
  rootPath: string;
  rootVersion: number;
  scopeKey?: string;
  scopeKeys?: string[];
  directKeys?: string[];
  ecItems: HubInboxEcItem[];
  ecClusters: HubInboxCluster[];
  xrdItems: HubInboxXrdItem[];
  prescreen: {
    noDischargeKeys: string[];
    deadCellKeys: string[];
    snapshotDupKeys: string[];
  };
  counts: HubInboxCounts;
}

export interface HubUnlinkedCountPayload {
  rootId?: number | null;
  rootPath?: string;
  physicalPendingEcCount?: number;
  shaDupSkippedCount?: number;
  totalPendingEcCount: number;
  noDischargePendingCount?: number;
  deadPendingCount?: number;
  snapshotDupPendingCount?: number;
  snapshotDupAllPendingCount?: number;
  strictValidPendingEcCount?: number;
  validPendingEcCount: number;
  pendingXrdCount: number;
  ignoredEcCount: number;
  excludedUnlinkedEcCount?: number;
}

/** Undo snapshots are opaque. Keep them as text to preserve integer nanosecond timestamps. */
export type HubUndoOp =
  | { kind: "unlink_ec"; digest: string; sampleId: number; updatedAt?: string }
  | { kind: "relink_ec"; digest: string; sampleId: number; updatedAt?: string; snapshot: string }
  | { kind: "unlink_xrd"; sampleId: number; datasetId: number; linkId?: number; updatedAt?: string }
  | { kind: "restore_ignore"; itemKey: string; ignoredAt?: string }
  | { kind: "reignore"; itemKey: string; snapshot: string }
  | { kind: "delete_sample_if_empty"; sampleId: number; uuid?: string }
  | { kind: "delete_scheme_if_empty"; schemeId: number; uuid?: string };

export interface HubUndoEntry {
  id: string;
  timestamp: number;
  message: string;
  count: number;
  rootId: number | null;
  undoOps: HubUndoOp[];
  failed?: HubUndoBatchResult["failed"];
}

export interface HubUndoBatchInput {
  rootId?: number | null;
  ops: HubUndoOp[];
}

export interface HubUndoBatchResult {
  ok: boolean;
  succeededCount: number;
  failed: { index: number; kind: string; reason: string }[];
}

export interface HubLinkConflict {
  fileId: number | null;
  digest: string;
  fileName: string;
  currentSampleId: number;
  currentSampleName: string;
}

export interface HubLinkByFilesInput {
  expectedDigests?: Record<number, string>;
  confirmedOwners?: Record<number, number>;
  rootId?: number | null;
  fileIds: number[];
  sampleId: number;
  overwriteExisting?: boolean;
  role?: HubEcRole;
  note?: string;
}

export interface HubIgnoreByFilesInput {
  rootId?: number | null;
  fileIds: number[];
  reason?: string;
}

interface HubFileResult {
  dedupedCount: number;
  missingFileIds: number[];
  undoOps: HubUndoOp[];
}

export interface HubLinkByFilesResult extends HubFileResult {
  /** Newly linked files only. Total changes = linked + reassigned. */
  linked: number;
  reassigned: number;
  skipped: number;
  conflicts: HubLinkConflict[];
}

export interface HubIgnoreByFilesResult extends HubFileResult {
  ignored: number;
  skippedLinked: number;
}

export interface HubCreateAndLinkInput {
  schemeId?: number | null;
  newSchemeName?: string;
  sampleName: string;
  formula?: string;
  process?: string;
  color?: string | null;
  reuseExisting?: boolean;
  pool: HubInboxPool;
  rootId?: number | null;
  items?: HubEcLinkInput[];
  fileIds?: number[];
  datasetIds?: number[];
  overwriteExisting?: boolean;
  role?: HubEcRole | HubXrdRole;
}

export interface HubCreateAndLinkResult extends HubFileResult {
  ok: boolean;
  conflict?: "duplicate_sample_name" | "linked_elsewhere";
  existingSample?: Pick<HubSample, "id" | "name" | "schemeId"> & { ecCount: number; xrdCount: number };
  scheme?: HubScheme;
  sample?: HubSample;
  createdScheme: boolean;
  createdSample: boolean;
  linkedCount: number;
  skippedCount: number;
  conflicts: HubLinkConflict[];
  undoPayload?: HubUndoBatchInput;
}

export interface HubBatchCreateGroupInput extends Omit<HubCreateAndLinkInput, "rootId"> {
  clientKey: string;
}

export interface HubBatchCreateInput {
  rootId?: number | null;
  groups: HubBatchCreateGroupInput[];
}

export interface HubBatchCreateResult {
  results: (HubCreateAndLinkResult & { clientKey: string; error?: string })[];
  succeededCount: number;
  failedCount: number;
}

export interface HubInboxFilter {
  search: string;
  onlyValid: boolean;
  onlyConflict: boolean;
  onlyNew?: boolean;
}
export type HubInboxFilterByView = Partial<Record<`${HubInboxPool}:${HubInboxState}`, HubInboxFilter>>;

export interface InboxReturn {
  label: string;
  pool: HubInboxPool; state: HubInboxState; packKey: string; itemKey: string;
  scrollTop: number; drawerTop: number; onlyNew: boolean;
}

export interface HubReturnContext {
  inbox?: InboxReturn;
  fromWorkspace: "hub" | "ec" | "xrd";
  label: string;
  rootId?: number | null;
  scopeKey?: string;
  sampleId?: number | null;
  ecSubView?: "overview" | "cex" | "chi";
  hubTab?: HubViewTab;
  newDataPreview?: boolean;
  focusFileId?: number | null;
}
