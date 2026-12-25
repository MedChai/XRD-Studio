import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, ChevronUp, Magnet, Plus } from "lucide-react";
import { useState } from "react";
import { CapsuleButton } from "../../../components/CapsuleIsland";
import { HUB_COPY, hubText as t } from "../copy";
import { HUB_DRAG_MIME, MAX_TRAY_SLOTS, parseHubDrag, useHubStore, type BoundTraySlot } from "../store";
import { explicitKeys } from "./model";

interface Actions {
  busy: boolean;
  selected: string[];
  visible: string[];
  create: (index?: number) => void;
  assign: (keys: string[], sampleId: number) => void;
  done?: () => void;
}

function SamplePicker({ index, finish }: { index: number; finish: () => void }) {
  const [query, setQuery] = useState("");
  const samples = useHubStore(s => s.samples);
  const schemes = useHubStore(s => s.schemes);
  const id = useHubStore(s => s.traySlots[index]);
  const setSlotSample = useHubStore(s => s.setSlotSample);
  const q = query.trim().toLowerCase();
  return <>
    <input className="hub-input my-1 w-full" autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder={HUB_COPY.scheme.searchPlaceholder}/>
    <div className="max-h-[38vh] overflow-auto">
      {schemes.map(sc => {
        const choices = samples.filter(s => s.schemeId === sc.id && `${sc.name} ${s.name}`.toLowerCase().includes(q));
        return choices.length > 0 && <section key={sc.id}>
          <p className="hub-muted mt-2 truncate text-[11px]">{sc.name}</p>
          {choices.map(s => <button key={s.id} aria-pressed={id === s.id} className="hub-action w-full" onClick={() => {
            setSlotSample(index, s.id); finish();
          }}><span className="mr-auto truncate">{s.name}</span></button>)}
        </section>;
      })}
    </div>
  </>;
}

function Shortcut({ slot, busy, selected, visible, create, assign, done }: Actions & { slot: BoundTraySlot }) {
  const { slotIndex, keyNumber, sample } = slot;
  const [open, setOpen] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [over, setOver] = useState(false);
  const active = useHubStore(s => s.magnetSampleId === sample.id);
  const { setSlotSample, toggleMagnet, setDrawerClusterKey } = useHubStore.getState();
  function finish() { setOpen(false); done?.(); }
  const title = selected.length ? HUB_COPY.inbox.tray.stampAction(keyNumber, sample.name) : t.manage(sample.name);
  return <Popover.Root open={open} onOpenChange={v => { setOpen(v); setReplacing(false); }}>
    <Popover.Anchor asChild><div className="hub-shortcut" data-slot={keyNumber} data-over={over} data-magnet={active}
      onDragOver={e => {
        if (!busy && e.dataTransfer.types.includes(HUB_DRAG_MIME)) {
          e.preventDefault(); e.dataTransfer.dropEffect = "link"; setOver(true);
        }
      }} onDragLeave={() => setOver(false)} onDrop={e => {
        e.preventDefault(); setOver(false);
        const data = parseHubDrag(e.dataTransfer.getData(HUB_DRAG_MIME));
        if (!busy && data?.pool === useHubStore.getState().inboxPool) {
          assign(explicitKeys(data.itemKeys, visible), sample.id); finish();
        }
      }}>
      <button className="hub-shortcut-name" title={title} disabled={busy} onClick={() => {
        if (selected.length) { assign(selected, sample.id); finish(); }
        else { setReplacing(false); setOpen(true); }
      }}>
        <kbd>{keyNumber}</kbd><i className="hub-dot" style={{ backgroundColor: sample.color || "var(--accent)" }}/>
        <span className="truncate">{sample.name}</span>
      </button>
      <Popover.Trigger disabled={busy} aria-label={t.manage(sample.name)} className="hub-manage"><ChevronDown size={12}/></Popover.Trigger>
    </div></Popover.Anchor>
    <Popover.Portal><Popover.Content side="top" sideOffset={8} collisionPadding={12} className="capsule-popover hub-choices w-[256px]">
      <strong className="truncate px-2 py-1">{t.shortcut(keyNumber)} · {sample.name}</strong>
      {replacing ? <SamplePicker index={slotIndex} finish={finish}/> : <>
        <button className="hub-action" aria-pressed={active} onClick={() => { setDrawerClusterKey(null); toggleMagnet(sample.id); finish(); }}>
          <Magnet size={13}/>{active ? HUB_COPY.inbox.tray.magnetOffTitle : t.magnet}
        </button>
        <button className="hub-action" onClick={() => setReplacing(true)}>{t.replace}</button>
        <button className="hub-action" onClick={() => { setSlotSample(slotIndex, null); finish(); }}>{t.clearSlot}</button>
        <button className="hub-action" onClick={() => { finish(); create(slotIndex); }}>{t.newHere}</button>
      </>}
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}

export function TrayShortcuts({ bound, fit, ...actions }: Actions & { bound: BoundTraySlot[]; fit: number }) {
  const [more, setMore] = useState(false);
  const [adding, setAdding] = useState(false);
  const [binding, setBinding] = useState(false);
  const [index, setIndex] = useState(0);
  const hasSamples = useHubStore(s => s.samples.length > 0);
  const free = Array.from({length: MAX_TRAY_SLOTS}, (_, n) => n).filter(n => !bound.some(b => b.slotIndex === n));
  const tone = actions.selected.length ? "dark" : "glass";
  const add = <CapsuleButton tone={tone} circle={!!bound.length} title={t.addShortcut} disabled={actions.busy}>
    <Plus size={15}/>{!bound.length && <>{t.addShortcut}<ChevronDown size={12}/></>}
  </CapsuleButton>;
  return <>
    {bound.slice(0, fit).map(slot => <Shortcut key={slot.keyNumber} slot={slot} {...actions}/>)}
    {bound.length > fit && <Popover.Root open={more} onOpenChange={setMore}>
      <Popover.Trigger asChild><CapsuleButton tone={tone} onDragEnter={() => setMore(true)}>
        {t.more} +{bound.length - fit}<ChevronUp size={12}/>
      </CapsuleButton></Popover.Trigger>
      <Popover.Portal><Popover.Content side="top" sideOffset={8} collisionPadding={12} className="capsule-popover hub-choices hub-more w-64">
        {bound.map(slot => <Shortcut key={slot.keyNumber} slot={slot} {...actions} done={() => setMore(false)}/>)}
        <p className="hub-muted mt-1 text-[11px]">{HUB_COPY.inbox.tray.hint}</p>
      </Popover.Content></Popover.Portal>
    </Popover.Root>}
    {!hasSamples ? !actions.selected.length && <CapsuleButton accent disabled={actions.busy} onClick={() => actions.create(0)}>
      <Plus size={15}/>{t.first}
    </CapsuleButton> : <Popover.Root open={adding} onOpenChange={v => { setAdding(v); setBinding(false); setIndex(free[0] ?? 0); }}>
      <Popover.Trigger asChild>{add}</Popover.Trigger>
      <Popover.Portal><Popover.Content side="top" sideOffset={8} collisionPadding={12} className="capsule-popover hub-choices w-[252px]">
        {binding ? <>
          <label className="hub-line p-1">{t.chooseShortcut}
            <select className="hub-select flex-1" value={index} onChange={e => setIndex(Number(e.target.value))}>
              {Array.from({length: MAX_TRAY_SLOTS}, (_, n) => {
                const slot = bound.find(b => b.slotIndex === n);
                return <option key={n} value={n}>{n + 1}{slot && ` · ${t.replace} ${slot.sample.name}`}</option>;
              })}
            </select>
          </label>
          {!free.length && <p className="hub-muted px-1">{t.fullShortcuts}</p>}
          <SamplePicker index={index} finish={() => setAdding(false)}/>
        </> : <>
          <button className="hub-action" onClick={() => setBinding(true)}>{t.bind}</button>
          <button className="hub-action" onClick={() => { setAdding(false); actions.create(free[0]); }}>{HUB_COPY.sample.new}</button>
        </>}
      </Popover.Content></Popover.Portal>
    </Popover.Root>}
  </>;
}
