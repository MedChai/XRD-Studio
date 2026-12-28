import { Check, Magnet, TriangleAlert, X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { CapsuleButton, CapsuleDivider, CapsuleIsland } from "../../../components/CapsuleIsland";
import { FloatingCapsuleDock } from "../../../components/FloatingCapsuleDock";
import { clearGlobalToastSuppression, suppressGlobalToast } from "../../../components/Toast";
import { useUiStore } from "../../../stores";
import { HUB_COPY, hubText as t } from "../copy";
import { getBoundTraySlots, useHubStore, type HubDockFeedback } from "../store";
import { BatchCreateDialog } from "./BatchCreateDialog";
import { CreateAndLinkDialog } from "./CreateAndLinkDialog";
import { explicitKeys, type Pack } from "./model";
import { TrayShortcuts } from "./TrayShortcuts";
import { UndoHistoryPopover } from "./UndoHistoryPopover";

function Completion({ feedback, busy }: { feedback: HubDockFeedback; busy: boolean }) {
  const { undoEntry, dismissDockFeedback } = useHubStore.getState();
  const id = feedback.undoEntryId;
  const retry = useHubStore(s => !!s.undoStack.find(e => e.id === id)?.failed?.length);
  const warn = feedback.tone !== "success";
  const tone = warn ? "dark" : "success";
  return <div className="hub-completion" role={warn ? "alert" : "status"}>
    {warn ? <TriangleAlert size={15}/> : <Check size={15}/>}
    <span className="truncate" title={feedback.text}>{feedback.text}</span>
    {id && <CapsuleButton tone={tone} active disabled={busy} onClick={() => void undoEntry(id)}>
      {retry ? t.retryUndo : HUB_COPY.inbox.undo}
    </CapsuleButton>}
    <CapsuleButton tone={tone} circle aria-label={t.close} onClick={dismissDockFeedback}><X size={13}/></CapsuleButton>
  </div>;
}

function useDockToast(feedback: HubDockFeedback | null, active: boolean) {
  useLayoutEffect(() => {
    if (!active) {
      clearGlobalToastSuppression("hub-inbox-dock");
      const cur = useHubStore.getState();
      if (cur.dockFeedback) cur.clearDockFeedback();
      return;
    }
    // Only take over matching notifications while the inbox is actually visible.
    suppressGlobalToast("hub-inbox-dock", {
      kinds: ["success", "error"], matchText: text => useHubStore.getState().dockFeedback?.text === text,
    });
    return () => clearGlobalToastSuppression("hub-inbox-dock");
  }, [active]);
  useLayoutEffect(() => {
    if (!active) return;
    const ui = useUiStore.getState();
    if (feedback && ui.toast?.text === feedback.text) ui.dismissToast();
  }, [feedback, active]);
}

import { ReassignFiles } from "../ReassignFiles";

export function SampleTray({ active: inboxActive = true, selected, visible, busy, onMeasureHeight }: {
  active?: boolean; selected: Pack[]; visible: string[]; busy: boolean; onMeasureHeight: (height: number) => void;
}) {
  const state = useHubStore(s => s.inboxState);
  const rootId = useHubStore(s => s.inbox?.rootId ?? s.rootId);
  const pool = useHubStore(s => s.inboxPool);
  const grouped = useHubStore(s => s.inboxPool === "ec" && s.inboxViewMode === "cluster");
  const slots = useHubStore(s => s.traySlots);
  const samples = useHubStore(s => s.samples);
  const magnet = useHubStore(s => s.magnetSampleId);
  const target = useHubStore(s => s.inboxTargetSampleId);
  const feedback = useHubStore(s => s.dockFeedback);
  const { restoreByKeys, ignoreExplicitItemKeys, assignItemKeysToSample, clearSelection, exitMagnet, setInboxTargetSampleId } = useHubStore.getState();
  const [dialog, setDialog] = useState<{ packs: Pack[]; slot?: number } | null>(null);
  const [width, setWidth] = useState(1280);
  const island = useRef<HTMLDivElement>(null);
  const bound = useMemo(() => getBoundTraySlots(slots, samples), [slots, samples]);
  const keys = selected.flatMap(p => p.keys);
  const pending = state === "pending";
  const active = keys.length > 0;
  const destination = pending && samples.find(x => x.id === (magnet ?? target));
  const warning = !!feedback && feedback.tone !== "success";
  const completed = !!feedback && !active && !dialog;
  const mainTone = active ? "dark" : "glass";
  const feedbackTone = warning ? "dark" : "success";
  useDockToast(feedback, inboxActive);
  useLayoutEffect(() => {
    // Measure the available stage, never the shrinking island itself.
    const dock = island.current?.closest("[data-floating-dock]");
    if (!dock || typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    resize.observe(dock);
    return () => resize.disconnect();
  }, []);
  // A name chip occupies at most 142px plus a 6px gap. Reserve the overflow
  // button only when the row cannot fit every binding, or more than five exist.
  const available = width - (active ? 388 : 142) - (destination ? active && !magnet ? 268 : 192 : 0);
  const overflow = bound.length > 5 || available < bound.length * 148;
  const fit = Math.min(5, Math.max(0, Math.floor((available - (overflow ? 88 : 0)) / 148)));
  const issues = selected.reduce((n,p) => n + p.counts.dead + p.counts.no_discharge, 0);
  const old = selected.reduce((n,p) => n + p.counts.old, 0);
  const conflict = selected.filter(p => p.conflict).length;
  const warnings = [issues && `${t.issue} ${issues}`, old && `${t.old} ${old}`, conflict && `${t.conflict} ${conflict}`].filter(Boolean).join(" · ");
  function assign(itemKeys: string[], sampleId: number) {
    const allowed = explicitKeys(itemKeys, visible);
    if (busy || !pending || !allowed.length) return;
    // Do NOT force-exit magnet mode when clicking a slot.
    void assignItemKeysToSample(allowed, sampleId);
  }
  function create(slot?: number) { exitMagnet(); setDialog({ packs: [], slot }); }
  return <>
    <FloatingCapsuleDock position="bottom" align="center" onMeasureHeight={onMeasureHeight} innerClassName="hub-island-wrap">
      {feedback && !dialog && (completed || warning) && (
        <div className="hub-feedback-anchor" data-feedback-capsule="true">
          <CapsuleIsland size="sm" tone={feedbackTone} className="hub-feedback-pill" data-warning={!!warning}>
            <Completion feedback={feedback} busy={busy}/>
          </CapsuleIsland>
        </div>
      )}
      <CapsuleIsland ref={island} tone={mainTone} className="hub-island" data-warning={!!warning}
        data-tray={active ? "active" : completed ? "completed" : "idle"}>
        {destination && <div className="hub-destination">
          {magnet != null && <Magnet size={14}/>}
          <span className="truncate" title={magnet != null ? HUB_COPY.inbox.tray.magnetOn(destination.name) : t.target(destination.name)}>
            {magnet != null ? t.activeMagnet : t.targetLabel} · {destination.name}
          </span>
          {active && magnet == null && <CapsuleButton tone={mainTone} active disabled={busy} onClick={() => assign(keys, destination.id)}>{t.assign}</CapsuleButton>}
          <CapsuleButton tone={mainTone} onClick={() => magnet != null ? exitMagnet() : setInboxTargetSampleId(null)}>{t.exit}</CapsuleButton>
        </div>}
        {active && <div className="hub-selected tabular" title={warnings ? `${HUB_COPY.inbox.tray.hint}\n${warnings}` : HUB_COPY.inbox.tray.hint}>
          <strong>{t.selectedPrefix} {t.count(keys.length)}</strong>
          {grouped && pending && <span className="hub-selected-sub"> · {t.packCount(selected.length)}</span>}
          {pending && warnings && <span className="hub-selected-warn truncate" title={warnings}> · {warnings}</span>}
        </div>}
        {pending && <TrayShortcuts {...{ bound, fit, busy, visible, create, assign }} selected={keys}/>}
        {active ? <>
          {pending && <CapsuleButton tone="dark" primary disabled={busy} onClick={() => { exitMagnet(); setDialog({ packs: selected }); }}>{t.create}</CapsuleButton>}
          {state === "linked" && pool === "ec" && <ReassignFiles tone="dark" rootId={rootId} onDone={clearSelection}
            files={selected.flatMap(p => p.items.flatMap(i => "fileId" in i ? [i] : []))}/>}
          {state !== "linked" && <CapsuleButton tone="dark" disabled={busy}
            onClick={() => void (pending ? ignoreExplicitItemKeys(keys) : restoreByKeys(keys))}>
            {pending ? HUB_COPY.inbox.cluster.ignore : t.restore}
          </CapsuleButton>}
          <CapsuleButton circle tone="dark" title={t.clear} onClick={clearSelection}><X size={15}/></CapsuleButton>
        </> : <>{pending && <CapsuleDivider/>}<UndoHistoryPopover compact={!bound.length}/></>}
      </CapsuleIsland>
    </FloatingCapsuleDock>
    {dialog && (dialog.packs.length > 1 ? <BatchCreateDialog packs={dialog.packs} visibleSelection={keys} close={() => setDialog(null)}/> :
      <CreateAndLinkDialog {...dialog} visibleSelection={keys} close={() => setDialog(null)}/>)}
  </>;
}
