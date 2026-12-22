import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Button } from "../../../components/controls";
import { useSelectionStore, useUiStore } from "../../../stores";
import type { HubInboxState } from "../../../types/hub";
import { showEcWorkspace } from "../../echem/open";
import { HUB_COPY, hubText as t } from "../copy";
import { resolveInboxShortcut, useHubStore } from "../store";
import { ClusterCard } from "./ClusterCard";
import { ClusterDetailDrawer } from "./ClusterDetailDrawer";
import { canSort, explicitKeys, filterPacks, inboxPacks, selectedPacks, singleFiles, type InboxCategory, type Pack, type TestType } from "./model";
import { InboxToolbar } from "./InboxToolbar";
import { SampleTray } from "./SampleTray";

const copy = HUB_COPY.inbox;
function removed(n: number) {
  if (n) useUiStore.getState().showToast("success", t.removed(n));
}
function blocked(e: KeyboardEvent) {
  return e.defaultPrevented || e.repeat || e.nativeEvent.isComposing || e.keyCode === 229 ||
    (e.target as HTMLElement).closest("input,textarea,select,[contenteditable=true],[role=dialog]") || document.querySelector('[role=dialog][data-state=open]');
}

export function InboxWorkspace({ navigation }: { navigation: ReactNode }) {
  const s = useHubStore();
  const activeWorkspace = useSelectionStore((sel) => sel.activeWorkspace);
  const { inbox, inboxPool: pool, inboxState: state, inboxSearch, inboxOnlyConflict, inboxOnlyValid, inboxViewMode, rootId,
    selectedItemKeys, reconcileSelection, drawerClusterKey, setDrawerClusterKey, exitMagnet } = s;
  const inboxActive = activeWorkspace === "hub" && s.viewTab === "inbox";
  const [xrdQueries, setXrdQueries] = useState<Partial<Record<HubInboxState, string>>>({});
  const ec = pool === "ec";
  const query = ec ? inboxSearch : xrdQueries[state] ?? "";
  const pending = state === "pending";
  const [tests, setTests] = useState<Partial<Record<HubInboxState, TestType>>>({});
  const [issue, setIssue] = useState<InboxCategory>("all");
  const test = ec ? tests[state] ?? "all" : "all";
  const category = !ec || !pending ? "all" : inboxOnlyConflict ? "conflict" : inboxOnlyValid ? "valid" : issue;
  const canvas = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<number | null>(null);
  // Count sibling categories in the same search and test scope. Only the final
  // subset may feed cards, drawer, selection, drag, shortcuts and create dialogs.
  const searched = useMemo(() => inboxPacks({ ...s, inboxOnlyConflict: false, inboxOnlyValid: false }, ec ? "" : query),
    [inbox, pool, state, query, rootId, s.inboxScopeKey, s.inboxScopeKeys, s.inboxDirectKeys]);
  const scoped = useMemo(() => filterPacks(searched, "all", test), [searched, test]);
  const packs = useMemo(() => filterPacks(scoped, category), [scoped, category]);
  const cards = useMemo(() => ec && inboxViewMode === "file" ? singleFiles(packs) : packs, [packs, ec, inboxViewMode]);
  const visible = useMemo(() => cards.flatMap(c => c.keys), [cards]);
  const keys = useMemo(() => explicitKeys(selectedItemKeys, visible), [selectedItemKeys, visible]);
  const selected = useMemo(() => new Set(keys), [keys]);
  const chosen = useMemo(() => selectedPacks(packs, selected), [packs, selected]);
  const drawer = cards.find(c => c.key === drawerClusterKey);
  const magnet = s.samples.find(x => x.id === s.magnetSampleId);
  const ready = canSort(pool, inbox?.rootId ?? rootId);
  const loading = s.inboxLoading || s.loading;
  const failed = !loading && (!inbox || !!s.error || !!s.inboxError);
  const busy = loading || s.submitting || failed;
  const filtered = query.trim() || category !== "all" || test !== "all";
  function onCategory(next: InboxCategory) {
    if (inboxOnlyValid !== (next === "valid")) removed(s.setInboxOnlyValid(next === "valid"));
    if (inboxOnlyConflict !== (next === "conflict")) removed(s.setInboxOnlyConflict(next === "conflict"));
    setIssue(next === "valid" || next === "conflict" ? "all" : next);
  }
  function onTest(value: TestType) { setTests(prev => ({ ...prev, [state]: value })); }
  function measureDock(height: number) {
    canvas.current?.style.setProperty("--hub-dock-safe-bottom", `${height + 28}px`);
  }

  useLayoutEffect(() => { removed(reconcileSelection(visible)); }, [visible, reconcileSelection]);
  useEffect(() => { if (!drawer && drawerClusterKey) setDrawerClusterKey(null); }, [drawer, drawerClusterKey, setDrawerClusterKey]);
  useEffect(() => {
    if (!inboxActive) {
      exitMagnet();
      setDrawerClusterKey(null);
    }
  }, [inboxActive, exitMagnet, setDrawerClusterKey]);
  useEffect(() => () => { exitMagnet(); setDrawerClusterKey(null); }, [exitMagnet, setDrawerClusterKey, pool, state, inboxViewMode, rootId, s.inboxScopeKey, s.inboxScopeKeys, s.inboxDirectKeys]);
  useLayoutEffect(() => {
    if (lastFocus.current != null && document.activeElement === document.body && cards.length) {
      focusCard(Math.min(cards.length - 1, lastFocus.current));
    }
  }, [cards]);
  function changeQuery(q: string) {
    if (ec) removed(s.setInboxSearch(q));
    else setXrdQueries(prev => ({ ...prev, [state]: q }));
  }
  function toggle(p: Pack, shift: boolean) {
    if (busy) return;
    if (magnet && pending && !drawer) { void s.assignItemKeysToSample(p.keys, magnet.id); return; }
    const anchor = s.selectionAnchorKey;
    const start = anchor == null ? -1 : cards.findIndex(c => c.keys.includes(anchor));
    if (!shift || start < 0) { s.toggleSelectItemKeys(p.keys, p.keys[0]); return; }
    if (inboxViewMode === "file" || !ec) { s.selectRangeItemKeys(visible, p.keys[0]); return; }
    const end = cards.indexOf(p);
    s.setSelectedItemKeys(cards.slice(Math.min(start,end), Math.max(start,end) + 1).flatMap(c => c.keys), anchor);
  }
  function details(p: Pack) { exitMagnet(); setDrawerClusterKey(p.key); }
  function focusCard(index: number) { grid.current?.querySelector<HTMLElement>(`[data-card="${index}"]`)?.focus(); }
  function closeDrawer() {
    setDrawerClusterKey(null);
    if (drawer) focusCard(cards.indexOf(drawer));
  }
  function keyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") return escape(e);
    if (blocked(e) || e.ctrlKey || e.metaKey || e.altKey || !(e.target instanceof HTMLElement)) return;
    if (pending && keys.length && !busy && !drawer) {
      const action = resolveInboxShortcut(e.key, e.target.tagName, e);
      if (action?.type === "stamp") {
        const id = s.traySlots[action.slotIndex];
        if (id != null && s.samples.some(sample => sample.id === id)) {
          e.preventDefault(); exitMagnet(); void s.assignItemKeysToSample(keys, id);
        }
        return;
      }
      if (action?.type === "ignore") { e.preventDefault(); void s.ignoreExplicitItemKeys(keys); return; }
    }
    if (!e.target.matches("[data-card]") || !grid.current) return;
    const index = Number(e.target.dataset.card);
    const card = cards[index];
    if (!card) return;
    if (e.key.startsWith("Arrow")) {
      const columns = getComputedStyle(grid.current).gridTemplateColumns.split(" ").length;
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[e.key];
      if (step) { e.preventDefault(); focusCard(index + step); }
      return;
    }
    if (e.key === "Enter") { e.preventDefault(); details(card); return; }
    if (e.key === " ") {
      e.preventDefault();
      if (magnet) s.toggleSelectItemKeys(card.keys);
      else toggle(card, e.shiftKey);
      return;
    }
  }
  function escape(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.repeat || e.nativeEvent.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
    if ((e.target as HTMLElement).closest('input:not([type=checkbox]),textarea,select,[contenteditable=true],[role=dialog]') ||
      document.querySelector('[role=dialog][data-state=open]')) return;
    if (drawer) closeDrawer();
    else if (magnet) exitMagnet();
    else if (keys.length) s.clearSelection();
    else return;
    e.stopPropagation(); e.preventDefault();
  }
  function onCanvasClick(e: MouseEvent<HTMLDivElement>) {
    if (!drawer) return;
    const target = e.target as Element | null;
    if (!target || target.closest(".hub-drawer, .hub-toolbar, [data-floating-dock], [data-card], button, input, label, select, textarea, [role=dialog]")) return;
    closeDrawer();
  }
  const empty = !inbox && loading ? copy.cluster.loading : failed ? t.failed : !ready ? copy.cluster.noFolderTitle :
    filtered ? copy.cluster.emptyFilteredEc : state === "ignored" ? copy.cluster.emptyIgnored : state === "linked" ? copy.cluster.emptyLinked :
      !(ec ? inbox?.ecItems.length : inbox?.xrdItems.length) ? t.noData : ec ? copy.cluster.emptyPendingEc : copy.cluster.emptyPendingXrd;
  const reload = () => s.openInbox(pool, state, { targetSampleId: s.inboxTargetSampleId });
  return <div className="hub-canvas relative min-h-0 flex-1 overflow-hidden" ref={canvas} onKeyDown={keyDown} onClick={onCanvasClick}>
    <InboxToolbar packs={scoped} {...{ navigation, visible, category, onCategory, test, onTest, query, changeQuery, busy }}/>
    <div className="capsule-fade-top absolute inset-x-0 top-0 z-[2] h-12"/>
    <div className="capsule-fade-bottom absolute inset-x-0 bottom-0 z-[2] h-14"/>
    <div className="hub-stage" data-drawer={!!drawer && !failed}>
      {failed || !ready || !cards.length ? <div className="hub-muted flex h-full flex-col items-center justify-center gap-3 text-center">
        <span>{empty}</span>
        {failed ? <Button onClick={reload}>{t.retry}</Button> : !ready && !loading ? <>
          <p>{copy.cluster.noFolderDesc}</p><Button onClick={showEcWorkspace}>{copy.cluster.chooseFolderButton}</Button>
        </> : filtered && <Button onClick={() => { changeQuery(""); if (ec) { onTest("all"); if (pending) onCategory("all"); } }}>{t.reset}</Button>}
      </div> : <div className="hub-grid h-full overflow-y-auto" ref={grid}
        onFocus={e => { lastFocus.current = e.target.dataset.card == null ? null : Number(e.target.dataset.card); }}>
        {cards.map((pack,index) => <ClusterCard key={pack.key} {...{ pack, index, selected }} onToggle={toggle} onDetails={details}/>)}
      </div>}
      {ready && <SampleTray key={`${pool}:${state}:${rootId}`} active={inboxActive} selected={chosen} visible={visible} busy={busy} onMeasureHeight={measureDock}/>}
    </div>
    {!failed && drawer && <ClusterDetailDrawer pack={drawer} selected={selected} close={closeDrawer}/>}
  </div>;
}
