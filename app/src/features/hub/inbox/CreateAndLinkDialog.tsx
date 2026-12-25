import * as Dialog from "@radix-ui/react-dialog";
import { useRef, useState, type ReactNode } from "react";
import { Button } from "../../../components/controls";
import { useUiStore } from "../../../stores";
import type { HubCreateAndLinkResult, HubSample } from "../../../types/hub";
import { HUB_COPY, hubText as t } from "../copy";
import { MAX_TRAY_SLOTS, useHubStore } from "../store";
import { duplicate, selectionChanged, validName, type Pack } from "./model";

export function HubDialog({ title, children, busy, close, wide = false }: {
  title: string; children: ReactNode; busy: boolean; close: () => void; wide?: boolean;
}) {
  const error = useHubStore(s => s.viewTab === "inbox" && s.dockFeedback?.tone === "error" ? s.dockFeedback.text : null);
  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="hub-overlay" />
      <Dialog.Content className="hub-popup hub-modal" aria-describedby={undefined} style={wide ? { width: 810 } : undefined}
        onKeyDown={e => { if (e.key === "Enter" && (e.repeat || e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }}>
        <Dialog.Title className="text-base font-semibold">{title}</Dialog.Title>
        {children}
        {error && <p className="hub-warn mt-2 break-all" role="alert">{error}</p>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

export function defaultScheme() {
  const s = useHubStore.getState();
  return s.samples.find(sample => sample.id === s.inboxTargetSampleId)?.schemeId ?? s.selectedSchemeId ?? s.schemes[0]?.id ?? null;
}

export function rememberSample(sample: HubSample, slot?: number) {
  const s = useHubStore.getState();
  s.selectScheme(sample.schemeId);
  if (slot != null) return s.setSlotSample(slot, sample.id);
  if (s.traySlots.includes(sample.id)) return;
  const empty = s.traySlots.indexOf(null);
  const index = empty === -1 ? s.traySlots.length : empty;
  if (index < MAX_TRAY_SLOTS) s.setSlotSample(index, sample.id);
  else if (s.viewTab !== "inbox") useUiStore.getState().showToast("success", t.recent(sample.name));
}

export function CreateAndLinkDialog({ packs, slot, close, archive = false, visibleSelection = [] }: {
  packs: Pack[]; slot?: number; close: () => void; archive?: boolean; visibleSelection?: string[];
}) {
  const schemes = useHubStore(s => s.schemes);
  const samples = useHubStore(s => s.samples);
  const ec = useHubStore(s => s.ecLinks);
  const xrd = useHubStore(s => s.xrdLinks);
  const pool = useHubStore(s => s.inboxPool);
  const [schemeId, setSchemeId] = useState<number | null>(defaultScheme);
  const [newScheme, setNewScheme] = useState("");
  const [name, setName] = useState(packs[0]?.title ?? "");
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<HubCreateAndLinkResult>();
  const nameInput = useRef<HTMLInputElement>(null);
  const keys = packs.flatMap(p => p.keys);
  const existing = duplicate(samples, schemeId, name);
  const same = conflict?.existingSample ?? (existing && { ...existing, ecCount: ec.filter(l => l.sampleId === existing.id).length,
    xrdCount: xrd.filter(l => l.sampleId === existing.id).length });
  const changed = !busy && selectionChanged(packs, visibleSelection);
  const valid = !changed && validName(name) && (schemeId != null || validName(newScheme));
  async function submit(reuseExisting = false) {
    if (busy || !valid || (same && !reuseExisting)) return;
    setBusy(true);
    const s = useHubStore.getState();
    try {
      let sample: HubSample | null | undefined;
      if (keys.length) {
        const result = await s.createAndLinkItems({ schemeId, newSchemeName: newScheme.trim(), sampleName: name.trim(), pool,
          itemKeys: keys, reuseExisting });
        if (!result) return;
        if (!result.ok) { setConflict(result); return; }
        sample = result.sample;
      } else {
        const target = schemeId ?? (await s.saveScheme({ name: newScheme.trim() }))?.id;
        if (target == null) return;
        setSchemeId(target);
        sample = await s.saveSample({ schemeId: target, name: name.trim() });
      }
      if (sample) {
        if (!archive) {
          rememberSample(sample, slot);
          if (!keys.length) s.setDockFeedback({ tone: "success", text: t.newBound(sample.name) });
        }
        close();
      }
    } finally { setBusy(false); }
  }
  return <HubDialog title={keys.length ? t.createTitle : HUB_COPY.sample.new} busy={busy} close={close}>
    <form onSubmit={e => { e.preventDefault(); void submit(); }}>
      <fieldset className="hub-form" disabled={busy}>
        {changed ? <p role="alert" className="hub-warn">{t.selectionChanged}</p> : keys.length > 0 && <p className="hub-muted">{t.taking(keys.length)}</p>}
        {schemes.length ? <label>{HUB_COPY.scheme.section}
          <select className="hub-select" value={schemeId ?? ""} onChange={e => { setSchemeId(Number(e.target.value)); setConflict(undefined); }}>
            {schemes.map(sc => <option key={sc.id} value={sc.id}>{sc.name}</option>)}
          </select>
        </label> : <label>{t.firstScheme}<input className="hub-input" value={newScheme} onChange={e => { setNewScheme(e.target.value); setConflict(undefined); }}/></label>}
        <label>{HUB_COPY.sample.nameLabel}
          <input ref={nameInput} autoFocus className="hub-input" value={name} placeholder={HUB_COPY.sample.namePlaceholder}
            onFocus={e => e.target.select()} onChange={e => { setName(e.target.value); setConflict(undefined); }} />
        </label>
        {same && <div className="hub-warn" role="status">
          <p>{t.existing(same.name, same.ecCount, same.xrdCount)}</p>
          <button type="button" className="hub-action" onClick={() => nameInput.current?.focus()}>{t.rename}</button>
          {keys.length > 0 && <Button kind="primary" onClick={() => void submit(true)}>{t.reuse}</Button>}
        </div>}
        {conflict?.conflict === "linked_elsewhere" && <p role="alert">{t.already} {conflict.conflicts.map(c => c.fileName).join("、")}</p>}
        {name && !validName(name) && <span className="hub-warn">{t.badName}</span>}
        <div className="hub-line justify-end">
          <Button onClick={close}>{HUB_COPY.sample.cancel}</Button>
          <Button type="submit" kind="primary" disabled={!valid || !!same || busy}>{keys.length ? t.createTitle : HUB_COPY.sample.create}</Button>
        </div>
      </fieldset>
    </form>
  </HubDialog>;
}
