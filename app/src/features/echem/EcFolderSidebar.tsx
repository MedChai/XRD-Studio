/** 浏览电化学源目录，独立查看源文件变化与归档关系。 */
import { memo, useCallback, useEffect, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  Activity, BatteryCharging, Check, ChevronDown, ChevronRight, Folder, FolderOpen, FolderPlus,
  MoreHorizontal, Plus, RefreshCw,
} from "lucide-react";
import { cn } from "../../components/cn";
import { Button } from "../../components/controls";
import { t } from "../../i18n";
import { useSelectionStore, useUiStore } from "../../stores";
import { openCexFiles, useCexSession } from "./cex/session";
import { errorText } from "./chi/model";
import { openChiFiles, useChiSession } from "./chi/session";
import { pathArchiveItem, useEcArchive, type EcKind } from "./EcArchiveDialog";
import {
  scanInProgress, useEcFolderWatch, type FolderChanges, type FolderScanTask,
  type SeenScope, type TrackedFolder,
} from "./folderWatch";
import { ecCommand } from "./open";
import { lastEcDir, rememberEcDir } from "./recent";
import "./ecFolder.css";

interface FolderEntry {
  path: string;
  name: string;
  kind: "folder" | EcKind;
  key: string;
  changes: FolderChanges;
  archived?: { sample: string; count: number };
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
  return labels;
}

function NewBadge({ entry }: { entry: FolderEntry }) {
  return entry.changes?.new ? (
    <span aria-hidden="true" className="shrink-0 rounded bg-[var(--selected)] px-1 text-[10px] font-semibold text-[var(--text-primary)]">
      {copy.newBadge}
    </span>
  ) : null;
}

function openEntry(entry: FolderEntry) {
  if (entry.kind === "cex") void openCexFiles([entry.path]);
  else if (entry.kind !== "folder") void openChiFiles([entry.path]);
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
  const { root, task, choose, refresh, cancel, markSeen } = useEcFolderWatch();
  const [picking, setPicking] = useState(false);
  const [collapsedRoot, setCollapsedRoot] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ entry: FolderEntry; scope?: SeenScope } | null>(null);
  const anchor = useRef<{ getBoundingClientRect: () => DOMRect } | null>(null);
  const archiveRevision = useEcArchive((s) => s.revision);
  const viewing = useSelectionStore((s) => s.cexActive ? s.ecDocKind : null);
  const cexPath = useCexSession((s) => s.documents.find((doc) => doc.id === s.active)?.path);
  const chiPath = useChiSession((s) => s.documents.find((doc) => doc.id === s.active)?.path);
  const activePath = viewing === "cex" ? cexPath : viewing === "chi" ? chiPath : undefined;

  useEffect(() => {
    if (!active) setMenu(null);
  }, [active]);

  const rootId = root?.id;
  const showMenu = useCallback((entry: FolderEntry, version: number, x: number, y: number) => {
    anchor.current = { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) };
    const scope = rootId !== undefined && version && describe(entry).length ? {
      rootId, key: entry.key, subtree: entry.kind === "folder", version,
    } : undefined;
    setMenu({ entry, scope });
  }, [rootId]);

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
  const rootExpanded = root?.id !== collapsedRoot;
  const RootChevron = rootExpanded ? ChevronDown : ChevronRight;
  return (
    <div className={cn("min-h-0 flex-1 flex-col", active ? "flex" : "hidden")}>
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
                active={active} activePath={activePath} showMenu={showMenu} />
            )}
          </div>
        </>
      )}
      <Popover.Root open={active && menu != null} onOpenChange={(open) => { if (!open) setMenu(null); }}>
        <Popover.Anchor virtualRef={anchor} />
        <Popover.Portal>
          <Popover.Content align="start" sideOffset={3} collisionPadding={6} aria-label={copy.menu}
            onCloseAutoFocus={(event) => event.preventDefault()}
            className="z-50 w-40 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-1 shadow-[var(--shadow-dialog)]">
            {menuEntry?.kind === "folder" ? (
              <button type="button" className={cn(rowClass, "w-full")} onClick={() => {
                setMenu(null);
                void archiveFolder(menuEntry.path);
              }}>
                <FolderPlus size={14} /> {copy.archiveAll}
              </button>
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
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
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
              className={cn(rowClass, "w-full pr-7", selected && "bg-[var(--selected)] text-[var(--accent)]",
                entry.changes?.updated && "ec-source-updated")}
              onClick={() => openEntry(entry)}>
              {entry.kind === "cex"
                ? <BatteryCharging size={14} className="ml-3.5 shrink-0" />
                : <Activity size={14} className="ml-3.5 shrink-0" />}
              {entry.kind !== "cex" && (
                <span className="shrink-0 text-[10px] font-semibold text-[var(--text-secondary)]">{entry.kind}</span>
              )}
              <span className="truncate">{entry.name}</span>
              <NewBadge entry={entry} />
              {entry.archived && (
                <span className="ml-auto shrink-0 text-[10px] text-[var(--success)]"
                  title={copy.archivedAt(entry.archived.sample)}>{copy.archived}</span>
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
          aria-expanded={expanded} className={cn(rowClass, "w-full pr-7", entry.changes?.updated && "ec-source-updated")}
          onClick={() => setExpanded(!expanded)}>
          <Chevron size={12} className="shrink-0 text-[var(--text-secondary)]" />
          <Icon size={14} className="shrink-0 text-[var(--text-secondary)]" />
          <span className="truncate">{entry.name}</span>
          <NewBadge entry={entry} />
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
