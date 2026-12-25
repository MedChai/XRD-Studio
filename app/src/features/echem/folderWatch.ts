/** 全局单例电化学目录监控状态：合并侧栏与性能总览多处挂载，避免重复扫描与状态失步。 */
import { useEffect } from "react";
import { create } from "zustand";
import { useUiStore } from "../../stores";
import { ecOverviewFolders } from "../../services/engine";
import { errorText } from "./chi/model";
import { ecCommand } from "./open";
import type { OverviewFolderCounts, OverviewFolderNode, OverviewFoldersResponse } from "./overview/model";

export type { OverviewFolderCounts, OverviewFolderNode, OverviewFoldersResponse };
export { ecOverviewFolders };
import type { UnreadCounts } from "./overview/model";
export interface WatchUnreadSummaryResponse extends UnreadCounts {
  rootId: number;
  version: number;
  seenRevision: number;
  activeCount: number;
  /** 未归类的新加入文件数（只含真正待归类的 pending，去收件箱处理） */
  pendingNewCount: number;
  /** 已归档文件里的新加入数（不含已剔除） */
  linkedNewCount: number;
  /** 已归档文件里的已更新数（不含已剔除） */
  linkedUpdatedCount: number;
}
export type WatchSeenItem = { fileId: number; digest?: string };
export function ecWatchUnreadSummary(params: {
  rootId: number; scopeKey?: string; scopeKeys?: string[]; directKeys?: string[];
}) {
  return ecCommand<WatchUnreadSummaryResponse>("watch_unread_summary", params);
}
export function ecWatchSeenBatch(params: {
  rootId: number; version?: number; upToVersion?: number; items: WatchSeenItem[];
}) {
  return ecCommand<{ ok: boolean; updated: number; rootId: number | string; version: number; seenRevision: number }>("watch_seen", params);
}

export interface FolderChanges {
  new: number;
  updated: number;
}

export interface TrackedFolder {
  id: number;
  path: string;
  version: number;
  seenRevision: number;
  scannedAt: string | null;
  removed: number;
  issueCount: number;
  issues: string[];
  changes: FolderChanges;
}

export interface FolderScanTask {
  id: string;
  status: "queued" | "running" | "cancelling" | "cancelled" | "complete" | "unavailable" | "failed" | "superseded";
  checked: number;
  bytesRead: number;
  elapsedMs: number;
}

export interface FolderWatchState {
  root: TrackedFolder | null;
  task: FolderScanTask | null;
}

export interface SeenScope {
  rootId: number;
  key: string;
  subtree: boolean;
  version: number;
}

export interface CopiedFromInfo {
  sourcePath: string;
  sourceName: string;
  copiedAt: string;
}

export interface CopiedToInfo {
  count: number;
  lastTarget: string;
  targets: string[];
  copiedAt: string;
}

export interface WatchRenameResult {
  root: TrackedFolder | null;
  oldPath: string;
  newPath: string;
  newName: string;
  isFolder: boolean;
  renamedFiles: { oldPath: string; newPath: string }[];
}

export type WatchCopyConflictAction = "ask" | "overwrite" | "rename";

export type WatchCopyResult =
  | {
      status: "conflict";
      targetPath: string;
      name: string;
      isFolder: boolean;
    }
  | {
      status: "copied";
      root: TrackedFolder | null;
      targetDir: string;
      targetPath: string;
      targetName: string;
      copiedCount: number;
      totalFiles: number;
      isFolder: boolean;
    };

type RunningScan = FolderScanTask & { status: "queued" | "running" | "cancelling" };

export function scanInProgress(task: FolderScanTask | null): task is RunningScan {
  return task?.status === "queued" || task?.status === "running" || task?.status === "cancelling";
}

function reportError(error: unknown) {
  useUiStore.getState().showToast("error", errorText(error));
}

function notifyHubWatchRoot(root: TrackedFolder | null, reload = true) {
  void import("../hub/store").then(({ useHubStore }) => {
    useHubStore.getState().setWatchRoot(root?.id ?? null, { reload });
  });
}

function newestSnapshot(previous: TrackedFolder | null, incoming: TrackedFolder | null) {
  if (!previous || !incoming || previous.id !== incoming.id) return incoming;
  if (previous.version > incoming.version || previous.seenRevision > incoming.seenRevision) return previous;
  return incoming;
}

interface WatchStoreState {
  root: TrackedFolder | null;
  task: FolderScanTask | null;
  init: () => void;
  choose: (path: string) => Promise<boolean>;
  refresh: () => Promise<FolderScanTask | null>;
  refreshAndWait: (rootId?: number) => Promise<TrackedFolder | null>;
  cancel: () => Promise<void>;
  markSeen: (scope: SeenScope) => Promise<void>;
  rename: (rootId: number, key: string, newName: string) => Promise<WatchRenameResult>;
  copy: (rootId: number, key: string, targetDir: string, conflict?: WatchCopyConflictAction) => Promise<WatchCopyResult>;
  clearCopy: (rootId: number, key: string) => Promise<void>;
}

let initialized = false;
let selectionGen = 0;
let selecting = false;
let starting = false;
let currentTaskId: string | null = null;
let pollTimer: number | null = null;
let pollingId: string | null = null;
let scanWaiters: { taskId: string | null; rootId: number | null; resolve: (root: TrackedFolder | null) => void }[] = [];

function clearPoll() {
  if (pollTimer != null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
  pollingId = null;
}

function flushWaiters(taskId: string | null, root: TrackedFolder | null) {
  if (!scanWaiters.length) return;
  const remaining: typeof scanWaiters = [];
  for (const waiter of scanWaiters) {
    const taskMatch = waiter.taskId == null || waiter.taskId === taskId;
    const rootMatch = waiter.rootId == null || root == null || waiter.rootId === root.id;
    if (taskMatch && rootMatch) waiter.resolve(root);
    else remaining.push(waiter);
  }
  scanWaiters = remaining;
}

function flushAllWaiters(root: TrackedFolder | null) {
  const list = scanWaiters;
  scanWaiters = [];
  for (const waiter of list) waiter.resolve(root);
}

export const useEcFolderWatchStore = create<WatchStoreState>((set, get) => {
  function applyTask(next: FolderScanTask | null) {
    currentTaskId = next?.id ?? null;
    set({ task: next });
    if (scanInProgress(next)) {
      schedulePoll(next.id, 250);
    } else {
      clearPoll();
      flushWaiters(next?.id ?? null, get().root);
    }
  }

  function schedulePoll(id: string, delayMs: number) {
    if (pollingId === id && pollTimer != null) return;
    clearPoll();
    pollingId = id;
    pollTimer = window.setTimeout(() => {
      pollTimer = null;
      void pollOnce(id);
    }, delayMs);
  }

  async function pollOnce(id: string) {
    if (currentTaskId !== id) {
      if (pollingId === id) pollingId = null;
      return;
    }
    try {
      const next = await ecCommand<FolderScanTask>("watch_status", { taskId: id });
      if (currentTaskId !== id) return;
      if (scanInProgress(next)) {
        set({ task: next });
        pollingId = null;
        schedulePoll(id, 350);
        return;
      }
      const state = await ecCommand<FolderWatchState>("watch_state");
      if (currentTaskId !== id) return;
      const mergedRoot = newestSnapshot(get().root, state.root);
      const changedOrUpdated =
        get().root?.id !== mergedRoot?.id || get().root?.version !== mergedRoot?.version;
      set({ root: mergedRoot });
      applyTask(state.task ?? next);
      if (changedOrUpdated) notifyHubWatchRoot(mergedRoot, true);
    } catch (error) {
      if (currentTaskId !== id) return;
      applyTask(null);
      reportError(error);
    }
  }

  function waitForIdle(taskId: string | null, rootId: number | null): Promise<TrackedFolder | null> {
    if (!scanInProgress(get().task)) {
      return Promise.resolve(get().root);
    }
    return new Promise((resolve) => {
      scanWaiters.push({ taskId, rootId, resolve });
    });
  }

  return {
    root: null,
    task: null,

    init: () => {
      if (initialized) return;
      initialized = true;
      const generation = selectionGen;
      window.setTimeout(async () => {
        try {
          const state = await ecCommand<FolderWatchState>("watch_state");
          if (selectionGen !== generation || !state.root) return;
          const merged = newestSnapshot(get().root, state.root);
          set({ root: merged });
          notifyHubWatchRoot(merged, true);
          if (state.task && scanInProgress(state.task)) {
            if (!currentTaskId) applyTask(state.task);
            return;
          }
          if (!currentTaskId) {
            const next = await ecCommand<FolderScanTask>("watch_start", { rootId: state.root.id });
            if (selectionGen === generation && !currentTaskId) applyTask(next);
          }
        } catch (error) {
          if (selectionGen === generation) reportError(error);
        }
      }, 0);
    },

    choose: async (path: string) => {
      const generation = ++selectionGen;
      selecting = true;
      flushAllWaiters(null);
      try {
        const state = await ecCommand<FolderWatchState>("watch_select", { path });
        if (selectionGen !== generation) return false;
        set({ root: state.root });
        applyTask(state.task);
        notifyHubWatchRoot(state.root, true);
        return true;
      } catch (error) {
        if (selectionGen === generation) reportError(error);
        return false;
      } finally {
        if (selectionGen === generation) selecting = false;
      }
    },

    refresh: async () => {
      const { root, task } = get();
      if (!root || selecting || starting) return null;
      if (scanInProgress(task)) return task;
      const generation = selectionGen;
      starting = true;
      try {
        const next = await ecCommand<FolderScanTask>("watch_start", { rootId: root.id });
        if (selectionGen === generation) {
          applyTask(next);
          return next;
        }
        return null;
      } catch (error) {
        if (selectionGen === generation) reportError(error);
        return null;
      } finally {
        starting = false;
      }
    },

    refreshAndWait: async (rootId?: number) => {
      const { root, task } = get();
      if (!root || (rootId != null && root.id !== rootId)) return root;
      const targetTask = scanInProgress(task) ? task : await get().refresh();
      if (targetTask && scanInProgress(targetTask)) {
        await waitForIdle(targetTask.id, root.id);
      }
      const latest = await ecCommand<FolderWatchState>("watch_state").catch(() => null);
      if (latest?.root && latest.root.id === root.id) {
        const merged = newestSnapshot(get().root, latest.root);
        const changed = get().root?.version !== merged?.version;
        set({ root: merged });
        if (changed) notifyHubWatchRoot(merged, true);
        return merged;
      }
      return get().root;
    },

    cancel: async () => {
      const { task } = get();
      if (!scanInProgress(task)) return;
      const id = task.id;
      try {
        const next = await ecCommand<FolderScanTask>("watch_cancel", { taskId: id });
        if (currentTaskId !== id) return;
        if (scanInProgress(next)) set({ task: next });
        // A terminal result is applied by the poller together with its snapshot.
      } catch (error) {
        if (currentTaskId === id) reportError(error);
      }
    },

    markSeen: async (scope: SeenScope) => {
      const generation = selectionGen;
      try {
        const state = await ecCommand<FolderWatchState>("watch_seen", { ...scope });
        if (selectionGen === generation) set((prev) => ({ root: newestSnapshot(prev.root, state.root) }));
        const nextRoot = state.root;
        if (nextRoot && selectionGen === generation) {
          void import("../hub/store").then(({ useHubStore }) => {
            const hub = useHubStore.getState();
            void hub.refreshUnreadSummary();
            if (hub.loaded) void hub.loadHub();
            if (hub.inbox) void hub.loadInbox();
          });
          void import("./overview/store").then(({ useOverviewStore }) => {
            void useOverviewStore.getState().refreshSeenRows(nextRoot.id, nextRoot.version, nextRoot.seenRevision);
          });
        }
      } catch (error) {
        if (selectionGen === generation) reportError(error);
      }
    },

    rename: async (rootId: number, key: string, newName: string) => {
      const generation = selectionGen;
      const result = await ecCommand<WatchRenameResult>("watch_rename", { rootId, key, newName });
      if (selectionGen === generation && result.root) {
        set((prev) => ({ root: newestSnapshot(prev.root, result.root) }));
        notifyHubWatchRoot(result.root, true);
      }
      return result;
    },

    copy: async (rootId, key, targetDir, conflict = "ask") => {
      const generation = selectionGen;
      const result = await ecCommand<WatchCopyResult>("watch_copy", { rootId, key, targetDir, conflict });
      if (selectionGen === generation && result.status === "copied" && result.root) {
        set((prev) => ({ root: newestSnapshot(prev.root, result.root) }));
        notifyHubWatchRoot(result.root, true);
      }
      return result;
    },

    clearCopy: async (rootId: number, key: string) => {
      const generation = selectionGen;
      try {
        const state = await ecCommand<FolderWatchState>("watch_clear_copy", { rootId, key });
        if (selectionGen === generation) set((prev) => ({ root: newestSnapshot(prev.root, state.root) }));
      } catch (error) {
        if (selectionGen === generation) reportError(error);
      }
    },
  };
});

export function useEcFolderWatch() {
  const root = useEcFolderWatchStore((s) => s.root);
  const task = useEcFolderWatchStore((s) => s.task);
  const init = useEcFolderWatchStore((s) => s.init);
  const choose = useEcFolderWatchStore((s) => s.choose);
  const refresh = useEcFolderWatchStore((s) => s.refresh);
  const refreshAndWait = useEcFolderWatchStore((s) => s.refreshAndWait);
  const cancel = useEcFolderWatchStore((s) => s.cancel);
  const markSeen = useEcFolderWatchStore((s) => s.markSeen);
  const rename = useEcFolderWatchStore((s) => s.rename);
  const copy = useEcFolderWatchStore((s) => s.copy);
  const clearCopy = useEcFolderWatchStore((s) => s.clearCopy);

  useEffect(() => {
    init();
  }, [init]);

  return { root, task, choose, refresh, refreshAndWait, cancel, markSeen, rename, copy, clearCopy };
}
