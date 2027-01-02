/** 浏览电化学源目录，独立查看源文件变化与归档关系。 */
import { memo, useCallback, useEffect, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  Activity, BatteryCharging, Check, ChevronDown, ChevronRight, Copy, Eraser, Folder, FolderOpen,
  FolderPlus, FolderSearch, MoreHorizontal, Pencil, Plus, RefreshCw, Table2,
} from "lucide-react";
import { cn } from "../../components/cn";
import { Button, Segmented } from "../../components/controls";
import { t } from "../../i18n";
import { ecOverviewPrewarm, revealPath } from "../../services/engine";
import { useEcLibraryStore, useSelectionStore, useUiStore } from "../../stores";
import { CexDialog } from "./cex/CexDialogs";
import { useEcWorkspaceStore, type EcSidebarTab } from "./cex/workspaceStore";
import { samePath } from "./tabs";
import { openCexFiles, useCexSession } from "./cex/session";
import { EcWorksetList } from "./EcWorksetList";
import { errorText } from "./chi/model";
import { openChiFiles, useChiSession } from "./chi/session";
import { pathArchiveItem, useEcArchive, type EcKind } from "./EcArchiveDialog";
import {
  ecOverviewFolders, scanInProgress, useEcFolderWatch, type CopiedFromInfo, type CopiedToInfo,
  type FolderChanges, type FolderScanTask, type SeenScope, type TrackedFolder,
  type WatchCopyConflictAction,
} from "./folderWatch";
import { clearSavedCustomScope, readSavedCustomScope, saveCustomScope } from "./overview/scopeStorage";
import { buildCustomOverviewTarget, pruneDeletedScopes } from "./overview/scopeTree";
import { useHubStore } from "../hub/store";
import { openHubOverview } from "../hub/performance/openHubOverview";
import { ecCommand } from "./open";
import { lastEcCopyDir, lastEcDir, rememberEcCopyDir, rememberEcDir } from "./recent";
import "./ecFolder.css";

interface FolderEntry {
  path: string;
  name: string;
  kind: "folder" | EcKind;
  key: string;
  changes: FolderChanges;
  archived?: { sample: string; count: number };
  copiedFrom?: CopiedFromInfo;
  copiedTo?: CopiedToInfo;
  copiedInCount?: number;
}

interface Listing {
  entries: FolderEntry[];
  version: number;
}

interface FolderAccess {
  active: boolean;
  root: TrackedFolder;
  archiveRevision: number;
  activePath: string | undefined;
  showMenu: (entry: FolderEntry, version: number, x: number, y: number) => void;
  onExpandFolder?: (folderPath: string) => void;
}

const copy = t.ecFolder;
const isTauri = "__TAURI_INTERNALS__" in window;
const rowClass = "ec-source-row tr flex min-w-0 items-center gap-1.5 rounded-[var(--radius-input)] px-2 py-1 text-left text-[12px] hover:bg-[var(--hover)]";
const moreClass = "ec-source-more absolute right-0.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--text-secondary)] opacity-0 hover:bg-[var(--hover)] group-hover:opacity-100 focus-visible:opacity-100";
const countFormat = new Intl.NumberFormat("zh-CN");
const sizeFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const timeFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium" });

function readSize(bytes: number) {
  const mib = bytes / (1024 * 1024);
  if (mib >= 1024) return `${sizeFormat.format(mib / 1024)} GiB`;
  if (mib >= 1) return `${sizeFormat.format(mib)} MiB`;
  if (bytes >= 1024) return `${sizeFormat.format(bytes / 1024)} KiB`;
  return `${countFormat.format(bytes)} B`;
}

function describe(entry: FolderEntry) {
  const changes = entry.changes;
  const labels = [];
  if (changes?.new) labels.push(entry.kind === "folder" ? copy.newCount(changes.new) : copy.newFile);
  if (changes?.updated) labels.push(entry.kind === "folder" ? copy.updatedCount(changes.updated) : copy.updatedFile);
  if (entry.copiedFrom) labels.push(copy.copiedFromTip(entry.copiedFrom.sourcePath));
  if (entry.copiedTo) labels.push(copy.copiedToTip(entry.copiedTo.targets));
  if (entry.kind === "folder" && entry.copiedInCount) labels.push(copy.copiedInFolderTip(entry.copiedInCount));
  return labels;
}

function NewBadge({ entry }: { entry: FolderEntry }) {
  return entry.changes?.new ? (
    <span aria-hidden="true" className="shrink-0 rounded bg-[var(--selected)] px-1 text-[10px] font-semibold text-[var(--text-primary)]">
      {copy.newBadge}
    </span>
  ) : null;
}

function CopiedFromBadge({ entry }: { entry: FolderEntry }) {
  if (entry.kind === "folder") {
    return entry.copiedInCount ? (
      <span
        aria-hidden="true"
        title={copy.copiedInFolderTip(entry.copiedInCount)}
        className="shrink-0 rounded px-1 text-[10px] font-semibold"
        style={{ backgroundColor: "color-mix(in srgb, var(--warning) 18%, transparent)", color: "var(--warning)" }}
      >
        {copy.copiedInFolderBadge(entry.copiedInCount)}
      </span>
    ) : null;
  }
  return entry.copiedFrom ? (
    <span
      aria-hidden="true"
      title={copy.copiedFromTip(entry.copiedFrom.sourcePath)}
      className="shrink-0 rounded px-1 text-[10px] font-semibold"
      style={{ backgroundColor: "color-mix(in srgb, var(--warning) 18%, transparent)", color: "var(--warning)" }}
    >
      {copy.copiedFromBadge}
    </span>
  ) : null;
}

async function revealEntry(entry: FolderEntry) {
  const res = await revealPath(entry.path);
  if (!res.ok) {
    useUiStore.getState().showToast("error", res.error);
  } else if (res.mode === "degraded") {
    useUiStore.getState().showToast("success", t.library.revealPath(res.path));
  }
}

function openEntry(entry: FolderEntry) {
  if (entry.kind === "folder") return;
  const cex = entry.kind === "cex";
  const session = cex ? useCexSession.getState() : useChiSession.getState();
  const existing = session.documents.find((doc) => samePath(doc.path, entry.path));
  if (existing && !entry.changes?.updated) {
    session.select(existing.id);
    return;
  }
  if (cex) void openCexFiles([entry.path]);
  else void openChiFiles([entry.path]);
}

function archiveEntry(entry: FolderEntry) {
  if (entry.kind === "folder") return;
  useEcArchive.getState().open({
    items: [pathArchiveItem(entry.path, entry.name, entry.kind)],
    sampleId: useSelectionStore.getState().sampleId,
  });
}

async function archiveFolder(path: string) {
  const notify = useUiStore.getState().showToast;
  try {
    const result = await ecCommand<{
      items: { path: string; name: string; kind: EcKind }[]; truncated: boolean; limit: number;
    }>("collect", { folder: path });
    if (!result.items.length) {
      notify("error", copy.archiveEmpty);
      return;
    }
    if (result.truncated) notify("error", copy.archiveLimit(result.limit));
    useEcArchive.getState().open({
      items: result.items.map((item) => pathArchiveItem(item.path, item.name, item.kind)),
      sampleId: useSelectionStore.getState().sampleId,
    });
  } catch (error) {
    notify("error", errorText(error));
  }
}

function ScanStatus({ root, task, cancel }: { root: TrackedFolder; task: FolderScanTask | null; cancel: () => void }) {
  let message: string | undefined;
  let progress: string | undefined;
  let large = false;
  if (scanInProgress(task)) {
    message = task.status === "queued" ? copy.queued : task.status === "cancelling" ? copy.cancelling
      : root.version === 0 ? copy.initialScan : copy.scan;
    progress = copy.progress(countFormat.format(task.checked), readSize(task.bytesRead), sizeFormat.format(task.elapsedMs / 1000));
    large = task.elapsedMs >= 5000 || task.checked >= 10000 || task.bytesRead >= 512 * 1024 * 1024;
  } else if (task?.status === "unavailable") message = copy.unavailable;
  else if (task?.status === "failed") message = copy.scanFailed;
  else if (task?.status === "cancelled") message = copy.cancelled;
  const pending = root.version === 0 && !scanInProgress(task);
  const stamp = root.scannedAt ? copy.lastScan(timeFormat.format(new Date(root.scannedAt))) : undefined;

  if (!message && !stamp && !pending && !root.issueCount) return null;
  return (
    <div className="space-y-1 border-b border-[var(--divider)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
      {message && <p role="status">{message}</p>}
      {progress && (
        <div className="space-y-1">
          <p className="tabular-nums">{progress}</p>
          {large && <p>{copy.largeScan}</p>}
          <button type="button" disabled={task?.status === "cancelling"} onClick={cancel}
            className={cn("ec-source-row rounded px-1 py-0.5 text-[var(--accent)] hover:bg-[var(--hover)] disabled:opacity-50")}>
            {copy.cancel}
          </button>
        </div>
      )}
      {pending && <p>{copy.initialPending}</p>}
      {stamp && <p>{stamp}</p>}
      {root.removed > 0 && <p>{copy.removed(root.removed)}</p>}
      {root.issueCount > 0 && (
        <details>
          <summary className="ec-source-row !list-item cursor-pointer rounded">{copy.issues(root.issueCount)}</summary>
          <ul className="mt-1 max-h-24 space-y-0.5 overflow-y-auto break-all pl-3">
            {root.issues.map((path) => <li key={path}>{path}</li>)}
            {root.issueCount > root.issues.length && <li>{copy.moreIssues(root.issueCount - root.issues.length)}</li>}
          </ul>
        </details>
      )}
    </div>
  );
}

export function EcFolderSidebar({ active }: { active: boolean }) {
  const { root, task, choose, refresh, cancel, markSeen, rename, copy: copyEntry, clearCopy } = useEcFolderWatch();
  const [picking, setPicking] = useState(false);
  const [collapsedRoot, setCollapsedRoot] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ entry: FolderEntry; scope?: SeenScope } | null>(null);
  const [renamingEntry, setRenamingEntry] = useState<FolderEntry | null>(null);
  const [copyConflict, setCopyConflict] = useState<{
    entry: FolderEntry;
    targetDir: string;
    name: string;
    isFolder: boolean;
  } | null>(null);
  const anchor = useRef<{ getBoundingClientRect: () => DOMRect } | null>(null);
  const archiveRevision = useEcArchive((s) => s.revision);
  const viewing = useSelectionStore((s) => s.cexActive ? s.ecDocKind : null);
  const cexDocs = useCexSession((s) => s.documents);
  const cexActiveId = useCexSession((s) => s.active);
  const chiDocs = useChiSession((s) => s.documents);
  const chiActiveId = useChiSession((s) => s.active);
  const sidebarTab = useEcWorkspaceStore((s) => s.sidebarTab);
  const setSidebarTab = useEcWorkspaceStore((s) => s.setSidebarTab);
  const cexPath = cexDocs.find((doc) => doc.id === cexActiveId)?.path;
  const chiPath = chiDocs.find((doc) => doc.id === chiActiveId)?.path;
  const activePath = viewing === "cex" ? cexPath : viewing === "chi" ? chiPath : undefined;
  const openCount = cexDocs.length + chiDocs.length;

  useEffect(() => {
    if (!active) setMenu(null);
  }, [active]);

  const rootId = root?.id;
  const rootPath = root?.path;
  const rootExpanded = root?.id !== collapsedRoot;
  const prewarmTimer = useRef<number | null>(null);
  const prewarmedRef = useRef(false);

  const schedulePrewarm = useCallback((folder?: string) => {
    if (!rootPath) return;
    if (prewarmTimer.current != null) window.clearTimeout(prewarmTimer.current);
    prewarmTimer.current = window.setTimeout(() => {
      prewarmTimer.current = null;
      prewarmedRef.current = true;
      void ecOverviewPrewarm({ rootPath, ...(folder ? { folder } : {}) });
    }, 450);
  }, [rootPath]);

  const rootRef = useRef<TrackedFolder | null>(root);
  const overviewOpenReqIdRef = useRef(0);
  rootRef.current = root;

  const cancelPrewarm = useCallback(() => {
    if (prewarmTimer.current != null) {
      window.clearTimeout(prewarmTimer.current);
      prewarmTimer.current = null;
    }
    if (prewarmedRef.current) {
      prewarmedRef.current = false;
      void ecOverviewPrewarm({ cancel: true });
    }
  }, []);

  useEffect(() => {
    if (active && rootPath && rootExpanded && (root?.version ?? 0) > 0) {
      schedulePrewarm();
    } else if (!active || !rootExpanded) {
      cancelPrewarm();
    }
    return () => {
      if (prewarmTimer.current != null) {
        window.clearTimeout(prewarmTimer.current);
        prewarmTimer.current = null;
      }
    };
  }, [active, rootPath, rootExpanded, root?.version, schedulePrewarm, cancelPrewarm]);

  useEffect(() => () => { cancelPrewarm(); }, [cancelPrewarm]);

  const showMenu = useCallback((entry: FolderEntry, version: number, x: number, y: number) => {
    anchor.current = { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) };
    const scope = rootId !== undefined && version && (entry.changes?.new || entry.changes?.updated) ? {
      rootId, key: entry.key, subtree: entry.kind === "folder", version,
    } : undefined;
    setMenu({ entry, scope });
  }, [rootId]);

  async function handleRename(entry: FolderEntry, newName: string) {
    if (!root) return;
    const result = await rename(root.id, entry.key, newName);
    const byOld = new Map(result.renamedFiles.map((item) => [item.oldPath.toLowerCase(), item.newPath]));
    if (byOld.size) {
      useCexSession.setState((state) => ({
        documents: state.documents.map((doc) => {
          const nextPath = byOld.get(doc.path.toLowerCase());
          if (!nextPath) return doc;
          const filename = nextPath.split(/[\\/]/).pop() ?? doc.filename;
          const stem = filename.replace(/\.[^.\\/]+$/, "");
          return { ...doc, path: nextPath, filename, name: doc.cellId == null ? stem : doc.name };
        }),
      }));
      useChiSession.setState((state) => ({
        documents: state.documents.map((doc) => {
          const nextPath = byOld.get(doc.path.toLowerCase());
          if (!nextPath) return doc;
          const filename = nextPath.split(/[\\/]/).pop() ?? doc.filename;
          const stem = filename.replace(/\.[^.\\/]+$/, "");
          return { ...doc, path: nextPath, filename, name: doc.chiId == null ? stem : doc.name };
        }),
      }));
      useEcLibraryStore.getState().invalidate();
    }
    useUiStore.getState().showToast("success", copy.renamed(result.newName));
  }

  async function runCopy(entry: FolderEntry, targetDir: string, conflict: WatchCopyConflictAction) {
    if (!root) return;
    const result = await copyEntry(root.id, entry.key, targetDir, conflict);
    if (result.status === "conflict") {
      setCopyConflict({ entry, targetDir, name: result.name, isFolder: result.isFolder });
      return;
    }
    setCopyConflict(null);
    useUiStore.getState().showToast(
      "success",
      result.isFolder
        ? copy.copiedFolder(result.targetName, result.copiedCount, result.targetDir)
        : copy.copiedFile(result.targetName, result.targetDir),
    );
  }

  async function startCopy(entry: FolderEntry) {
    if (!root) return;
    const notify = useUiStore.getState().showToast;
    try {
      let targetDir: string | null = null;
      if (isTauri) {
        const { open } = await import("@tauri-apps/plugin-dialog");
        targetDir = await open({
          directory: true,
          multiple: false,
          defaultPath: lastEcCopyDir() ?? root.path,
          title: copy.copyTitle,
        });
      } else {
        targetDir = window.prompt(
          "输入目标文件夹路径（预览模式）",
          lastEcCopyDir() ?? `${root.path}\\已整理`,
        );
      }
      if (!targetDir) return;
      rememberEcCopyDir(targetDir);
      await runCopy(entry, targetDir, "ask");
    } catch (error) {
      notify("error", errorText(error));
    }
  }

  async function pickFolder() {
    setPicking(true);
    try {
      let path: string | null = "C:\\电化学示例";
      if (isTauri) {
        const { open } = await import("@tauri-apps/plugin-dialog");
        path = await open({
          directory: true, multiple: false,
          defaultPath: root?.path ?? lastEcDir() ?? undefined,
          title: copy.chooseTitle,
        });
      }
      if (path) {
        setMenu(null);
        if (await choose(path)) rememberEcDir(path);
      }
    } catch (error) {
      useUiStore.getState().showToast("error", errorText(error));
    } finally {
      setPicking(false);
    }
  }

  const rootEntry: FolderEntry | null = root && {
    path: root.path, name: root.path.split(/[\\/]/).pop() || root.path, kind: "folder", key: "", changes: root.changes,
  };
  const menuEntry = menu?.entry;
  const RootChevron = rootExpanded ? ChevronDown : ChevronRight;
  return (
    <div className={cn("min-h-0 flex-1 flex-col", active ? "flex" : "hidden")}>
      <div className="px-2.5 pb-2 pt-2.5">
        <Segmented<EcSidebarTab>
          value={sidebarTab}
          onChange={setSidebarTab}
          options={[
            { value: "workset", label: openCount > 0 ? `工作集 (${openCount})` : "工作集" },
            { value: "folder", label: "文件夹" },
          ]}
        />
      </div>
      {sidebarTab === "workset" ? (
        <EcWorksetList />
      ) : (
        <>
          <div className="flex items-center justify-between gap-1 px-3 pb-2">
            <Button disabled={picking} onClick={() => void pickFolder()}>
              <FolderOpen size={14} /> {copy.choose}
            </Button>
            {root && (
              <button type="button" aria-label={copy.refresh} title={copy.refresh} disabled={picking || scanInProgress(task)}
                className="ec-source-row tr rounded-[var(--radius-control)] p-1.5 text-[var(--text-secondary)] hover:bg-[var(--hover)] disabled:opacity-50"
                onClick={() => void refresh()}>
                <RefreshCw size={14} />
              </button>
            )}
          </div>
          {root && rootEntry && (
            <>
              <div title={[root.path, ...describe(rootEntry)].join(" · ")}
                className={cn("group relative border-b border-[var(--divider)]", rootEntry.changes.updated && "ec-source-updated")}
                onContextMenu={(event) => {
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  showMenu(rootEntry, root.version, event.clientX || rect.left, event.clientY || rect.bottom);
                }}>
                <button type="button" aria-label={[rootEntry.name, ...describe(rootEntry)].join(" · ")}
                  aria-expanded={rootExpanded} onClick={() => setCollapsedRoot(rootExpanded ? root.id : null)}
                  className="ec-source-row flex w-full min-w-0 items-center gap-1.5 rounded px-3 py-2 pr-8 text-left text-[12px] font-medium hover:bg-[var(--hover)]">
                  <RootChevron size={12} className="shrink-0 text-[var(--text-secondary)]" />
                  <FolderOpen size={14} className="shrink-0 text-[var(--text-secondary)]" />
                  <span className="truncate">{rootEntry.name}</span>
                  <NewBadge entry={rootEntry} />
                </button>
                <button type="button" aria-label={copy.more(rootEntry.name)}
                  aria-haspopup="dialog" className={moreClass} onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    showMenu(rootEntry, root.version, rect.left, rect.bottom);
                  }}>
                  <MoreHorizontal size={14} />
                </button>
              </div>
              <ScanStatus root={root} task={task} cancel={() => void cancel()} />
              <div hidden={!rootExpanded} className="min-h-0 flex-1 overflow-y-auto px-2 py-1" onScroll={() => setMenu(null)}>
                {root.version > 0 && (
                  <FolderContents key={root.id} root={root} folderKey="" archiveRevision={archiveRevision}
                    active={active} activePath={activePath} showMenu={showMenu} onExpandFolder={schedulePrewarm} />
                )}
              </div>
            </>
          )}
        </>
      )}
      <Popover.Root open={active && menu != null} onOpenChange={(open) => { if (!open) setMenu(null); }}>
        <Popover.Anchor virtualRef={anchor} />
        <Popover.Portal>
          <Popover.Content align="start" sideOffset={3} collisionPadding={6} aria-label={copy.menu}
            onCloseAutoFocus={(event) => event.preventDefault()}
            className="z-50 w-48 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-1 shadow-[var(--shadow-dialog)]">
            {menuEntry?.kind === "folder" ? (
              <>
                {root && (
                  <button type="button" className={cn(rowClass, "w-full")} onClick={() => {
                    setMenu(null);
                    cancelPrewarm();
                    if (menuEntry.key !== "") {
                      overviewOpenReqIdRef.current += 1;
                      // 左侧栏右键具体子文件夹：本次临时查看该范围，不覆盖已保存的自定义范围
                      const rootName = root.path.split(/[\\/]/).pop() || root.path;
                      const nextTarget = buildCustomOverviewTarget(
                        { rootId: root.id, version: root.version },
                        { scopeKeys: [menuEntry.key], directKeys: [] },
                        rootName,
                      );
                      useHubStore.getState().applyScope(nextTarget, { persist: false });
                      openHubOverview({ entry: "folder_menu", testFilter: "all", scopeTarget: nextTarget, persistScope: false });
                      return;
                    }
                    const saved = readSavedCustomScope(root.id);
                    if (!saved) {
                      overviewOpenReqIdRef.current += 1;
                      const wholeTarget = {
                        rootId: root.id,
                        scopeKey: "",
                        scopeName: menuEntry.name,
                        version: root.version,
                        scopeKeys: [""],
                        directKeys: [],
                        customScope: false,
                      };
                      useHubStore.getState().applyScope(wholeTarget, { persist: false });
                      openHubOverview({ entry: "folder_menu", testFilter: "all", scopeTarget: wholeTarget, persistScope: false });
                      return;
                    }
                    const targetRootId = root.id;
                    const reqId = ++overviewOpenReqIdRef.current;
                    void ecOverviewFolders(targetRootId).then((res) => {
                      if (overviewOpenReqIdRef.current !== reqId) return;
                      if (rootRef.current?.id !== targetRootId) return;
                      if (!res.ok) {
                        const wholeTarget = {
                          rootId: targetRootId,
                          scopeKey: "",
                          scopeName: menuEntry.name,
                          version: root.version,
                          scopeKeys: [""],
                          directKeys: [],
                          customScope: false,
                        };
                        useHubStore.getState().applyScope(wholeTarget, { persist: false });
                        openHubOverview({ entry: "folder_menu", testFilter: "all", scopeTarget: wholeTarget, persistScope: false });
                        return;
                      }
                      const pruned = pruneDeletedScopes(res.data, saved);
                      if (pruned.fellBackToRoot) {
                        clearSavedCustomScope(targetRootId);
                      } else if (pruned.prunedCount > 0) {
                        saveCustomScope(targetRootId, {
                          scopeKeys: pruned.scopeKeys,
                          directKeys: pruned.directKeys,
                        });
                      }
                      const nextTarget = buildCustomOverviewTarget(
                        { rootId: targetRootId, version: res.data.version },
                        { scopeKeys: pruned.scopeKeys, directKeys: pruned.directKeys },
                        menuEntry.name,
                      );
                      useHubStore.getState().applyScope(nextTarget, { persist: false });
                      openHubOverview({ entry: "folder_menu", testFilter: "all", scopeTarget: nextTarget, persistScope: false });
                    });
                  }}>
                    <Table2 size={14} /> {copy.overview}
                  </button>
                )}
                <button type="button" className={cn(rowClass, "w-full")} onClick={() => {
                  setMenu(null);
                  void archiveFolder(menuEntry.path);
                }}>
                  <FolderPlus size={14} /> {copy.archiveAll}
                </button>
                <button type="button" className={cn(rowClass, "w-full")} onClick={() => {
                  setMenu(null);
                  void revealEntry(menuEntry);
                }}>
                  <FolderSearch size={14} /> {copy.revealFolder}
                </button>
                {menuEntry.key !== "" && (
                  <button type="button" className={cn(rowClass, "w-full")} onClick={() => {
                    setMenu(null);
                    setRenamingEntry(menuEntry);
                  }}>
                    <Pencil size={14} /> {copy.rename}
                  </button>
                )}
                <button type="button" className={cn(rowClass, "w-full")} onClick={() => {
                  setMenu(null);
                  void startCopy(menuEntry);
                }}>
                  <Copy size={14} /> {copy.copyTo}
                </button>
              </>
            ) : menuEntry && (
              <>
                <button type="button" className={cn(rowClass, "w-full")} onClick={() => {
                  setMenu(null);
                  openEntry(menuEntry);
                }}>
                  <FolderOpen size={14} /> {copy.open}
                </button>
                <button type="button" className={cn(rowClass, "w-full")} onClick={() => {
                  setMenu(null);
                  archiveEntry(menuEntry);
                }}>
                  <Plus size={14} /> {copy.archive}
                </button>
                <button type="button" className={cn(rowClass, "w-full")} onClick={() => {
                  setMenu(null);
                  void revealEntry(menuEntry);
                }}>
                  <FolderSearch size={14} /> {copy.revealFile}
                </button>
                <button type="button" className={cn(rowClass, "w-full")} onClick={() => {
                  setMenu(null);
                  setRenamingEntry(menuEntry);
                }}>
                  <Pencil size={14} /> {copy.rename}
                </button>
                <button type="button" className={cn(rowClass, "w-full")} onClick={() => {
                  setMenu(null);
                  void startCopy(menuEntry);
                }}>
                  <Copy size={14} /> {copy.copyTo}
                </button>
              </>
            )}
            {menu?.scope && (
              <button type="button" className={cn(rowClass, "w-full")} onClick={() => {
                setMenu(null);
                if (menu.scope) void markSeen(menu.scope);
              }}>
                <Check size={14} /> {copy.markSeen}
              </button>
            )}
            {menuEntry && root && (menuEntry.copiedFrom || menuEntry.copiedTo || (menuEntry.kind === "folder" && (menuEntry.copiedInCount ?? 0) > 0)) && (
              <button type="button" className={cn(rowClass, "w-full")} onClick={() => {
                setMenu(null);
                void clearCopy(root.id, menuEntry.key);
              }}>
                <Eraser size={14} /> {copy.clearCopy}
              </button>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {renamingEntry && (
        <EcRenameDialog
          entry={renamingEntry}
          onClose={() => setRenamingEntry(null)}
          onSubmit={(newName) => handleRename(renamingEntry, newName)}
        />
      )}
      {copyConflict && (
        <EcCopyConflictDialog
          conflict={copyConflict}
          onClose={() => setCopyConflict(null)}
          onResolve={(action) => runCopy(copyConflict.entry, copyConflict.targetDir, action)}
        />
      )}
    </div>
  );
}

const FolderContents = memo(function FolderContents({ folderKey, ...access }: FolderAccess & { folderKey: string }) {
  const { active, root, archiveRevision, activePath, showMenu } = access;
  const { id, version, seenRevision } = root;
  const [listing, setListing] = useState<Listing | { error: string }>();
  useEffect(() => {
    if (!active) return;
    let current = true;
    void ecCommand<Listing>("watch_listing", { rootId: id, key: folderKey }).then(
      (result) => { if (current) setListing(result); },
      (error: unknown) => { if (current) setListing({ error: errorText(error) }); },
    );
    return () => { current = false; };
  }, [active, id, version, seenRevision, folderKey, archiveRevision]);

  if (!listing || "error" in listing || !listing.entries.length) {
    const message = !listing ? copy.reading : "error" in listing ? listing.error : copy.empty;
    return <p role="status" className="break-words px-2 py-2 text-[12px] text-[var(--text-secondary)]">{message}</p>;
  }
  return (
    <ul className="space-y-0.5">
      {listing.entries.map((entry) => {
        const labels = describe(entry);
        const show = (x: number, y: number) => showMenu(entry, listing.version, x, y);
        const entryKey = entry.key;
        if (entry.kind === "folder") return <FolderRow key={entryKey} entry={entry} {...access} show={show} />;
        const selected = activePath === entry.path;
        const ariaLabel = [entry.kind === "cex" ? "CEX" : entry.kind, entry.name, ...labels,
          entry.archived && copy.archived].filter(Boolean).join(" · ");
        return (
          <li key={entryKey} className="group relative" onContextMenu={(event) => {
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            show(event.clientX || rect.left, event.clientY || rect.bottom);
          }}>
            <button type="button" title={[entry.path, ...labels].join(" · ")} aria-label={ariaLabel}
              aria-current={selected ? "true" : undefined}
              className={cn(
                rowClass,
                "w-full pr-7",
                selected && "bg-[var(--selected)] text-[var(--accent)]",
                entry.changes?.updated ? "ec-source-updated" : entry.copiedFrom ? "ec-source-copied" : undefined,
              )}
              onClick={() => openEntry(entry)}>
              {entry.kind === "cex"
                ? <BatteryCharging size={14} className="ml-3.5 shrink-0" />
                : <Activity size={14} className="ml-3.5 shrink-0" />}
              {entry.kind !== "cex" && (
                <span className="shrink-0 text-[10px] font-semibold text-[var(--text-secondary)]">{entry.kind}</span>
              )}
              <span className="truncate">{entry.name}</span>
              <NewBadge entry={entry} />
              <CopiedFromBadge entry={entry} />
              {(entry.copiedTo || entry.archived) && (
                <span className="ml-auto flex shrink-0 items-center gap-1.5">
                  {entry.copiedTo && (
                    <span
                      className="text-[10px] font-medium text-[var(--warning)]"
                      title={copy.copiedToTip(entry.copiedTo.targets)}
                    >
                      {copy.copiedToBadge}
                    </span>
                  )}
                  {entry.archived && (
                    <span className="text-[10px] text-[var(--success)]"
                      title={copy.archivedAt(entry.archived.sample)}>{copy.archived}</span>
                  )}
                </span>
              )}
            </button>
            <MoreButton entry={entry} show={show} />
          </li>
        );
      })}
    </ul>
  );
});

function MoreButton({ entry, show }: { entry: FolderEntry; show: (x: number, y: number) => void }) {
  return (
    <button type="button" aria-label={copy.more(entry.name)} aria-haspopup="dialog" className={moreClass}
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        show(rect.left, rect.bottom);
      }}>
      <MoreHorizontal size={14} />
    </button>
  );
}

function FolderRow({ entry, show, ...access }: FolderAccess & { entry: FolderEntry; show: (x: number, y: number) => void }) {
  const [expanded, setExpanded] = useState(false);
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const Icon = expanded ? FolderOpen : Folder;
  const labels = describe(entry);
  return (
    <li>
      <div className="group relative" onContextMenu={(event) => {
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        show(event.clientX || rect.left, event.clientY || rect.bottom);
      }}>
        <button type="button" title={[entry.path, ...labels].join(" · ")} aria-label={[entry.name, ...labels].join(" · ")}
          aria-expanded={expanded} className={cn(
            rowClass,
            "w-full pr-7",
            entry.changes?.updated ? "ec-source-updated" : entry.copiedInCount ? "ec-source-copied" : undefined,
          )}
          onClick={() => {
            const next = !expanded;
            setExpanded(next);
            if (next) access.onExpandFolder?.(entry.path);
          }}>
          <Chevron size={12} className="shrink-0 text-[var(--text-secondary)]" />
          <Icon size={14} className="shrink-0 text-[var(--text-secondary)]" />
          <span className="truncate">{entry.name}</span>
          <NewBadge entry={entry} />
          <CopiedFromBadge entry={entry} />
        </button>
        <MoreButton entry={entry} show={show} />
      </div>
      {expanded && (
        <div className="ml-3 border-l border-[var(--divider)] pl-1">
          <FolderContents folderKey={entry.key} {...access} />
        </div>
      )}
    </li>
  );
}

function splitEntryName(entry: FolderEntry): { stem: string; ext: string } {
  if (entry.kind === "folder") return { stem: entry.name, ext: "" };
  const idx = entry.name.lastIndexOf(".");
  if (idx <= 0) return { stem: entry.name, ext: "" };
  return { stem: entry.name.slice(0, idx), ext: entry.name.slice(idx) };
}

function EcRenameDialog({
  entry,
  onClose,
  onSubmit,
}: {
  entry: FolderEntry;
  onClose: () => void;
  onSubmit: (newName: string) => Promise<void>;
}) {
  const { stem: initialStem, ext } = splitEntryName(entry);
  const [stem, setStem] = useState(initialStem);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 30);
    return () => window.clearTimeout(timer);
  }, []);

  async function submit() {
    const trimmed = stem.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError("");
    try {
      await onSubmit(ext ? `${trimmed}${ext}` : trimmed);
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <CexDialog
      title={entry.kind === "folder" ? copy.renameFolderTitle : copy.renameTitle}
      description={entry.path}
      onClose={onClose}
      busy={busy}
    >
      <div className="mt-4 flex flex-col gap-1.5 text-[12px]">
        <label htmlFor="ec-rename-input" className="text-[var(--text-secondary)]">
          {copy.renameLabel}
        </label>
        <div className="flex items-center gap-2">
          <input
            id="ec-rename-input"
            ref={inputRef}
            className="cex-input min-w-0 flex-1"
            value={stem}
            disabled={busy}
            onChange={(event) => setStem(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) void submit();
            }}
          />
          {ext && <span aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]">{ext}</span>}
        </div>
        {error && <p role="alert" className="mt-1 break-all text-[var(--danger)]">{error}</p>}
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button kind="ghost" disabled={busy} onClick={onClose}>
          {t.rename.cancel}
        </Button>
        <Button kind="primary" disabled={!stem.trim() || busy} onClick={() => void submit()}>
          {busy ? copy.renaming : copy.renameConfirm}
        </Button>
      </div>
    </CexDialog>
  );
}

function EcCopyConflictDialog({
  conflict,
  onClose,
  onResolve,
}: {
  conflict: { entry: FolderEntry; targetDir: string; name: string; isFolder: boolean };
  onClose: () => void;
  onResolve: (action: "overwrite" | "rename") => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function resolve(action: "overwrite" | "rename") {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onResolve(action);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <CexDialog
      title={copy.copyConflictTitle}
      description={copy.copyConflictDesc(conflict.targetDir)}
      onClose={onClose}
      busy={busy}
    >
      <p className="mt-4 text-[13px] text-[var(--text-primary)]">
        {copy.copyConflictHint(conflict.name, conflict.isFolder)}
      </p>
      {error && <p role="alert" className="mt-2 break-all text-[12px] text-[var(--danger)]">{error}</p>}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button kind="ghost" disabled={busy} onClick={onClose}>
          {t.rename.cancel}
        </Button>
        <Button kind="secondary" disabled={busy} onClick={() => void resolve("rename")}>
          {busy ? copy.copyBusy : copy.copyKeepBoth}
        </Button>
        <Button kind="danger" disabled={busy} onClick={() => void resolve("overwrite")}>
          {busy ? copy.copyBusy : copy.copyOverwrite}
        </Button>
      </div>
    </CexDialog>
  );
}
