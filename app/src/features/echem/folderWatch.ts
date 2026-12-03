import { useEffect, useRef, useState } from "react";
import { useUiStore } from "../../stores";
import { errorText } from "./chi/model";
import { ecCommand } from "./open";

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

function newestSnapshot(previous: TrackedFolder | null, incoming: TrackedFolder | null) {
  if (!previous || !incoming || previous.id !== incoming.id) return incoming;
  if (previous.version > incoming.version || previous.seenRevision > incoming.seenRevision) return previous;
  return incoming;
}

export function useEcFolderWatch() {
  const [root, setRoot] = useState<TrackedFolder | null>(null);
  const [task, setTask] = useState<FolderScanTask | null>(null);
  const selection = useRef(0);
  const starting = useRef(false);
  const selecting = useRef(false);
  const taskId = useRef<string | null>(null);

  function applyTask(next: FolderScanTask | null) {
    taskId.current = next?.id ?? null;
    setTask(next);
  }

  useEffect(() => {
    let mounted = true;
    const generation = selection.current;
    const timer = window.setTimeout(async () => {
      try {
        const state = await ecCommand<FolderWatchState>("watch_state");
        if (!mounted || selection.current !== generation || !state.root) return;
        setRoot(state.root);
        const next = await ecCommand<FolderScanTask>("watch_start", { rootId: state.root.id });
        if (mounted && selection.current === generation && !taskId.current) applyTask(next);
      } catch (error) {
        if (mounted && selection.current === generation) reportError(error);
      }
    }, 0);
    return () => { mounted = false; window.clearTimeout(timer); };
  }, []);

  const pollingId = scanInProgress(task) ? task.id : null;
  useEffect(() => {
    if (!pollingId) return;
    let mounted = true;
    let timer: number;
    const current = () => mounted && taskId.current === pollingId;
    async function poll() {
      try {
        const next = await ecCommand<FolderScanTask>("watch_status", { taskId: pollingId });
        if (!current()) return;
        if (scanInProgress(next)) {
          setTask(next);
          timer = window.setTimeout(poll, 350);
          return;
        }
        const state = await ecCommand<FolderWatchState>("watch_state");
        if (!current()) return;
        setRoot((previous) => newestSnapshot(previous, state.root));
        applyTask(state.task ?? next);
      } catch (error) {
        if (!current()) return;
        applyTask(null);
        reportError(error);
      }
    }
    timer = window.setTimeout(poll, 250);
    return () => { mounted = false; window.clearTimeout(timer); };
  }, [pollingId]);

  async function choose(path: string) {
    const generation = ++selection.current;
    selecting.current = true;
    try {
      const state = await ecCommand<FolderWatchState>("watch_select", { path });
      if (selection.current !== generation) return false;
      setRoot(state.root);
      applyTask(state.task);
      // The scan can finish before the selection command returns.
      return true;
    } catch (error) {
      if (selection.current === generation) reportError(error);
      return false;
    } finally {
      if (selection.current === generation) selecting.current = false;
    }
  }

  async function refresh() {
    if (!root || selecting.current || starting.current || scanInProgress(task)) return;
    const generation = selection.current;
    starting.current = true;
    try {
      const next = await ecCommand<FolderScanTask>("watch_start", { rootId: root.id });
      if (selection.current === generation) applyTask(next);
    } catch (error) {
      if (selection.current === generation) reportError(error);
    } finally {
      starting.current = false;
    }
  }

  async function cancel() {
    if (!scanInProgress(task)) return;
    const id = task.id;
    try {
      const next = await ecCommand<FolderScanTask>("watch_cancel", { taskId: id });
      if (taskId.current !== id) return;
      if (scanInProgress(next)) setTask(next);
      // A terminal result is applied by the poller together with its snapshot.
    } catch (error) {
      if (taskId.current === id) reportError(error);
    }
  }

  async function markSeen(scope: SeenScope) {
    const generation = selection.current;
    try {
      const state = await ecCommand<FolderWatchState>("watch_seen", { ...scope });
      if (selection.current === generation) setRoot((previous) => newestSnapshot(previous, state.root));
    } catch (error) {
      if (selection.current === generation) reportError(error);
    }
  }

  async function rename(rootId: number, key: string, newName: string) {
    const generation = selection.current;
    const result = await ecCommand<WatchRenameResult>("watch_rename", { rootId, key, newName });
    if (selection.current === generation && result.root) {
      setRoot((previous) => newestSnapshot(previous, result.root));
    }
    return result;
  }

  async function copy(
    rootId: number,
    key: string,
    targetDir: string,
    conflict: WatchCopyConflictAction = "ask",
  ) {
    const generation = selection.current;
    const result = await ecCommand<WatchCopyResult>("watch_copy", { rootId, key, targetDir, conflict });
    if (selection.current === generation && result.status === "copied" && result.root) {
      setRoot((previous) => newestSnapshot(previous, result.root));
    }
    return result;
  }

  async function clearCopy(rootId: number, key: string) {
    const generation = selection.current;
    try {
      const state = await ecCommand<FolderWatchState>("watch_clear_copy", { rootId, key });
      if (selection.current === generation) setRoot((previous) => newestSnapshot(previous, state.root));
    } catch (error) {
      if (selection.current === generation) reportError(error);
    }
  }

  return { root, task, choose, refresh, cancel, markSeen, rename, copy, clearCopy };
}
