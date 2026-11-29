/** 左栏「电化学数据」文件夹视图:子文件夹、蓝电 .cex、辰华 CV/EIS 并列。
 *
 *  点击文件打开标签页查看;「添加到样品」直接归档磁盘文件,不必先打开。
 *  「已归档」标记只比源路径;挪过位置的同一文件由引擎按 SHA-256 去重。 */
import { useEffect, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  Activity, BatteryCharging, ChevronDown, ChevronRight, Folder, FolderOpen, FolderPlus,
  MoreHorizontal, Plus, RefreshCw,
} from "lucide-react";
import { cn } from "../../components/cn";
import { Button } from "../../components/controls";
import { useSelectionStore, useUiStore } from "../../stores";
import { openCexFiles, useCexSession } from "./cex/session";
import { errorText } from "./chi/model";
import { openChiFiles, useChiSession } from "./chi/session";
import { pathArchiveItem, useEcArchive, type EcKind } from "./EcArchiveDialog";
import { ecCommand } from "./open";
import { lastEcDir, rememberEcDir } from "./recent";

interface FolderEntry {
  path: string;
  name: string;
  kind: "folder" | EcKind;
  archived?: { sample: string; count: number };
}

interface FolderAccess {
  root: string;
  revision: number;
  activePath: string | undefined;
  showMenu: (entry: FolderEntry, x: number, y: number) => void;
}

const rowClass = "tr flex min-w-0 items-center gap-1.5 rounded-[var(--radius-input)] px-2 py-1 text-left text-[12px] hover:bg-[var(--hover)]";
const moreClass = "absolute right-0.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--text-secondary)] opacity-0 hover:bg-[var(--hover)] group-hover:opacity-100 focus-visible:opacity-100";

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
      notify("error", "这个文件夹里没有可添加的电化学数据");
      return;
    }
    if (result.truncated) notify("error", `文件较多，本次只列出前 ${result.limit} 个`);
    useEcArchive.getState().open({
      items: result.items.map((item) => pathArchiveItem(item.path, item.name, item.kind)),
      sampleId: useSelectionStore.getState().sampleId,
    });
  } catch (error) {
    notify("error", errorText(error));
  }
}

export function EcFolderSidebar({ active }: { active: boolean }) {
  const [directory, setDirectory] = useState<{ path: string; revision: number }>();
  const [picking, setPicking] = useState(false);
  const [menu, setMenu] = useState<FolderEntry | null>(null);
  const anchor = useRef<{ getBoundingClientRect: () => DOMRect } | null>(null);
  const archiveRevision = useEcArchive((s) => s.revision);
  const viewing = useSelectionStore((s) => s.cexActive ? s.ecDocKind : null);
  const cexPath = useCexSession((s) => s.documents.find((doc) => doc.id === s.active)?.path);
  const chiPath = useChiSession((s) => s.documents.find((doc) => doc.id === s.active)?.path);
  const activePath = viewing === "cex" ? cexPath : viewing === "chi" ? chiPath : undefined;

  useEffect(() => {
    if (!active) setMenu(null);
  }, [active]);

  // 第一次切到电化学视图时恢复上次选的目录。放在 active 之后而不是挂载时:
  // 组件常驻挂载,直接扫描一个可能很大的/网络上的目录会拖慢启动。
  useEffect(() => {
    if (!active || directory) return;
    const saved = lastEcDir();
    if (saved) setDirectory({ path: saved, revision: 0 });
  }, [active, directory]);

  function showMenu(entry: FolderEntry, x: number, y: number) {
    anchor.current = { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) };
    setMenu(entry);
  }

  async function pickFolder() {
    const notify = useUiStore.getState().showToast;
    if (!("__TAURI_INTERNALS__" in window)) {
      notify("error", "请在 Windows 桌面版选择电化学数据文件夹");
      return;
    }
    setPicking(true);
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const path = await open({
        directory: true, multiple: false,
        defaultPath: lastEcDir() ?? undefined,
        title: "选择电化学数据文件夹",
      });
      if (path) {
        rememberEcDir(path);
        setDirectory((old) => ({ path, revision: (old?.revision ?? 0) + 1 }));
      }
    } catch (error) {
      notify("error", errorText(error));
    } finally {
      setPicking(false);
    }
  }

  const rootName = directory && (directory.path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || directory.path);
  return (
    <div className={cn("min-h-0 flex-1 flex-col", active ? "flex" : "hidden")}>
      <div className="flex items-center justify-between gap-1 px-3 pb-2">
        <Button disabled={picking} onClick={() => void pickFolder()}>
          <FolderOpen size={14} /> 选择文件夹
        </Button>
        {directory && (
          <button type="button" aria-label="刷新电化学数据文件夹" title="刷新电化学数据文件夹"
            className="tr rounded-[var(--radius-control)] p-1.5 text-[var(--text-secondary)] hover:bg-[var(--hover)]"
            onClick={() => setDirectory({ ...directory, revision: directory.revision + 1 })}>
            <RefreshCw size={14} />
          </button>
        )}
      </div>
      {directory && rootName && (
        <>
          <div title={directory.path} className="group relative flex items-center gap-1.5 border-b border-[var(--divider)] px-3 py-2 pr-8 text-[12px] font-medium"
            onContextMenu={(event) => {
              event.preventDefault();
              showMenu({ path: directory.path, name: rootName, kind: "folder" }, event.clientX, event.clientY);
            }}>
            <FolderOpen size={14} className="shrink-0 text-[var(--text-secondary)]" />
            <span className="truncate">{rootName}</span>
            <button type="button" aria-label={`更多操作 · ${rootName}`} aria-haspopup="dialog" className={moreClass}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                showMenu({ path: directory.path, name: rootName, kind: "folder" }, rect.left, rect.bottom);
              }}>
              <MoreHorizontal size={14} />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 py-1" onScroll={() => setMenu(null)}>
            <FolderContents key={directory.revision} root={directory.path} path={directory.path}
              revision={archiveRevision} activePath={activePath} showMenu={showMenu} />
          </div>
        </>
      )}
      <Popover.Root open={active && menu != null} onOpenChange={(open) => { if (!open) setMenu(null); }}>
        <Popover.Anchor virtualRef={anchor} />
        <Popover.Portal>
          <Popover.Content align="start" sideOffset={3} collisionPadding={6} aria-label="电化学文件操作"
            onCloseAutoFocus={(event) => event.preventDefault()}
            className="z-50 w-40 rounded-[var(--radius-panel)] border border-[var(--divider)] bg-[var(--bg-elevated)] p-1 shadow-[var(--shadow-dialog)]">
            {menu?.kind === "folder" ? (
              <button type="button" className={cn(rowClass, "w-full")} onClick={() => {
                setMenu(null);
                void archiveFolder(menu.path);
              }}>
                <FolderPlus size={14} /> 全部添加到样品
              </button>
            ) : menu && (
              <>
                <button type="button" className={cn(rowClass, "w-full")} onClick={() => {
                  setMenu(null);
                  openEntry(menu);
                }}>
                  <FolderOpen size={14} /> 打开
                </button>
                <button type="button" className={cn(rowClass, "w-full")} onClick={() => {
                  setMenu(null);
                  archiveEntry(menu);
                }}>
                  <Plus size={14} /> 添加到样品
                </button>
              </>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}

function FolderContents({ path, ...access }: FolderAccess & { path: string }) {
  const { root, revision, activePath, showMenu } = access;
  const [listing, setListing] = useState<{ entries: FolderEntry[] } | { error: string }>();
  useEffect(() => {
    let current = true;
    void ecCommand<{ entries: FolderEntry[] }>("scan_folder", { root, folder: path }).then(
      (result) => { if (current) setListing(result); },
      (error: unknown) => { if (current) setListing({ error: errorText(error) }); },
    );
    return () => { current = false; };
  }, [root, path, revision]);

  if (!listing || "error" in listing || !listing.entries.length) {
    const message = !listing ? "正在读取文件夹…" : "error" in listing ? listing.error : "这里没有子文件夹或电化学数据文件";
    return <p role="status" className="break-words px-2 py-2 text-[12px] text-[var(--text-secondary)]">{message}</p>;
  }
  return (
    <ul className="space-y-0.5">
      {listing.entries.map((entry) => entry.kind === "folder" ? (
        <FolderRow key={entry.path} entry={entry} {...access} />
      ) : (
        <li key={entry.path} className="group relative" onContextMenu={(event) => {
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          showMenu(entry, event.clientX || rect.left, event.clientY || rect.bottom);
        }}>
          <button type="button" title={entry.path} aria-current={activePath === entry.path ? "true" : undefined}
            className={cn(rowClass, "w-full pr-7", activePath === entry.path && "bg-[var(--selected)] text-[var(--accent)]")}
            onClick={() => openEntry(entry)}>
            {entry.kind === "cex"
              ? <BatteryCharging size={14} className="ml-3.5 shrink-0" />
              : <Activity size={14} className="ml-3.5 shrink-0" />}
            {entry.kind !== "cex" && (
              <span className="shrink-0 text-[10px] font-semibold text-[var(--text-secondary)]">{entry.kind}</span>
            )}
            <span className="truncate">{entry.name}</span>
            {entry.archived && (
              <span className="ml-auto shrink-0 text-[10px] text-[var(--success)]"
                title={`已归档到 ${entry.archived.sample}`}>已归档</span>
            )}
          </button>
          <button type="button" aria-label={`更多操作 · ${entry.name}`} aria-haspopup="dialog" className={moreClass}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              showMenu(entry, rect.left, rect.bottom);
            }}>
            <MoreHorizontal size={14} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function FolderRow({ entry, ...access }: FolderAccess & { entry: FolderEntry }) {
  const [expanded, setExpanded] = useState(false);
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const Icon = expanded ? FolderOpen : Folder;
  return (
    <li>
      <div className="group relative" onContextMenu={(event) => {
        event.preventDefault();
        access.showMenu(entry, event.clientX, event.clientY);
      }}>
        <button type="button" title={entry.path} aria-expanded={expanded} className={cn(rowClass, "w-full pr-7")}
          onClick={() => setExpanded(!expanded)}>
          <Chevron size={12} className="shrink-0 text-[var(--text-secondary)]" />
          <Icon size={14} className="shrink-0 text-[var(--text-secondary)]" />
          <span className="truncate">{entry.name}</span>
        </button>
        <button type="button" aria-label={`更多操作 · ${entry.name}`} aria-haspopup="dialog" className={moreClass}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            access.showMenu(entry, rect.left, rect.bottom);
          }}>
          <MoreHorizontal size={14} />
        </button>
      </div>
      {expanded && (
        <div className="ml-3 border-l border-[var(--divider)] pl-1">
          <FolderContents path={entry.path} {...access} />
        </div>
      )}
    </li>
  );
}
