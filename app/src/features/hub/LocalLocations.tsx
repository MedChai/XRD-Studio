import * as Popover from "@radix-ui/react-popover";
import { Copy, Folder, FolderOpen, MoreHorizontal, X } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { t } from "../../i18n";
import { isTauri, locateHub } from "../../services/engine";
import { hubLocations } from "../../services/hubApi";
import { useUiStore } from "../../stores";
import type { HubLocation, LocationTarget } from "../../types/hub";
import { groupLocations } from "./locationGroups";

const l = t.locations;
const reveal = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent) ? l.reveal : l.show;
const toast = (text: string) => useUiStore.getState().showToast("error", text);
type Action = "sample" | "folder" | "reveal" | "stored" | "copy";
interface Props { target: LocationTarget; action?: Action; compact?: boolean; fallback?: string }

export function LocalLocations({ target, action = "sample", compact, fallback }: Props) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<HubLocation[]>([]);
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const seq = useRef(0);
  const key = JSON.stringify(target);
  useEffect(() => {
    setOpen(false);
    return () => { ++seq.current; };
  }, [key]);
  const groups = groupLocations(rows);
  const label = action === "reveal" ? reveal : l[action];
  const Icon = action === "copy" ? Copy : action === "sample" || action === "folder" ? Folder : FolderOpen;
  async function copy(path: string) {
    try {
      await navigator.clipboard.writeText(path);
      useUiStore.getState().showToast("success", t.archivePerformance.copiedPath);
      setOpen(false);
    } catch { setMessage(t.archivePerformance.copyFailed); setOpen(true); }
  }
  async function run(row: HubLocation, mode: "folder" | "reveal", extra = 0) {
    const n = seq.current;
    const result = await locateHub(target, row.locationKey, mode).catch(() => "unavailable");
    if (seq.current !== n) return;
    if (result === "opened" || result === "revealed") {
      setNotice(!!extra);
      setMessage(extra ? l.more(extra) : "");
      setOpen(!!extra);
    } else {
      setMessage(result === "parentOnly" ? l.parent_only : result === "browser" ? l.browser : l.unavailable);
      setOpen(true);
    }
  }
  async function load() {
    const n = ++seq.current;
    setNotice(false);
    setMessage("");
    const result = await hubLocations(target).catch(() => null);
    if (seq.current !== n || !button.current?.getClientRects().length) return;
    const entries = result?.ok ? result.data.locations : [];
    setRows(entries);
    if (!entries.length && !fallback) return toast(result?.ok ? action === "sample" ? l.empty : l.unavailable : result?.error ?? l.unavailable);
    const dirs = groupLocations(entries);
    const entry = action === "stored" ? entries.find(r => r.origin === "stored") : entries.find(r => r.origin !== "stored");
    if (action === "copy" && entry?.status !== "unrecorded" && (entry?.displayPath || fallback)) return copy(entry?.displayPath || fallback!);
    if (isTauri && action === "sample" && dirs.length === 1) {
      const extra = entries.filter(r => !r.excluded && r.origin !== "stored" && r.status !== "available").length;
      return run(dirs[0].first, "folder", extra);
    }
    if (isTauri && action !== "sample" && entry?.status === "available") return run(entry, action === "folder" ? "folder" : "reveal");
    setOpen(true);
  }
  const detail = (r: HubLocation) => <div className="hub-line" key={r.locationKey}>
    <div className="min-w-0 flex-1 py-1">
      <span className="hub-muted">{r.origin === "stored" ? l.stored : r.matchSource === "copy" ? l.duplicates : r.origin === "last" ? l.last : l.original}</span>
      {r.status !== "available" && <p>{l[r.reason ?? r.status]}</p>}
      <div className="select-text break-all">{action === "folder" && r.parent ? r.parent : r.displayPath}</div>
      {r.reason === "remote" && r.datasetId && <LocalLocations target={{ datasetId: r.datasetId }} action="reveal"/>}
      {isTauri && r.status === "available" && <button className="hub-action" onClick={() => void run(r, "reveal")}>{r.origin === "stored" ? l.stored : reveal}</button>}
      {isTauri && (r.status === "available" || r.status === "parent_only") && <button className="hub-action" onClick={() => void run(r, "folder")}>{l.folder}</button>}
    </div>
    {r.displayPath && <button className="hub-action" aria-label={l.copy} title={l.copy} onClick={() => void copy(action === "folder" && r.parent ? r.parent : r.displayPath)}><Copy size={13}/></button>}
  </div>;
  const sections = [
    [l.last, rows.filter(r => !r.excluded && r.origin === "last" && r.matchSource !== "copy")],
    [l.duplicates, rows.filter(r => !r.excluded && r.matchSource === "copy")],
    [l.stored, rows.filter(r => r.origin === "stored")],
    [l.excluded, rows.filter(r => r.excluded)],
  ] as const;
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Anchor asChild><button type="button" ref={button} title={label} aria-label={label} aria-expanded={open}
      data-hub-location={action} className={`hub-action ${compact ? "shrink-0 px-1" : "justify-start"}`}
      draggable={false} onDragStart={e => { e.preventDefault(); e.stopPropagation(); }} onPointerDown={e => e.stopPropagation()}
      onKeyDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}
      onClick={e => { e.stopPropagation(); if (open) setOpen(false); else void load(); }}>
      <Icon size={14}/>{!compact && label}
    </button></Popover.Anchor>
    <Popover.Portal><Popover.Content className="hub-popup hub-locations" align="start" sideOffset={5} collisionPadding={12}
      onCloseAutoFocus={e => { e.preventDefault(); button.current?.focus(); }} onClick={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
      <div className="hub-line"><strong className="flex-1">{notice ? message : label}</strong>
        {notice && <button className="hub-action" onClick={() => { setNotice(false); setMessage(""); }}>{l.view}</button>}
        <Popover.Close className="hub-action" aria-label={l.close}><X size={13}/></Popover.Close></div>
      {!notice && <>
        {(message || !isTauri) && <p className="hub-muted py-1">{message || l.browser}</p>}
        {!rows.length && <p className="select-text break-all">{l.unavailable} {fallback}</p>}
        {action === "sample" ? <>
          {groups.map(({first, name, counts}) => <div key={first.folderKey} className="hub-line">
            <button className="min-w-0 flex-1 rounded-md p-2 text-left hover:bg-[var(--hover)]" title={first.parent}
              onClick={() => isTauri ? void run(first, "folder") : void copy(first.parent)}>
              <strong>{name}</strong> · {[...counts].map(([role,n]) => `${l.roles[role as keyof typeof l.roles] ?? l.roles.other} ${n}`).join(" · ")}
              <div className="hub-muted truncate select-text">{first.parent}</div>
            </button>
            <button className="hub-action" title={l.copy} aria-label={l.copy} onClick={() => void copy(first.parent)}><Copy size={13}/></button>
          </div>)}
          {!groups.length && rows.length > 0 && <p className="hub-muted">{rows.every(r => r.excluded) ? l.onlyExcluded : l.unavailable}</p>}
          {rows.filter(r => !r.excluded && r.origin !== "stored" && r.origin !== "last" && r.status !== "available").map(detail)}
          {sections.map(([title, list]) => list.length > 0 && <details key={title} className="py-1"><summary>{title} · {list.length}</summary>{list.map(detail)}</details>)}
        </> : rows.map(detail)}
        <button className="hub-action" onClick={() => void load()}>{l.retry}</button>
      </>}
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}

export function locationContext(e: MouseEvent<HTMLElement>) {
  const trigger = e.currentTarget.querySelector<HTMLButtonElement>("[data-location-menu]");
  if (!trigger || !e.currentTarget.contains(e.target as Node)) return;
  e.preventDefault(); e.stopPropagation(); trigger.click();
}

export function LocationMenu({ target, fallback, children }: Props & { children?: ReactNode }) {
  return <Popover.Root>
    <Popover.Trigger type="button" data-location-menu className="hub-action shrink-0 px-1" aria-label={t.archivePerformance.moreActions}
      onDoubleClick={e => e.stopPropagation()} onClick={e => e.stopPropagation()}><MoreHorizontal size={13}/></Popover.Trigger>
    <Popover.Portal><Popover.Content className="hub-popup flex flex-col gap-1" align="end" sideOffset={4}
      onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
      {"sampleId" in target ? <LocalLocations target={target}/> : <>
        <LocalLocations action="reveal" target={target} fallback={fallback}/>
        {"datasetId" in target && <LocalLocations action="stored" target={target}/>}
        <LocalLocations action="copy" target={target} fallback={fallback}/>
      </>}
      {children}
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}
