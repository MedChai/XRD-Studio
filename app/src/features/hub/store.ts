/** 总样品库 Zustand Store：档案 CRUD、跨方案对照、收件箱分拣、快捷样品槽、吸铁石模式与多步撤销。 */

import { create } from "zustand";
import {
  hubBatchCreateAndLink,
  hubCreateAndLink,
  hubEcLinkByFiles,
  hubInboxIgnoreByFiles,
  hubUndoBatch,
  hubEcLink,
  hubEcUnlink,
  hubEcUpdate,
  hubInboxIgnore,
  hubInboxLoad,
  hubInboxRestore,
  hubLoad,
  hubRefSet,
  hubSampleDelete,
  hubSampleMove,
  hubSampleSave,
  hubSchemeDelete,
  hubSchemeReorder,
  hubSchemeSave,
  hubUnlinkedCount,
  hubXrdLink,
  hubXrdUnlink,
  hubXrdUpdate,
} from "../../services/hubApi";
import { ecOverviewFolders, ecWatchSeenBatch, ecWatchUnreadSummary, type WatchSeenItem, type WatchUnreadSummaryResponse, useEcFolderWatchStore } from "../echem/folderWatch";
import { clearSavedCustomScope, readSavedCustomScope, saveCustomScope } from "../echem/overview/scopeStorage";
import {
  buildCustomOverviewTarget,
  encodeScopeKey,
  hasExplicitMultiScope,
  isWholeRootScope,
  normalizeMultiScope,
  pruneDeletedScopes,
  resolveTargetRequestScope,
} from "../echem/overview/scopeTree";
import type { OverviewTarget } from "../echem/overview/model";
import { useSelectionStore, useUiStore } from "../../stores";
import type {
  HubBatchCreateGroupInput,
  HubBatchCreateResult,
  HubCreateAndLinkInput,
  HubCreateAndLinkResult,
  HubIgnoreByFilesInput,
  HubIgnoreByFilesResult,
  HubInboxFilter,
  HubInboxFilterByView,
  HubLinkByFilesInput,
  HubLinkByFilesResult,
  HubUndoBatchResult,
  HubUndoEntry,
  HubUndoOp,
  HubEcLink,
  HubEcLinkInput,
  HubEcRole,
  HubIgnoreReasonCode,
  HubInboxEcItem,
  HubInboxIgnore,
  HubInboxIgnoreInput,
  HubInboxPayload,
  HubInboxPool,
  HubInboxState,
  HubSample,
  HubScheme,
  HubSchemeSampleRef,
  HubUnlinkedCountPayload,
  HubViewTab,
  HubXrdLink,
  HubXrdRole,
  HubXrdTag,
} from "../../types/hub";
import { HUB_COPY } from "./copy";
import {
  applyOptimisticEcLink,
  applyOptimisticIgnore,
  applyOptimisticRestore,
  applyOptimisticXrdLink,
  type OptimisticResult,
  type OptimisticTargetState,
} from "./optimistic";

export const HUB_DRAG_MIME = "application/x-rusalka-hub";
export const MAX_TRAY_SLOTS = 9;
export const DEFAULT_TRAY_SLOTS = 3;
const UNDO_TTL_MS = 5000;

export interface BoundTraySlot {
  slotIndex: number;
  keyNumber: number;
  sampleId: number;
  sample: HubSample;
}

/** 保留原始 1–9 快捷键号（slotIndex 0..8 -> keyNumber 1..9），过滤空槽与失效 sampleId，绝不重新挤压编号。 */
export function getBoundTraySlots(
  traySlots: Array<number | null>,
  samples: HubSample[],
): BoundTraySlot[] {
  const byId = new Map(samples.map((s) => [s.id, s]));
  const bound: BoundTraySlot[] = [];
  for (let i = 0; i < Math.min(traySlots.length, MAX_TRAY_SLOTS); i++) {
    const sampleId = traySlots[i];
    if (sampleId == null) continue;
    const sample = byId.get(sampleId);
    if (!sample) continue;
    bound.push({
      slotIndex: i,
      keyNumber: i + 1,
      sampleId,
      sample,
    });
  }
  return bound;
}

export interface HubDockFeedback {
  id: number;
  tone: "success" | "warn" | "error";
  text: string;
  undoEntryId?: string | null;
}

export interface HubDragData {
  pool: HubInboxPool;
  itemKeys: string[];
}

export function serializeHubDrag(data: HubDragData): string {
  return JSON.stringify(data);
}

export function parseHubDrag(raw: string | null | undefined): HubDragData | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<HubDragData>;
    if (
      (parsed.pool === "ec" || parsed.pool === "xrd") &&
      Array.isArray(parsed.itemKeys) &&
      parsed.itemKeys.every((k) => typeof k === "string")
    ) {
      return { pool: parsed.pool, itemKeys: parsed.itemKeys };
    }
  } catch {
    /* ignore invalid drag data */
  }
  return null;
}

export type InboxShortcutAction =
  | { type: "stamp"; slotIndex: number }
  | { type: "ignore" }
  | { type: "toggle_expand" }
  | { type: "exit_magnet" }
  | null;

/** 纯函数：根据按键与当前焦点元素判断是否触发收件箱快捷键。 */
export function resolveInboxShortcut(
  key: string,
  tagName?: string | null,
  modifiers?: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
): InboxShortcutAction {
  if (modifiers?.ctrlKey || modifiers?.metaKey || modifiers?.altKey) return null;
  const tag = (tagName ?? "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") {
    return key === "Escape" ? { type: "exit_magnet" } : null;
  }
  if (key === "Escape") return { type: "exit_magnet" };
  if (/^[1-9]$/.test(key)) return { type: "stamp", slotIndex: Number(key) - 1 };
  if (key === "i" || key === "I") return { type: "ignore" };
  if (key === " " || key === "Spacebar") return { type: "toggle_expand" };
  return null;
}

export type { HubUndoEntry, HubUndoOp } from "../../types/hub";

/** Local inbox callers may supply visible keys instead of reconstructing IPC items. */
export type InboxCreateInput = HubCreateAndLinkInput & { itemKeys?: string[] };
export type InboxBatchGroupInput = HubBatchCreateGroupInput & { itemKeys?: string[] };

export interface HubState {
  rootId: number | null;
  rootKey: string;
  inboxScopeKey: string;
  inboxScopeKeys?: string[];
  inboxDirectKeys?: string[];
  schemes: HubScheme[];
  samples: HubSample[];
  refs: HubSchemeSampleRef[];
  xrdLinks: HubXrdLink[];
  ecLinks: HubEcLink[];
  resolvedEcByFileId: import("../../types/hub").HubLoadPayload["resolvedEcByFileId"];
  unreadSummary: WatchUnreadSummaryResponse | null;
  refreshUnreadSummary: () => Promise<void>;
  markFilesSeen: (items: WatchSeenItem[], upToVersion?: number) => Promise<number>;
  patchEcLinksExcluded: (updates: { digest?: string; fileId?: number | null; excluded: boolean }[]) => void;
  ignores: HubInboxIgnore[];
  xrdTagsByDatasetId: Record<number, HubXrdTag[]>;
  unlinkedCount: HubUnlinkedCountPayload;

  loaded: boolean;
  loading: boolean;
  error: string | null;

  viewTab: HubViewTab;
  selectedSchemeId: number | null;
  selectedSampleId: number | null;
  overviewIntent: {
    seq: number;
    entry: "hub" | "archive" | "scheme" | "folder_menu";
    sampleId?: number | null;
    schemeId?: number | null;
    testFilter?: "cycling" | "rate_test" | "gitt" | "activation" | "cv" | "eis" | "other" | "all";
    newDataPreview?: boolean;
    newDataTab?: "all" | "new" | "updated";
    newDataReturnTab?: HubViewTab;
    focusFileId?: number | null;
    bucketId?: string | null;
  } | null;
  openOverview: (intent: Omit<NonNullable<HubState["overviewIntent"]>, "seq">) => void;
  clearOverviewIntent: () => void;
  newDataSnapshot: import("./performance/slimOverviewModel").SlimNewDataSnapshot | null;
  setNewDataSnapshot: (snapshot: import("./performance/slimOverviewModel").SlimNewDataSnapshot | null) => void;
  consumeNewDataSnapshot: () => import("./performance/slimOverviewModel").SlimNewDataSnapshot | null;

  inboxReturn?: import("../../types/hub").InboxReturn;
  inbox: HubInboxPayload | null;
  inboxLoading: boolean;
  inboxError: string | null;
  inboxPool: HubInboxPool;
  inboxState: HubInboxState;
  inboxViewMode: "cluster" | "file";
  selectedItemKeys: string[];
  selectionAnchorKey: string | null;
  drawerClusterKey: string | null;
  inboxTargetSampleId: number | null;
  inboxFilterByView: HubInboxFilterByView;
  submitting: boolean;
  pendingKeys: string[];
  inboxSearch: string;
  inboxOnlyConflict: boolean;
  inboxOnlyValid: boolean;
  inboxOnlyNew: boolean;

  focusedClusterKey: string | null;
  focusedItemKey: string | null;
  expandedClusterKeys: string[];

  traySlots: (number | null)[];
  traySlotsCustomized: boolean;
  magnetSampleId: number | null;

  dockFeedback: HubDockFeedback | null;
  _dockFeedbackTimer: number | null;

  undoStack: HubUndoEntry[];
  undoBanner: HubUndoEntry | null;
  _undoTimer: number | null;

  // Data loading
  loadHub: (rootId?: number | null, opts?: { skipUnlinkedCount?: boolean; silent?: boolean }) => Promise<void>;
  loadInbox: (
    rootId?: number | null,
    scopeKey?: string,
    scopeMulti?: { scopeKeys?: string[]; directKeys?: string[] },
    opts?: { silent?: boolean },
  ) => Promise<void>;
  refreshUnlinkedCount: (rootId?: number | null, scopeKey?: string, scopeMulti?: { scopeKeys?: string[]; directKeys?: string[] }) => Promise<void>;
  syncAfterMutation: (opts?: { reloadInbox?: boolean; silent?: boolean }) => Promise<void>;
  refreshAfterXrdMutation: () => Promise<void>;
  setWatchRoot: (rootId: number | null, opts?: { reload?: boolean }) => void;
  applyScope: (
    target:
      | OverviewTarget
      | {
          rootId: number | null;
          scopeKey?: string;
          scopeKeys?: string[];
          directKeys?: string[];
          scopeName?: string;
          version?: number;
        },
    opts?: { persist?: boolean; reloadInbox?: boolean },
  ) => void;
  clearInboxScope: () => void;

  // Navigation
  setViewTab: (tab: HubViewTab) => void;
  openInbox: (
    pool?: HubInboxPool,
    state?: HubInboxState,
    opts?: {
      rootId?: number | null;
      scopeKey?: string;
      scopeKeys?: string[];
      directKeys?: string[];
      targetSampleId?: number | null;
      /** 仅在明确需要「仅看新加入」的入口（如总览「去收件箱归类」）传 true。 */
      onlyNew?: boolean;
    },
  ) => void;
  openSample: (sampleId: number) => void;
  selectScheme: (schemeId: number | null) => void;
  selectSample: (sampleId: number | null) => void;

  // Inbox controls
  setInboxViewMode: (mode: "cluster" | "file") => void;
  setDrawerClusterKey: (key: string | null) => void;
  setInboxTargetSampleId: (id: number | null) => void;
  toggleSelectItemKeys: (keys: string[], anchorKey?: string | null) => void;
  selectRangeItemKeys: (orderedKeys: string[], targetKey: string) => void;
  setSelectedItemKeys: (keys: string[], anchorKey?: string | null) => void;
  selectAllVisible: (visibleKeys: string[]) => void;
  invertVisibleSelection: (visibleKeys: string[]) => void;
  clearSelection: () => void;
  reconcileSelection: (visibleKeys: string[]) => number;
  assignItemKeysToSample: (itemKeys: string[], sampleId: number) => Promise<boolean>;
  ignoreExplicitItemKeys: (itemKeys: string[], reason?: string) => Promise<number>;
  createAndLinkItems: (input: InboxCreateInput) => Promise<HubCreateAndLinkResult | null>;
  batchCreateAndLinkGroups: (groups: InboxBatchGroupInput[]) => Promise<HubBatchCreateResult | null>;
  linkEcByFileIds: (input: HubLinkByFilesInput, skippedConflicts?: number) => Promise<HubLinkByFilesResult | null>;
  ignoreEcByFileIds: (input: HubIgnoreByFilesInput) => Promise<HubIgnoreByFilesResult | null>;
  linkXrdBatch: (datasetIds: number[], sampleId: number, role?: HubXrdRole) => Promise<boolean>;
  setInboxPool: (pool: HubInboxPool) => void;
  setInboxState: (state: HubInboxState) => void;
  setInboxSearch: (q: string) => number;
  setInboxOnlyConflict: (v: boolean) => number;
  setInboxOnlyValid: (v: boolean) => number;
  setInboxOnlyNew: (v: boolean) => number;
  setFocus: (opts: { clusterKey?: string | null; itemKey?: string | null }) => void;
  toggleClusterExpanded: (clusterKey: string) => void;
  advanceFocus: () => void;

  // Tray & magnet
  setSlotSample: (index: number, sampleId: number | null) => void;
  setTraySlot: (index: number, sampleId: number | null) => void;
  addTraySlot: () => void;
  removeTraySlot: (index: number) => void;
  toggleMagnet: (sampleId: number) => void;
  exitMagnet: () => void;

  // Dock feedback (inline completion island)
  setDockFeedback: (feedback: Omit<HubDockFeedback, "id"> & { id?: number }, ttlMs?: number) => number;
  clearDockFeedback: () => void;
  dismissDockFeedback: () => void;

  // Undo
  pushUndo: (entry: HubUndoEntry) => void;
  undoEntry: (entryId: string) => Promise<HubUndoBatchResult | null>;
  undoLatest: () => Promise<HubUndoBatchResult | null>;
  dismissUndo: () => void;
  undoLastAction: () => Promise<void>;

  // Scheme CRUD
  saveScheme: (params: { id?: number | null; name: string; color?: string | null; note?: string }) => Promise<HubScheme | null>;
  deleteScheme: (id: number) => Promise<boolean>;
  reorderSchemes: (schemeIds: number[]) => Promise<boolean>;

  // Sample CRUD
  saveSample: (params: {
    id?: number | null;
    schemeId: number;
    name: string;
    formula?: string;
    processNote?: string;
    color?: string | null;
  }) => Promise<HubSample | null>;
  deleteSample: (id: number) => Promise<boolean>;
  moveSample: (id: number, targetSchemeId: number) => Promise<boolean>;

  // Cross-scheme refs
  setRef: (params: { schemeId: number; sampleId: number; active: boolean; refLabel?: string }) => Promise<boolean>;

  // XRD links
  linkXrd: (params: {
    sampleId: number;
    datasetIds: number[];
    role?: HubXrdRole;
    setPrimary?: boolean;
    withUndo?: boolean;
  }) => Promise<boolean>;
  updateXrdLink: (params: { id: number; role?: HubXrdRole; isPrimary?: boolean; note?: string }) => Promise<boolean>;
  unlinkXrd: (sampleId: number, datasetId: number) => Promise<boolean>;

  // EC links
  linkEcByKeys: (sampleId: number, itemKeys: string[], withUndo?: boolean) => Promise<boolean>;
  updateEcLink: (params: { digest: string; role?: HubEcRole; isPrimary?: boolean; note?: string }) => Promise<boolean>;
  unlinkEc: (digest: string) => Promise<boolean>;

  // Inbox ignore/restore
  ignoreByKeys: (itemKeys: string[], reasonCode?: HubIgnoreReasonCode, reason?: string, withUndo?: boolean) => Promise<number>;
  restoreByKeys: (itemKeys: string[]) => Promise<number>;
  assignFocusedToSlot: (slotIndex: number) => Promise<boolean>;
  ignoreFocused: () => Promise<number>;
}

const DEFAULT_UNLINKED: HubUnlinkedCountPayload = {
  rootId: null,
  rootPath: "",
  physicalPendingEcCount: 0,
  shaDupSkippedCount: 0,
  totalPendingEcCount: 0,
  noDischargePendingCount: 0,
  deadPendingCount: 0,
  snapshotDupPendingCount: 0,
  snapshotDupAllPendingCount: 0,
  strictValidPendingEcCount: 0,
  validPendingEcCount: 0,
  pendingXrdCount: 0,
  ignoredEcCount: 0,
};

let unreadReqId = 0;
let hubLoadReqId = 0;
let inboxLoadReqId = 0;
let unlinkedCountReqId = 0;
let openInboxGen = 0;
let scopeRestoreGen = 0;

function isInvalidRootError(error: string | null | undefined): boolean {
  if (!error) return false;
  return error.includes("跟踪文件夹不存在");
}

function readFolderWatchRootId(): number | null {
  try {
    return useEcFolderWatchStore.getState().root?.id ?? null;
  } catch {
    return null;
  }
}

function readWatchRootMeta(): { id: number; version: number; name: string } | null {
  try {
    const root = useEcFolderWatchStore.getState().root;
    if (!root) return null;
    const rawPath = root.path ?? "";
    return {
      id: root.id,
      version: root.version ?? 1,
      name: rawPath ? (rawPath.split(/[\\/]/).pop() || rawPath) : "整个总文件夹",
    };
  } catch {
    return null;
  }
}

function syncSelectionOverviewTarget(target: OverviewTarget | null) {
  try {
    const sel = useSelectionStore.getState();
    if (typeof sel.setOverviewTarget !== "function") return;
    const cur = sel.overviewTarget;
    if (cur === null && target === null) return;
    if (
      cur
      && target
      && cur.rootId === target.rootId
      && encodeScopeKey(cur) === encodeScopeKey(target)
      && cur.version === target.version
      && cur.scopeName === target.scopeName
    ) {
      return;
    }
    sel.setOverviewTarget(target);
  } catch {
    /* headless unit test fallback */
  }
}

function scopeFieldsFromSelection(selection: { scopeKeys?: string[]; directKeys?: string[] } | null): {
  inboxScopeKey: string;
  inboxScopeKeys?: string[];
  inboxDirectKeys?: string[];
} {
  if (!selection) {
    return { inboxScopeKey: "", inboxScopeKeys: undefined, inboxDirectKeys: undefined };
  }
  const norm = normalizeMultiScope(selection.scopeKeys, selection.directKeys);
  if (isWholeRootScope(norm.scopeKeys, norm.directKeys)) {
    return { inboxScopeKey: "", inboxScopeKeys: undefined, inboxDirectKeys: undefined };
  }
  const fallbackKey =
    norm.scopeKeys.length === 1 && norm.directKeys.length === 0 ? norm.scopeKeys[0] : "";
  return {
    inboxScopeKey: fallbackKey,
    inboxScopeKeys: norm.scopeKeys,
    inboxDirectKeys: norm.directKeys,
  };
}

function buildCanonicalScopeTarget(
  rootId: number,
  selection: { scopeKeys?: string[]; directKeys?: string[] },
  opts?: { version?: number; rootName?: string },
): OverviewTarget {
  const watchMeta = readWatchRootMeta();
  const version = opts?.version ?? (watchMeta?.id === rootId ? watchMeta.version : 1);
  const rootName = opts?.rootName || (watchMeta?.id === rootId ? watchMeta.name : "整个总文件夹");
  const norm = normalizeMultiScope(selection.scopeKeys, selection.directKeys);
  return buildCustomOverviewTarget({ rootId, version }, norm, rootName);
}

function selectionFromScopeInput(input: {
  scopeKey?: string;
  scopeKeys?: string[];
  directKeys?: string[];
}): { scopeKeys: string[]; directKeys: string[] } {
  const resolved = resolveTargetRequestScope({
    scopeKey: input.scopeKey ?? "",
    scopeKeys: input.scopeKeys,
    directKeys: input.directKeys,
  });
  if (resolved.scopeKeys || resolved.directKeys) {
    return normalizeMultiScope(resolved.scopeKeys, resolved.directKeys);
  }
  if (resolved.scopeKey) {
    return normalizeMultiScope([resolved.scopeKey], []);
  }
  return { scopeKeys: [""], directKeys: [] };
}

function notify(kind: "success" | "error", text: string) {
  try {
    useUiStore.getState().showToast(kind, text);
  } catch {
    /* headless unit test fallback */
  }
}

function bumpRevision() {
  try {
    useSelectionStore.getState().bumpHubRevision();
  } catch {
    /* headless unit test fallback */
  }
}

function scheduleTimer(fn: () => void, ms: number): number | null {
  if (typeof window !== "undefined" && typeof window.setTimeout === "function") {
    return window.setTimeout(fn, ms);
  }
  return null;
}

function clearTimer(id: number | null) {
  if (id != null && typeof window !== "undefined" && typeof window.clearTimeout === "function") {
    window.clearTimeout(id);
  }
}

function initDefaultTraySlots(
  existing: (number | null)[],
  samples: HubSample[],
  customized: boolean,
): (number | null)[] {
  const validIds = new Set(samples.map((s) => s.id));
  const cleaned = existing.map((id) => (id != null && validIds.has(id) ? id : null));
  if (customized || cleaned.some((id) => id != null)) return cleaned;
  const next = cleaned.length >= DEFAULT_TRAY_SLOTS ? [...cleaned] : Array<number | null>(DEFAULT_TRAY_SLOTS).fill(null);
  for (let i = 0; i < Math.min(next.length, samples.length); i++) {
    next[i] = samples[i].id;
  }
  return next;
}

function ecItemToLinkInput(item: HubInboxEcItem): HubEcLinkInput {
  return {
    digest: item.digest,
    kind: item.kind,
    role: "auto",
    relativePath: item.relativePath,
    fileName: item.fileName,
    size: item.size,
    mtimeNs: item.mtimeNs,
    summary: item.summary ?? undefined,
  };
}

const emptyFilter: HubInboxFilter = { search: "", onlyConflict: false, onlyValid: false, onlyNew: false };
const resetSelection = () => ({
  selectedItemKeys: [] as string[], selectionAnchorKey: null, drawerClusterKey: null,
  focusedClusterKey: null, focusedItemKey: null,
});

function viewFilter(s: HubState, pool: HubInboxPool, state: HubInboxState, patch?: Partial<HubInboxFilter>) {
  const key = `${pool}:${state}` as const;
  const filter = { ...(s.inboxFilterByView[key] ?? emptyFilter), ...patch };
  // 「仅看新加入」是单次会话意图，不写入按视图持久化的筛选记忆：离开收件箱或普通重开时一律复位。
  if (pool !== "ec" || state !== "pending") filter.onlyValid = filter.onlyConflict = filter.onlyNew = false;
  filter.onlyNew = false;
  return {
    inboxPool: pool, inboxState: state, inboxFilterByView: { ...s.inboxFilterByView, [key]: filter },
    inboxSearch: filter.search, inboxOnlyValid: filter.onlyValid, inboxOnlyConflict: filter.onlyConflict,
    // 收件箱内调整搜索/健康筛选不打断单次「仅看新加入」；切出 ec:pending 自动失效。
    // 普通 openInbox 会在展开后显式覆写 inboxOnlyNew，保证重新进入时默认关闭。
    inboxOnlyNew: Boolean(s.inboxOnlyNew) && pool === "ec" && state === "pending",
    ...(patch ? {} : resetSelection()),
  };
}

/** Never expand a submitted key back into its cluster. */
export function visibleInboxItemKeys(s: HubState): string[] {
  const { inbox, inboxState, inboxPool } = s;
  if (!inbox) return [];
  const q = s.inboxSearch.trim().toLowerCase();
  const matches = (...parts: string[]) => !q || parts.some((part) => part.toLowerCase().includes(q));
  if (inboxPool === "xrd") {
    return inbox.xrdItems.filter((i) => i.state === inboxState && matches(i.name, i.legacyProjectName, i.legacySampleName))
      .map((i) => i.itemKey);
  }
  const clusters = new Map(inbox.ecClusters.map((c) => [c.clusterKey, c]));
  return inbox.ecItems.filter((i) => {
    if (i.state !== inboxState) return false;
    const cluster = clusters.get(i.clusterKey);
    if (s.inboxOnlyConflict && !cluster?.hasConflictHint) return false;
    if (s.inboxOnlyNew && i.changeKind !== "new") return false;
    const health = i.summary?.healthFlag;
    if (s.inboxOnlyValid && (health === "dead" || health === "no_discharge" || i.snapshotRole === "duplicate")) return false;
    return matches(i.fileName, i.relativePath, i.summary?.channel ?? "", cluster?.title ?? "");
  }).map((i) => i.itemKey);
}

function explicitKeys(s: HubState, keys: string[]) {
  const visible = new Set(visibleInboxItemKeys(s));
  return [...new Set(keys)].filter((k) => visible.has(k));
}

function creationParams<T extends InboxCreateInput>(s: HubState, input: T) {
  const { itemKeys, ...params } = input;
  if (itemKeys === undefined) return params;
  const keys = new Set(input.pool === s.inboxPool ? explicitKeys(s, itemKeys) : []);
  // If the selection became invisible, submit an empty list so the group fails
  // without falling back to unrelated IDs or creating a blank sample.
  if (input.pool === "xrd") {
    params.datasetIds = [...keys].map((k) => Number(k.slice(4)));
  } else {
    delete params.fileIds;
    params.items = (s.inbox?.ecItems ?? []).filter((i) => keys.has(i.itemKey)).map(ecItemToLinkInput);
  }
  return params;
}

let undoSequence = 0;
let dockFeedbackSequence = 0;

export const useHubStore = create<HubState>((set, get) => {
  let mutationTail: Promise<void> = Promise.resolve();
  let queuedMutations = 0;
  let scopeEpoch = 0;
  let needsSync = false;
  let syncReloadInbox = false;
  let syncEpoch = 0;
  let optimisticOpSeq = 0;
  interface PendingOptimisticOp {
    id: number;
    epoch: number;
    apply: (s: OptimisticTargetState) => OptimisticResult | null;
  }
  let activeOptimisticOps: PendingOptimisticOp[] = [];

  function bumpScopeEpoch() {
    scopeEpoch++;
    activeOptimisticOps = [];
    if (get().pendingKeys.length) set({ pendingKeys: [] });
  }

  function registerOptimisticOp(
    epoch: number,
    apply: (s: OptimisticTargetState) => OptimisticResult | null,
  ): number {
    const id = ++optimisticOpSeq;
    activeOptimisticOps.push({ id, epoch, apply });
    return id;
  }

  function unregisterOptimisticOp(id: number) {
    activeOptimisticOps = activeOptimisticOps.filter((op) => op.id !== id);
  }

  function projectOptimisticOntoInbox(
    inbox: HubInboxPayload,
    ecLinks: HubEcLink[],
    unlinkedCount: HubUnlinkedCountPayload,
  ): { inbox: HubInboxPayload; ecLinks: HubEcLink[]; unlinkedCount: HubUnlinkedCountPayload } {
    const ops = activeOptimisticOps.filter((op) => op.epoch === scopeEpoch);
    if (!ops.length) return { inbox, ecLinks, unlinkedCount };
    let cur: OptimisticTargetState = {
      inbox,
      ecLinks,
      unlinkedCount,
      selectedItemKeys: get().selectedItemKeys,
      selectionAnchorKey: get().selectionAnchorKey,
      drawerClusterKey: get().drawerClusterKey,
    };
    for (const op of ops) {
      const res = op.apply(cur);
      if (res?.patch) {
        cur = {
          ...cur,
          ...(res.patch.inbox ? { inbox: res.patch.inbox } : {}),
          ...(res.patch.ecLinks ? { ecLinks: res.patch.ecLinks } : {}),
          ...(res.patch.unlinkedCount ? { unlinkedCount: res.patch.unlinkedCount } : {}),
        };
      }
    }
    return { inbox: cur.inbox ?? inbox, ecLinks: cur.ecLinks, unlinkedCount: cur.unlinkedCount };
  }

  function projectOptimisticOntoEcLinks(ecLinks: HubEcLink[]): HubEcLink[] {
    const ops = activeOptimisticOps.filter((op) => op.epoch === scopeEpoch);
    const curInbox = get().inbox;
    if (!ops.length || !curInbox) return ecLinks;
    return projectOptimisticOntoInbox(curInbox, ecLinks, get().unlinkedCount).ecLinks;
  }

  function markNeedsSync(reloadInbox = false, epoch = scopeEpoch) {
    if (epoch !== scopeEpoch) return;
    needsSync = true;
    if (reloadInbox) syncReloadInbox = true;
    syncEpoch = epoch;
  }

  function setDockFeedbackSafe(
    fb: Omit<HubDockFeedback, "id" | "timestamp">,
    opts?: { preserveError?: boolean },
  ) {
    if (opts?.preserveError && fb.tone === "success" && get().dockFeedback?.tone === "error") {
      return;
    }
    get().setDockFeedback(fb);
  }

  function enqueueMutation<T>(task: () => Promise<T>): Promise<T> {
    queuedMutations++;
    const run = mutationTail.then(async () => {
      try {
        return await task();
      } finally {
        queuedMutations = Math.max(0, queuedMutations - 1);
        if (queuedMutations === 0 && needsSync) {
          const reload = syncReloadInbox;
          const epoch = syncEpoch;
          needsSync = false;
          syncReloadInbox = false;
          if (epoch === scopeEpoch) {
            await get().syncAfterMutation({ reloadInbox: reload, silent: true });
          }
        }
      }
    });
    mutationTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function addPendingKeys(keys: string[]) {
    if (!keys.length) return;
    set((s) => {
      const next = new Set(s.pendingKeys);
      for (const k of keys) next.add(k);
      return { pendingKeys: [...next] };
    });
  }

  function removePendingKeys(keys: string[]) {
    if (!keys.length) return;
    const drop = new Set(keys);
    set((s) => ({ pendingKeys: s.pendingKeys.filter((k) => !drop.has(k)) }));
  }

  function submit<T>(fallback: T, work: () => Promise<T>): Promise<T> {
    if (get().submitting) return Promise.resolve(fallback);
    set({ submitting: true });
    return enqueueMutation(async () => {
      try {
        return await work();
      } finally {
        set({ submitting: false });
      }
    });
  }

  function record(
    message: string,
    count: number,
    undoOps: HubUndoOp[],
    rootId = get().rootId,
    opts?: {
      feedbackTone?: HubDockFeedback["tone"];
      feedbackText?: string;
      emitDockFeedback?: boolean;
      preserveError?: boolean;
    },
  ): HubUndoEntry | null {
    if (!undoOps.length) return null;
    const timestamp = Date.now();
    const entry: HubUndoEntry = {
      id: `${timestamp}-${++undoSequence}`,
      timestamp,
      message,
      count,
      rootId,
      undoOps,
    };
    get().pushUndo(entry);
    if (opts?.emitDockFeedback !== false) {
      setDockFeedbackSafe(
        {
          tone: opts?.feedbackTone ?? "success",
          text: opts?.feedbackText ?? message,
          undoEntryId: entry.id,
        },
        { preserveError: opts?.preserveError !== false },
      );
    }
    return entry;
  }

  function sampleName(id: number) {
    return get().samples.find((s) => s.id === id)?.name ?? "";
  }

  function updateFilter(patch: Partial<HubInboxFilter>) {
    set((s) => viewFilter(s, s.inboxPool, s.inboxState, patch));
    if (!get().selectedItemKeys.length && get().selectionAnchorKey == null) return 0;
    return get().reconcileSelection(visibleInboxItemKeys(get()));
  }

  const currentRoot = () => get().rootId ?? readFolderWatchRootId();

  function restoreSavedIfFirstRoot(
    resolvedRootId: number | null,
    prevRootId: number | null,
    lostRoot: boolean,
  ): { scopeKeys: string[]; directKeys: string[] } | null {
    if (lostRoot || prevRootId != null || resolvedRootId == null) return null;
    const cur = get();
    const hadScopeAlready =
      Boolean(cur.inboxScopeKey)
      || hasExplicitMultiScope({ scopeKeys: cur.inboxScopeKeys, directKeys: cur.inboxDirectKeys });
    if (hadScopeAlready) return null;
    return readSavedCustomScope(resolvedRootId);
  }

  function verifyAndPruneSavedScope(
    rootId: number,
    saved: { scopeKeys: string[]; directKeys: string[] },
    gen: number,
  ) {
    if (typeof ecOverviewFolders !== "function") return;
    void ecOverviewFolders(rootId)
      .then((res) => {
        if (gen !== scopeRestoreGen) return;
        if (get().rootId !== rootId) return;
        if (!res.ok) return;
        const pruned = pruneDeletedScopes(res.data, saved);
        if (pruned.fellBackToRoot) {
          clearSavedCustomScope(rootId);
        } else if (pruned.prunedCount > 0) {
          saveCustomScope(rootId, { scopeKeys: pruned.scopeKeys, directKeys: pruned.directKeys });
        }
        const rootName = res.data.rootName || readWatchRootMeta()?.name || "整个总文件夹";
        const nextTarget = buildCustomOverviewTarget(
          { rootId, version: res.data.version },
          { scopeKeys: pruned.scopeKeys, directKeys: pruned.directKeys },
          rootName,
        );
        syncSelectionOverviewTarget(nextTarget);
        const nextFields = scopeFieldsFromSelection(
          pruned.fellBackToRoot ? null : { scopeKeys: pruned.scopeKeys, directKeys: pruned.directKeys },
        );
        const cur = get();
        const curEnc = encodeScopeKey({
          scopeKey: cur.inboxScopeKey,
          scopeKeys: cur.inboxScopeKeys,
          directKeys: cur.inboxDirectKeys,
        });
        const nextEnc = encodeScopeKey({
          scopeKey: nextFields.inboxScopeKey,
          scopeKeys: nextFields.inboxScopeKeys,
          directKeys: nextFields.inboxDirectKeys,
        });
        if (curEnc !== nextEnc) {
          bumpScopeEpoch();
          set({ ...nextFields, ...resetSelection() });
          const multi = { scopeKeys: nextFields.inboxScopeKeys, directKeys: nextFields.inboxDirectKeys };
          if (get().viewTab === "inbox" || get().inbox != null) {
            void get().loadInbox(rootId, nextFields.inboxScopeKey, multi);
          } else {
            void get().refreshUnlinkedCount(rootId, nextFields.inboxScopeKey, multi);
          }
        }
      })
      .catch(() => {
        /* ignore background folder check failure */
      });
  }

  return {
  rootId: null,
  rootKey: "",
  inboxScopeKey: "",
  inboxScopeKeys: undefined,
  inboxDirectKeys: undefined,
  schemes: [],
  samples: [],
  refs: [],
  xrdLinks: [],
  ecLinks: [],
  resolvedEcByFileId: {},
  unreadSummary: null,
  refreshUnreadSummary: async () => {
    const reqId = ++unreadReqId;
    const { rootId, inboxScopeKey, inboxScopeKeys, inboxDirectKeys } = get();
    if (rootId == null || typeof ecWatchUnreadSummary !== "function") return set({ unreadSummary: null });
    try {
      const summary = await ecWatchUnreadSummary({ rootId, scopeKey: inboxScopeKey,
        scopeKeys: inboxScopeKeys, directKeys: inboxDirectKeys });
      if (reqId !== unreadReqId || get().rootId !== rootId || Number(summary.rootId) !== rootId) return;
      const prev = get().unreadSummary;
      if (prev && (summary.version < prev.version || summary.seenRevision < prev.seenRevision)) return;
      set({ unreadSummary: summary });
    } catch {
      if (reqId === unreadReqId) set({ unreadSummary: null });
    }
  },
  patchEcLinksExcluded: (updates) => {
    if (!updates.length) return;
    const byDigest = new Map<string, boolean>();
    const byFileId = new Map<number, boolean>();
    for (const item of updates) {
      if (item.digest) byDigest.set(item.digest.toLowerCase(), item.excluded);
      if (item.fileId != null) byFileId.set(item.fileId, item.excluded);
    }
    const match = (digest?: string | null, fileId?: number | null): boolean | undefined => {
      if (fileId != null && byFileId.has(fileId)) return byFileId.get(fileId);
      return digest ? byDigest.get(digest.toLowerCase()) : undefined;
    };
    set((s) => ({
      ecLinks: s.ecLinks.map((link) => {
        const next = match(link.currentDigest || link.digest, link.currentFileId);
        return next === undefined ? link : { ...link, excluded: next };
      }),
      resolvedEcByFileId: Object.fromEntries(Object.entries(s.resolvedEcByFileId).map(([fid, entry]) => {
        const next = match(entry.digest, entry.fileId);
        return next === undefined ? [fid, entry] : [fid, { ...entry, excluded: next }];
      })),
    }));
  },
  markFilesSeen: async (items, upToVersion) => {
    const { rootId, unreadSummary } = get();
    const watch = useEcFolderWatchStore.getState();
    const version = upToVersion ?? unreadSummary?.version ?? (watch.root?.id === rootId ? watch.root.version : undefined);
    if (rootId == null || version == null || !items.length) return 0;
    const result = await ecWatchSeenBatch({ rootId, version, items });
    if (!result.ok || Number(result.rootId) !== rootId || get().rootId !== rootId) return 0;
    if (watch.root?.id === rootId && watch.root.seenRevision < result.seenRevision) {
      useEcFolderWatchStore.setState({ root: { ...watch.root, seenRevision: result.seenRevision } });
    }
    const seenKeys = new Set(items.map((item) => `${item.fileId}:${(item.digest || "").toLowerCase()}`));
    const seenDigests = new Set(items.map((item) => (item.digest || "").toLowerCase()).filter(Boolean));
    // 先就地清掉本地 ecLinks / resolvedEcByFileId 的变化标记，徽标与计数立即刷新。
    set((s) => ({
      ecLinks: s.ecLinks.map((link) => {
        if (!link.online || link.currentFileId == null) return link;
        const d = (link.currentDigest || link.digest).toLowerCase();
        return seenKeys.has(`${link.currentFileId}:${d}`) || seenDigests.has(d)
          ? { ...link, changeKind: "seen" as const }
          : link;
      }),
      resolvedEcByFileId: Object.fromEntries(Object.entries(s.resolvedEcByFileId).map(([fid, entry]) => {
        const d = (entry.digest || "").toLowerCase();
        return seenKeys.has(`${entry.fileId}:${d}`) || seenDigests.has(d)
          ? [fid, { ...entry, changeKind: "seen" as const }]
          : [fid, entry];
      })),
    }));
    await get().refreshUnreadSummary();
    if (get().inbox) await get().loadInbox();
    const { useOverviewStore } = await import("../echem/overview/store");
    await useOverviewStore.getState().refreshSeenRows(rootId, result.version, result.seenRevision);
    return result.updated;
  },
  ignores: [],
  xrdTagsByDatasetId: {},
  unlinkedCount: DEFAULT_UNLINKED,

  loaded: false,
  loading: false,
  error: null,

  viewTab: "archive",
  selectedSchemeId: null,
  selectedSampleId: null,
  overviewIntent: null,
  openOverview: (intent) => set((s) => ({
    viewTab: "overview",
    inboxOnlyNew: false,
    overviewIntent: { ...intent, seq: (s.overviewIntent?.seq ?? 0) + 1 },
  })),
  clearOverviewIntent: () => set({ overviewIntent: null }),
  newDataSnapshot: null,
  setNewDataSnapshot: (newDataSnapshot) => set({ newDataSnapshot }),
  consumeNewDataSnapshot: () => {
    const snap = get().newDataSnapshot;
    if (snap) set({ newDataSnapshot: null });
    return snap;
  },

  inbox: null,
  inboxLoading: false,
  inboxError: null,
  inboxPool: "ec",
  inboxViewMode: "cluster",
  inboxFilterByView: {},
  selectedItemKeys: [],
  selectionAnchorKey: null,
  drawerClusterKey: null,
  inboxTargetSampleId: null,
  submitting: false,
  pendingKeys: [],
  undoStack: [],
  inboxState: "pending",
  inboxSearch: "",
  inboxOnlyConflict: false,
  inboxOnlyValid: false,
  inboxOnlyNew: false,

  focusedClusterKey: null,
  focusedItemKey: null,
  expandedClusterKeys: [],

  traySlots: Array<number | null>(DEFAULT_TRAY_SLOTS).fill(null),
  traySlotsCustomized: false,
  magnetSampleId: null,

  dockFeedback: null,
  _dockFeedbackTimer: null,

  undoBanner: null,
  _undoTimer: null,

  loadHub: async (rootIdArg, opts) => {
    const reqId = ++hubLoadReqId;
    const startEpoch = scopeEpoch;
    const rootId =
      rootIdArg !== undefined ? rootIdArg : (get().rootId ?? readFolderWatchRootId());
    if (!opts?.silent) set({ loading: true, error: null });
    const res = await hubLoad({ rootId });
    if (reqId !== hubLoadReqId || startEpoch !== scopeEpoch) return;
    if (!res.ok) {
      if (isInvalidRootError(res.error)) {
        inboxLoadReqId++;
        unlinkedCountReqId++;
        openInboxGen++;
        bumpScopeEpoch();
        set({
          rootId: null,
          rootKey: "",
          inboxScopeKey: "",
          inboxScopeKeys: undefined,
          inboxDirectKeys: undefined,
          inbox: null,
          inboxLoading: false,
          ...resetSelection(),
          expandedClusterKeys: [],
          unlinkedCount: DEFAULT_UNLINKED,
          loading: false,
          error: res.error,
        });
        return;
      }
      if (!opts?.silent) set({ loading: false, error: res.error });
      return;
    }
    const data = res.data;
    const prevRootId = get().rootId;
    const resolvedRootId = data.rootId ?? null;
    const lostRoot = rootId != null && resolvedRootId == null;
    if (lostRoot) {
      inboxLoadReqId++;
      unlinkedCountReqId++;
      openInboxGen++;
      scopeRestoreGen++;
      bumpScopeEpoch();
    }
    const restoredSaved = restoreSavedIfFirstRoot(resolvedRootId, prevRootId, lostRoot);
    const restoredFields = restoredSaved ? scopeFieldsFromSelection(restoredSaved) : null;
    const prevScheme = get().selectedSchemeId;
    const prevSample = get().selectedSampleId;
    const schemeStillThere = prevScheme != null && data.schemes.some((s) => s.id === prevScheme);
    const sampleStillThere = prevSample != null && data.samples.some((s) => s.id === prevSample);
    const selectedSchemeId = schemeStillThere ? prevScheme : (data.schemes[0]?.id ?? null);
    const selectedSampleId = sampleStillThere
      ? prevSample
      : (data.samples.find((s) => s.schemeId === selectedSchemeId)?.id ?? data.samples[0]?.id ?? null);
    const traySlots = initDefaultTraySlots(get().traySlots, data.samples, get().traySlotsCustomized);
    const magnetSampleId =
      get().magnetSampleId != null && data.samples.some((s) => s.id === get().magnetSampleId)
        ? get().magnetSampleId
        : null;

    set({
      rootId: resolvedRootId,
      rootKey: data.rootKey,
      ...(lostRoot
        ? {
            inboxScopeKey: "",
            inboxScopeKeys: undefined,
            inboxDirectKeys: undefined,
            inbox: null,
            inboxLoading: false,
            ...resetSelection(),
            expandedClusterKeys: [],
            unlinkedCount: DEFAULT_UNLINKED,
          }
        : restoredFields
          ? restoredFields
          : {}),
      schemes: data.schemes,
      samples: data.samples,
      refs: data.refs,
      xrdLinks: data.xrdLinks,
      ecLinks: projectOptimisticOntoEcLinks(data.ecLinks),
      resolvedEcByFileId: data.resolvedEcByFileId ?? {},
      ignores: data.ignores,
      xrdTagsByDatasetId: data.xrdTagsByDatasetId,
      selectedSchemeId,
      selectedSampleId,
      traySlots,
      magnetSampleId,
      inboxTargetSampleId: data.samples.some((s) => s.id === get().inboxTargetSampleId) ? get().inboxTargetSampleId : null,
      loaded: true,
      loading: false,
      error: null,
    });
    if (restoredSaved && resolvedRootId != null) {
      syncSelectionOverviewTarget(buildCanonicalScopeTarget(resolvedRootId, restoredSaved));
      verifyAndPruneSavedScope(resolvedRootId, restoredSaved, ++scopeRestoreGen);
    } else if (lostRoot) {
      syncSelectionOverviewTarget(null);
    }
    if (reqId !== hubLoadReqId) return;
    if (opts?.skipUnlinkedCount) return;
    await get().refreshUnlinkedCount(
      resolvedRootId,
      lostRoot ? "" : get().inboxScopeKey,
      lostRoot ? { scopeKeys: undefined, directKeys: undefined } : { scopeKeys: get().inboxScopeKeys, directKeys: get().inboxDirectKeys },
    );
  },

  loadInbox: async (rootIdArg, scopeKeyArg, scopeMultiArg, opts) => {
    const reqId = ++inboxLoadReqId;
    const startEpoch = scopeEpoch;
    const rootId =
      rootIdArg !== undefined ? rootIdArg : (get().rootId ?? readFolderWatchRootId());
    const scopeKey = scopeKeyArg === undefined ? get().inboxScopeKey : scopeKeyArg;
    const scopeKeys = scopeMultiArg !== undefined ? scopeMultiArg.scopeKeys : get().inboxScopeKeys;
    const directKeys = scopeMultiArg !== undefined ? scopeMultiArg.directKeys : get().inboxDirectKeys;
    const reqScope = resolveTargetRequestScope({ scopeKey, scopeKeys, directKeys });
    if (!opts?.silent) set({ inboxLoading: true, inboxError: null, error: null });
    const res = await hubInboxLoad({
      rootId,
      scopeKey: reqScope.scopeKey,
      ...(reqScope.scopeKeys ? { scopeKeys: reqScope.scopeKeys } : {}),
      ...(reqScope.directKeys ? { directKeys: reqScope.directKeys } : {}),
    });
    if (reqId !== inboxLoadReqId || startEpoch !== scopeEpoch) return;
    if (!res.ok) {
      if (isInvalidRootError(res.error)) {
        hubLoadReqId++;
        unlinkedCountReqId++;
        openInboxGen++;
        bumpScopeEpoch();
        set({
          rootId: null,
          rootKey: "",
          inboxScopeKey: "",
          inboxScopeKeys: undefined,
          inboxDirectKeys: undefined,
          inbox: null,
          loading: false,
          inboxLoading: false,
          inboxError: res.error,
          ...resetSelection(),
          expandedClusterKeys: [],
          unlinkedCount: DEFAULT_UNLINKED,
        });
      } else if (!opts?.silent) {
        set({ inboxLoading: false, inboxError: res.error });
      }
      if (!opts?.silent) notify("error", res.error);
      return;
    }
    const inbox = res.data;
    const resolvedRootId = inbox.rootId ?? null;
    const lostRoot = rootId != null && resolvedRootId == null;
    const restoredSaved = restoreSavedIfFirstRoot(resolvedRootId, get().rootId, lostRoot);
    if (restoredSaved && resolvedRootId != null) {
      const restoredFields = scopeFieldsFromSelection(restoredSaved);
      const reqEnc = encodeScopeKey(reqScope);
      const nextEnc = encodeScopeKey({
        scopeKey: restoredFields.inboxScopeKey,
        scopeKeys: restoredFields.inboxScopeKeys,
        directKeys: restoredFields.inboxDirectKeys,
      });
      set({ rootId: resolvedRootId, ...restoredFields });
      syncSelectionOverviewTarget(buildCanonicalScopeTarget(resolvedRootId, restoredSaved));
      verifyAndPruneSavedScope(resolvedRootId, restoredSaved, ++scopeRestoreGen);
      if (reqEnc !== nextEnc) {
        bumpScopeEpoch();
        const multi = { scopeKeys: restoredFields.inboxScopeKeys, directKeys: restoredFields.inboxDirectKeys };
        void get().loadInbox(resolvedRootId, restoredFields.inboxScopeKey, multi);
        return;
      }
    }
    if (lostRoot) bumpScopeEpoch();
    const rawUnlinked: HubUnlinkedCountPayload = {
      rootId: resolvedRootId,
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
      excludedUnlinkedEcCount: inbox.counts.excludedUnlinkedEcCount ?? 0,
    };
    const projected = projectOptimisticOntoInbox(inbox, get().ecLinks, rawUnlinked);
    const nextInbox = projected.inbox;
    const visible = new Set(visibleInboxItemKeys({ ...get(), inbox: nextInbox }));
    const { focusedClusterKey, focusedItemKey, drawerClusterKey } = get();
    const hasCluster = (key: string | null) => nextInbox.ecClusters.some((c) =>
      c.clusterKey === key && c.itemKeys.some((k) => visible.has(k)));

    set({
      rootId: resolvedRootId,
      ...(lostRoot ? { rootKey: "", inboxScopeKey: "", inboxScopeKeys: undefined, inboxDirectKeys: undefined, expandedClusterKeys: [] } : {}),
      inbox: nextInbox,
      ecLinks: projected.ecLinks,
      inboxLoading: false,
      inboxError: null,
      focusedClusterKey: hasCluster(focusedClusterKey) ? focusedClusterKey : null,
      drawerClusterKey: hasCluster(drawerClusterKey) ? drawerClusterKey : null,
      focusedItemKey: focusedItemKey && visible.has(focusedItemKey) ? focusedItemKey : null,
      unlinkedCount: projected.unlinkedCount,
    });
    if (lostRoot) {
      scopeRestoreGen++;
      syncSelectionOverviewTarget(null);
    }
    get().reconcileSelection([...visible]);
  },

  refreshUnlinkedCount: async (rootIdArg, scopeKeyArg, scopeMultiArg) => {
    const reqId = ++unlinkedCountReqId;
    const rootId =
      rootIdArg !== undefined ? rootIdArg : (get().rootId ?? readFolderWatchRootId());
    const scopeKey = scopeKeyArg === undefined ? get().inboxScopeKey : scopeKeyArg;
    const scopeKeys = scopeMultiArg !== undefined ? scopeMultiArg.scopeKeys : get().inboxScopeKeys;
    const directKeys = scopeMultiArg !== undefined ? scopeMultiArg.directKeys : get().inboxDirectKeys;
    const reqScope = resolveTargetRequestScope({ scopeKey, scopeKeys, directKeys });
    const res = await hubUnlinkedCount({
      rootId,
      scopeKey: reqScope.scopeKey,
      ...(reqScope.scopeKeys ? { scopeKeys: reqScope.scopeKeys } : {}),
      ...(reqScope.directKeys ? { directKeys: reqScope.directKeys } : {}),
    });
    if (reqId !== unlinkedCountReqId) return;
    if (!res.ok) {
      if (isInvalidRootError(res.error)) {
        hubLoadReqId++;
        inboxLoadReqId++;
        openInboxGen++;
        set({
          rootId: null,
          rootKey: "",
          inboxScopeKey: "",
          inboxScopeKeys: undefined,
          inboxDirectKeys: undefined,
          inbox: null,
          loading: false,
          inboxLoading: false,
          ...resetSelection(),
          expandedClusterKeys: [],
          unlinkedCount: DEFAULT_UNLINKED,
        });
      }
      return;
    }
    const nextRootId = res.data.rootId ?? null;
    const lostRoot = rootId != null && nextRootId == null;
    const restoredSaved = restoreSavedIfFirstRoot(nextRootId, get().rootId, lostRoot);
    if (restoredSaved && nextRootId != null) {
      const restoredFields = scopeFieldsFromSelection(restoredSaved);
      const reqEnc = encodeScopeKey(reqScope);
      const nextEnc = encodeScopeKey({
        scopeKey: restoredFields.inboxScopeKey,
        scopeKeys: restoredFields.inboxScopeKeys,
        directKeys: restoredFields.inboxDirectKeys,
      });
      set({ rootId: nextRootId, ...restoredFields });
      syncSelectionOverviewTarget(buildCanonicalScopeTarget(nextRootId, restoredSaved));
      verifyAndPruneSavedScope(nextRootId, restoredSaved, ++scopeRestoreGen);
      if (reqEnc !== nextEnc) {
        const multi = { scopeKeys: restoredFields.inboxScopeKeys, directKeys: restoredFields.inboxDirectKeys };
        void get().refreshUnlinkedCount(nextRootId, restoredFields.inboxScopeKey, multi);
        if (get().viewTab === "inbox" || get().inbox != null) {
          void get().loadInbox(nextRootId, restoredFields.inboxScopeKey, multi);
        }
        return;
      }
    }
    set({
      ...(lostRoot
        ? {
            rootId: null,
            rootKey: "",
            inboxScopeKey: "",
            inboxScopeKeys: undefined,
            inboxDirectKeys: undefined,
            inbox: null,
            inboxLoading: false,
            ...resetSelection(),
            expandedClusterKeys: [],
          }
        : nextRootId !== get().rootId
          ? { rootId: nextRootId }
          : {}),
      unlinkedCount: res.data,
    });
    if (lostRoot) {
      scopeRestoreGen++;
      syncSelectionOverviewTarget(null);
    }
  },

  syncAfterMutation: async (opts) => {
    bumpRevision();
    const effectiveRootId = get().rootId ?? readFolderWatchRootId();
    const willReloadInbox = Boolean(opts?.reloadInbox || get().viewTab === "inbox" || get().inbox != null);
    const silent = Boolean(opts?.silent);
    await get().loadHub(effectiveRootId, { skipUnlinkedCount: willReloadInbox, silent });
    await get().refreshUnreadSummary();
    if (willReloadInbox) {
      await get().loadInbox(
        get().rootId ?? effectiveRootId,
        get().inboxScopeKey,
        {
          scopeKeys: get().inboxScopeKeys,
          directKeys: get().inboxDirectKeys,
        },
        { silent },
      );
    }
  },

  refreshAfterXrdMutation: async () => {
    bumpRevision();
    const effectiveRootId = get().rootId ?? readFolderWatchRootId();
    const willReloadInbox = get().viewTab === "inbox" || get().inbox != null;
    await get().loadHub(effectiveRootId, { skipUnlinkedCount: willReloadInbox });
    if (willReloadInbox) {
      await get().loadInbox(get().rootId ?? effectiveRootId, get().inboxScopeKey, {
        scopeKeys: get().inboxScopeKeys,
        directKeys: get().inboxDirectKeys,
      });
    }
  },

  setWatchRoot: (nextRootId, opts) => {
    const prevRootId = get().rootId;
    const changed = prevRootId !== nextRootId;
    const hadInboxVisible = get().viewTab === "inbox" || get().inbox != null;
    if (changed) {
      hubLoadReqId++;
      inboxLoadReqId++;
      unlinkedCountReqId++;
      openInboxGen++;
      bumpScopeEpoch();
      const restoreGen = ++scopeRestoreGen;
      const saved = nextRootId != null ? readSavedCustomScope(nextRootId) : null;
      const restoredFields = scopeFieldsFromSelection(saved);
      set({
        rootId: nextRootId,
        rootKey: "",
        ...restoredFields,
        inbox: null,
        loading: false,
        inboxLoading: false,
        ...resetSelection(),
        expandedClusterKeys: [],
        unlinkedCount: DEFAULT_UNLINKED,
      });
      if (nextRootId != null && saved) {
        syncSelectionOverviewTarget(buildCanonicalScopeTarget(nextRootId, saved));
        if (opts?.reload !== false) {
          verifyAndPruneSavedScope(nextRootId, saved, restoreGen);
        }
      } else {
        syncSelectionOverviewTarget(null);
      }
    }
    if (changed) set({ unreadSummary: null, resolvedEcByFileId: {} });
    void get().refreshUnreadSummary();
    if (opts?.reload || changed) {
      const scope = get().inboxScopeKey;
      const multi = { scopeKeys: get().inboxScopeKeys, directKeys: get().inboxDirectKeys };
      void get().loadHub(nextRootId);
      if (hadInboxVisible) {
        void get().loadInbox(nextRootId, scope, multi);
      }
    }
  },

  applyScope: (target, opts) => {
    const prev = get();
    const targetRootId = target.rootId !== undefined ? target.rootId : (prev.rootId ?? readFolderWatchRootId());
    if (targetRootId == null) return;
    const norm = selectionFromScopeInput(target);
    const whole = isWholeRootScope(norm.scopeKeys, norm.directKeys);
    const fields = scopeFieldsFromSelection(whole ? null : norm);
    const shouldPersist = opts?.persist !== false;
    if (shouldPersist) {
      if (whole) clearSavedCustomScope(targetRootId);
      else saveCustomScope(targetRootId, norm);
    }
    openInboxGen++;
    scopeRestoreGen++;
    inboxLoadReqId++;
    unlinkedCountReqId++;
    const curEnc = encodeScopeKey({
      scopeKey: prev.inboxScopeKey,
      scopeKeys: prev.inboxScopeKeys,
      directKeys: prev.inboxDirectKeys,
    });
    const nextEnc = encodeScopeKey({
      scopeKey: fields.inboxScopeKey,
      scopeKeys: fields.inboxScopeKeys,
      directKeys: fields.inboxDirectKeys,
    });
    const rootChanged = prev.rootId !== targetRootId;
    const scopeChanged = rootChanged || curEnc !== nextEnc;
    if (scopeChanged) bumpScopeEpoch();

    set({
      rootId: targetRootId,
      ...fields,
      ...(scopeChanged ? resetSelection() : {}),
      ...(rootChanged ? { rootKey: "", inbox: null, expandedClusterKeys: [] } : {}),
    });

    const canonical = buildCanonicalScopeTarget(targetRootId, norm, {
      version: target.version,
    });
    syncSelectionOverviewTarget(canonical);
    set({ unreadSummary: null });
    void get().refreshUnreadSummary();

    const multi = { scopeKeys: fields.inboxScopeKeys, directKeys: fields.inboxDirectKeys };
    if (opts?.reloadInbox === true || (opts?.reloadInbox !== false && (prev.viewTab === "inbox" || prev.inbox != null))) {
      void get().loadInbox(targetRootId, fields.inboxScopeKey, multi);
    } else {
      void get().refreshUnlinkedCount(targetRootId, fields.inboxScopeKey, multi);
    }
  },

  clearInboxScope: () => {
    openInboxGen++;
    scopeRestoreGen++;
    inboxLoadReqId++;
    unlinkedCountReqId++;
    bumpScopeEpoch();
    const effectiveRootId = get().rootId ?? readFolderWatchRootId();
    if (effectiveRootId != null) {
      clearSavedCustomScope(effectiveRootId);
      syncSelectionOverviewTarget(
        buildCanonicalScopeTarget(effectiveRootId, { scopeKeys: [""], directKeys: [] }),
      );
    }
    set({ inboxScopeKey: "", inboxScopeKeys: undefined, inboxDirectKeys: undefined, ...resetSelection() });
    set({ unreadSummary: null });
    void get().refreshUnreadSummary();
    void get().loadInbox(effectiveRootId, "", { scopeKeys: undefined, directKeys: undefined });
  },

  setViewTab: (viewTab) => {
    // 切页签离开/重开收件箱都复位单次「仅看新加入」意图；需要时由「去收件箱归类」显式开启。
    set({ viewTab, inboxOnlyNew: false });
    if (viewTab === "inbox") {
      const effectiveRootId = get().rootId ?? readFolderWatchRootId();
      void get().loadInbox(effectiveRootId, get().inboxScopeKey, {
        scopeKeys: get().inboxScopeKeys,
        directKeys: get().inboxDirectKeys,
      });
    }
  },

  openInbox: (pool, state, opts) => {
    const gen = ++openInboxGen;
    const explicitRoot = opts?.rootId;
    const prevRootId = get().rootId;
    const nextRootId =
      explicitRoot !== undefined ? explicitRoot : (prevRootId ?? readFolderWatchRootId());
    const rootChanged = prevRootId !== nextRootId;
    const hasExplicitScope = opts?.scopeKey !== undefined || opts?.scopeKeys !== undefined || opts?.directKeys !== undefined;

    let nextScopeKey: string;
    let nextScopeKeys: string[] | undefined;
    let nextDirectKeys: string[] | undefined;
    if (hasExplicitScope) {
      const norm = selectionFromScopeInput({
        scopeKey: opts?.scopeKey,
        scopeKeys: opts?.scopeKeys,
        directKeys: opts?.directKeys,
      });
      const whole = isWholeRootScope(norm.scopeKeys, norm.directKeys);
      const fields = scopeFieldsFromSelection(whole ? null : norm);
      nextScopeKey = fields.inboxScopeKey;
      nextScopeKeys = fields.inboxScopeKeys;
      nextDirectKeys = fields.inboxDirectKeys;
      if (nextRootId != null) {
        scopeRestoreGen++;
        if (whole) clearSavedCustomScope(nextRootId);
        else saveCustomScope(nextRootId, norm);
        syncSelectionOverviewTarget(buildCanonicalScopeTarget(nextRootId, norm));
      }
    } else if (rootChanged) {
      const saved = nextRootId != null ? readSavedCustomScope(nextRootId) : null;
      const fields = scopeFieldsFromSelection(saved);
      nextScopeKey = fields.inboxScopeKey;
      nextScopeKeys = fields.inboxScopeKeys;
      nextDirectKeys = fields.inboxDirectKeys;
      if (nextRootId != null && saved) {
        syncSelectionOverviewTarget(buildCanonicalScopeTarget(nextRootId, saved));
        verifyAndPruneSavedScope(nextRootId, saved, ++scopeRestoreGen);
      }
    } else {
      nextScopeKey = get().inboxScopeKey;
      nextScopeKeys = get().inboxScopeKeys;
      nextDirectKeys = get().inboxDirectKeys;
    }

    if (rootChanged) {
      hubLoadReqId++;
      inboxLoadReqId++;
      unlinkedCountReqId++;
    }
    if (rootChanged || hasExplicitScope) {
      bumpScopeEpoch();
    }
    set((s) => ({
      viewTab: "inbox",
      ...viewFilter(s, pool ?? s.inboxPool, state ?? s.inboxState),
      // 仅显式要求时才开启「仅看新加入」；普通进入收件箱一律复位。
      inboxOnlyNew: Boolean(opts?.onlyNew) && (pool ?? s.inboxPool) === "ec" && (state ?? s.inboxState) === "pending",
      inboxTargetSampleId: opts?.targetSampleId ?? null,
      magnetSampleId: null,
      rootId: nextRootId,
      inboxScopeKey: nextScopeKey,
      inboxScopeKeys: nextScopeKeys,
      inboxDirectKeys: nextDirectKeys,
      inboxLoading: true,
      inboxError: null,
      error: null,
      ...(rootChanged
        ? {
            rootKey: "",
            inbox: null,
            focusedClusterKey: null,
            focusedItemKey: null,
            expandedClusterKeys: [],
            unlinkedCount: DEFAULT_UNLINKED,
          }
        : {}),
    }));
    void (async () => {
      await get().loadHub(nextRootId, { skipUnlinkedCount: true });
      if (gen !== openInboxGen) return;
      const latestRootId = get().rootId;
      await get().loadInbox(latestRootId, get().inboxScopeKey, {
        scopeKeys: get().inboxScopeKeys,
        directKeys: get().inboxDirectKeys,
      });
    })();
  },

  openSample: (sampleId) => {
    const sample = get().samples.find((s) => s.id === sampleId);
    set((s) => ({
      viewTab: "archive",
      inboxOnlyNew: false,
      selectedSampleId: sampleId,
      selectedSchemeId: sample?.schemeId ?? s.selectedSchemeId,
    }));
    if (!get().loaded) void get().loadHub();
  },

  selectScheme: (selectedSchemeId) => set({ selectedSchemeId }),
  selectSample: (selectedSampleId) => {
    const sample = get().samples.find((s) => s.id === selectedSampleId);
    set((s) => ({
      selectedSampleId,
      selectedSchemeId: sample?.schemeId ?? s.selectedSchemeId,
    }));
  },

  setInboxPool: (pool) => set((s) => viewFilter(s, pool, s.inboxState)),
  setInboxState: (state) => set((s) => viewFilter(s, s.inboxPool, state)),
  setInboxSearch: (search) => updateFilter({ search }),
  setInboxOnlyConflict: (onlyConflict) => updateFilter({ onlyConflict }),
  setInboxOnlyValid: (onlyValid) => updateFilter({ onlyValid }),
  setInboxOnlyNew: (onlyNew) => {
    set((s) => ({
      inboxOnlyNew: Boolean(onlyNew) && s.inboxPool === "ec" && s.inboxState === "pending",
    }));
    if (!get().selectedItemKeys.length && get().selectionAnchorKey == null) return 0;
    return get().reconcileSelection(visibleInboxItemKeys(get()));
  },
  setInboxViewMode: (inboxViewMode) => set({ inboxViewMode, drawerClusterKey: null }),
  setDrawerClusterKey: (drawerClusterKey) => set({ drawerClusterKey }),
  setInboxTargetSampleId: (inboxTargetSampleId) => set({ inboxTargetSampleId }),
  setSelectedItemKeys: (keys, anchorKey) => {
    const selectedItemKeys = [...new Set(keys)];
    const selectionAnchorKey = anchorKey === undefined ? selectedItemKeys[selectedItemKeys.length - 1] ?? null : anchorKey;
    if (selectedItemKeys.length > 0 && get().dockFeedback) {
      get().clearDockFeedback();
    }
    set({ selectedItemKeys, selectionAnchorKey });
  },
  toggleSelectItemKeys: (keys, anchorKey) => {
    if (!keys.length) return;
    const next = new Set(get().selectedItemKeys);
    const remove = keys.every((key) => next.has(key));
    for (const key of keys) remove ? next.delete(key) : next.add(key);
    get().setSelectedItemKeys([...next], anchorKey === undefined ? keys[keys.length - 1] : anchorKey);
  },
  selectRangeItemKeys: (orderedKeys, targetKey) => {
    const anchor = get().selectionAnchorKey;
    const start = anchor == null ? -1 : orderedKeys.indexOf(anchor);
    const end = orderedKeys.indexOf(targetKey);
    if (end < 0) return;
    if (start < 0) get().setSelectedItemKeys([targetKey]);
    else get().setSelectedItemKeys(orderedKeys.slice(Math.min(start, end), Math.max(start, end) + 1), anchor);
  },
  selectAllVisible: (keys) => get().setSelectedItemKeys(keys),
  invertVisibleSelection: (keys) => {
    const selected = new Set(get().selectedItemKeys);
    get().setSelectedItemKeys(keys.filter((k) => !selected.has(k)));
  },
  clearSelection: () => get().setSelectedItemKeys([]),
  reconcileSelection: (visibleKeys) => {
    const visible = new Set(visibleKeys);
    const { selectedItemKeys, selectionAnchorKey } = get();
    const next = selectedItemKeys.filter((k) => visible.has(k));
    const removed = selectedItemKeys.length - next.length;
    const anchor = selectionAnchorKey && visible.has(selectionAnchorKey) ? selectionAnchorKey : null;
    if (removed || anchor !== selectionAnchorKey) set({ selectedItemKeys: next, selectionAnchorKey: anchor });
    return removed;
  },

  setFocus: ({ clusterKey, itemKey }) =>
    set((s) => ({
      focusedClusterKey: clusterKey === undefined ? s.focusedClusterKey : clusterKey,
      focusedItemKey: itemKey === undefined ? s.focusedItemKey : itemKey,
    })),

  toggleClusterExpanded: (clusterKey) =>
    set((s) => {
      const exists = s.expandedClusterKeys.includes(clusterKey);
      return {
        expandedClusterKeys: exists
          ? s.expandedClusterKeys.filter((k) => k !== clusterKey)
          : [...s.expandedClusterKeys, clusterKey],
      };
    }),

  advanceFocus: () => {
    const { inbox, inboxPool, inboxState, focusedClusterKey, focusedItemKey } = get();
    if (!inbox) return;
    if (inboxPool === "ec") {
      const visible = inbox.ecClusters.filter((c) =>
        c.itemKeys.some((k) => inbox.ecItems.find((i) => i.itemKey === k)?.state === inboxState),
      );
      if (!visible.length) {
        set({ focusedClusterKey: null });
        return;
      }
      const idx = visible.findIndex((c) => c.clusterKey === focusedClusterKey);
      const next = visible[idx >= 0 && idx + 1 < visible.length ? idx + 1 : 0];
      set({ focusedClusterKey: next?.clusterKey ?? null, focusedItemKey: null });
    } else {
      const visible = inbox.xrdItems.filter((i) => i.state === inboxState);
      if (!visible.length) {
        set({ focusedItemKey: null });
        return;
      }
      const idx = visible.findIndex((i) => i.itemKey === focusedItemKey);
      const next = visible[idx >= 0 && idx + 1 < visible.length ? idx + 1 : 0];
      set({ focusedItemKey: next?.itemKey ?? null });
    }
  },

  setSlotSample: (index, sampleId) => get().setTraySlot(index, sampleId),
  setTraySlot: (index, sampleId) =>
    set((s) => {
      const next = [...s.traySlots];
      if (index < 0 || index >= MAX_TRAY_SLOTS) return s;
      while (next.length <= index) next.push(null);
      const exit = s.magnetSampleId != null && next[index] === s.magnetSampleId && next[index] !== sampleId;
      next[index] = sampleId;
      return { traySlots: next, traySlotsCustomized: true, magnetSampleId: exit ? null : s.magnetSampleId };
    }),

  addTraySlot: () =>
    set((s) => (s.traySlots.length >= MAX_TRAY_SLOTS ? s : { traySlots: [...s.traySlots, null] })),

  removeTraySlot: (index) =>
    set((s) => {
      const next = [...s.traySlots];
      if (index < 0 || index >= next.length) return s;
      next[index] = null;
      return {
        traySlots: next,
        traySlotsCustomized: true,
        magnetSampleId: s.traySlots[index] === s.magnetSampleId ? null : s.magnetSampleId,
      };
    }),

  toggleMagnet: (sampleId) =>
    set((s) => ({ magnetSampleId: s.magnetSampleId === sampleId ? null : sampleId })),

  exitMagnet: () => set({ magnetSampleId: null }),

  setDockFeedback: (feedback, ttlMs = UNDO_TTL_MS) => {
    clearTimer(get()._dockFeedbackTimer);
    const id = feedback.id ?? ++dockFeedbackSequence;
    const nextFeedback: HubDockFeedback = {
      id,
      tone: feedback.tone,
      text: feedback.text,
      undoEntryId: feedback.undoEntryId ?? null,
    };
    const timer =
      ttlMs > 0
        ? scheduleTimer(() => {
            if (get().dockFeedback?.id === id) {
              set({ dockFeedback: null, _dockFeedbackTimer: null });
            }
          }, ttlMs)
        : null;
    set({ dockFeedback: nextFeedback, _dockFeedbackTimer: timer });
    return id;
  },

  clearDockFeedback: () => {
    clearTimer(get()._dockFeedbackTimer);
    set({ dockFeedback: null, _dockFeedbackTimer: null });
  },

  dismissDockFeedback: () => {
    get().clearDockFeedback();
  },

  pushUndo: (entry) => {
    clearTimer(get()._undoTimer);
    const timer = scheduleTimer(() => {
      set({ undoBanner: null, _undoTimer: null });
    }, UNDO_TTL_MS);
    set((s) => ({ undoBanner: entry, _undoTimer: timer, undoStack: [...s.undoStack, entry].slice(-20) }));
  },

  dismissUndo: () => {
    clearTimer(get()._undoTimer);
    set({ undoBanner: null, _undoTimer: null });
  },

  undoEntry: (id) => enqueueMutation<HubUndoBatchResult | null>(async () => {
    const startEpoch = scopeEpoch;
    const entry = get().undoStack.find((e) => e.id === id);
    if (!entry) return null;
    const res = await hubUndoBatch({ rootId: entry.rootId, ops: entry.undoOps });
    if (!res.ok) {
      notify("error", res.error);
      if (startEpoch === scopeEpoch) {
        get().setDockFeedback({ tone: "error", text: res.error, undoEntryId: null });
      }
      return null;
    }
    const { failed, succeededCount } = res.data;
    const indices = new Set(failed.map((f) => f.index));
    const remaining = entry.undoOps.filter((_, index) => indices.has(index));
    const updated = remaining.length ? { ...entry, count: remaining.length, undoOps: remaining, failed } : null;
    set((s) => ({
      undoStack: s.undoStack.flatMap((e) => e.id !== id ? [e] : updated ? [updated] : []),
      undoBanner: s.undoBanner?.id === id ? updated : s.undoBanner,
    }));
    if (failed.length) {
      const text = failed.map((f) => `#${f.index + 1} ${f.reason}`).join(" · ");
      notify("error", text);
      if (startEpoch === scopeEpoch) {
        get().setDockFeedback({ tone: "warn", text, undoEntryId: updated?.id ?? null });
      }
    } else {
      notify("success", HUB_COPY.inbox.undoneToast);
      if (startEpoch === scopeEpoch) {
        get().setDockFeedback({ tone: "success", text: HUB_COPY.inbox.undoneToast, undoEntryId: null });
      }
    }
    if (succeededCount) {
      markNeedsSync(false, startEpoch);
    }
    return res.data;
  }),
  undoLatest: () => enqueueMutation<HubUndoBatchResult | null>(async () => {
    const startEpoch = scopeEpoch;
    const stack = get().undoStack;
    const latest = stack.length ? stack[stack.length - 1] : null;
    if (!latest) return null;
    const id = latest.id;
    const res = await hubUndoBatch({ rootId: latest.rootId, ops: latest.undoOps });
    if (!res.ok) {
      notify("error", res.error);
      if (startEpoch === scopeEpoch) {
        get().setDockFeedback({ tone: "error", text: res.error, undoEntryId: null });
      }
      return null;
    }
    const { failed, succeededCount } = res.data;
    const indices = new Set(failed.map((f) => f.index));
    const remaining = latest.undoOps.filter((_, index) => indices.has(index));
    const updated = remaining.length ? { ...latest, count: remaining.length, undoOps: remaining, failed } : null;
    set((s) => ({
      undoStack: s.undoStack.flatMap((e) => e.id !== id ? [e] : updated ? [updated] : []),
      undoBanner: s.undoBanner?.id === id ? updated : s.undoBanner,
    }));
    if (failed.length) {
      const text = failed.map((f) => `#${f.index + 1} ${f.reason}`).join(" · ");
      notify("error", text);
      if (startEpoch === scopeEpoch) {
        get().setDockFeedback({ tone: "warn", text, undoEntryId: updated?.id ?? null });
      }
    } else {
      notify("success", HUB_COPY.inbox.undoneToast);
      if (startEpoch === scopeEpoch) {
        get().setDockFeedback({ tone: "success", text: HUB_COPY.inbox.undoneToast, undoEntryId: null });
      }
    }
    if (succeededCount) {
      markNeedsSync(false, startEpoch);
    }
    return res.data;
  }),
  undoLastAction: async () => { await get().undoLatest(); },

  saveScheme: async (params) => {
    const res = await hubSchemeSave(params);
    if (!res.ok) {
      notify("error", res.error);
      return null;
    }
    await get().syncAfterMutation();
    set({ selectedSchemeId: res.data.scheme.id });
    return res.data.scheme;
  },

  deleteScheme: async (id) => {
    const res = await hubSchemeDelete({ id });
    if (!res.ok) {
      notify("error", res.error);
      return false;
    }
    await get().syncAfterMutation();
    return true;
  },

  reorderSchemes: async (schemeIds) => {
    const res = await hubSchemeReorder({ schemeIds });
    if (!res.ok) {
      notify("error", res.error);
      return false;
    }
    await get().syncAfterMutation();
    return true;
  },

  saveSample: async (params) => {
    const res = await hubSampleSave(params);
    if (!res.ok) {
      notify("error", res.error);
      return null;
    }
    await get().syncAfterMutation();
    set({ selectedSampleId: res.data.sample.id, selectedSchemeId: res.data.sample.schemeId });
    return res.data.sample;
  },

  deleteSample: async (id) => {
    const res = await hubSampleDelete({ id });
    if (!res.ok) {
      notify("error", res.error);
      return false;
    }
    await get().syncAfterMutation();
    return true;
  },

  moveSample: async (id, targetSchemeId) => {
    const res = await hubSampleMove({ id, targetSchemeId });
    if (!res.ok) {
      notify("error", res.error);
      return false;
    }
    await get().syncAfterMutation();
    set({ selectedSchemeId: targetSchemeId, selectedSampleId: id });
    return true;
  },

  setRef: async (params) => {
    const res = await hubRefSet(params);
    if (!res.ok) {
      notify("error", res.error);
      return false;
    }
    await get().syncAfterMutation();
    return true;
  },

  linkXrdBatch: (datasetIds, sampleId, role) => get().linkXrd({ datasetIds, sampleId, role, withUndo: true }),
  linkXrd: ({ sampleId, datasetIds, role = "as_prepared", setPrimary = false, withUndo = false }) => {
    const uniqueIds = [...new Set(datasetIds)];
    if (!uniqueIds.length) return Promise.resolve(false);
    const pendingSet = new Set(get().pendingKeys);
    const eligibleIds = uniqueIds.filter((id) => !pendingSet.has(`xrd:${id}`));
    if (!eligibleIds.length) return Promise.resolve(false);
    const targetKeys = eligibleIds.map((id) => `xrd:${id}`);
    const startEpoch = scopeEpoch;
    const opt = applyOptimisticXrdLink(get(), sampleId, eligibleIds);
    if (opt) set(opt.patch);
    const opId = registerOptimisticOp(startEpoch, (s) => applyOptimisticXrdLink(s, sampleId, eligibleIds));
    addPendingKeys(targetKeys);
    return enqueueMutation(async () => {
      try {
        const res = await hubXrdLink({
          sampleId, datasetIds: eligibleIds, role, setPrimary, skipExisting: withUndo && !setPrimary,
        });
        unregisterOptimisticOp(opId);
        removePendingKeys(targetKeys);
        const sameScope = startEpoch === scopeEpoch;
        if (!res.ok) {
          if (sameScope && opt) set(opt.rollback(get()));
          notify("error", res.error);
          if (sameScope) get().setDockFeedback({ tone: "error", text: res.error, undoEntryId: null });
          return false;
        }
        const count = res.data.undoOps.filter((op) => op.kind === "unlink_xrd").length;
        if (withUndo) {
          record(HUB_COPY.inbox.assignedToast(count, sampleName(sampleId)), count, res.data.undoOps, get().rootId, {
            emitDockFeedback: sameScope,
            preserveError: true,
          });
        } else {
          const msg = HUB_COPY.inbox.assignedToast(res.data.links.length, sampleName(sampleId));
          notify("success", msg);
          if (sameScope && res.data.links.length > 0) {
            setDockFeedbackSafe({ tone: "success", text: msg, undoEntryId: null }, { preserveError: true });
          }
        }
        markNeedsSync(false, startEpoch);
        return true;
      } catch (err) {
        unregisterOptimisticOp(opId);
        removePendingKeys(targetKeys);
        const sameScope = startEpoch === scopeEpoch;
        if (sameScope && opt) set(opt.rollback(get()));
        const message = err instanceof Error ? err.message : "归类失败，已撤销本地更改";
        notify("error", message);
        if (sameScope) get().setDockFeedback({ tone: "error", text: message, undoEntryId: null });
        return false;
      }
    });
  },

  updateXrdLink: async (params) => {
    const res = await hubXrdUpdate(params);
    if (!res.ok) {
      notify("error", res.error);
      return false;
    }
    await get().syncAfterMutation();
    return true;
  },

  unlinkXrd: async (sampleId, datasetId) => {
    const res = await hubXrdUnlink({ sampleId, datasetId });
    if (!res.ok) {
      notify("error", res.error);
      return false;
    }
    await get().syncAfterMutation();
    return true;
  },

  linkEcByKeys: (sampleId, itemKeys, withUndo = true) => {
    const state = get();
    const pendingSet = new Set(state.pendingKeys);
    // Legacy direct calls may explicitly unignore a known item without opening the ignored tab.
    const direct = !withUndo && !state.inboxSearch && !state.inboxOnlyValid && !state.inboxOnlyConflict && !state.inboxOnlyNew;
    const rawKeys = (direct ? itemKeys : explicitKeys(state, itemKeys)).filter((k) => !pendingSet.has(k));
    const keys = new Set(rawKeys);
    const matchedItems = (state.inbox?.ecItems ?? [])
      .filter((i) => keys.has(i.itemKey) && i.linkedSampleId !== sampleId);
    if (!matchedItems.length) return Promise.resolve(false);
    const targetKeys = matchedItems.map((i) => i.itemKey);
    const items = matchedItems.map(ecItemToLinkInput);
    const rootId = currentRoot();
    const startEpoch = scopeEpoch;

    // 0ms synchronous optimistic update (clears selection, does not auto-select next card).
    const opt = applyOptimisticEcLink(state, sampleId, targetKeys);
    if (opt) set(opt.patch);
    const opId = registerOptimisticOp(startEpoch, (s) => applyOptimisticEcLink(s, sampleId, targetKeys));
    addPendingKeys(targetKeys);

    return enqueueMutation(async () => {
      try {
        const res = await hubEcLink({ sampleId, rootId, items, hydrate: false });
        unregisterOptimisticOp(opId);
        removePendingKeys(targetKeys);
        const sameScope = startEpoch === scopeEpoch;
        if (!res.ok) {
          if (sameScope && opt) set(opt.rollback(get()));
          notify("error", res.error);
          if (sameScope) get().setDockFeedback({ tone: "error", text: res.error, undoEntryId: null });
          return false;
        }
        const msg = HUB_COPY.inbox.assignedToast(items.length, sampleName(sampleId));
        if (withUndo) {
          record(msg, items.length, res.data.undoOps, rootId, {
            emitDockFeedback: sameScope,
            preserveError: true,
          });
        } else {
          notify("success", msg);
          if (sameScope) setDockFeedbackSafe({ tone: "success", text: msg, undoEntryId: null }, { preserveError: true });
        }
        markNeedsSync(false, startEpoch);
        return true;
      } catch (err) {
        unregisterOptimisticOp(opId);
        removePendingKeys(targetKeys);
        const sameScope = startEpoch === scopeEpoch;
        if (sameScope && opt) set(opt.rollback(get()));
        const message = err instanceof Error ? err.message : "归类失败，已回滚";
        notify("error", message);
        if (sameScope) get().setDockFeedback({ tone: "error", text: message, undoEntryId: null });
        return false;
      }
    });
  },

  updateEcLink: async (params) => {
    const res = await hubEcUpdate({
      ...params,
      rootId: get().rootId ?? readFolderWatchRootId(),
    });
    if (!res.ok) {
      notify("error", res.error);
      return false;
    }
    await get().syncAfterMutation();
    return true;
  },

  unlinkEc: async (digest) => {
    const res = await hubEcUnlink({ digest });
    if (!res.ok) {
      notify("error", res.error);
      return false;
    }
    await get().syncAfterMutation();
    return true;
  },

  ignoreByKeys: (itemKeys, reasonCode = "manual", reason = "", withUndo = true) => {
    const state = get();
    const inbox = state.inbox;
    if (!inbox) return Promise.resolve(0);
    const pendingSet = new Set(state.pendingKeys);
    const rawKeys = (reasonCode === "manual" ? explicitKeys(state, itemKeys) : itemKeys).filter((k) => !pendingSet.has(k));
    const keys = new Set(rawKeys);
    const items: HubInboxIgnoreInput[] = [];
    const targetKeys: string[] = [];
    for (const item of inbox.ecItems) {
      if (keys.has(item.itemKey) && item.state !== "linked") {
        items.push({
          itemKind: "ec",
          digest: item.digest,
          reasonCode,
          reason,
          relativePath: item.relativePath,
          fileName: item.fileName,
        });
        targetKeys.push(item.itemKey);
      }
    }
    for (const item of inbox.xrdItems) {
      if (keys.has(item.itemKey) && item.state !== "linked") {
        items.push({
          itemKind: "xrd",
          datasetId: item.datasetId,
          reasonCode,
          reason,
          fileName: item.name,
        });
        targetKeys.push(item.itemKey);
      }
    }
    if (!items.length) return Promise.resolve(0);
    const rootId = currentRoot();
    const startEpoch = scopeEpoch;

    const opt = applyOptimisticIgnore(state, targetKeys, reasonCode, reason);
    if (opt) set(opt.patch);
    const opId = registerOptimisticOp(startEpoch, (s) => applyOptimisticIgnore(s, targetKeys, reasonCode, reason));
    addPendingKeys(targetKeys);

    return enqueueMutation(async () => {
      try {
        const res = await hubInboxIgnore({ rootId, items });
        unregisterOptimisticOp(opId);
        removePendingKeys(targetKeys);
        const sameScope = startEpoch === scopeEpoch;
        if (!res.ok) {
          if (sameScope && opt) set(opt.rollback(get()));
          notify("error", res.error);
          if (sameScope) get().setDockFeedback({ tone: "error", text: res.error, undoEntryId: null });
          return 0;
        }
        const count = res.data.ignored.length;
        if (count) {
          const message = HUB_COPY.inbox.prescreen.ignoredToast(count);
          if (withUndo) {
            record(message, count, res.data.undoOps, rootId, {
              emitDockFeedback: sameScope,
              preserveError: true,
            });
          } else {
            notify("success", message);
            if (sameScope) setDockFeedbackSafe({ tone: "success", text: message, undoEntryId: null }, { preserveError: true });
          }
          markNeedsSync(false, startEpoch);
        } else if (sameScope && opt) {
          set(opt.rollback(get()));
        }
        return count;
      } catch (err) {
        unregisterOptimisticOp(opId);
        removePendingKeys(targetKeys);
        const sameScope = startEpoch === scopeEpoch;
        if (sameScope && opt) set(opt.rollback(get()));
        const message = err instanceof Error ? err.message : "忽略失败，已回滚";
        notify("error", message);
        if (sameScope) get().setDockFeedback({ tone: "error", text: message, undoEntryId: null });
        return 0;
      }
    });
  },

  restoreByKeys: (itemKeys) => {
    const state = get();
    const pendingSet = new Set(state.pendingKeys);
    const keys = [...new Set(itemKeys)].filter((k) => !pendingSet.has(k));
    if (!keys.length) return Promise.resolve(0);
    const startEpoch = scopeEpoch;

    const opt = applyOptimisticRestore(state, keys);
    if (opt) set(opt.patch);
    const opId = registerOptimisticOp(startEpoch, (s) => applyOptimisticRestore(s, keys));
    addPendingKeys(keys);

    return enqueueMutation(async () => {
      try {
        const res = await hubInboxRestore({ itemKeys: keys });
        unregisterOptimisticOp(opId);
        removePendingKeys(keys);
        const sameScope = startEpoch === scopeEpoch;
        if (!res.ok) {
          if (sameScope && opt) set(opt.rollback(get()));
          notify("error", res.error);
          if (sameScope) get().setDockFeedback({ tone: "error", text: res.error, undoEntryId: null });
          return 0;
        }
        const count = res.data.restored.length;
        if (count) {
          record(HUB_COPY.inbox.restoredToast(count), count, res.data.undoOps, get().rootId, {
            emitDockFeedback: sameScope,
            preserveError: true,
          });
          markNeedsSync(false, startEpoch);
        } else if (sameScope && opt) {
          set(opt.rollback(get()));
        }
        return count;
      } catch (err) {
        unregisterOptimisticOp(opId);
        removePendingKeys(keys);
        const sameScope = startEpoch === scopeEpoch;
        if (sameScope && opt) set(opt.rollback(get()));
        const message = err instanceof Error ? err.message : "恢复失败，已回滚";
        notify("error", message);
        if (sameScope) get().setDockFeedback({ tone: "error", text: message, undoEntryId: null });
        return 0;
      }
    });
  },

  assignItemKeysToSample: async (itemKeys, sampleId) => {
    const keys = explicitKeys(get(), itemKeys);
    if (!keys.length) return false;
    if (get().inboxPool === "ec") return get().linkEcByKeys(sampleId, keys);
    return get().linkXrdBatch(keys.map((k) => Number(k.slice(4))), sampleId);
  },
  ignoreExplicitItemKeys: (keys, reason) => get().ignoreByKeys(keys, "manual", reason),
  assignFocusedToSlot: async (slotIndex) => {
    const { traySlots, selectedItemKeys } = get();
    const target = traySlots[slotIndex];
    return target != null && selectedItemKeys.length > 0 && get().assignItemKeysToSample(selectedItemKeys, target);
  },
  ignoreFocused: async () => {
    const { selectedItemKeys, inboxState } = get();
    return inboxState === "pending" ? get().ignoreExplicitItemKeys(selectedItemKeys) : 0;
  },

  createAndLinkItems: (input) => submit<HubCreateAndLinkResult | null>(null, async () => {
    const startEpoch = scopeEpoch;
    const params = { rootId: currentRoot(), ...creationParams(get(), input) };
    const res = await hubCreateAndLink(params);
    if (!res.ok) {
      notify("error", res.error);
      if (startEpoch === scopeEpoch) get().setDockFeedback({ tone: "error", text: res.error, undoEntryId: null });
      return null;
    }
    const data = res.data;
    if (data.ok && data.sample) {
      record(HUB_COPY.inbox.assignedToast(data.linkedCount, data.sample.name), data.linkedCount, data.undoOps, params.rootId, {
        emitDockFeedback: startEpoch === scopeEpoch,
        preserveError: true,
      });
      markNeedsSync(false, startEpoch);
    }
    return data;
  }),
  batchCreateAndLinkGroups: (groups) => submit<HubBatchCreateResult | null>(null, async () => {
    const startEpoch = scopeEpoch;
    const rootId = currentRoot();
    const res = await hubBatchCreateAndLink({ groups: groups.map((group) => creationParams(get(), group)), rootId });
    if (!res.ok) {
      notify("error", res.error);
      if (startEpoch === scopeEpoch) get().setDockFeedback({ tone: "error", text: res.error, undoEntryId: null });
      return null;
    }
    const successes = res.data.results.filter((r) => r.ok);
    const failedCount = res.data.failedCount;
    if (successes.length) {
      const count = successes.reduce((n, r) => n + r.linkedCount, 0);
      const names = successes.map((r) => r.sample?.name).join("、");
      const baseText = HUB_COPY.inbox.assignedToast(count, names);
      record(
        baseText,
        count,
        successes.flatMap((r) => r.undoOps),
        rootId,
        {
          emitDockFeedback: startEpoch === scopeEpoch,
          preserveError: true,
          ...(failedCount > 0
            ? { feedbackTone: "warn" as const, feedbackText: `${baseText}（${failedCount} 组未完成）` }
            : {}),
        },
      );
      markNeedsSync(false, startEpoch);
    } else if (failedCount > 0 && startEpoch === scopeEpoch) {
      get().setDockFeedback({ tone: "error", text: `${failedCount} 组新建并归入失败`, undoEntryId: null });
    }
    return res.data;
  }),
  linkEcByFileIds: (input, skippedConflicts = 0) => submit<HubLinkByFilesResult | null>(null, async () => {
    const startEpoch = scopeEpoch;
    const params = { rootId: currentRoot(), ...input };
    const res = await hubEcLinkByFiles(params);
    if (!res.ok) {
      // 跨页（性能总览）调用：不要写入收件箱专属 dockFeedback，避免隐藏保活态吞掉错误 Toast
      notify("error", res.error);
      return null;
    }
    const { linked, reassigned, conflicts, undoOps } = res.data;
    const count = linked + reassigned;
    if (count) {
      const baseText = input.expectedDigests
        ? HUB_COPY.inbox.assignResult(linked, reassigned, skippedConflicts + res.data.skipped + res.data.dedupedCount + res.data.missingFileIds.length)
        : HUB_COPY.inbox.assignedToast(count, sampleName(input.sampleId));
      record(
        baseText,
        count,
        undoOps,
        params.rootId,
        {
          emitDockFeedback: !!input.expectedDigests && get().viewTab === "inbox",
          ...(conflicts.length > 0
            ? { feedbackTone: "warn", feedbackText: `${baseText}（${conflicts.length} 份冲突）` }
            : {}),
        },
      );
      markNeedsSync(get().viewTab === "inbox", startEpoch);
    }
    return res.data;
  }),
  ignoreEcByFileIds: (input) => submit<HubIgnoreByFilesResult | null>(null, async () => {
    const startEpoch = scopeEpoch;
    const params = { rootId: currentRoot(), ...input };
    const res = await hubInboxIgnoreByFiles(params);
    if (!res.ok) {
      // 跨页（性能总览）调用：不要写入收件箱专属 dockFeedback，避免隐藏保活态吞掉错误 Toast
      notify("error", res.error);
      return null;
    }
    const { ignored, undoOps } = res.data;
    if (ignored) {
      record(
        HUB_COPY.inbox.prescreen.ignoredToast(ignored),
        ignored,
        undoOps,
        params.rootId,
        { emitDockFeedback: false },
      );
      markNeedsSync(false, startEpoch);
    }
    return res.data;
  }),
  };
});
