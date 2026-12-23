import { useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, CloudOff, Pencil, Star, Unlink } from "lucide-react";
import { Button } from "../../components/controls";
import { useSelectionStore, useUiStore } from "../../stores";
import type { HubEcLink, HubEcRole, HubSample, HubXrdLink, HubXrdRole } from "../../types/hub";
import { useEcFolderWatchStore } from "../echem/folderWatch";
import { jumpToEcFile, jumpToXrdDataset } from "../echem/open";
import { ScopePickerPopover } from "../echem/overview/ScopePickerPopover";
import {
  buildCustomOverviewTarget,
  hasExplicitMultiScope,
  matchesScopeFilter,
} from "../echem/overview/scopeTree";
import { useOverviewStore } from "../echem/overview/store";
import { effectiveEcRole, HUB_COPY, hubText as t } from "./copy";
import { CopyPath } from "./inbox/ClusterDetailDrawer";
import { useArchiveUndo } from "./inbox/archiveUndo";
import { FirstSampleActions, SampleEditorDialog } from "./SchemeSidebar";
import { useHubStore } from "./store";

type Link = HubXrdLink | HubEcLink;
type GroupKey = "xrd" | Exclude<HubEcRole, "auto">;
const groups: GroupKey[] = ["xrd", "cycling", "rate_test", "gitt", "activation", "cv", "eis", "other"];

function folderOfRelPath(relPath: string | null | undefined): string {
  const norm = String(relPath ?? "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(0, idx) : "";
}

function overview(sample: HubSample) {
  const root = useEcFolderWatchStore.getState().root;
  const hub = useHubStore.getState();
  const selection = useSelectionStore.getState();
  const store = useOverviewStore.getState();
  store.setTab("cex");
  store.resetCondition("filters");
  store.setHideNoDischarge(false);
  store.setHubSampleFilter(sample.id);
  selection.setWorkspaceReturnContext({ fromWorkspace: "hub", sampleId: sample.id, label: t.archive(sample.name) });
  useUiStore.getState().setLibraryView("cex");
  if (!root) {
    selection.selectOverview(null);
    return;
  }
  const rootName = root.path.split(/[\\/]/).pop() || root.path;
  const curSelection =
    (hub.inboxScopeKeys?.length ?? 0) > 0 || (hub.inboxDirectKeys?.length ?? 0) > 0
      ? { scopeKeys: hub.inboxScopeKeys ?? [], directKeys: hub.inboxDirectKeys ?? [] }
      : hub.inboxScopeKey
        ? { scopeKeys: [hub.inboxScopeKey], directKeys: [] }
        : { scopeKeys: [""], directKeys: [] };
  selection.selectOverview(
    buildCustomOverviewTarget({ rootId: root.id, version: root.version }, curSelection, rootName),
  );
}

function RecordRow({ link, sample, outOfScope = false }: { link: Link; sample: HubSample; outOfScope?: boolean }) {
  const { updateXrdLink, updateEcLink } = useHubStore.getState();
  const { unlink } = useArchiveUndo();
  const origin = { sampleId: sample.id, sampleName: sample.name };
  const xrd = "datasetId" in link;
  const title = xrd ? link.datasetName : link.lastFileName;
  const path = xrd ? [link.legacyProjectName, link.legacySampleName, link.legacyBatchName, link.originalFilename].filter(Boolean).join(" / ")
    : link.currentPath || link.currentRelPath || link.lastRelPath || link.lastFileName;
  const info = xrd ? [link.legacyBatchName, link.pointCount && HUB_COPY.xrd.points(link.pointCount), link.importedAt?.slice(0,10)] :
    [link.summary?.channel && t.channel(link.summary.channel), link.summary?.plannedRateLabel, link.summary?.voltageWindow,
      link.summary?.totalCycles != null && HUB_COPY.inbox.cluster.cycles(link.summary.totalCycles), link.summary?.freqRangeHz];
  const kind = xrd ? HUB_COPY.xrd : HUB_COPY.ec;
  const details = info.filter(Boolean).join(" · ");
  return <div className="hub-line hub-archive-row">
    <button className="hub-action" aria-pressed={link.isPrimary} title={kind.setPrimary} onClick={() => void (xrd ?
      updateXrdLink({ id: link.id, isPrimary: !link.isPrimary }) : updateEcLink({ digest: link.digest, isPrimary: !link.isPrimary }))}>
      <Star size={13} fill={link.isPrimary ? "currentColor" : "none"}/>
    </button>
    <button className="hub-line flex-1 text-left hover:text-[var(--accent)]" title={`${title}\n${path}\n${details}`}
      onClick={() => xrd ? jumpToXrdDataset(link.datasetId, origin) : void jumpToEcFile({ ...origin, path: link.currentPath, kind: link.kind,
        role: effectiveEcRole(link.role, link.summary?.programType, link.kind) })}>
      <span className="flex-1 truncate">{title}</span>
      {outOfScope && (
        <span
          className="shrink-0 rounded bg-[var(--bg-sidebar)] px-1.5 py-0 text-[10px] text-[var(--text-tertiary)]"
          title="该文件不在当前筛选的文件夹范围内（已归档记录仍完整保留）"
        >
          范围外
        </span>
      )}
      {!xrd && !link.online && <span title={HUB_COPY.ec.offline}><CloudOff className="hub-warn" size={14}/></span>}
      {!xrd && link.summary?.healthFlag && link.summary.healthFlag !== "ok" && <small className="hub-warn">{HUB_COPY.ec.health[link.summary.healthFlag]}</small>}
      <span className="hub-muted max-w-[44%] truncate text-[11px]">{details}</span>
    </button>
    <CopyPath path={path}/>
    <select className="hub-input" aria-label={title} value={link.role} onChange={e => void (xrd ?
      updateXrdLink({ id: link.id, role: e.target.value as HubXrdRole }) : updateEcLink({ digest: link.digest, role: e.target.value as HubEcRole }))}>
      {Object.entries(kind.roles).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
    </select>
    <button className="hub-action" title={kind.unlink} onClick={() => void unlink(link)}><Unlink size={13}/></button>
  </div>;
}

export function SampleDetailPane() {
  const sample = useHubStore(s => s.samples.find(x => x.id === s.selectedSampleId));
  const any = useHubStore(s => s.samples.length > 0);
  if (!sample) return <div className="hub-muted flex flex-1 flex-col items-center justify-center">
    {any ? HUB_COPY.sample.noSelection : <FirstSampleActions/>}
  </div>;
  return <Archive key={sample.id} sample={sample}/>;
}

function Archive({ sample }: { sample: HubSample }) {
  const schemes = useHubStore(s => s.schemes);
  const refs = useHubStore(s => s.refs);
  const xrd = useHubStore(s => s.xrdLinks);
  const ec = useHubStore(s => s.ecLinks);
  const rootId = useHubStore(s => s.rootId);
  const inboxScopeKey = useHubStore(s => s.inboxScopeKey);
  const inboxScopeKeys = useHubStore(s => s.inboxScopeKeys);
  const inboxDirectKeys = useHubStore(s => s.inboxDirectKeys);
  const openInbox = useHubStore(s => s.openInbox);
  const applyScope = useHubStore(s => s.applyScope);
  const clearInboxScope = useHubStore(s => s.clearInboxScope);
  const watchRoot = useEcFolderWatchStore(s => s.root);
  const effectiveRootId = rootId ?? watchRoot?.id ?? null;
  const effectiveRootName = watchRoot?.path ? (watchRoot.path.split(/[\\/]/).pop() || watchRoot.path) : "整个总文件夹";
  const effectiveVersion = watchRoot && watchRoot.id === effectiveRootId ? watchRoot.version : 1;
  const hasScopedFilter = Boolean(inboxScopeKey) || hasExplicitMultiScope({ scopeKeys: inboxScopeKeys, directKeys: inboxDirectKeys });
  const scopeFilter = useMemo(() => ({
    scopeKey: inboxScopeKey,
    scopeKeys: inboxScopeKeys,
    directKeys: inboxDirectKeys,
  }), [inboxScopeKey, inboxScopeKeys, inboxDirectKeys]);
  const currentScopeTarget = useMemo(() => {
    if (effectiveRootId == null) return null;
    const sel =
      (inboxScopeKeys?.length ?? 0) > 0 || (inboxDirectKeys?.length ?? 0) > 0
        ? { scopeKeys: inboxScopeKeys ?? [], directKeys: inboxDirectKeys ?? [] }
        : inboxScopeKey
          ? { scopeKeys: [inboxScopeKey], directKeys: [] }
          : { scopeKeys: [""], directKeys: [] };
    return buildCustomOverviewTarget({ rootId: effectiveRootId, version: effectiveVersion }, sel, effectiveRootName);
  }, [effectiveRootId, effectiveVersion, effectiveRootName, inboxScopeKey, inboxScopeKeys, inboxDirectKeys]);
  const scheme = schemes.find(sc => sc.id === sample.schemeId);
  const [edit, setEdit] = useState(false);
  const [long, setLong] = useState(false);
  const [collapsed, setCollapsed] = useState<Partial<Record<GroupKey, boolean>>>({});
  const [showAll, setShowAll] = useState<Partial<Record<GroupKey, boolean>>>({});
  const sections = useRef(new Map<string, HTMLElement>());
  const list = useMemo(() => {
    const map = new Map<GroupKey, Link[]>(groups.map(k => [k, []]));
    for (const l of xrd) if (l.sampleId === sample.id) map.get("xrd")!.push(l);
    for (const l of ec) if (l.sampleId === sample.id) map.get(effectiveEcRole(l.role, l.summary?.programType, l.kind))!.push(l);
    return groups.flatMap(key => {
      const items = map.get(key)!;
      if (!items.length && key !== "xrd") return [];
      items.sort((a,b) => Number(b.isPrimary) - Number(a.isPrimary) || b.addedAt.localeCompare(a.addedAt));
      return [{ key, items, label: key === "xrd" ? "XRD" : HUB_COPY.ec.groups[key] }];
    });
  }, [sample.id, xrd, ec]);
  const references = refs.filter(r => r.sampleId === sample.id).map(r => `${schemes.find(sc => sc.id === r.schemeId)?.name} · ${r.refLabel}`).join("、");
  return <div className="min-w-0 flex-1 overflow-y-auto px-4 py-3">
    <header className="rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--bg-panel)] px-4 py-2.5">
      <div className="hub-line">
        <i className="size-3 shrink-0 rounded-full" style={{background: sample.color || scheme?.color || "var(--accent)"}}/>
        <h2 className="truncate text-[17px] font-semibold" title={sample.name}>{sample.name}</h2>
        <span className="hub-muted truncate">{scheme?.name}</span>
        <button className="hub-action ml-auto" onClick={() => setEdit(true)}><Pencil size={12}/>{HUB_COPY.sample.edit}</button>
        <button className="hub-action" onClick={() => openInbox("ec", "pending", { targetSampleId: sample.id })}>{t.sort}</button>
        <Button kind="primary" className="shrink-0" onClick={() => overview(sample)}>{t.overview}</Button>
      </div>
      <div className="hub-line my-1">
        <span className="truncate" title={sample.formula}>{sample.formula || HUB_COPY.sample.formulaEmpty}</span>
        {references && <span className="hub-muted truncate" title={references}>{HUB_COPY.sample.referencedBy}{references}</span>}
      </div>
      <button className="hub-line hub-muted w-full text-left" disabled={!sample.processNote} onClick={() => setLong(!long)}>
        <span className={long ? "break-all whitespace-pre-wrap" : "truncate"}>{sample.processNote || HUB_COPY.sample.processEmpty}</span>
        {sample.processNote && <small className="shrink-0">{long ? t.collapse : t.expand}</small>}
      </button>
    </header>
    <nav className="hub-line sticky top-0 z-10 overflow-x-auto bg-[var(--bg-app)] py-2">
      {list.map(({key, label, items}) => <button className="hub-chip" key={key} onClick={() => {
        setCollapsed(prev => ({ ...prev, [key]: false }));
        requestAnimationFrame(() => sections.current.get(key)?.scrollIntoView({ block: "start" }));
      }}>{label} {items.length}</button>)}
      {currentScopeTarget && (
        <div className="ml-auto flex shrink-0 items-center gap-1.5" data-hub-archive-scope="true">
          <span className="hidden text-[11px] text-[var(--text-tertiary)] sm:inline" title="仅过滤收件箱与待归类计数；已归档样品与 XRD 关联始终完整保留">
            文件夹范围
          </span>
          <ScopePickerPopover
            compact
            align="end"
            target={currentScopeTarget}
            rootName={effectiveRootName}
            tooltipPrefix="当前共享文件夹范围（档案完整保留）"
            onApply={(next) => applyScope(next, { persist: true })}
            onClear={hasScopedFilter ? clearInboxScope : undefined}
          />
        </div>
      )}
    </nav>
    {list.map(({key, items, label}) => <section className="mb-3 scroll-mt-11" key={key} ref={el => {
      if (el) sections.current.set(key, el); else sections.current.delete(key);
    }}>
      <div className="hub-line mb-1">
        <button className="hub-action font-semibold" aria-expanded={!collapsed[key]} onClick={() => setCollapsed({ ...collapsed, [key]: !collapsed[key] })}>
          {collapsed[key] ? <ChevronRight size={13}/> : <ChevronDown size={13}/>}{label} {items.length}
        </button>
        {key === "xrd" && <button className="hub-action ml-auto" onClick={() => openInbox("xrd", "pending", { targetSampleId: sample.id })}>{HUB_COPY.xrd.goAssign}</button>}
      </div>
      {!collapsed[key] && <>
        {!items.length && <p className="hub-muted p-2">{HUB_COPY.xrd.empty}</p>}
        {(showAll[key] ? items : items.slice(0,4)).map(link => {
          const isOut =
            hasScopedFilter
            && !("datasetId" in link)
            && link.online
            && !matchesScopeFilter(folderOfRelPath(link.currentRelPath || link.lastRelPath), scopeFilter);
          return <RecordRow key={"id" in link ? link.id : link.digest} link={link} sample={sample} outOfScope={isOut}/>;
        })}
        {items.length > 4 && <button className="hub-action hub-muted mt-1" onClick={() => setShowAll({ ...showAll, [key]: !showAll[key] })}>
          {showAll[key] ? t.less : t.all(items.length)}
        </button>}
      </>}
    </section>)}
    {list.length === 1 && <p className="hub-muted p-2">{HUB_COPY.ec.empty}</p>}
    <SampleEditorDialog open={edit} editing={sample} defaultSchemeId={sample.schemeId} onOpenChange={setEdit}/>
  </div>;
}
