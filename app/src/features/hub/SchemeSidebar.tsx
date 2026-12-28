import { useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, ChevronRight, Link2, MoreHorizontal, Plus, X } from "lucide-react";
import { Button } from "../../components/controls";
import type { HubSample, HubScheme } from "../../types/hub";
import { t as i18n } from "../../i18n";
import { HUB_COLOR_PALETTE, HUB_COPY, hubText as t } from "./copy";
import { openHubOverview } from "./performance/openHubOverview";
import { computeSchemeChangeCounts } from "./performance/buildSamplePerformance";
import { useOverviewStore } from "../echem/overview/store";
import { RefPickerDialog } from "./RefPickerDialog";
import { useHubStore } from "./store";
import { useArchiveUndo } from "./inbox/archiveUndo";
import { CreateAndLinkDialog, HubDialog } from "./inbox/CreateAndLinkDialog";
import { sampleDraft, validName } from "./inbox/model";

const mime = "application/x-rusalka-hub-sample";
const copy = HUB_COPY.sample;

export function FirstSampleActions() {
  const [create, setCreate] = useState(false);
  const openInbox = useHubStore(s => s.openInbox);
  return <div className="flex flex-col items-center gap-2 py-3">
    <Button kind="primary" onClick={() => setCreate(true)}>{t.first}</Button>
    <button className="hub-action" onClick={() => openInbox("ec", "pending")}>{t.fromInbox}</button>
    {create && <CreateAndLinkDialog archive packs={[]} close={() => setCreate(false)}/>}
  </div>;
}

import { LocalLocations } from "./LocalLocations";

function SampleOptions({ sample, edit, open, change }: {
  sample: HubSample; edit: () => void; open: boolean; change: (v: boolean) => void;
}) {
  const schemes = useHubStore(s => s.schemes);
  const refs = useHubStore(s => s.refs);
  const { moveSample, setRef, deleteSample } = useHubStore.getState();
  const [mode, setMode] = useState<"move" | "ref" | null>(null);
  function close() { setMode(null); change(false); }
  return <Popover.Root open={open} onOpenChange={v => v ? change(true) : close()}>
    <Popover.Trigger className="hub-action px-1" aria-label={copy.edit}><MoreHorizontal size={13}/></Popover.Trigger>
    <Popover.Portal><Popover.Content side="right" align="start" className="hub-popup flex w-60 flex-col items-stretch" onCloseAutoFocus={e => e.preventDefault()}>
      <LocalLocations target={{ sampleId: sample.id }}/>
      <button className="hub-action" onClick={() => { close(); edit(); }}>{copy.edit}</button>
      <button className="hub-action" aria-pressed={mode === "move"} onClick={() => setMode("move")}>{t.move}</button>
      <button className="hub-action" aria-pressed={mode === "ref"} onClick={() => setMode("ref")}>{t.compare}</button>
      {mode && <div className="hub-muted max-h-52 overflow-y-auto rounded-md bg-[var(--bg-app)] p-1">
        {schemes.length === 1 && t.otherScheme}
        {schemes.filter(sc => sc.id !== sample.schemeId).map(sc => {
          const exists = mode === "ref" && refs.some(r => r.schemeId === sc.id && r.sampleId === sample.id);
          return <button key={sc.id} className="hub-action w-full" disabled={exists} onClick={() => {
            close();
            if (mode === "move") void moveSample(sample.id, sc.id);
            else void setRef({ schemeId: sc.id, sampleId: sample.id, active: true, refLabel: HUB_COPY.scheme.refBadgeDefault });
          }}><span className="truncate">{sc.name}</span>{exists && HUB_COPY.refPicker.alreadyAdded}</button>;
        })}
      </div>}
      <button className="hub-action text-[var(--danger)]" onClick={() => {
        close(); if (window.confirm(copy.deleteConfirm(sample.name))) void deleteSample(sample.id);
      }}>{copy.delete}</button>
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}

export function SchemeSidebar() {
  const schemes = useHubStore(s => s.schemes);
  const samples = useHubStore(s => s.samples);
  const refs = useHubStore(s => s.refs);
  const xrd = useHubStore(s => s.xrdLinks);
  const ec = useHubStore(s => s.ecLinks);
  const selected = useHubStore(s => s.selectedSampleId);
  const hubRootId = useHubStore(s => s.rootId);
  const replicateMeta = useOverviewStore(s => s.replicateMeta);
  const { moveSample, selectSample, selectScheme, deleteScheme } = useHubStore.getState();
  const { removeRef } = useArchiveUndo();
  const [query, setQuery] = useState("");
  const [changeOnly, setChangeOnly] = useState<"all" | "updated" | "new">("all");
  const [collapsed, setCollapsed] = useState<number[]>([]);
  const [schemeEditor, setSchemeEditor] = useState<HubScheme | null>();
  const [editor, setEditor] = useState<{ schemeId: number; sample: HubSample | null }>();
  const [refId, setRefId] = useState<number>();
  const [menu, setMenu] = useState<number>();
  const [dragOver, setDragOver] = useState<number>();
  const counts = useMemo(() => {
    const map = new Map<number, [number, number]>();
    for (const s of samples) map.set(s.id, [0,0]);
    for (const l of xrd) if (map.has(l.sampleId)) map.get(l.sampleId)![0]++;
    for (const l of ec) if (map.has(l.sampleId)) map.get(l.sampleId)![1]++;
    return map;
  }, [samples, xrd, ec]);
  // 归档标注后 replicateMeta 会立即重载；仅在根匹配时作为 ecLinks.excluded 的兜底，避免跨 root 污染。
  const metaForChanges = useMemo(
    () => (hubRootId != null && replicateMeta.rootId === hubRootId ? replicateMeta : null),
    [hubRootId, replicateMeta],
  );
  const changeCounts = useMemo(() => computeSchemeChangeCounts(ec, metaForChanges), [ec, metaForChanges]);
  const updatedSampleCount = useMemo(() => samples.filter(x => (changeCounts.get(x.id)?.updatedCount ?? 0) > 0).length, [samples, changeCounts]);
  const newSampleCount = useMemo(() => samples.filter(x => (changeCounts.get(x.id)?.newCount ?? 0) > 0).length, [samples, changeCounts]);
  const changeMatches = (x: HubSample) => {
    if (changeOnly === "all") return true;
    const c = changeCounts.get(x.id);
    return changeOnly === "updated" ? (c?.updatedCount ?? 0) > 0 : (c?.newCount ?? 0) > 0;
  };
  const q = query.trim().toLowerCase();
  return <aside className="flex w-[282px] shrink-0 flex-col border-r border-[var(--divider)] bg-[var(--bg-sidebar)] px-2 pb-2 pt-14">
    <div className="hub-line mb-2 justify-between px-1">
      <b className="hub-muted">{HUB_COPY.scheme.section}</b>
      <button className="hub-action" onClick={() => setSchemeEditor(null)}><Plus size={13}/>{HUB_COPY.scheme.new}</button>
    </div>
    <input className="hub-input mb-2" type="search" value={query} placeholder={HUB_COPY.scheme.searchPlaceholder} onChange={e => setQuery(e.target.value)}/>
    <div className="hub-line mb-2 flex-wrap gap-1 px-0.5" data-sidebar-change-filter="true">
      <button
        type="button"
        className="hub-chip h-[22px] text-[11px]"
        aria-pressed={changeOnly === "all"}
        data-sidebar-filter="all"
        onClick={() => setChangeOnly("all")}
      >
        {i18n.archivePerformance.filterAll}
      </button>
      <button
        type="button"
        className="hub-chip h-[22px] text-[11px]"
        aria-pressed={changeOnly === "updated"}
        data-sidebar-filter="updated"
        onClick={() => setChangeOnly("updated")}
      >
        {i18n.archivePerformance.hasUpdated(updatedSampleCount)}
      </button>
      <button
        type="button"
        className="hub-chip h-[22px] text-[11px]"
        aria-pressed={changeOnly === "new"}
        data-sidebar-filter="new"
        onClick={() => setChangeOnly("new")}
      >
        {i18n.archivePerformance.hasNew(newSampleCount)}
      </button>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto">
      {!samples.length && <FirstSampleActions/>}
      {schemes.map(sc => {
        const own = samples.filter(x => x.schemeId === sc.id);
        const matches = (x: HubSample) => `${sc.name} ${x.name} ${x.formula}`.toLowerCase().includes(q) && changeMatches(x);
        const shown = own.filter(matches);
        const references = refs.filter(r => r.schemeId === sc.id).flatMap(ref => {
          const x = samples.find(x => x.id === ref.sampleId);
          return x && matches(x) ? [{ ref, sample: x }] : [];
        });
        if ((q || changeOnly !== "all") && !shown.length && !references.length && !(sc.name.toLowerCase().includes(q) && changeOnly === "all")) return null;
        const folded = !q && changeOnly === "all" && collapsed.includes(sc.id);
        return <section key={sc.id} className={`mb-2 rounded-lg p-1 ${dragOver === sc.id ? "bg-[var(--selected)]" : ""}`}
          onDragOver={e => { if (e.dataTransfer.types.includes(mime)) { e.preventDefault(); setDragOver(sc.id); } }}
          onDragLeave={() => setDragOver(undefined)} onDrop={e => {
            e.preventDefault(); setDragOver(undefined);
            const moved = samples.find(x => x.id === Number(e.dataTransfer.getData(mime)));
            if (moved && moved.schemeId !== sc.id) void moveSample(moved.id, sc.id);
          }}>
          <div className="hub-line group/scheme" style={{gap: 2}}>
            <button className="hub-line min-w-0 flex-1 text-left font-semibold" title={sc.name} onClick={() => {
              selectScheme(sc.id);
              setCollapsed(folded ? collapsed.filter(id => id !== sc.id) : [...collapsed, sc.id]);
            }}>
              {folded ? <ChevronRight size={13}/> : <ChevronDown size={13}/>}
              <i className="size-2 shrink-0 rounded-sm" style={{background: sc.color || "var(--accent)"}}/>
              <span className="truncate">{sc.name}</span><small className="shrink-0">{own.length}</small>
            </button>
            <button
              type="button"
              className="hub-action hidden px-1.5 text-[11px] text-[var(--accent)] group-hover/scheme:inline-flex group-focus-within/scheme:inline-flex"
              title={`${i18n.archivePerformance.same}「${sc.name}」`}
              onClick={() => openHubOverview({ schemeId: sc.id, schemeName: sc.name })}
            >
              {i18n.archivePerformance.same}
            </button>
            <button className="hub-action shrink-0 px-1.5 text-[11px]" onClick={() => {
              setCollapsed(prev => prev.filter(id => id !== sc.id)); setEditor({ schemeId: sc.id, sample: null });
            }}>{t.newSample}</button>
            <Popover.Root>
              <Popover.Trigger className="hub-action" aria-label={HUB_COPY.scheme.edit}><MoreHorizontal size={13}/></Popover.Trigger>
              <Popover.Portal><Popover.Content className="hub-popup flex flex-col" onCloseAutoFocus={e => e.preventDefault()}>
                <Popover.Close className="hub-action" onClick={() => setRefId(sc.id)}>{HUB_COPY.scheme.addRef}</Popover.Close>
                <Popover.Close className="hub-action" onClick={() => setSchemeEditor(sc)}>{HUB_COPY.scheme.edit}</Popover.Close>
                <Popover.Close className="hub-action text-[var(--danger)]" onClick={() => {
                  if (window.confirm(HUB_COPY.scheme.deleteConfirm(sc.name, own.length))) void deleteScheme(sc.id);
                }}>{HUB_COPY.scheme.delete}</Popover.Close>
              </Popover.Content></Popover.Portal>
            </Popover.Root>
          </div>
          {!folded && <div className="ml-2">
            {shown.map(x => {
              const change = changeCounts.get(x.id);
              return <div key={x.id} className={`hub-line rounded-md px-1 py-0.5 ${selected === x.id ? "bg-[var(--selected)]" : "hover:bg-[var(--hover)]"}`}
              draggable onDragStart={e => { e.dataTransfer.setData(mime, String(x.id)); e.dataTransfer.effectAllowed = "move"; }}
              onContextMenu={e => { e.preventDefault(); setMenu(x.id); }}>
              <button className="hub-line flex-1 text-left" title={x.name} onClick={() => selectSample(x.id)}>
                <i className="size-2 shrink-0 rounded-full" style={{background: x.color || sc.color || "var(--accent)"}}/>
                <span className="flex-1 truncate">{x.name}</span>
                {!!change?.newCount && (
                  <span
                    className="hub-change-badge hub-change-badge-new shrink-0"
                    data-sample-new-badge={x.id}
                    title={`有 ${change.newCount} 份新加入的文件`}
                  >
                    {i18n.archivePerformance.badgeNew(change.newCount)}
                  </span>
                )}
                {!!change?.updatedCount && (
                  <span
                    className="hub-change-badge hub-change-badge-updated shrink-0"
                    data-sample-updated-badge={x.id}
                    title={`有 ${change.updatedCount} 份已更新的文件`}
                  >
                    {i18n.archivePerformance.badgeUpdated(change.updatedCount)}
                  </span>
                )}
                <small className="hub-muted tabular" title={`${HUB_COPY.xrd.section} / ${HUB_COPY.ec.section}`}>{counts.get(x.id)?.join("/")}</small>
              </button>
              <SampleOptions sample={x} edit={() => setEditor({ schemeId: sc.id, sample: x })} open={menu === x.id} change={v => setMenu(v ? x.id : undefined)}/>
            </div>;})}
            {!own.length && !references.length && <p className="hub-muted p-1 text-[11px]">{copy.emptyInScheme}</p>}
            {references.map(({ sample, ref }) => <div key={sample.id} className="hub-line hub-muted" onContextMenu={e => {
              e.preventDefault(); e.currentTarget.querySelector<HTMLButtonElement>("[data-hub-location]")?.click();
            }}>
              <LocalLocations compact target={{ sampleId: sample.id }}/>
              <button className="hub-line flex-1" onClick={() => selectSample(sample.id)}>
                <Link2 size={11}/><span className="truncate">{sample.name}</span><small>{ref.refLabel}</small>
              </button>
              <button className="hub-action" title={HUB_COPY.scheme.refRemove} onClick={() => void removeRef(ref, sample.name)}><X size={12}/></button>
            </div>)}
          </div>}
        </section>;
      })}
    </div>
    {schemeEditor !== undefined && <SchemeEditor key={schemeEditor?.id ?? "new"} editing={schemeEditor} close={() => setSchemeEditor(undefined)}/>}
    {editor && <SampleEditorDialog open editing={editor.sample} defaultSchemeId={editor.schemeId} onOpenChange={v => { if (!v) setEditor(undefined); }}/>}
    {refId != null && <RefPickerDialog open schemeId={refId} onOpenChange={v => { if (!v) setRefId(undefined); }}/>}
  </aside>;
}

function Colors({ value, change }: { value: string | null; change: (v: string | null) => void }) {
  const palette = [...new Set([...HUB_COLOR_PALETTE, value].filter((c): c is string => !!c))];
  return <div className="hub-line">
    <span>{copy.colorLabel}</span>
    {palette.map(c => <button type="button" key={c} aria-label={c} aria-pressed={c === value} className="size-5 rounded-full"
      style={{background: c, outline: value === c ? "2px solid var(--text-primary)" : "", outlineOffset: 2}} onClick={() => change(c)}/>)}
    <button type="button" className="hub-action" aria-pressed={!value} onClick={() => change(null)}>{t.inherited}</button>
  </div>;
}
function SaveButtons({ editing, valid, busy, close }: { editing: boolean; valid: boolean; busy: boolean; close: () => void }) {
  return <div className="hub-line justify-end">
    <Button disabled={busy} onClick={close}>{copy.cancel}</Button>
    <Button type="submit" kind="primary" disabled={busy || !valid}>{busy ? t.busy : editing ? copy.save : copy.create}</Button>
  </div>;
}
function SchemeEditor({ editing, close }: { editing: HubScheme | null; close: () => void }) {
  const [name, setName] = useState(editing?.name ?? "");
  const [note, setNote] = useState(editing?.note ?? "");
  const [color, setColor] = useState<string | null>(editing ? editing.color : HUB_COLOR_PALETTE[0]);
  const [busy, setBusy] = useState(false);
  const scheme = HUB_COPY.scheme;
  async function save() {
    if (busy || !validName(name)) return;
    setBusy(true);
    try { if (await useHubStore.getState().saveScheme({ id: editing?.id, name: name.trim(), note, color })) close(); }
    finally { setBusy(false); }
  }
  return <HubDialog title={editing ? scheme.edit : scheme.new} busy={busy} close={close}>
    <form onSubmit={e => { e.preventDefault(); void save(); }}>
      <fieldset className="hub-form" disabled={busy}>
        <label>{scheme.nameLabel}<input autoFocus className="hub-input" placeholder={scheme.namePlaceholder} value={name} onChange={e => setName(e.target.value)}/></label>
        <label>{scheme.noteLabel}<textarea className="hub-input" placeholder={scheme.notePlaceholder} value={note} onChange={e => setNote(e.target.value)}/></label>
        <Colors value={color} change={setColor}/>
        <SaveButtons editing={!!editing} valid={validName(name)} busy={busy} close={close}/>
      </fieldset>
    </form>
  </HubDialog>;
}

interface EditorProps { open: boolean; defaultSchemeId: number | null; editing: HubSample | null; onOpenChange: (open: boolean) => void }
export function SampleEditorDialog(props: EditorProps) {
  const { open, editing, defaultSchemeId } = props;
  return open ? <SampleEditor key={`${editing?.id}:${editing?.updatedAt}:${defaultSchemeId}`} {...props}/> : null;
}
function SampleEditor({ editing, defaultSchemeId, onOpenChange }: EditorProps) {
  const schemes = useHubStore(s => s.schemes);
  const [draft, setDraft] = useState(() => sampleDraft(editing, defaultSchemeId, schemes));
  const [busy, setBusy] = useState(false);
  const valid = validName(draft.name) && schemes.some(sc => sc.id === draft.schemeId);
  const close = () => onOpenChange(false);
  async function save() {
    if (!valid || busy || draft.schemeId == null) return;
    setBusy(true);
    try {
      if (await useHubStore.getState().saveSample({ ...draft, schemeId: draft.schemeId, id: editing?.id, name: draft.name.trim() })) close();
    } finally { setBusy(false); }
  }
  return <HubDialog title={editing ? copy.edit : copy.new} busy={busy} close={close}>
    <form onSubmit={e => { e.preventDefault(); void save(); }}>
      <fieldset className="hub-form" disabled={busy}>
        <label>{HUB_COPY.scheme.section}
          <select className="hub-input" value={draft.schemeId ?? ""} onChange={e => setDraft({ ...draft, schemeId: Number(e.target.value) })}>
            {schemes.map(sc => <option key={sc.id} value={sc.id}>{sc.name}</option>)}
          </select>
        </label>
        <label>{copy.nameLabel}<input className="hub-input" autoFocus placeholder={copy.namePlaceholder} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })}/></label>
        <label>{copy.formulaLabel}<input className="hub-input" placeholder={copy.formulaPlaceholder} value={draft.formula} onChange={e => setDraft({ ...draft, formula: e.target.value })}/></label>
        <label>{copy.processLabel}<textarea className="hub-input" placeholder={copy.processPlaceholder} value={draft.processNote} onChange={e => setDraft({ ...draft, processNote: e.target.value })}/></label>
        <Colors value={draft.color} change={color => setDraft({ ...draft, color })}/>
        <SaveButtons editing={!!editing} valid={valid} busy={busy} close={close}/>
      </fieldset>
    </form>
  </HubDialog>;
}
